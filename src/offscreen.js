import { MSG } from './shared/constants.js';
import { SpeechChunker } from './engines/wav.js';
import { processCloudAudio } from './engines/cloud.js';
import { ensureLocalWhisper, processLocalAudio } from './engines/local.js';

let audioContext = null;
let mediaStream = null;
let workletNode = null;
let sourceNode = null;
let chunker = null;

let activeSettings = null;
let isRunning = false;
let isProcessing = false;
let pendingChunks = [];
let recentContext = [];
let lastLevelSentAt = 0;
let preloadPromise = null;

function sendStatus(payload) {
  chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_STATUS, ...payload }).catch(() => {});
}

function modelLoadLabel(source, pct) {
  switch (source) {
    case 'saved':
      return {
        statusText: `Loading saved Whisper model from this device (${pct}%)...`,
        overlayText: `Loading saved AI model (${pct}%)...`,
      };
    case 'bundled':
      return {
        statusText: `Loading Whisper model from the extension folder (${pct}%)...`,
        overlayText: `Loading bundled AI model (${pct}%)...`,
      };
    default:
      return {
        statusText: `Downloading Whisper model (${pct}%)... it is kept on this device for next time`,
        overlayText: `Downloading & saving AI model (${pct}%)...`,
      };
  }
}

function preloadWhisper(modelId) {
  if (!preloadPromise) {
    preloadPromise = (async () => {
      try {
        const result = await ensureLocalWhisper(modelId, (pct, _file, source) => {
          const labels = modelLoadLabel(source, pct);
          sendStatus({
            status: 'loading-model',
            statusText: labels.statusText,
            progress: pct,
            overlayText: labels.overlayText,
            model: {
              modelId,
              device: result?.device || null,
              source: source || null,
              saved: true,
            },
          });
        });
        sendStatus({
          status: 'model-ready',
          model: { modelId, device: result.device, source: result.source, saved: true },
        });
        return result;
      } finally {
        // Keep the promise around while it is in flight, then drop the reference so a
        // later preload can run again (the pipeline itself stays cached inside local.js).
        if (preloadPromise) {
          setTimeout(() => {
            preloadPromise = null;
          }, 0);
        }
      }
    })();
  }
  return preloadPromise;
}

function sendSubtitle(original, translated) {
  chrome.runtime
    .sendMessage({
      type: MSG.SUBTITLE_UPDATE,
      original,
      translated,
    })
    .catch(() => {});
}

