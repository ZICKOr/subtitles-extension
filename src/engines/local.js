import { pipeline, env } from '@huggingface/transformers';
import { getTargetLanguageLabel } from '../shared/constants.js';
import { isHallucination } from './wav.js';
import {
  beginModelLoad,
  endModelLoad,
  getLoadSource,
  hasBundledModel,
  isModelStoreAvailable,
  modelCache,
  requestPersistentStorage,
} from '../shared/model-store.js';

// Configure Transformers.js for Chrome Extension MV3 CSP compliance
env.useBrowserCache = true;
if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
  env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('ort-wasm/');
}
// Use single-threaded WASM when SharedArrayBuffer / crossOriginIsolated is unavailable
if (typeof self !== 'undefined') {
  env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 2)
    : 1;
}

let cachedPipeline = null;
let cachedModelId = null;
let loadingPromise = null;
let activeDevice = 'wasm';
let activeSource = 'unknown';

const chromeTranslators = new Map();

async function hasWebGPU() {
  try {
    if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

/**
 * Prefer files that live inside this extension's own storage instead of re-downloading:
 *  1. a model bundled in the extension folder (`<extension>/models/<id>/...`)
 *  2. a model previously saved into the extension's private persistent storage
 * @param {string} modelId
 */
async function configureModelSources(modelId) {
  const bundled = await hasBundledModel(modelId);
  env.allowLocalModels = bundled;
  if (bundled && typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    env.localModelPath = chrome.runtime.getURL('models/');
  }

  if (await isModelStoreAvailable()) {
    env.useBrowserCache = false;
    env.useCustomCache = true;
    env.customCache = modelCache;
    await requestPersistentStorage();
    return { bundled, persistent: true };
  }

  // OPFS unavailable (very old Chromium) - keep the best-effort browser cache fallback.
  env.useCustomCache = false;
  env.customCache = null;
  env.useBrowserCache = true;
  return { bundled, persistent: false };
}

export function getLocalModelInfo() {
  return { modelId: cachedModelId, device: activeDevice, source: activeSource };
}

export async function ensureLocalWhisper(modelId, onProgress) {
  const targetModel = modelId || 'onnx-community/whisper-tiny';
  if (cachedPipeline && cachedModelId === targetModel) {
    return { transcriber: cachedPipeline, device: activeDevice, source: activeSource };
  }

  if (loadingPromise && cachedModelId === targetModel) {
    return loadingPromise;
  }

  cachedModelId = targetModel;
  cachedPipeline = null;

  let lastSource = 'pending';
  let bundledModel = false;
  const progressTracker = new Map();
  const refreshSource = () => {
    lastSource = getLoadSource({ bundled: bundledModel });
    return lastSource;
  };

  const handleProgress = (info) => {
    if (!onProgress) return;
    if (info?.status === 'progress' && info.file) {
      progressTracker.set(info.file, {
        loaded: info.loaded || 0,
        total: info.total || 0,
      });
      let loaded = 0;
      let total = 0;
      for (const item of progressTracker.values()) {
        loaded += item.loaded;
        total += item.total;
      }
      if (total > 0) {
        onProgress(Math.min(99, Math.round((loaded / total) * 100)), info.file, refreshSource());
      }
    } else if (info?.status === 'ready') {
      onProgress(100, '', refreshSource());
    }
  };

  loadingPromise = (async () => {
    const sources = await configureModelSources(targetModel);
    bundledModel = sources.bundled;
    beginModelLoad();
    refreshSource();

    const canUseWebGPU = await hasWebGPU();

    if (canUseWebGPU) {
      try {
        const pipe = await pipeline('automatic-speech-recognition', targetModel, {
          device: 'webgpu',
          dtype: {
            encoder_model: 'fp32',
            decoder_model_merged: 'q4',
          },
          progress_callback: handleProgress,
        });
        cachedPipeline = pipe;
        activeDevice = 'webgpu';
        activeSource = refreshSource();
        endModelLoad();
        return { transcriber: pipe, device: 'webgpu', source: activeSource };
      } catch (err) {
        console.warn('[LiveSub] WebGPU Whisper init failed, falling back to WASM:', err);
      }
    }

    const pipe = await pipeline('automatic-speech-recognition', targetModel, {
      device: 'wasm',
      dtype: 'q8',
      progress_callback: handleProgress,
    });
    cachedPipeline = pipe;
    activeDevice = 'wasm';
    activeSource = refreshSource();
    endModelLoad();
    return { transcriber: pipe, device: 'wasm', source: activeSource };
  })();

  try {
    return await loadingPromise;
  } catch (err) {
    endModelLoad();
    cachedModelId = null;
    loadingPromise = null;
    throw err;
  }
}

async function translateWithChromeOnDevice(text, sourceCode, targetCode) {
  try {
    if (typeof self === 'undefined' || !('Translator' in self)) return null;
    const src = sourceCode && sourceCode !== 'auto' ? sourceCode : 'en';
    const tgt = targetCode;
    if (!tgt || tgt === 'custom' || src === tgt) return null;

    const key = `${src}->${tgt}`;
    let translator = chromeTranslators.get(key);
    if (!translator) {
      const availability = await self.Translator.availability({
        sourceLanguage: src,
        targetLanguage: tgt,
      });
      if (availability === 'unavailable') return null;
      translator = await self.Translator.create({
        sourceLanguage: src,
        targetLanguage: tgt,
      });
      chromeTranslators.set(key, translator);
    }
    const result = await translator.translate(text);
    return result ? result.trim() : null;
  } catch {
    return null;
  }
}

async function translateFreeFallback(text, sourceCode, targetCode, targetLabel) {
  // Resolve target code for custom language if user typed e.g. "Arabic" or "es"
  const tl =
    targetCode && targetCode !== 'custom'
      ? targetCode
      : targetLabel.slice(0, 2).toLowerCase();
  const sl = sourceCode && sourceCode !== 'auto' ? sourceCode : 'auto';

  // 1. Try Chrome's built-in on-device Translator API first (offline & instant)
  if (sl !== 'auto') {
    const onDevice = await translateWithChromeOnDevice(text, sl, tl);
    if (onDevice) return onDevice;
  }

  // 2. Free keyless Google Translate web endpoint
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.[0])) {
        const joined = data[0]
          .map((seg) => (Array.isArray(seg) ? seg[0] : ''))
          .join('')
          .trim();
        if (joined) return joined;
      }
    }
  } catch {
    // Fall through to secondary free translator
  }

  // 3. Secondary fallback: MyMemory free translation API
  try {
    const pair = `${sl === 'auto' ? 'en' : sl}|${tl}`;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const translated = data?.responseData?.translatedText;
      if (translated && !translated.includes('PLEASE SELECT TWO DISTINCT LANGUAGES')) {
        return translated.trim();
      }
    }
  } catch {
    // Return original text if completely offline
  }

  return text;
}

