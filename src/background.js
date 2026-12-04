import { MSG } from './shared/constants.js';
import { loadSettings, saveSettings } from './shared/storage.js';
import { deleteSavedModel, getStorageUsage, listSavedModels } from './shared/model-store.js';
import {
  downloadAndParseSubtitle,
  fetchWebSubtitles,
  formatTimeShort,
  parseMediaTitle,
  parseSubtitles,
  searchMedia,
} from './engines/websubs.js';

const OFFSCREEN_URL = 'offscreen.html';
const SESSION_KEY = 'livesub_session_state_v1';

const state = {
  active: false,
  tabId: null,
  status: 'idle', // 'idle' | 'starting' | 'loading-model' | 'listening' | 'translating' | 'error'
  statusText: 'Ready',
  error: null,
  progress: null, // 0..100 when downloading local Whisper model
  audioLevel: 0,
  lastSubtitle: null,
  webSub: {
    active: false,
    tabId: null,
    trackId: null,
    trackLabel: '',
    cueCount: 0,
    firstCuePreview: '',
    offset: 0,
    speed: 1,
    videoFound: false,
    videoTime: 0,
  },
};

let activeWebCues = null;

let hydrated = false;
async function ensureHydrated() {
  if (hydrated) return;
  hydrated = true;
  try {
    const saved = await chrome.storage.session.get(SESSION_KEY);
    if (saved?.[SESSION_KEY]?.webSub) {
      state.webSub = { ...state.webSub, ...saved[SESSION_KEY].webSub };
    }
  } catch {
    // Ignore session storage unavailability
  }
}

async function persistSession() {
  try {
    await chrome.storage.session.set({
      [SESSION_KEY]: {
        webSub: { ...state.webSub },
      },
    });
  } catch {
    // Ignore
  }
}

let creatingOffscreen = null;

async function ensureOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existingContexts.length > 0) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Capture browser tab audio for real-time AI subtitle transcription and translation.',
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function closeOffscreenDocument() {
  try {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
    });
    if (existingContexts.length > 0) {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    // Already closed
  }
}

async function injectContentScript(tabId) {
  try {
    // Inject into all frames so fullscreen players & video elements inside cross-origin iframes work
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content.js'],
    });
    return true;
  } catch {
    // Fallback to top frame only (e.g. if a sub-frame is sandboxed/restricted)
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        files: ['content.js'],
      });
      return true;
    } catch (err) {
      console.warn('[LiveSub] Could not inject content script:', err);
      return false;
    }
  }
}

async function sendToTab(tabId, message, options) {
  if (!tabId) return;
  try {
    if (options) {
      await chrome.tabs.sendMessage(tabId, message, options);
    } else {
      await chrome.tabs.sendMessage(tabId, message);
    }
  } catch {
    // Tab might be navigating or closed
  }
}

function broadcastStatus() {
  chrome.runtime
    .sendMessage({
      type: MSG.STATUS_CHANGED,
      state: { ...state, webSub: { ...state.webSub } },
    })
    .catch(() => {});
}

