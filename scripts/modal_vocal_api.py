#!/usr/bin/env python3
"""
Audio Slice Lab — Serverless NVIDIA T4 GPU Vocal Separation API (Modal.com)
Runs Kim_Vocal_2.onnx (UVR MDX-Net) on CUDA Tensor Cores (~4-6 seconds per song).
Live URL for workspace abhinaykrishna1:
  https://abhinaykrishna1--audioslicelab-vocal-ai-api.modal.run
"""

import hashlib
import hmac
import os
import subprocess
import time
from typing import Any

import modal

MODEL_URL = "https://huggingface.co/Politrees/UVR_resources/resolve/main/MDXNet_models/Kim_Vocal_2.onnx"
MODEL_FALLBACK_URL = "https://huggingface.co/seanghay/uvr_models/resolve/main/Kim_Vocal_2.onnx"
MODEL_PATH = "/models/Kim_Vocal_2.onnx"

N_FFT = 7680
HOP_LENGTH = 1024
DIM_F = 3072
DIM_T = 256
COMPENSATE = 1.009
SAMPLE_RATE = 44100
MAX_DURATION_SEC = 3300  # Hard safety ceiling: 55 minutes max per request

image = (
    modal.Image.from_registry(
        "nvidia/cuda:12.4.1-cudnn-devel-ubuntu22.04",
        add_python="3.11",
    )
    .apt_install("ffmpeg", "curl")
    .pip_install(
        "onnxruntime-gpu>=1.19.0",
        "numpy>=1.26.0",
        "fastapi[standard]>=0.115.0",
        "python-multipart>=0.0.9",
    )
    .run_commands(
        "mkdir -p /models",
        f"curl -fL --retry 3 '{MODEL_URL}' -o '{MODEL_PATH}' || curl -fL --retry 3 '{MODEL_FALLBACK_URL}' -o '{MODEL_PATH}'",
    )
)

app = modal.App("audioslicelab-vocal-ai", image=image)
_ENGINE_CACHE: dict = {}


def verify_optional_hmac_ticket(ticket: str, secret: str) -> bool:
    if not secret:
        return True
    try:
        exp_str, sig = ticket.split(".", 1)
        exp = int(exp_str)
        if exp < int(time.time()):
            return False
        expected = hmac.new(secret.encode(), f"ASL-AI:{exp_str}".encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig.lower(), expected.lower())
    except Exception:
        return False


def get_warm_engine() -> dict:
    if "session" in _ENGINE_CACHE:
        return _ENGINE_CACHE

    import numpy as np
    import onnxruntime as ort

    providers = [
        ("CUDAExecutionProvider", {"cudnn_conv_algo_search": "HEURISTIC"}),
        "CPUExecutionProvider",
    ]
    sess_opts = ort.SessionOptions()
    sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    session = ort.InferenceSession(MODEL_PATH, sess_options=sess_opts, providers=providers)
    chunk_size = HOP_LENGTH * (DIM_T - 1)
    pad = N_FFT // 2
    hann = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT, dtype=np.float32) / N_FFT)).astype(np.float32)

    padded_len = chunk_size + pad * 2
    win_sq = np.zeros(padded_len, dtype=np.float32)
    w2 = hann * hann
    for t in range(DIM_T):
        base = t * HOP_LENGTH
        win_sq[base : base + N_FFT] += w2

    _ENGINE_CACHE.update(
        {
            "session": session,
            "input_name": session.get_inputs()[0].name,
            "output_name": session.get_outputs()[0].name,
            "provider": session.get_providers()[0],
            "chunk_size": chunk_size,
            "pad": pad,
            "hann": hann,
            "win_sq": np.maximum(win_sq, 1e-8),
        }
    )
    return _ENGINE_CACHE


