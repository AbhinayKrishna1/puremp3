const ASSET_BASE = new URL('../vendor/', import.meta.url);
const LOAD_TIMEOUT_MS = 120000;
const DECODE_TIMEOUT_MS = 180000;

async function createEngine() {
  try {
    const [{ FFmpeg }, { wasmURL }] = await Promise.all([
      import(new URL('ffmpeg/index.js', ASSET_BASE).href),
      import(new URL('ffmpeg-core/wasm-url.js', ASSET_BASE).href),
    ]);
    return { ffmpeg: new FFmpeg(), wasmURL };
  } catch (error) {
    throw new Error(
      'Browser FFmpeg assets are unavailable. Run npm ci && npm run prepare:ffmpeg, then reload the page.',
      { cause: error }
    );
  }
}

export function createFFmpegDecoder(makeEngine = createEngine) {
  let queue = Promise.resolve();

  async function decode(arrayBuffer, filename, onStatus) {
    let ffmpeg;
    try {
      onStatus('Loading browser FFmpeg (about 31 MB). Your file stays on this device...');
      const engine = await makeEngine();
      ffmpeg = engine.ffmpeg;
      await ffmpeg.load({
        coreURL: new URL('ffmpeg-core/ffmpeg-core.js', ASSET_BASE).href,
        wasmURL: engine.wasmURL,
      }, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });

      const extension = String(filename).match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() || 'bin';
      const input = `input.${extension}`;
      await ffmpeg.writeFile(input, new Uint8Array(arrayBuffer), {
        signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
      });
      onStatus('Extracting audio with browser FFmpeg. Large videos can take a while...');
      const result = await ffmpeg.exec([
        '-v', 'error', '-protocol_whitelist', 'file', '-i', input,
        '-map', '0:a:0', '-vn', '-ac', '2', '-ar', '48000',
        '-c:a', 'pcm_s16le', '-f', 'wav', 'decoded.wav',
      ], DECODE_TIMEOUT_MS, { signal: AbortSignal.timeout(DECODE_TIMEOUT_MS + 10000) });
      if (result !== 0) {
        throw new Error('FFmpeg could not extract audio: the file may have no audio track, an unsupported codec, or exceed the decoding time/memory limit.');
      }
      const data = await ffmpeg.readFile('decoded.wav', 'binary', {
        signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
      });
      if (!(data instanceof Uint8Array) || data.byteLength <= 44) {
        throw new Error('FFmpeg returned no decoded audio.');
      }
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    } finally {
      // Discard the worker and its entire in-memory filesystem, including on failure.
      ffmpeg?.terminate();
    }
  }

  return (arrayBuffer, filename, onStatus = () => {}) => {
    const task = queue.then(() => decode(arrayBuffer, filename, onStatus));
    // Keep jobs serialized after failures; callers still receive the original rejection.
    queue = task.then(() => undefined, () => undefined);
    return task;
  };
}

export const decodeWithFFmpeg = createFFmpegDecoder();