async function processQueue() {
  if (isProcessing || !isRunning) return;
  isProcessing = true;

  try {
    while (pendingChunks.length > 0 && isRunning) {
      const pcm = pendingChunks.shift();
      const settings = activeSettings;
      if (!settings) break;

      try {
        let result = null;
        if (settings.mode === 'local') {
          result = await processLocalAudio(pcm, settings, (pct, _file, source) => {
            const labels = modelLoadLabel(source, pct);
            sendStatus({
              status: 'loading-model',
              statusText: labels.statusText,
              progress: pct,
              overlayText: labels.overlayText,
            });
          });
        } else {
          result = await processCloudAudio(pcm, settings, recentContext);
        }

        if (!isRunning) break;

        if (result && (result.translated || result.original)) {
          const translated = (result.translated || result.original || '').trim();
          const original = (result.original || '').trim();

          if (translated) {
            recentContext.push({ original, translated });
            if (recentContext.length > 4) recentContext.shift();

            sendSubtitle(original, translated);
            sendStatus({
              status: 'listening',
              statusText:
                settings.mode === 'local'
                  ? 'Live (Free Local Whisper)'
                  : `Live (${settings.cloudProvider.toUpperCase()})`,
              error: null,
              progress: null,
            });
          }
        }
      } catch (err) {
        const errMsg = err?.message || String(err);
        console.error('[LiveSub] Transcription error:', err);
        sendStatus({
          status: 'error',
          statusText: 'Engine error',
          error: errMsg,
          overlayText: errMsg,
        });
        // Pause briefly on repeated errors (e.g. invalid API key or rate limit)
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  } finally {
    isProcessing = false;
  }
}

async function startCapture(streamId, settings) {
  await stopCapture();

  activeSettings = settings;
  isRunning = true;
  pendingChunks = [];
  recentContext = [];

  chunker = new SpeechChunker({
    maxChunkSec: settings.maxChunkSec ?? 3.6,
    vadThreshold: settings.vadThreshold ?? 0.011,
  });

  // 1. Capture the browser tab's live audio stream
  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  // 2. Route audio to speakers (so the movie stays audible!) AND to our 16kHz AudioWorklet
  audioContext = new AudioContext();
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }

  sourceNode = audioContext.createMediaStreamSource(mediaStream);
  sourceNode.connect(audioContext.destination);

  await audioContext.audioWorklet.addModule(chrome.runtime.getURL('audio-processor.js'));
  workletNode = new AudioWorkletNode(audioContext, 'livesub-audio-processor');
  sourceNode.connect(workletNode);

  workletNode.port.onmessage = (event) => {
    if (!isRunning) return;
    const { pcm, rms } = event.data;

    // Emit audio level meter updates (~4x/sec)
    const now = performance.now();
    if (now - lastLevelSentAt > 250) {
      lastLevelSentAt = now;
      const level = Math.min(100, Math.round(rms * 420));
      sendStatus({ audioLevel: level });
    }

    const readyChunk = chunker.push(pcm, rms);
    if (readyChunk) {
      // Keep queue bounded (max 2 pending) so subtitles never fall behind live video
      if (pendingChunks.length >= 2) {
        pendingChunks.shift();
      }
      pendingChunks.push(readyChunk);
      processQueue();
    }
  };

  // 3. Pre-warm local Whisper model immediately if running in Free Local mode
  if (settings.mode === 'local') {
    sendStatus({
      status: 'loading-model',
      statusText: 'Preparing local Whisper AI model (already saved models load from this device)...',
      progress: 0,
      overlayText: 'Preparing local AI model...',
    });

    try {
      const { device, source } = await preloadWhisper(settings.localModel);

      if (!isRunning) return;
      const sourceNote =
        source === 'saved'
          ? ' • loaded from this device'
          : source === 'bundled'
            ? ' • bundled with the extension'
            : '';
      sendStatus({
        status: 'listening',
        statusText: `Listening (Local Whisper • ${device.toUpperCase()}${sourceNote})`,
        progress: null,
        error: null,
        overlayText: '',
      });
    } catch (err) {
      const msg = `Local Whisper failed to load: ${err?.message || err}`;
      sendStatus({
        status: 'error',
        statusText: 'Model load error',
        error: msg,
        progress: null,
        overlayText: msg,
      });
    }
  } else {
    sendStatus({
      status: 'listening',
      statusText: `Listening (${settings.cloudProvider.toUpperCase()})`,
      progress: null,
      error: null,
      overlayText: '',
    });
  }
}

async function stopCapture() {
  isRunning = false;
  pendingChunks = [];
  recentContext = [];

  if (workletNode) {
    try {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    } catch {}
    workletNode = null;
  }
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {}
    sourceNode = null;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {}
    }
    mediaStream = null;
  }
  if (audioContext) {
    try {
      await audioContext.close();
    } catch {}
    audioContext = null;
  }
  chunker = null;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  switch (message.type) {
    case MSG.OFFSCREEN_START: {
      startCapture(message.streamId, message.settings)
        .then(() => sendResponse({ ok: true }))
        .catch((err) => {
          const errMsg = err?.message || String(err);
          sendStatus({
            status: 'error',
            statusText: 'Capture failed',
            error: errMsg,
            overlayText: errMsg,
          });
          sendResponse({ ok: false, error: errMsg });
        });
      return true;
    }

    case MSG.OFFSCREEN_STOP: {
      stopCapture()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: true }));
      return true;
    }

    case MSG.OFFSCREEN_UPDATE_SETTINGS: {
      activeSettings = message.settings;
      if (chunker && message.settings) {
        chunker.updateConfig({
          maxChunkSec: message.settings.maxChunkSec,
          vadThreshold: message.settings.vadThreshold,
        });
      }
      sendResponse({ ok: true });
      return false;
    }

    case MSG.OFFSCREEN_PRELOAD: {
      preloadWhisper(message.modelId || 'onnx-community/whisper-tiny')
        .then((res) => sendResponse({ ok: true, device: res.device, source: res.source }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    default:
      return false;
  }
});