async function setBadge(tabId, mode) {
  try {
    if (mode === 'live') {
      await chrome.action.setBadgeText({ text: 'LIVE', tabId });
      await chrome.action.setBadgeBackgroundColor({ color: '#10b981', tabId });
    } else if (mode === 'sub') {
      await chrome.action.setBadgeText({ text: 'SUB', tabId });
      await chrome.action.setBadgeBackgroundColor({ color: '#3b82f6', tabId });
    } else if (tabId) {
      await chrome.action.setBadgeText({ text: '', tabId });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore badge errors on closed tabs
  }
}

async function stopWebSubtitles() {
  await ensureHydrated();
  const prevTabId = state.webSub.tabId;
  activeWebCues = null;
  state.webSub = {
    active: false,
    tabId: null,
    trackId: null,
    trackLabel: '',
    cueCount: 0,
    firstCuePreview: '',
    offset: 0,
    speed: 1,
    videoFound: false,
    videoTime: 0,
  };
  await persistSession();
  if (prevTabId) {
    await sendToTab(prevTabId, { type: MSG.WEB_SUBS_SYNC_STOP });
    await sendToTab(prevTabId, { type: MSG.SUBTITLE_CLEAR });
    if (!state.active) {
      await setBadge(prevTabId, 'off');
    }
  }
  broadcastStatus();
  return { ok: true };
}

async function startCapture(tabId, streamId, incomingSettings) {
  if (state.webSub.active) {
    await stopWebSubtitles();
  }
  if (state.active) {
    await stopCapture();
  }

  const settings = incomingSettings ? await saveSettings(incomingSettings) : await loadSettings();

  state.active = true;
  state.tabId = tabId;
  state.status = 'starting';
  state.statusText = 'Initializing live subtitles...';
  state.error = null;
  state.progress = null;
  state.audioLevel = 0;
  broadcastStatus();

  const injected = await injectContentScript(tabId);
  if (!injected) {
    state.active = false;
    state.tabId = null;
    state.status = 'error';
    state.error = 'Cannot display subtitles on this browser page (try a regular website or video tab).';
    state.statusText = 'Unsupported page';
    broadcastStatus();
    return { ok: false, error: state.error };
  }

  await sendToTab(tabId, { type: MSG.SUBTITLE_SETTINGS, settings });
  await sendToTab(tabId, {
    type: MSG.SUBTITLE_STATUS,
    status: 'starting',
    text: settings.mode === 'local' ? 'Starting Free Local Whisper...' : 'Starting LiveSub AI...',
  });

  try {
    await ensureOffscreenDocument();
    await chrome.runtime.sendMessage({
      type: MSG.OFFSCREEN_START,
      streamId,
      settings,
    });
    await setBadge(tabId, 'live');
    return { ok: true };
  } catch (err) {
    const message = err?.message || 'Failed to start tab audio capture.';
    state.active = false;
    state.status = 'error';
    state.error = message;
    state.statusText = 'Error';
    await setBadge(tabId, 'off');
    await sendToTab(tabId, { type: MSG.SUBTITLE_STATUS, status: 'error', text: message });
    broadcastStatus();
    return { ok: false, error: message };
  }
}

async function stopCapture() {
  const prevTabId = state.tabId;

  try {
    await chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_STOP });
  } catch {
    // Offscreen might already be closed
  }
  await closeOffscreenDocument();

  if (prevTabId) {
    await sendToTab(prevTabId, { type: MSG.SUBTITLE_CLEAR });
    await setBadge(prevTabId, 'off');
  }

  state.active = false;
  state.tabId = null;
  state.status = 'idle';
  state.statusText = 'Stopped';
  state.error = null;
  state.progress = null;
  state.audioLevel = 0;
  broadcastStatus();
  return { ok: true };
}

async function detectPageMedia(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: () => {
        const ogTitle =
          document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
        const h1 = document.querySelector('h1')?.textContent?.trim() || '';
        return {
          title: document.title || '',
          ogTitle,
          h1,
          url: location.href,
        };
      },
    });
    const info = results?.[0]?.result || {};
    const primaryRaw = info.title || info.ogTitle || info.h1 || '';
    let parsed = parseMediaTitle(primaryRaw, info.url || '');

    // If document.title was too generic/empty, try h1 or ogTitle
    if ((!parsed.title || parsed.title.length < 2) && info.ogTitle) {
      parsed = parseMediaTitle(info.ogTitle, info.url || '');
    }
    if ((!parsed.title || parsed.title.length < 2) && info.h1) {
      parsed = parseMediaTitle(info.h1, info.url || '');
    }

    return { ok: true, detected: parsed, rawTitle: primaryRaw };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not inspect this tab.' };
  }
}