def separate_stereo_pcm(stereo: Any, eng: dict) -> Any:
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view

    session = eng["session"]
    input_name = eng["input_name"]
    output_name = eng["output_name"]
    chunk_size = eng["chunk_size"]
    pad = eng["pad"]
    hann = eng["hann"]
    win_sq = eng["win_sq"]

    orig_len = stereo.shape[1]
    step = int(round(chunk_size * 0.75))  # 25% studio overlap
    fade_len = chunk_size - step
    margin = fade_len

    total_padded = max(chunk_size, orig_len + margin * 2)
    num_chunks = max(1, int(np.ceil((total_padded - chunk_size) / step)) + 1)

    padded_mix = np.zeros((2, (num_chunks - 1) * step + chunk_size), dtype=np.float32)
    padded_mix[:, margin : margin + orig_len] = stereo

    out_voc = np.zeros_like(padded_mix)
    weight_sum = np.zeros(padded_mix.shape[1], dtype=np.float32)

    chunk_win = np.ones(chunk_size, dtype=np.float32)
    ramp = 0.5 - 0.5 * np.cos(np.pi * (np.arange(fade_len, dtype=np.float32) + 0.5) / fade_len)
    chunk_win[:fade_len] = ramp
    chunk_win[-fade_len:] = ramp[::-1]

    n_bins = N_FFT // 2 + 1

    for idx in range(num_chunks):
        start = idx * step
        seg = padded_mix[:, start : start + chunk_size]
        seg_pad = np.pad(seg, ((0, 0), (pad, pad)), mode="reflect")
        frames = sliding_window_view(seg_pad, N_FFT, axis=-1)[:, ::HOP_LENGTH, :] * hann
        spec = np.fft.rfft(frames, n=N_FFT, axis=-1)[:, :, :DIM_F]
        spec = np.transpose(spec, (0, 2, 1))

        in_tensor = np.stack(
            [spec[0].real, spec[0].imag, spec[1].real, spec[1].imag],
            axis=0,
        )[None, ...].astype(np.float32)

        pred = session.run([output_name], {input_name: in_tensor})[0][0]

        full_spec = np.zeros((2, DIM_T, n_bins), dtype=np.complex64)
        full_spec[0, :, :DIM_F] = (pred[0] + 1j * pred[1]).T
        full_spec[1, :, :DIM_F] = (pred[2] + 1j * pred[3]).T

        rec_frames = np.fft.irfft(full_spec, n=N_FFT, axis=-1).astype(np.float32) * hann
        ola = np.zeros((2, chunk_size + pad * 2), dtype=np.float32)
        for t in range(DIM_T):
            base = t * HOP_LENGTH
            ola[:, base : base + N_FFT] += rec_frames[:, t, :]

        chunk_voc = (ola[:, pad : pad + chunk_size] / win_sq[pad : pad + chunk_size]) * COMPENSATE
        out_voc[:, start : start + chunk_size] += chunk_voc * chunk_win
        weight_sum[start : start + chunk_size] += chunk_win

    valid_weights = np.maximum(weight_sum[margin : margin + orig_len], 1e-8)
    return np.clip(out_voc[:, margin : margin + orig_len] / valid_weights, -1.0, 1.0)


@app.function(
    gpu="T4",
    scaledown_window=120,
    max_containers=4,
    timeout=300,
)
@modal.asgi_app()
def api():
    import numpy as np
    from fastapi import FastAPI, File, Header, HTTPException, UploadFile
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import Response

    eng = get_warm_engine()
    web_app = FastAPI(title="Audio Slice Lab GPU Vocal AI")
    web_app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "https://audioslicelab.com",
            "https://www.audioslicelab.com",
            "http://127.0.0.1:8080",
            "http://localhost:8080",
        ],
        allow_origin_regex=r"^https://.*\.workers\.dev$",
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )

    @web_app.get("/health")
    def health():
        return {"ok": True, "provider": eng["provider"], "model": "Kim_Vocal_2"}

    @web_app.post("/separate")
    async def separate(
        file: UploadFile = File(...),
        x_asl_ticket: str = Header(default=""),
    ):
        secret = os.environ.get("MODAL_API_SECRET", "").strip()
        if not verify_optional_hmac_ticket(x_asl_ticket, secret):
            raise HTTPException(status_code=401, detail="Unauthorized or expired AI quota ticket.")

        raw_bytes = await file.read()
        if len(raw_bytes) < 64:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")
        if len(raw_bytes) > 85 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Uploaded audio exceeds 85 MB transport limit.")

        dec = subprocess.run(
            [
                "ffmpeg", "-v", "error", "-i", "pipe:0",
                "-vn", "-ac", "2", "-ar", str(SAMPLE_RATE),
                "-f", "f32le", "pipe:1",
            ],
            input=raw_bytes,
            capture_output=True,
            timeout=60,
        )
        if dec.returncode != 0 or len(dec.stdout) < 8:
            raise HTTPException(status_code=400, detail="Could not decode audio stream.")

        pcm = np.frombuffer(dec.stdout, dtype=np.float32)
        num_frames = pcm.size // 2
        if num_frames / SAMPLE_RATE > MAX_DURATION_SEC:
            raise HTTPException(status_code=400, detail="Audio exceeds maximum allowed length (55 minutes).")

        stereo = pcm[: num_frames * 2].reshape(num_frames, 2).T.copy()
        t0 = time.perf_counter()
        vocals = separate_stereo_pcm(stereo, eng)
        instrumental = np.clip(stereo - vocals, -1.0, 1.0)
        elapsed = round(time.perf_counter() - t0, 2)

        combined = np.concatenate([vocals, instrumental], axis=1)
        total_frames = combined.shape[1]
        interleaved = np.empty(total_frames * 2, dtype=np.float32)
        interleaved[0::2] = combined[0]
        interleaved[1::2] = combined[1]

        enc = subprocess.run(
            [
                "ffmpeg", "-v", "error",
                "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0",
                "-c:a", "libmp3lame", "-b:a", "160k",
                "-f", "mp3", "pipe:1",
            ],
            input=interleaved.tobytes(),
            capture_output=True,
            timeout=90,
        )
        if enc.returncode != 0 or len(enc.stdout) < 128:
            raise HTTPException(status_code=500, detail="Failed to encode separated stems.")

        return Response(
            content=enc.stdout,
            media_type="audio/mpeg",
            headers={
                "X-Separation-Seconds": str(elapsed),
                "X-Stem-Packing": "dual-concat",
                "X-Execution-Provider": eng["provider"],
                "Access-Control-Expose-Headers": "X-Separation-Seconds, X-Stem-Packing, X-Execution-Provider",
            },
        )

    return web_app
