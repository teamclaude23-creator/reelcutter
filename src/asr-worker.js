// Speech-to-text worker (Whisper via transformers.js). Runs off the UI thread.
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = {
  wasm: new URL('ort/ort-wasm-simd-threaded.asyncify.wasm', self.location.href).href,
  mjs: new URL('ort/ort-wasm-simd-threaded.asyncify.mjs', self.location.href).href,
};
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;

const MODELS = {
  high: 'onnx-community/whisper-large-v3-turbo_timestamped',
  medium: 'onnx-community/whisper-small_timestamped',
  fast: 'onnx-community/whisper-base_timestamped',
};
let asr = null, loadedKey = null, device = 'wasm';

async function hasWebGPU() {
  try { const a = await navigator.gpu?.requestAdapter(); return !!a; } catch { return false; }
}

async function load(quality, forceDevice) {
  const key = quality + '|' + (forceDevice || '');
  if (asr && loadedKey === key) return;
  if (asr) { try { await asr.dispose(); } catch { } asr = null; }
  device = forceDevice || ((await hasWebGPU()) ? 'webgpu' : 'wasm');
  const dtype = device === 'webgpu'
    ? { encoder_model: 'fp16', decoder_model_merged: 'q4' }
    : { encoder_model: quality === 'high' ? 'q8' : 'fp32', decoder_model_merged: 'q8' };
  const files = new Map();
  asr = await pipeline('automatic-speech-recognition', MODELS[quality] || MODELS.medium, {
    device, dtype,
    progress_callback: p => {
      if (p.status === 'progress' && p.total) {
        files.set(p.file, [p.loaded, p.total]);
        let l = 0, t = 0; for (const [a, b] of files.values()) { l += a; t += b; }
        postMessage({ type: 'download', loaded: l, total: t });
      }
    },
  });
  loadedKey = key;
}

self.onmessage = async ({ data }) => {
  const { id } = data;
  try {
    if (data.type === 'load') {
      try { await load(data.quality); }
      catch (e) { if (device === 'webgpu') await load(data.quality, 'wasm'); else throw e; }
      postMessage({ type: 'loaded', id, device });
    } else if (data.type === 'run') {
      const opts = { task: 'transcribe', chunk_length_s: 30, stride_length_s: 5, return_timestamps: 'word' };
      if (data.language) opts.language = data.language;
      let out;
      try { out = await asr(data.audio, opts); }
      catch (e) { out = null; }
      const good = out && (out.chunks || []).some(c => c.timestamp && c.timestamp[0] != null && String(c.text).trim());
      if (!good) { // fall back to segment timestamps; words get spread evenly inside each segment
        const seg = await asr(data.audio, { ...opts, return_timestamps: true });
        if ((seg.chunks || []).length || !out) { out = seg; out.segmentLevel = true; }
      }
      postMessage({ type: 'result', id, text: out.text, chunks: out.chunks || [], segmentLevel: !!out.segmentLevel });
    }
  } catch (e) {
    postMessage({ type: 'error', id, message: String(e?.message || e) });
  }
};
