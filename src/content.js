import { DEFAULT_SETTINGS, MSG } from './shared/constants.js';
import { findActiveCue } from './engines/websubs.js';

(() => {
  if (typeof window.__liveSubCleanup === 'function') {
    try {
      window.__liveSubCleanup();
    } catch {}
  }

  const isTopFrame = window === window.top;
  let settings = { ...DEFAULT_SETTINGS };
  let hostEl = null;
  let shadow = null;
  let wrapperEl = null;
  let boxEl = null;
  let statusEl = null;
  let originalEl = null;
  let translatedEl = null;
  let clearTimer = null;
  let statusHideTimer = null;

  let currentSubtitle = { original: '', translated: '' };
  let currentStatusText = '';
  let currentStatusKind = 'idle';
  let isActiveOverlay = false;

  // Non-AI Web Subtitles video-sync state
  let webCues = null;
  let webOffset = 0;
  let webSpeed = 1;
  let webSyncTimer = null;
  let lastSyncedText = null;
  let lastVideoReportAt = 0;
  let syncBarEl = null;
  let syncValBtn = null;

  const nativeTracks = new WeakMap();

  function getFullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function ensureOverlay() {
    if (hostEl) return;

    hostEl = document.createElement('div');
    hostEl.id = 'livesub-ai-overlay-host';
    hostEl.style.cssText =
      'all: initial !important; position: fixed !important; inset: 0 !important; width: 100% !important; height: 100% !important; pointer-events: none !important; z-index: 2147483647 !important; display: none;';

    shadow = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif;
      }
      .ls-wrapper {
        position: fixed;
        left: 50%;
        bottom: var(--ls-bottom, 8%);
        transform: translateX(-50%);
        max-width: min(86vw, 960px);
        width: max-content;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        pointer-events: none;
        user-select: none;
        z-index: 2147483647;
      }
      .ls-status {
        display: none;
        align-items: center;
        gap: 7px;
        padding: 5px 12px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.85);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: #e2e8f0;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0.01em;
        backdrop-filter: blur(8px);
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
      }
      .ls-status.visible {
        display: inline-flex;
      }
      .ls-status.error {
        background: rgba(127, 29, 29, 0.9);
        border-color: rgba(248, 113, 113, 0.45);
        color: #fecaca;
      }
      .ls-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #38bdf8;
        animation: ls-pulse 1.4s ease-in-out infinite;
      }
      .ls-status.error .ls-dot {
        background: #f87171;
        animation: none;
      }
      @keyframes ls-pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.45; transform: scale(0.8); }
      }
      .ls-box {
        display: none;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 8px 18px;
        border-radius: 10px;
        background: rgba(8, 10, 16, var(--ls-bg-alpha, 0.75));
        backdrop-filter: blur(4px);
        text-align: center;
        pointer-events: auto;
        cursor: grab;
        transition: opacity 0.16s ease, background 0.16s ease;
        box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
        max-width: min(86vw, 960px);
      }
      .ls-box.visible {
        display: flex;
      }
      .ls-box:active {
        cursor: grabbing;
      }
      .ls-box:hover {
        outline: 1px solid rgba(255, 255, 255, 0.25);
      }
      .ls-original {
        display: none;
        color: rgba(226, 232, 240, 0.88);
        font-size: calc(var(--ls-font-size, 24px) * 0.72);
        line-height: 1.3;
        font-weight: 500;
        text-shadow: 0 1px 4px rgba(0, 0, 0, 0.95), 0 0 2px rgba(0, 0, 0, 0.95);
        white-space: pre-line;
        word-break: break-word;
      }
      .ls-original.visible {
        display: block;
      }
      .ls-translated {
        color: #ffffff;
        font-size: var(--ls-font-size, 24px);
        line-height: 1.35;
        font-weight: 600;
        text-shadow: 0 2px 6px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.95);
        white-space: pre-line;
        word-break: break-word;
      }
      .ls-sync-bar {
        display: none;
        align-items: center;
        gap: 4px;
        padding: 4px 6px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.16);
        backdrop-filter: blur(8px);
        pointer-events: auto;
        opacity: 0;
        transition: opacity 0.18s ease;
      }
      .ls-sync-bar.enabled {
        display: inline-flex;
      }
      .ls-wrapper:hover .ls-sync-bar.enabled,
      .ls-sync-bar.enabled:hover {
        opacity: 1;
      }
      .ls-sync-btn {
        border: none;
        background: rgba(255, 255, 255, 0.1);
        color: #e2e8f0;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 7px;
        border-radius: 999px;
        cursor: pointer;
      }
      .ls-sync-btn:hover {
        background: rgba(99, 102, 241, 0.85);
        color: #fff;
      }
      .ls-sync-val {
        color: #93c5fd;
        min-width: 42px;
        text-align: center;
      }
    `;

    wrapperEl = document.createElement('div');
    wrapperEl.className = 'ls-wrapper';

    statusEl = document.createElement('div');
    statusEl.className = 'ls-status';
    statusEl.innerHTML = '<span class="ls-dot"></span><span class="ls-status-text"></span>';

    boxEl = document.createElement('div');
    boxEl.className = 'ls-box';
    boxEl.title = 'Drag up or down to reposition subtitles';

    originalEl = document.createElement('div');
    originalEl.className = 'ls-original';
    originalEl.setAttribute('dir', 'auto');

    translatedEl = document.createElement('div');
    translatedEl.className = 'ls-translated';
    translatedEl.setAttribute('dir', 'auto');

    syncBarEl = document.createElement('div');
    syncBarEl.className = 'ls-sync-bar';
    const syncSpecs = [
      { label: '−2s', delta: -2, title: 'Later (delay subtitles 2s)' },
      { label: '−0.5s', delta: -0.5, title: 'Later (delay subtitles 0.5s) [G]' },
      { label: '0.0s', reset: true, title: 'Reset sync offset to 0.0s' },
      { label: '+0.5s', delta: 0.5, title: 'Earlier (advance subtitles 0.5s) [H]' },
      { label: '+2s', delta: 2, title: 'Earlier (advance subtitles 2s)' },
    ];
    for (const spec of syncSpecs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = spec.reset ? 'ls-sync-btn ls-sync-val' : 'ls-sync-btn';
      b.textContent = spec.label;
      b.title = spec.title;
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const msg = spec.reset
          ? { type: MSG.WEB_SUBS_SET_OFFSET, offset: 0 }
          : { type: MSG.WEB_SUBS_SET_OFFSET, delta: spec.delta };
        chrome.runtime.sendMessage(msg).catch(() => {});
      });
      if (spec.reset) syncValBtn = b;
      syncBarEl.appendChild(b);
    }

    boxEl.appendChild(originalEl);
    boxEl.appendChild(translatedEl);
    wrapperEl.appendChild(statusEl);
    wrapperEl.appendChild(boxEl);
    wrapperEl.appendChild(syncBarEl);
    shadow.appendChild(style);
    shadow.appendChild(wrapperEl);

    enableVerticalDrag(boxEl);
    applyStyles();
  }

  function enableVerticalDrag(el) {
    let dragging = false;
    let startY = 0;
    let startBottomPct = 8;

    el.addEventListener('pointerdown', (e) => {
      dragging = true;
      startY = e.clientY;
      startBottomPct = settings.bottomOffset ?? 8;
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dy = startY - e.clientY;
      const vh = Math.max(window.innerHeight, 200);
      const nextPct = Math.max(2, Math.min(85, startBottomPct + (dy / vh) * 100));
      settings.bottomOffset = Math.round(nextPct * 10) / 10;
      wrapperEl.style.setProperty('--ls-bottom', `${settings.bottomOffset}%`);
      e.preventDefault();
      e.stopPropagation();
    });

    const finishDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {}
      chrome.runtime
        .sendMessage({
          type: MSG.UPDATE_SETTINGS,
          settings: { bottomOffset: settings.bottomOffset },
        })
        .catch(() => {});
    };

    el.addEventListener('pointerup', finishDrag);
    el.addEventListener('pointercancel', finishDrag);
  }

  function applyStyles() {
    if (!wrapperEl) return;
    const fontSize = Math.max(14, Math.min(48, Number(settings.fontSize) || 24));
    const opacity = Math.max(0, Math.min(100, Number(settings.bgOpacity ?? 75))) / 100;
    const bottom = Math.max(2, Math.min(85, Number(settings.bottomOffset ?? 8)));

    wrapperEl.style.setProperty('--ls-font-size', `${fontSize}px`);
    wrapperEl.style.setProperty('--ls-bg-alpha', String(opacity));
    wrapperEl.style.setProperty('--ls-bottom', `${bottom}%`);

    renderSubtitle();
  }

  function updateNativeVideoTrack(videoEl, text) {
    if (!videoEl || typeof videoEl.addTextTrack !== 'function') return;
    try {
      let track = nativeTracks.get(videoEl);
      if (!track) {
        track = videoEl.addTextTrack('subtitles', 'LiveSub AI', settings.targetLanguage || 'en');
        track.mode = 'showing';
        nativeTracks.set(videoEl, track);
      }
      track.mode = 'showing';
      if (track.cues) {
        while (track.cues.length > 0) {
          track.removeCue(track.cues[0]);
        }
      }
      if (text && typeof VTTCue !== 'undefined') {
        const now = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
        const duration = Math.max(3, Number(settings.subtitleTimeoutSec) || 7);
        track.addCue(new VTTCue(Math.max(0, now - 0.1), now + duration, text));
      }
    } catch {
      // Ignore native track errors on restricted elements
    }
  }

  function mountToBestHost() {
    ensureOverlay();
    if (!isActiveOverlay) {
      hostEl.style.display = 'none';
      return;
    }

    const fsEl = getFullscreenElement();

    if (fsEl) {
      // If fullscreen element is an IFRAME, let the iframe's own content script render inside it!
      if (fsEl.tagName === 'IFRAME') {
        hostEl.style.display = 'none';
        return;
      }

      // If fullscreen element is a raw <video> element (replaced element can't paint child DOM nodes),
      // pipe subtitles into its native TextTrack API so fullscreen still displays live captions!
      if (fsEl.tagName === 'VIDEO') {
        hostEl.style.display = 'none';
        const line = buildCombinedSubtitleText();
        if (line) updateNativeVideoTrack(fsEl, line);
        return;
      }

      // Standard fullscreen container (YouTube, Netflix, streaming players, etc.)
      if (hostEl.parentNode !== fsEl) {
        fsEl.appendChild(hostEl);
      }
      hostEl.style.display = 'block';
      return;
    }

    // Not in fullscreen: only the top frame renders the overlay (avoids duplicate overlays from iframes)
    if (isTopFrame) {
      const targetParent = document.body || document.documentElement;
      if (targetParent && hostEl.parentNode !== targetParent) {
        targetParent.appendChild(hostEl);
      }
      hostEl.style.display = 'block';
    } else {
      hostEl.style.display = 'none';
    }
  }

  function buildCombinedSubtitleText() {
    const { original, translated } = currentSubtitle;
    if (!translated && !original) return '';
    if (settings.dualSubtitles && original && translated && original !== translated) {
      return `${original}\n${translated}`;
    }
    return translated || original;
  }

  function renderSubtitle() {
    if (!boxEl) return;
    const { original, translated } = currentSubtitle;
    const hasText = Boolean(translated || original);

    if (!hasText) {
      boxEl.classList.remove('visible');
      const fsEl = getFullscreenElement();
      if (fsEl && fsEl.tagName === 'VIDEO') {
        updateNativeVideoTrack(fsEl, '');
      }
      return;
    }

    const showOriginal =
      Boolean(settings.dualSubtitles) &&
      Boolean(original) &&
      original.toLowerCase() !== translated.toLowerCase();

    if (showOriginal) {
      originalEl.textContent = original;
      originalEl.classList.add('visible');
    } else {
      originalEl.textContent = '';
      originalEl.classList.remove('visible');
    }

    translatedEl.textContent = translated || original;
    boxEl.classList.add('visible');

    // Also update native <video> text track if a raw <video> is currently fullscreen
    const fsEl = getFullscreenElement();
    if (fsEl && fsEl.tagName === 'VIDEO') {
      updateNativeVideoTrack(fsEl, buildCombinedSubtitleText());
    }
  }

  function renderStatus(status, text) {
    ensureOverlay();
    currentStatusKind = status || 'idle';
    currentStatusText = text || '';

    clearTimeout(statusHideTimer);

    if (!currentStatusText) {
      statusEl.classList.remove('visible', 'error');
      return;
    }

    const label = statusEl.querySelector('.ls-status-text');
    if (label) label.textContent = currentStatusText;

    statusEl.classList.toggle('error', currentStatusKind === 'error');
    statusEl.classList.add('visible');

    if (currentStatusKind !== 'loading-model' && currentStatusKind !== 'error') {
      statusHideTimer = setTimeout(() => {
        statusEl.classList.remove('visible');
      }, 3500);
    }
  }

  // --- Non-AI Web Subtitles Video Sync Engine ---
  function collectVideos(root, out = []) {
    if (!root) return out;
    const found = root.querySelectorAll ? root.querySelectorAll('video') : [];
    for (const v of found) out.push(v);

    // Also inspect open Shadow DOM roots (used by modern custom players)
    const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const el of all) {
      if (el.shadowRoot && el.id !== 'livesub-ai-overlay-host') {
        collectVideos(el.shadowRoot, out);
      }
    }
    return out;
  }

  function findBestVideo() {
    const videos = collectVideos(document);
    if (videos.length === 0) return null;
    if (videos.length === 1) return videos[0];

    let best = null;
    let bestScore = -1;
    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      const area = rect.width * rect.height;
      let score = 0;
      if (!v.paused && !v.ended && v.readyState >= 2) score += 10000;
      if (Number.isFinite(v.duration) && v.duration > 60) score += 1000;
      if (area > 40000) score += 500;
      score += Math.min(400, Math.round(area / 2000));
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function updateSyncBarDisplay() {
    if (!syncBarEl) return;
    const enabled = Boolean(webCues && webCues.length > 0);
    syncBarEl.classList.toggle('enabled', enabled);
    if (syncValBtn) {
      const sign = webOffset > 0 ? '+' : '';
      syncValBtn.textContent = `${sign}${webOffset.toFixed(1)}s`;
    }
  }

  function tickWebSubSync() {
    if (!webCues || webCues.length === 0) return;
    const video = findBestVideo();
    if (!video) return;

    const nowMs = performance.now();
    if (nowMs - lastVideoReportAt > 1500) {
      lastVideoReportAt = nowMs;
      chrome.runtime
        .sendMessage({
          type: MSG.WEB_SUBS_VIDEO_STATE,
          videoFound: true,
          videoTime: video.currentTime || 0,
        })
        .catch(() => {});
    }

    const currentTime = (video.currentTime || 0) * webSpeed + webOffset;
    const cue = findActiveCue(webCues, currentTime);
    const nextText = cue ? cue.text : '';

    if (nextText === lastSyncedText) return;
    lastSyncedText = nextText;

    const fsEl = getFullscreenElement();
    const thisFrameOwnsFullscreen = Boolean(fsEl && fsEl.tagName !== 'IFRAME');

    if (isTopFrame || thisFrameOwnsFullscreen) {
      isActiveOverlay = true;
      mountToBestHost();
      currentSubtitle = { original: '', translated: nextText };
      renderSubtitle();
    } else {
      // Child iframe playing a movie in windowed mode: relay synced cue to top frame overlay!
      chrome.runtime
        .sendMessage({
          type: MSG.WEB_SUBS_IFRAME_CUE,
          text: nextText,
        })
        .catch(() => {});
    }
  }

  function startWebSubSync(cues, offset, speed) {
    stopWebSubSync();
    webCues = cues;
    webOffset = Number(offset) || 0;
    webSpeed = Number(speed) || 1;
    lastSyncedText = null;
    isActiveOverlay = true;
    mountToBestHost();
    updateSyncBarDisplay();
    tickWebSubSync();
    webSyncTimer = setInterval(tickWebSubSync, 100);
  }

  function stopWebSubSync() {
    if (webSyncTimer) {
      clearInterval(webSyncTimer);
      webSyncTimer = null;
    }
    webCues = null;
    webOffset = 0;
    webSpeed = 1;
    lastSyncedText = null;
    updateSyncBarDisplay();
  }

  function clearOverlay() {
    stopWebSubSync();
    clearTimeout(clearTimer);
    clearTimeout(statusHideTimer);
    currentSubtitle = { original: '', translated: '' };
    currentStatusText = '';
    isActiveOverlay = false;
    if (boxEl) boxEl.classList.remove('visible');
    if (statusEl) statusEl.classList.remove('visible', 'error');
    if (hostEl) hostEl.style.display = 'none';

    const fsEl = getFullscreenElement();
    if (fsEl && fsEl.tagName === 'VIDEO') {
      updateNativeVideoTrack(fsEl, '');
    }
  }

  // Quick sync hotkeys when Web Subtitles are active (works on AZERTY, QWERTY, QWERTZ):
  // G or '[' => Later (-0.5s), H or ']' => Earlier (+0.5s)
  const onKeyDown = (e) => {
    if (!webCues || webCues.length === 0) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
    if (e.metaKey) return;

    const k = (e.key || '').toLowerCase();
    const isBracket = e.key === '[' || e.key === ']';
    const isGH = !e.ctrlKey && !e.altKey && (k === 'g' || k === 'h');

    if (isBracket || isGH) {
      const delta = k === 'h' || e.key === ']' ? 0.5 : -0.5;
      chrome.runtime
        .sendMessage({ type: MSG.WEB_SUBS_SET_OFFSET, delta })
        .catch(() => {});
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const onFullscreenChange = () => {
    mountToBestHost();
    if (webCues) {
      lastSyncedText = null;
      tickWebSubSync();
    }
  };
  document.addEventListener('fullscreenchange', onFullscreenChange, true);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange, true);

  // Re-attach if a SPA video player re-renders its fullscreen container and strips our host node
  const observer = new MutationObserver(() => {
    if (isActiveOverlay && hostEl && !hostEl.isConnected) {
      mountToBestHost();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const onRuntimeMessage = (message) => {
    if (!message || !message.type) return;

    switch (message.type) {
      case MSG.SUBTITLE_SETTINGS: {
        settings = { ...settings, ...(message.settings || {}) };
        isActiveOverlay = true;
        mountToBestHost();
        applyStyles();
        break;
      }

      case MSG.SUBTITLE_STATUS: {
        isActiveOverlay = true;
        mountToBestHost();
        renderStatus(message.status, message.text);
        break;
      }

      case MSG.SUBTITLE_UPDATE: {
        isActiveOverlay = true;
        mountToBestHost();
        if (currentStatusKind !== 'error') {
          renderStatus('listening', '');
        }
        currentSubtitle = {
          original: message.original || '',
          translated: message.translated || '',
        };
        renderSubtitle();

        clearTimeout(clearTimer);
        if (!message.persist) {
          const timeoutMs = Math.max(3, Number(settings.subtitleTimeoutSec) || 7) * 1000;
          clearTimer = setTimeout(() => {
            currentSubtitle = { original: '', translated: '' };
            renderSubtitle();
          }, timeoutMs);
        }
        break;
      }

      case MSG.WEB_SUBS_SYNC_LOAD: {
        startWebSubSync(message.cues || [], message.offset || 0, message.speed || 1);
        break;
      }

      case MSG.WEB_SUBS_SYNC_OFFSET: {
        webOffset = Number(message.offset) || 0;
        if (typeof message.speed === 'number' && message.speed > 0.5) {
          webSpeed = message.speed;
        }
        lastSyncedText = null;
        updateSyncBarDisplay();
        tickWebSubSync();
        const dir =
          webOffset > 0
            ? `${webOffset.toFixed(1)}s earlier (+${webOffset.toFixed(1)}s)`
            : webOffset < 0
              ? `${Math.abs(webOffset).toFixed(1)}s later (${webOffset.toFixed(1)}s)`
              : '0.0s (default)';
        renderStatus('listening', `Sync: ${dir}`);
        break;
      }

      case MSG.WEB_SUBS_SYNC_STOP: {
        stopWebSubSync();
        break;
      }

      case MSG.SUBTITLE_CLEAR: {
        clearOverlay();
        break;
      }

      default:
        break;
    }
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // Clean teardown if extension is reloaded and re-injected on an already-open tab
  window.__liveSubCleanup = () => {
    clearOverlay();
    observer.disconnect();
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange, true);
    document.removeEventListener('webkitfullscreenchange', onFullscreenChange, true);
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {}
    if (hostEl && hostEl.parentNode) {
      hostEl.parentNode.removeChild(hostEl);
    }
  };
})();
