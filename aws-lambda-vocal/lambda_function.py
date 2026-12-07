"""
Audio Slice Lab — AWS Lambda Studio Vocal & Music Separation Engine
Runs Kim_Vocal_2.onnx (UVR MDX-Net) across all allocated Lambda vCPUs.
Accepts raw audio/mpeg POST body (<= 4 MB / ~75-90s slice) via Lambda Function URL
and returns base64-encoded binary audio/mpeg containing [Vocals | Instrumental].
"""

import base64
import json
import os
import subprocess
import time
from typing import Any

import imageio_ffmpeg
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
import onnxruntime as ort

MODEL_PATH = os.environ.get(
    "MODEL_PATH",
    os.path.join(os.environ.get("LAMBDA_TASK_ROOT", "."), "Kim_Vocal_2.onnx"),
)
FFMPEG_BIN = imageio_ffmpeg.get_ffmpeg_exe()

N_FFT = 7680
HOP_LENGTH = 1024
DIM_F = 3072
DIM_T = 256
COMPENSATE = 1.009
SAMPLE_RATE = 44100
MAX_SLICE_SEC = 180

_ENGINE: dict[str, Any] = {}


def get_engine() -> dict[str, Any]:
    if "session" in _ENGINE:
        return _ENGINE

    cpu_threads = max(2, os.cpu_count() or 2)
    sess_opts = ort.SessionOptions()
    sess_opts.intra_op_num_threads = cpu_threads
    sess_opts.inter_op_num_threads = 1
    sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

    session = ort.InferenceSession(
        MODEL_PATH,
        sess_options=sess_opts,
        providers=["CPUExecutionProvider"],
    )

    chunk_size = HOP_LENGTH * (DIM_T - 1)  # 261,120 samples (~5.92s)
    pad = N_FFT // 2                       # 3,840 samples
    hann = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT, dtype=np.float32) / N_FFT)).astype(np.float32)

    padded_len = chunk_size + pad * 2
    win_sq = np.zeros(padded_len, dtype=np.float32)
    w2 = hann * hann
    for t in range(DIM_T):
        base = t * HOP_LENGTH
        win_sq[base : base + N_FFT] += w2

    _ENGINE.update(
        {
            "session": session,
            "input_name": session.get_inputs()[0].name,
            "output_name": session.get_outputs()[0].name,
            "threads": cpu_threads,
            "chunk_size": chunk_size,
            "pad": pad,
            "hann": hann,
            "win_sq": np.maximum(win_sq, 1e-8),
        }
    )
    return _ENGINE


def separate_vocals_pcm(stereo: np.ndarray, eng: dict[str, Any]) -> np.ndarray:
    session = eng["session"]
    input_name = eng["input_name"]
    output_name = eng["output_name"]
    chunk_size = eng["chunk_size"]
    pad = eng["pad"]
    hann = eng["hann"]
    win_sq = eng["win_sq"]

    orig_len = stereo.shape[1]
    step = int(round(chunk_size * 0.94))  # 6% smooth raised-cosine overlap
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


def json_resp(status: int, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(payload),
    }


def handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    try:
        return _handle_request(event)
    except Exception as exc:
        return json_resp(500, {"ok": False, "error": f"Separation engine error: {exc}"})


def _handle_request(event: dict[str, Any]) -> dict[str, Any]:
    http_info = (event.get("requestContext") or {}).get("http") or {}
    method = (http_info.get("method") or event.get("httpMethod") or "GET").upper()
    path = http_info.get("path") or event.get("rawPath") or "/"

    if method == "OPTIONS":
        return {"statusCode": 204, "body": ""}

    if method == "GET" or path.endswith("/health"):
        eng = get_engine()
        return json_resp(200, {"ok": True, "model": "Kim_Vocal_2", "threads": eng["threads"]})

    if method != "POST":
        return json_resp(405, {"ok": False, "error": "Method not allowed"})

    raw_body = event.get("body") or ""
    if not raw_body:
        return json_resp(400, {"ok": False, "error": "Empty audio payload"})

    try:
        audio_bytes = base64.b64decode(raw_body) if event.get("isBase64Encoded") else raw_body.encode("latin1")
    except Exception:
        return json_resp(400, {"ok": False, "error": "Invalid base64 audio payload"})

    if len(audio_bytes) < 64:
        return json_resp(400, {"ok": False, "error": "Audio payload too small"})

    dec = subprocess.run(
        [
            FFMPEG_BIN, "-v", "error", "-i", "pipe:0",
            "-vn", "-ac", "2", "-ar", str(SAMPLE_RATE),
            "-f", "f32le", "pipe:1",
        ],
        input=audio_bytes,
        capture_output=True,
        timeout=45,
    )
    if dec.returncode != 0 or len(dec.stdout) < 8:
        return json_resp(400, {"ok": False, "error": "Could not decode audio stream"})

    pcm = np.frombuffer(dec.stdout, dtype=np.float32)
    num_frames = pcm.size // 2
    if num_frames < 1024:
        return json_resp(400, {"ok": False, "error": "Audio clip must be at least 0.1 seconds long"})
    if num_frames / SAMPLE_RATE > MAX_SLICE_SEC:
        return json_resp(400, {"ok": False, "error": f"Audio slice exceeds {MAX_SLICE_SEC}s limit"})

    eng = get_engine()
    stereo = pcm[: num_frames * 2].reshape(num_frames, 2).T.copy()

    t0 = time.perf_counter()
    vocals = separate_vocals_pcm(stereo, eng)
    # Sample-exact float32 subtraction BEFORE MP3 encoding (eliminates all MP3 codec delay mismatch!)
    instrumental = np.clip(stereo - vocals, -1.0, 1.0)
    elapsed = round(time.perf_counter() - t0, 2)

    combined = np.concatenate([vocals, instrumental], axis=1)
    total_frames = combined.shape[1]
    interleaved = np.empty(total_frames * 2, dtype=np.float32)
    interleaved[0::2] = combined[0]
    interleaved[1::2] = combined[1]

    enc = subprocess.run(
        [
            FFMPEG_BIN, "-v", "error",
            "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0",
            "-c:a", "libmp3lame", "-b:a", "128k",
            "-f", "mp3", "pipe:1",
        ],
        input=interleaved.tobytes(),
        capture_output=True,
        timeout=60,
    )
    if enc.returncode != 0 or len(enc.stdout) < 128:
        return json_resp(500, {"ok": False, "error": "Failed to encode separated MP3"})

    return {
        "statusCode": 200,
        "headers": {
            "Content-Type": "audio/mpeg",
            "x-separation-seconds": str(elapsed),
            "x-stem-samples": str(num_frames),
        },
        "body": base64.b64encode(enc.stdout).decode("ascii"),
        "isBase64Encoded": True,
    }