async function activateWebSubtitleCues({ tabId, cues, trackId, trackLabel }) {
  if (state.active) {
    await stopCapture();
  }
  if (state.webSub.active && state.webSub.tabId && state.webSub.tabId !== tabId) {
    await stopWebSubtitles();
  }

  const injected = await injectContentScript(tabId);
  if (!injected) {
    return {
      ok: false,
      error: 'Cannot display subtitles on this page (open a regular video website tab).',
    };
  }

  const settings = await loadSettings();
  const offset = 0;
  const speed = 1;
  activeWebCues = cues;

  const firstCue = cues[0];
  const firstCuePreview = firstCue
    ? `${formatTimeShort(firstCue.start)} — ${firstCue.text.replace(/\s+/g, ' ').slice(0, 48)}`
    : '';

  state.webSub = {
    active: true,
    tabId,
    trackId: trackId || 'local-file',
    trackLabel: trackLabel || 'Subtitles',
    cueCount: cues.length,
    firstCuePreview,
    offset,
    speed,
    videoFound: false,
    videoTime: 0,
  };
  state.error = null;
  await persistSession();

  await sendToTab(tabId, { type: MSG.SUBTITLE_SETTINGS, settings });
  await sendToTab(tabId, {
    type: MSG.WEB_SUBS_SYNC_LOAD,
    cues,
    offset,
    speed,
    trackLabel: state.webSub.trackLabel,
  });
  await sendToTab(tabId, {
    type: MSG.SUBTITLE_STATUS,
    status: 'listening',
    text: `Loaded: ${state.webSub.trackLabel} (${cues.length} lines)`,
  });
  await setBadge(tabId, 'sub');
  broadcastStatus();

  return { ok: true, cueCount: cues.length };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  switch (message.type) {
    case MSG.GET_STATUS: {
      ensureHydrated().then(() => {
        sendResponse({ state: { ...state, webSub: { ...state.webSub } } });
      });
      return true;
    }

    case MSG.START_CAPTURE: {
      startCapture(message.tabId, message.streamId, message.settings)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.STOP_CAPTURE: {
      stopCapture()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.UPDATE_SETTINGS: {
      saveSettings(message.settings)
        .then(async (nextSettings) => {
          if (state.active) {
            chrome.runtime
              .sendMessage({ type: MSG.OFFSCREEN_UPDATE_SETTINGS, settings: nextSettings })
              .catch(() => {});
            await sendToTab(state.tabId, {
              type: MSG.SUBTITLE_SETTINGS,
              settings: nextSettings,
            });
          }
          if (state.webSub.active && state.webSub.tabId) {
            await sendToTab(state.webSub.tabId, {
              type: MSG.SUBTITLE_SETTINGS,
              settings: nextSettings,
            });
          }
          sendResponse({ ok: true, settings: nextSettings });
        })
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.SUBTITLE_UPDATE: {
      if (state.active && state.tabId) {
        state.lastSubtitle = {
          original: message.original || '',
          translated: message.translated || '',
          timestamp: Date.now(),
        };
        sendToTab(state.tabId, {
          type: MSG.SUBTITLE_UPDATE,
          original: message.original || '',
          translated: message.translated || '',
        });
      }
      return false;
    }

    case MSG.OFFSCREEN_STATUS: {
      if (message.status !== undefined) state.status = message.status;
      if (message.statusText !== undefined) state.statusText = message.statusText;
      if (message.error !== undefined) state.error = message.error;
      if (message.progress !== undefined) state.progress = message.progress;
      if (message.audioLevel !== undefined) state.audioLevel = message.audioLevel;

      if (state.active && state.tabId && message.overlayText !== undefined) {
        sendToTab(state.tabId, {
          type: MSG.SUBTITLE_STATUS,
          status: state.status,
          text: message.overlayText,
        });
      }
      broadcastStatus();
      return false;
    }

    // --- Non-AI Web Subtitles Handlers ---
    case MSG.DETECT_PAGE_MEDIA: {
      detectPageMedia(message.tabId)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_SEARCH: {
      (async () => {
        const matches = await searchMedia(message.query, message.mediaType || 'auto');
        if (matches.length === 0) {
          return { ok: true, matches: [], tracks: [], selectedMatch: null };
        }
        const top = matches[0];
        const tracks = await fetchWebSubtitles({
          imdbId: top.imdbId,
          type: message.mediaType === 'series' ? 'series' : top.type,
          season: message.season || 1,
          episode: message.episode || 1,
          targetLanguage: message.targetLanguage || 'en',
        }).catch(() => []);
        return { ok: true, matches, tracks, selectedMatch: top };
      })()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_FETCH_TRACKS: {
      fetchWebSubtitles({
        imdbId: message.imdbId,
        type: message.mediaType || 'movie',
        season: message.season || 1,
        episode: message.episode || 1,
        targetLanguage: message.targetLanguage || 'en',
      })
        .then((tracks) => sendResponse({ ok: true, tracks }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_LOAD_URL: {
      (async () => {
        const cues = await downloadAndParseSubtitle(message.url, message.langCode || '');
        return activateWebSubtitleCues({
          tabId: message.tabId,
          cues,
          trackId: message.trackId,
          trackLabel: message.trackLabel,
        });
      })()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_LOAD_RAW: {
      (async () => {
        const cues = parseSubtitles(message.rawText || '');
        if (cues.length === 0) {
          return { ok: false, error: 'Could not find valid SRT/VTT subtitle timestamps in this file.' };
        }
        return activateWebSubtitleCues({
          tabId: message.tabId,
          cues,
          trackId: 'local-file',
          trackLabel: message.trackLabel || 'Local File',
        });
      })()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_SET_OFFSET: {
      (async () => {
        await ensureHydrated();
        let nextOffset = state.webSub.offset || 0;
        if (typeof message.delta === 'number' && Number.isFinite(message.delta)) {
          nextOffset = nextOffset + message.delta;
        } else if (typeof message.offset === 'number' && Number.isFinite(message.offset)) {
          nextOffset = message.offset;
        }
        nextOffset = Math.round(nextOffset * 10) / 10;

        let nextSpeed = state.webSub.speed || 1;
        if (typeof message.speed === 'number' && Number.isFinite(message.speed) && message.speed > 0.5) {
          nextSpeed = message.speed;
        }

        const targetTabId = state.webSub.tabId || message.tabId || sender?.tab?.id || null;
        state.webSub.offset = nextOffset;
        state.webSub.speed = nextSpeed;
        if (targetTabId && !state.webSub.tabId) {
          state.webSub.tabId = targetTabId;
        }
        await persistSession();

        if (targetTabId) {
          await sendToTab(targetTabId, {
            type: MSG.WEB_SUBS_SYNC_OFFSET,
            offset: nextOffset,
            speed: nextSpeed,
          });
        }
        broadcastStatus();
        return { ok: true, offset: nextOffset, speed: nextSpeed };
      })()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_STOP: {
      stopWebSubtitles()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    case MSG.WEB_SUBS_IFRAME_CUE: {
      // Relay synced cue from a cross-origin iframe's <video> to the top frame overlay in windowed mode
      (async () => {
        await ensureHydrated();
        const tabId = sender?.tab?.id || state.webSub.tabId;
        if (tabId) {
          await sendToTab(
            tabId,
            {
              type: MSG.SUBTITLE_UPDATE,
              original: '',
              translated: message.text || '',
              persist: true,
            },
            { frameId: 0 }
          );
        }
      })();
      return false;
    }

    case MSG.WEB_SUBS_VIDEO_STATE: {
      ensureHydrated().then(() => {
        if (!state.webSub.active) return;
        if (message.videoFound) {
          state.webSub.videoFound = true;
          state.webSub.videoTime = Number(message.videoTime) || 0;
          broadcastStatus();
        }
      });
      return false;
    }

    case MSG.WEB_SUBS_RESCAN: {
      (async () => {
        await ensureHydrated();
        const tabId = message.tabId || state.webSub.tabId;
        if (!tabId || !activeWebCues) {
          return { ok: false, error: 'Please click Load on a subtitle track first.' };
        }
        await injectContentScript(tabId);
        const settings = await loadSettings();
        await sendToTab(tabId, { type: MSG.SUBTITLE_SETTINGS, settings });
        await sendToTab(tabId, {
          type: MSG.WEB_SUBS_SYNC_LOAD,
          cues: activeWebCues,
          offset: state.webSub.offset || 0,
          speed: state.webSub.speed || 1,
          trackLabel: state.webSub.trackLabel,
        });
        return { ok: true };
      })()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    // --- Local Model Manager ---
    case MSG.GET_SAVED_MODELS: {
      (async () => {
        try {
          const [models, usage] = await Promise.all([listSavedModels(), getStorageUsage()]);
          return { ok: true, models, usage };
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }
      })().then(sendResponse);
      return true;
    }

    case MSG.PRELOAD_MODEL: {
      (async () => {
        try {
          // The model host lives in the offscreen document; create it if needed.
          await ensureOffscreenDocument();
          const res = await chrome.runtime.sendMessage({
            type: MSG.OFFSCREEN_PRELOAD,
            modelId: message.modelId,
          });
          // Free the model from RAM; the files stay saved on disk.
          if (!state.active) await closeOffscreenDocument();
          return res || { ok: false, error: 'Model host did not respond.' };
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }
      })().then(sendResponse);
      return true;
    }

    case MSG.DELETE_MODEL: {
      (async () => {
        try {
          const ok = await deleteSavedModel({
            repoId: message.repoId,
            revision: message.revision || 'main',
          });
          return { ok: true, deleted: ok };
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }
      })().then(sendResponse);
      return true;
    }

    default:
      return false;
  }
});

// Auto-stop if captured or web-subbed tab closes
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await ensureHydrated();
  if (state.active && state.tabId === tabId) {
    stopCapture();
  }
  if (state.webSub.active && state.webSub.tabId === tabId) {
    stopWebSubtitles();
  }
});

// Re-inject overlay if AI-captured tab navigates; clear stale movie web-subs on navigation
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'complete') return;
  await ensureHydrated();

  if (state.active && state.tabId === tabId) {
    const settings = await loadSettings();
    await injectContentScript(tabId);
    await sendToTab(tabId, { type: MSG.SUBTITLE_SETTINGS, settings });
    await sendToTab(tabId, {
      type: MSG.SUBTITLE_STATUS,
      status: state.status,
      text: state.status === 'listening' ? '' : state.statusText,
    });
    await setBadge(tabId, 'live');
  } else if (state.webSub.active && state.webSub.tabId === tabId) {
    await stopWebSubtitles();
  }
});