export async function processLocalAudio(pcm, settings, onProgress) {
  const { transcriber } = await ensureLocalWhisper(settings.localModel, onProgress);

  const sourceCode = settings.sourceLanguage || 'auto';
  const targetCode = settings.targetLanguage || 'en';
  const targetLabel = getTargetLanguageLabel(settings);

  // If user wants English subtitles (and doesn't need dual original text),
  // Whisper can translate 99+ spoken languages directly into English 100% locally!
  const directWhisperTranslateToEnglish =
    targetCode === 'en' && !settings.dualSubtitles && sourceCode !== 'en';

  const whisperOpts = {
    chunk_length_s: 30,
    stride_length_s: 5,
    task: directWhisperTranslateToEnglish ? 'translate' : 'transcribe',
    return_timestamps: false,
  };

  if (sourceCode !== 'auto') {
    whisperOpts.language = sourceCode;
  }

  const output = await transcriber(pcm, whisperOpts);
  const text = (output?.text || '').replace(/\s+/g, ' ').trim();

  if (isHallucination(text)) return null;

  if (directWhisperTranslateToEnglish) {
    return { original: '', translated: text };
  }

  // Skip translation if source explicitly equals target
  if (sourceCode !== 'auto' && sourceCode === targetCode) {
    return { original: text, translated: text };
  }

  const translated = await translateFreeFallback(text, sourceCode, targetCode, targetLabel);
  return {
    original: text,
    translated: translated || text,
  };
}
