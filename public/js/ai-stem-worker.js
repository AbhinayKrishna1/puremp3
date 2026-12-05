/**
 * Dedicated Web Worker for In-Browser Neural Vocal Separation (UVR MDX-Net via ONNX Runtime Web).
 * Downloads & caches the ONNX model in IndexedDB on first use (0 MB network on future visits)
 * and executes chunked STFT -> ConvTDFNet -> iSTFT off the main UI thread.
 */

import { separateSongWithChunkedInference } from './mdx-stft.js';

const IDB_NAME = 'asl_ai_models_v1';
const IDB_STORE = 'models';
const MIN_VALID_MODEL_BYTES = 10 * 1024 * 1024;

let ortModule = null;
let cachedSession = null;
let cachedModelId = null;
let activeCancelId = 0;

function openModelDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function readCachedModel(modelId) {
  const db = await openModelDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(modelId);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof Uint8Array && val.byteLength >= MIN_VALID_MODEL_BYTES) {
          resolve(val);
        } else if (val instanceof ArrayBuffer && val.byteLength >= MIN_VALID_MODEL_BYTES) {
          resolve(new Uint8Array(val));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function writeCachedModel(modelId, bytes) {
  const db = await openModelDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bytes, modelId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

async function fetchWithProgress(url, onBytesProgress) {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading AI model`);
  }
  const total = Number(res.headers.get('content-length')) || 67000000;
  if (!res.body || typeof res.body.getReader !== 'function') {
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      if (onBytesProgress) onBytesProgress(loaded, Math.max(loaded, total));
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

async function loadModelBytes(modelCfg, postStatus) {
  const modelId = modelCfg.id || 'kim-vocal-2-mdx';
  const fromCache = await readCachedModel(modelId);
  if (fromCache) {
    postStatus(8, 'Loading cached AI Vocal Brain from browser storage...');
    return fromCache;
  }

  const urls = Array.isArray(modelCfg.modelUrls) ? modelCfg.modelUrls : [];
  let lastErr = null;
  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const bytes = await fetchWithProgress(url, (loaded, total) => {
          const dlPct = Math.min(99, Math.round((loaded / total) * 100));
          const mbDone = (loaded / (1024 * 1024)).toFixed(1);
          const mbTotal = (total / (1024 * 1024)).toFixed(0);
          postStatus(
            Math.max(1, Math.round(dlPct * 0.25)),
            `One-time AI Brain download: ${dlPct}% (${mbDone} / ${mbTotal} MB — cached for next time)...`
          );
        });
        if (bytes.byteLength >= MIN_VALID_MODEL_BYTES) {
          await writeCachedModel(modelId, bytes);
          return bytes;
        }
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }
  throw lastErr || new Error('Could not download AI vocal separation model.');
}

function isMobileOrLowMemoryDevice() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 6) return true;
  return false;
}

async function ensureOnnxSession(modelCfg, postStatus) {
  const modelId = modelCfg.id || 'kim-vocal-2-mdx';
  if (cachedSession && cachedModelId === modelId && ortModule) {
    return { ort: ortModule, session: cachedSession };
  }

  // Mobile WebGPU allocates >400 MB VRAM buffers that freeze mobile GPU compositors!
  // Restrict WebGPU strictly to desktop GPUs; use lightweight SIMD WASM on phones.
  const useMobileSafeWasm = isMobileOrLowMemoryDevice();
  const runtimeUrl = useMobileSafeWasm
    ? modelCfg.onnxRuntimeFallbackMjs || modelCfg.onnxRuntimeMjs
    : modelCfg.onnxRuntimeMjs;

  if (!ortModule) {
    postStatus(2, 'Initializing AI Vocal Engine...');
    try {
      ortModule = await import(runtimeUrl);
    } catch (_) {
      ortModule = await import(modelCfg.onnxRuntimeFallbackMjs || modelCfg.onnxRuntimeMjs);
    }
    ortModule.env.wasm.wasmPaths = modelCfg.onnxWasmBase;
    ortModule.env.wasm.numThreads = 1;
    ortModule.env.wasm.simd = true;
  }

  let modelBytes = await loadModelBytes(modelCfg, postStatus);
  postStatus(26, 'Preparing Neural Vocal Separator...');

  if (!useMobileSafeWasm) {
    try {
      if (typeof navigator !== 'undefined' && navigator.gpu) {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          cachedSession = await ortModule.InferenceSession.create(modelBytes, {
            executionProviders: ['webgpu', 'wasm'],
            graphOptimizationLevel: 'all',
          });
          modelBytes = null;
          cachedModelId = modelId;
          return { ort: ortModule, session: cachedSession };
        }
      }
    } catch (_) {
      // Fall back cleanly to SIMD WASM
    }
  }

  cachedSession = await ortModule.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    enableCpuMemArena: !useMobileSafeWasm,
    enableMemPattern: !useMobileSafeWasm,
  });
  modelBytes = null;
  cachedModelId = modelId;
  return { ort: ortModule, session: cachedSession };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === 'cancel') {
    activeCancelId = msg.jobId || activeCancelId;
    return;
  }

  if (msg.type !== 'separate') return;
  const { jobId, left, right, modelCfg } = msg;

  const postStatus = (pct, label) => {
    self.postMessage({ type: 'progress', jobId, pct, label });
  };

  try {
    const { ort, session } = await ensureOnnxSession(modelCfg, postStatus);
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];

    const dimF = Number(modelCfg.dimF) || 3072;
    const dimT = Number(modelCfg.dimT) || 256;
    const spec = {
      nFft: Number(modelCfg.nFft) || 7680,
      hopLength: Number(modelCfg.hopLength) || 1024,
      dimF,
      dimT,
      compensate: Number(modelCfg.compensate) || 1.009,
      chunkOverlap: Number(modelCfg.chunkOverlap) || 0.25,
    };

    const cooldownMs = isMobileOrLowMemoryDevice() ? 160 : 12;
    const runModelChunk = async (inputFloat32) => {
      // Thermal cooldown pause between chunks so mobile/laptop CPUs stay cool and UI never hangs
      await new Promise((r) => setTimeout(r, cooldownMs));
      const inputTensor = new ort.Tensor('float32', inputFloat32, [1, 4, dimF, dimT]);
      const results = await session.run({ [inputName]: inputTensor });
      const outTensor = results[outputName];
      const outData = new Float32Array(outTensor.data);
      if (typeof inputTensor.dispose === 'function') inputTensor.dispose();
      if (typeof outTensor.dispose === 'function') outTensor.dispose();
      return outData;
    };

    const { vocalL, vocalR } = await separateSongWithChunkedInference({
      left,
      right,
      modelSpec: spec,
      runModelChunk,
      shouldCancel: () => activeCancelId === jobId,
      onProgress: (inferPct, chunkIdx, totalChunks) => {
        const overallPct = 28 + Math.round(inferPct * 0.72);
        postStatus(overallPct, `AI Separating Voice & Music: ${inferPct}% (part ${chunkIdx}/${totalChunks})...`);
      },
    });

    self.postMessage(
      {
        type: 'result',
        jobId,
        vocalL,
        vocalR,
      },
      [vocalL.buffer, vocalR.buffer]
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      message: err && err.message ? err.message : 'AI separation failed.',
    });
  }
};
