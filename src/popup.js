import { LANGUAGES, MSG, SOURCE_LANGUAGES } from './shared/constants.js';
import { loadSettings, saveSettings } from './shared/storage.js';

const $ = (id) => document.getElementById(id);

let currentSettings = null;
let currentState = {
  active: false,
  status: 'idle',
  statusText: 'Ready',
  webSub: { active: false, tabId: null, trackId: null, trackLabel: '', cueCount: 0, offset: 0 },
};

let webMatches = [];
let webTracks = [];
let hasAutoSearched = false;

function populateLanguageSelects() {
  const targetSel = $('targetLanguage');
  const sourceSel = $('sourceLanguage');

  targetSel.innerHTML = '';
  for (const lang of LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent =
      lang.native && lang.native !== lang.name ? `${lang.name} (${lang.native})` : lang.name;
    targetSel.appendChild(opt);
  }

  sourceSel.innerHTML = '';
  for (const lang of SOURCE_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent =
      lang.native && lang.native !== lang.name ? `${lang.name} (${lang.native})` : lang.name;
    sourceSel.appendChild(opt);
  }
}

function renderSettings(s) {
  $('targetLanguage').value = s.targetLanguage || 'en';
  $('sourceLanguage').value = s.sourceLanguage || 'auto';
  $('customTargetLanguage').value = s.customTargetLanguage || '';
  $('customLangWrap').classList.toggle('hidden', s.targetLanguage !== 'custom');

  const mode = s.mode || 'web';
  const isWeb = mode === 'web';
  const isLocal = mode === 'local';
  const isCloud = mode === 'cloud';

  $('tabWeb').classList.toggle('active', isWeb);
  $('tabLocal').classList.toggle('active', isLocal);
  $('tabCloud').classList.toggle('active', isCloud);

  $('panelWeb').classList.toggle('hidden', !isWeb);
  $('panelAiHero').classList.toggle('hidden', isWeb && !currentState.active);
  $('panelLocal').classList.toggle('hidden', !isLocal);
  $('panelCloud').classList.toggle('hidden', !isCloud);
  $('sourceLangField').classList.toggle('hidden', isWeb);
  $('dualRow').classList.toggle('hidden', isWeb);

  $('localModel').value = s.localModel || 'onnx-community/whisper-tiny';
  $('cloudProvider').value = s.cloudProvider || 'gemini';

  $('cfgGemini').classList.toggle('hidden', s.cloudProvider !== 'gemini');
  $('cfgGroq').classList.toggle('hidden', s.cloudProvider !== 'groq');
  $('cfgOpenAI').classList.toggle('hidden', s.cloudProvider !== 'openai');

  $('geminiApiKey').value = s.geminiApiKey || '';
  $('geminiModel').value = s.geminiModel || 'gemini-3.8-flash';

  $('groqApiKey').value = s.groqApiKey || '';
  $('groqWhisperModel').value = s.groqWhisperModel || 'whisper-large-v3-turbo';
  $('groqLlmModel').value = s.groqLlmModel || 'llama-3.1-8b-instant';

  $('openaiApiKey').value = s.openaiApiKey || '';
  $('openaiBaseUrl').value = s.openaiBaseUrl || 'https://api.openai.com/v1';
  $('openaiSttModel').value = s.openaiSttModel || 'whisper-1';
  $('openaiChatModel').value = s.openaiChatModel || 'gpt-4o-mini';

  $('dualSubtitles').checked = Boolean(s.dualSubtitles);
  $('fontSize').value = String(s.fontSize ?? 24);
  $('fontSizeVal').textContent = `${s.fontSize ?? 24}px`;
  $('bgOpacity').value = String(s.bgOpacity ?? 75);
  $('bgOpacityVal').textContent = `${s.bgOpacity ?? 75}%`;

  if (isLocal) {
    refreshSavedModels();
  }
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let unit = 0;
  let size = value;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const digits = size >= 100 || unit === 0 ? 0 : 1;
  return `${size.toFixed(digits)} ${units[unit]}`;
}

function sourceBadgeLabel(source) {
  switch (source) {
    case 'saved':
      return { text: 'Saved on this device', cls: 'saved' };
    case 'bundled':
      return { text: 'Bundled with extension', cls: 'bundled' };
    case 'download':
      return { text: 'Downloaded (not saved yet)', cls: 'downloading' };
    default:
      return { text: '—', cls: '' };
  }
}

async function refreshSavedModels() {
  const listEl = $('savedModelsList');
  const emptyEl = $('savedModelsEmpty');
  const storageEl = $('storageUsage');
  const cardEl = $('savedModelsCard');

  cardEl.classList.remove('hidden');
  listEl.innerHTML = '';
  listEl.classList.add('hidden');
  emptyEl.classList.add('hidden');
  storageEl.classList.add('hidden');
  storageEl.textContent = '';

  try {
    const resp = await chrome.runtime.sendMessage({ type: MSG.GET_SAVED_MODELS });
    if (!resp?.ok || !resp.models) {
      emptyEl.classList.remove('hidden');
      return;
    }

    if (resp.models.length === 0) {
      emptyEl.classList.remove('hidden');
      return;
    }

    listEl.classList.remove('hidden');

    for (const model of resp.models) {
      const row = document.createElement('div');
      row.className = 'model-item';
      row.dataset.repoId = model.repoId;
      row.dataset.revision = model.revision || 'main';

      const isCurrent = currentSettings?.localModel === model.repoId;

      const src = sourceBadgeLabel(model.source);

      const info = document.createElement('div');
      info.className = 'model-info';

      const badge = document.createElement('span');
      badge.className = `model-source ${src.cls}`;
      badge.textContent = src.text;

      const name = document.createElement('div');
      name.className = 'model-name';
      name.textContent = model.label || model.repoId;

      const meta = document.createElement('div');
      meta.className = 'model-meta';
      meta.textContent = `${model.sizeLabel} (${model.files.length} files)`;

      info.appendChild(badge);
      info.appendChild(name);
      info.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'model-actions';

      if (!isCurrent) {
        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'load-model-btn mini-btn';
        loadBtn.textContent = 'Use This Model';
        loadBtn.addEventListener('click', () => loadSavedModel(model.repoId, loadBtn));
        actions.appendChild(loadBtn);
      } else {
        const currentBadge = document.createElement('span');
        currentBadge.className = 'current-badge';
        currentBadge.textContent = 'Active ✓';
        actions.appendChild(currentBadge);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'delete-model-btn mini-btn';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => deleteSavedModel(model, delBtn));
      actions.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(actions);
      listEl.appendChild(row);
    }

    if (resp.usage) {
      storageEl.textContent = `Storage used by LiveSub: ${formatBytes(resp.usage.usage)}`;
      storageEl.classList.remove('hidden');
    }
  } catch (err) {
    console.error('Failed to load saved models:', err);
    emptyEl.textContent = 'Could not load saved models.';
    emptyEl.classList.remove('hidden');
  }
}

async function loadSavedModel(repoId, btn) {
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Switching…';

  try {
    await persistChange({ localModel: repoId });
    refreshSavedModels();
  } catch (err) {
    showInlineError(err?.message || String(err));
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

async function deleteSavedModel(model, btn) {
  if (!confirm(`Delete saved copy of ${model.label || model.repoId}? It will be re-downloaded next time you use it.`)) {
    return;
  }
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Deleting…';

  try {
    const resp = await chrome.runtime.sendMessage({
      type: MSG.DELETE_MODEL,
      repoId: model.repoId,
      revision: model.revision || 'main',
    });
    if (resp?.ok) {
      refreshSavedModels();
    } else {
      showInlineError(resp?.error || 'Delete failed');
    }
  } catch (err) {
    showInlineError(err?.message || String(err));
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

async function preloadCurrentModel() {
  const btn = $('modelDownloadBtn');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  showInlineError('');

  try {
    const resp = await chrome.runtime.sendMessage({
      type: MSG.PRELOAD_MODEL,
      modelId: currentSettings?.localModel || 'onnx-community/whisper-tiny',
    });
    if (!resp?.ok) {
      showInlineError(resp?.error || 'Could not prepare the model.');
    }
    await refreshSavedModels();
  } catch (err) {
    showInlineError(err?.message || String(err));
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

function renderState(st) {
  currentState = st;
  const pill = $('statusPill');
  const pillText = $('statusPillText');
  const btn = $('toggleBtn');
  const btnIcon = $('toggleBtnIcon');
  const btnLabel = $('toggleBtnLabel');
  const meterWrap = $('audioMeterWrap');
  const meterFill = $('audioMeterFill');
  const progressWrap = $('progressWrap');
  const progressLabel = $('progressLabel');
  const progressPct = $('progressPct');
  const progressFill = $('progressFill');
  const errorBanner = $('errorBanner');

  const webSub = st.webSub || {};

  pill.classList.remove('idle', 'live', 'sub', 'loading', 'error');

  if (st.active) {
    btn.classList.add('stop');
    btnIcon.textContent = '■';
    btnLabel.textContent = 'Stop Live AI Subtitles';
    meterWrap.classList.remove('hidden');
    meterFill.style.width = `${Math.max(2, Math.min(100, st.audioLevel || 0))}%`;
    $('panelAiHero').classList.remove('hidden');
  } else {
    btn.classList.remove('stop');
    btnIcon.textContent = '▶';
    btnLabel.textContent = 'Start Live AI Subtitles';
    meterWrap.classList.add('hidden');
    if (currentSettings?.mode === 'web') {
      $('panelAiHero').classList.add('hidden');
    }
  }

  // Web Subtitles active sync card
  if (webSub.active) {
    $('webActiveBar').classList.remove('hidden');
    $('webActiveLabel').textContent = `${webSub.trackLabel} (${webSub.cueCount} lines)`;
    const off = Number(webSub.offset) || 0;
    $('webOffsetReset').textContent = `${off > 0 ? '+' : ''}${off.toFixed(1)}s`;
    const speedStr = String(webSub.speed || 1);
    const speedSel = $('webSpeedSelect');
    if (speedSel && Array.from(speedSel.options).some((o) => o.value === speedStr)) {
      speedSel.value = speedStr;
    }

    const diagEl = $('webDiagLine');
    if (diagEl) {
      const vidStatus = webSub.videoFound
        ? `Video synced`
        : `Waiting for <video> (press Play or click Re-sync Video)`;
      diagEl.textContent = webSub.firstCuePreview
        ? `${vidStatus} • 1st: ${webSub.firstCuePreview}`
        : vidStatus;
      diagEl.title = diagEl.textContent;
    }
  } else {
    $('webActiveBar').classList.add('hidden');
  }

  if (st.status === 'loading-model') {
    pill.classList.add('loading');
    pillText.textContent = st.progress != null ? `Loading ${st.progress}%` : 'Loading...';
    progressWrap.classList.remove('hidden');
    progressLabel.textContent = st.statusText || 'Downloading local AI model...';
    progressPct.textContent = `${st.progress ?? 0}%`;
    progressFill.style.width = `${st.progress ?? 0}%`;
  } else {
    progressWrap.classList.add('hidden');
    if (st.status === 'error') {
      pill.classList.add('error');
      pillText.textContent = 'Error';
    } else if (st.active && (st.status === 'listening' || st.status === 'starting')) {
      pill.classList.add('live');
      pillText.textContent = st.status === 'starting' ? 'Starting...' : 'Live AI';
    } else if (webSub.active) {
      pill.classList.add('sub');
      pillText.textContent = 'Web Subs';
    } else {
      pill.classList.add('idle');
      pillText.textContent = 'Ready';
    }
  }

  if (st.error) {
    errorBanner.textContent = st.error;
    errorBanner.classList.remove('hidden');
  } else {
    errorBanner.classList.add('hidden');
  }

  renderWebTracks();
}

function showInlineError(msg) {
  const banner = $('errorBanner');
  if (!msg) {
    banner.classList.add('hidden');
    banner.textContent = '';
    return;
  }
  banner.textContent = msg;
  banner.classList.remove('hidden');
}

async function persistChange(patch) {
  currentSettings = await saveSettings(patch);
  renderSettings(currentSettings);
  chrome.runtime.sendMessage({ type: MSG.UPDATE_SETTINGS, settings: patch }).catch(() => {});
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

// ==========================================
// Non-AI Web Subtitles Search & Sync Logic
// ==========================================

function updateEpisodeVisibility() {
  const type = $('webMediaType').value;
  $('webEpisodeInputs').classList.toggle('hidden', type === 'movie');
}

function renderWebMatches(matches, selectedImdbId) {
  webMatches = matches || [];
  const wrap = $('webMatchWrap');
  const sel = $('webMatchSelect');

  if (webMatches.length === 0) {
    wrap.classList.add('hidden');
    sel.innerHTML = '';
    return;
  }

  wrap.classList.remove('hidden');
  sel.innerHTML = '';
  for (const m of webMatches) {
    const opt = document.createElement('option');
    opt.value = m.imdbId;
    const yr = m.year ? ` (${m.year})` : '';
    const kind = m.type === 'series' ? 'Series' : 'Movie';
    opt.textContent = `${m.title}${yr} • ${kind}`;
    sel.appendChild(opt);
  }
  if (selectedImdbId) {
    sel.value = selectedImdbId;
  }
}

function renderWebTracks() {
  const listEl = $('webTracksList');
  if (!webTracks || webTracks.length === 0) {
    listEl.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }

  listEl.classList.remove('hidden');
  listEl.innerHTML = '';

  const activeTrackId = currentState?.webSub?.active ? currentState.webSub.trackId : null;
  const langCounts = new Map();

  for (const track of webTracks.slice(0, 40)) {
    const n = (langCounts.get(track.langLabel) || 0) + 1;
    langCounts.set(track.langLabel, n);

    const row = document.createElement('div');
    row.className = 'track-item';
    if (track.isTarget) row.classList.add('target');
    if (activeTrackId && activeTrackId === track.id) row.classList.add('active');

    const info = document.createElement('div');
    info.className = 'track-info';

    const badge = document.createElement('span');
    badge.className = 'lang-badge';
    badge.textContent = track.langCode;

    const textWrap = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'track-name';
    name.textContent = `${track.langLabel} #${n}`;

    const src = document.createElement('div');
    src.className = 'track-source';
    src.textContent = track.source;

    textWrap.appendChild(name);
    textWrap.appendChild(src);
    info.appendChild(badge);
    info.appendChild(textWrap);

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'load-btn';
    loadBtn.textContent = activeTrackId === track.id ? 'Active ✓' : 'Load';
    loadBtn.addEventListener('click', () => loadWebTrack(track, `${track.langLabel} #${n}`, loadBtn));

    row.appendChild(info);
    row.appendChild(loadBtn);
    listEl.appendChild(row);
  }
}

async function runWebSearch() {
  const query = $('webQuery').value.trim();
  if (!query) {
    $('webStatusMsg').textContent = 'Enter a movie or TV series title to search subtitles.';
    return;
  }

  showInlineError('');
  const btn = $('webSearchBtn');
  btn.disabled = true;
  $('webStatusMsg').textContent = `Searching subtitles for "${query}"...`;

  try {
    const resp = await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_SEARCH,
      query,
      mediaType: $('webMediaType').value,
      season: Number($('webSeason').value) || 1,
      episode: Number($('webEpisode').value) || 1,
      targetLanguage: currentSettings.targetLanguage || 'en',
    });

    if (!resp?.ok) {
      showInlineError(resp?.error || 'Subtitle search failed.');
      $('webStatusMsg').textContent = 'Search failed. Try another title or load a local .srt file.';
      return;
    }

    renderWebMatches(resp.matches, resp.selectedMatch?.imdbId);
    webTracks = resp.tracks || [];
    renderWebTracks();

    if (resp.matches.length === 0) {
      $('webStatusMsg').textContent = `No movie/series matched "${query}". Try a shorter title.`;
    } else if (webTracks.length === 0) {
      $('webStatusMsg').textContent =
        'Title matched, but no subtitles found for this movie/episode. Try checking Season/Episode or switching to AI mode.';
    } else {
      const targetHits = webTracks.filter((t) => t.isTarget).length;
      $('webStatusMsg').textContent =
        targetHits > 0
          ? `Found ${webTracks.length} tracks (${targetHits} in your language). Click Load to sync:`
          : `Found ${webTracks.length} subtitle tracks (click Load to sync with video):`;
    }
  } catch (err) {
    showInlineError(err?.message || String(err));
  } finally {
    btn.disabled = false;
  }
}

async function fetchTracksForSelectedMatch() {
  const imdbId = $('webMatchSelect').value;
  const match = webMatches.find((m) => m.imdbId === imdbId);
  if (!match) return;

  showInlineError('');
  $('webStatusMsg').textContent = `Fetching subtitles for ${match.title}...`;

  try {
    const mediaType = $('webMediaType').value === 'series' ? 'series' : match.type;
    const resp = await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_FETCH_TRACKS,
      imdbId: match.imdbId,
      mediaType,
      season: Number($('webSeason').value) || 1,
      episode: Number($('webEpisode').value) || 1,
      targetLanguage: currentSettings.targetLanguage || 'en',
    });

    if (!resp?.ok) {
      showInlineError(resp?.error || 'Failed to fetch tracks.');
      return;
    }

    webTracks = resp.tracks || [];
    renderWebTracks();
    $('webStatusMsg').textContent =
      webTracks.length > 0
        ? `Found ${webTracks.length} subtitle tracks for ${match.title}:`
        : `No subtitles found for ${match.title}.`;
  } catch (err) {
    showInlineError(err?.message || String(err));
  }
}

async function loadWebTrack(track, label, btnEl) {
  showInlineError('');
  const tab = await getActiveTab();
  if (!tab?.id) {
    showInlineError('No active video tab found.');
    return;
  }

  const prevText = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = '...';

  try {
    const resp = await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_LOAD_URL,
      tabId: tab.id,
      url: track.url,
      langCode: track.langCode,
      trackId: track.id,
      trackLabel: label,
    });

    if (!resp?.ok) {
      showInlineError(resp?.error || 'Failed to load subtitle track.');
      btnEl.textContent = prevText;
    } else {
      const st = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS });
      if (st?.state) renderState(st.state);
    }
  } catch (err) {
    showInlineError(err?.message || String(err));
    btnEl.textContent = prevText;
  } finally {
    btnEl.disabled = false;
  }
}

async function autoDetectAndSearch() {
  const tab = await getActiveTab();
  if (
    !tab?.id ||
    !tab.url ||
    tab.url.startsWith('chrome://') ||
    tab.url.startsWith('edge://') ||
    tab.url.startsWith('chrome-extension://')
  ) {
    $('webStatusMsg').textContent = 'Enter a movie or TV series title above to search subtitles.';
    return;
  }

  $('webStatusMsg').textContent = 'Detecting film title from this tab...';
  try {
    const resp = await chrome.runtime.sendMessage({
      type: MSG.DETECT_PAGE_MEDIA,
      tabId: tab.id,
    });
    if (resp?.ok && resp.detected?.title) {
      $('webQuery').value = resp.detected.title;
      if (resp.detected.type === 'series') {
        $('webMediaType').value = 'series';
        $('webSeason').value = String(resp.detected.season || 1);
        $('webEpisode').value = String(resp.detected.episode || 1);
      } else {
        $('webMediaType').value = 'auto';
      }
      updateEpisodeVisibility();
      await runWebSearch();
    } else {
      $('webStatusMsg').textContent = 'Type a movie or series name above to search subtitles.';
    }
  } catch {
    $('webStatusMsg').textContent = 'Type a movie or series name above to search subtitles.';
  }
}

async function handleLocalSubUpload(file) {
  if (!file) return;
  showInlineError('');
  const tab = await getActiveTab();
  if (!tab?.id) {
    showInlineError('No active video tab found.');
    return;
  }

  try {
    const rawText = await file.text();
    const resp = await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_LOAD_RAW,
      tabId: tab.id,
      rawText,
      trackLabel: file.name,
    });
    if (!resp?.ok) {
      showInlineError(resp?.error || 'Could not parse subtitle file.');
    } else {
      const st = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS });
      if (st?.state) renderState(st.state);
    }
  } catch (err) {
    showInlineError(err?.message || String(err));
  }
}

// ==========================================
// Live AI Audio Capture Logic
// ==========================================

function validateBeforeAiStart(s) {
  if (s.targetLanguage === 'custom' && !(s.customTargetLanguage || '').trim()) {
    return 'Please enter your custom target subtitle language.';
  }
  if (s.mode === 'cloud') {
    if (s.cloudProvider === 'gemini' && !(s.geminiApiKey || '').trim()) {
      return 'Enter your Google Gemini API key (or switch to Web Subs / Free Local mode).';
    }
    if (s.cloudProvider === 'groq' && !(s.groqApiKey || '').trim()) {
      return 'Enter your Groq API key (or switch to Web Subs / Free Local mode).';
    }
    if (
      s.cloudProvider === 'openai' &&
      (s.openaiBaseUrl || 'https://api.openai.com/v1').includes('api.openai.com') &&
      !(s.openaiApiKey || '').trim()
    ) {
      return 'Enter your OpenAI API key, set a local server Base URL, or switch to Web Subs / Free Local mode.';
    }
  }
  return null;
}

async function handleAiToggle() {
  const btn = $('toggleBtn');
  btn.disabled = true;

  try {
    if (currentState.active) {
      await chrome.runtime.sendMessage({ type: MSG.STOP_CAPTURE });
      const res = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS });
      if (res?.state) renderState(res.state);
      return;
    }

    const validationErr = validateBeforeAiStart(currentSettings);
    if (validationErr) {
      showInlineError(validationErr);
      return;
    }

    const tab = await getActiveTab();
    if (!tab?.id) {
      showInlineError('No active browser tab found.');
      return;
    }

    if (
      tab.url &&
      (tab.url.startsWith('chrome://') ||
        tab.url.startsWith('edge://') ||
        tab.url.startsWith('chrome-extension://'))
    ) {
      showInlineError('Open a movie or video website tab first (Chrome internal pages cannot be captured).');
      return;
    }

    const streamId = await new Promise((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message || 'Could not capture audio from this tab.'));
        } else {
          resolve(id);
        }
      });
    });

    const resp = await chrome.runtime.sendMessage({
      type: MSG.START_CAPTURE,
      tabId: tab.id,
      streamId,
      settings: currentSettings,
    });

    if (!resp?.ok) {
      showInlineError(resp?.error || 'Failed to start live subtitles.');
    }

    const statusRes = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS });
    if (statusRes?.state) renderState(statusRes.state);
  } catch (err) {
    showInlineError(err?.message || String(err));
  } finally {
    btn.disabled = false;
  }
}

function bindEvents() {
  $('toggleBtn').addEventListener('click', handleAiToggle);

  $('targetLanguage').addEventListener('change', (e) => {
    persistChange({ targetLanguage: e.target.value }).then(() => {
      if (currentSettings.mode === 'web' && webMatches.length > 0) {
        fetchTracksForSelectedMatch();
      }
    });
  });
  $('sourceLanguage').addEventListener('change', (e) => {
    persistChange({ sourceLanguage: e.target.value });
  });
  $('customTargetLanguage').addEventListener('input', (e) => {
    persistChange({ customTargetLanguage: e.target.value });
  });

  for (const tabBtn of [$('tabWeb'), $('tabLocal'), $('tabCloud')]) {
    tabBtn.addEventListener('click', () => {
      showInlineError('');
      persistChange({ mode: tabBtn.dataset.mode }).then(() => {
        if (tabBtn.dataset.mode === 'web' && !hasAutoSearched) {
          hasAutoSearched = true;
          autoDetectAndSearch();
        }
      });
    });
  }

  // Web Subtitles controls
  $('webSearchBtn').addEventListener('click', runWebSearch);
  $('webQuery').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runWebSearch();
  });
  $('webDetectBtn').addEventListener('click', autoDetectAndSearch);
  $('webMediaType').addEventListener('change', () => {
    updateEpisodeVisibility();
    if (webMatches.length > 0) fetchTracksForSelectedMatch();
  });
  $('webMatchSelect').addEventListener('change', fetchTracksForSelectedMatch);
  $('webSeason').addEventListener('change', () => {
    if (webMatches.length > 0) fetchTracksForSelectedMatch();
  });
  $('webEpisode').addEventListener('change', () => {
    if (webMatches.length > 0) fetchTracksForSelectedMatch();
  });

  $('webStopBtn').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: MSG.WEB_SUBS_STOP });
    const st = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS });
    if (st?.state) renderState(st.state);
  });

  $('webRescanBtn').addEventListener('click', async () => {
    const tab = await getActiveTab();
    const resp = await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_RESCAN,
      tabId: tab?.id,
    });
    if (!resp?.ok && resp?.error) {
      showInlineError(resp.error);
    }
  });

  document.querySelectorAll('.sync-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const delta = Number(btn.dataset.delta) || 0;
      const tab = await getActiveTab();
      await chrome.runtime.sendMessage({
        type: MSG.WEB_SUBS_SET_OFFSET,
        delta,
        tabId: tab?.id,
      });
    });
  });

  $('webOffsetReset').addEventListener('click', async () => {
    const tab = await getActiveTab();
    await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_SET_OFFSET,
      offset: 0,
      speed: 1,
      tabId: tab?.id,
    });
  });

  $('webSpeedSelect').addEventListener('change', async (e) => {
    const speed = Number(e.target.value) || 1;
    const tab = await getActiveTab();
    await chrome.runtime.sendMessage({
      type: MSG.WEB_SUBS_SET_OFFSET,
      speed,
      tabId: tab?.id,
    });
  });

  $('uploadSubBtn').addEventListener('click', () => $('localSubFile').click());
  $('localSubFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleLocalSubUpload(file);
    e.target.value = '';
  });

  // AI settings
  $('localModel').addEventListener('change', (e) => {
    persistChange({ localModel: e.target.value });
  });
  $('modelDownloadBtn').addEventListener('click', preloadCurrentModel);
  $('cloudProvider').addEventListener('change', (e) => {
    persistChange({ cloudProvider: e.target.value });
  });

  const textBindings = [
    'geminiApiKey',
    'geminiModel',
    'groqApiKey',
    'groqWhisperModel',
    'groqLlmModel',
    'openaiApiKey',
    'openaiBaseUrl',
    'openaiSttModel',
    'openaiChatModel',
  ];
  for (const key of textBindings) {
    $(key).addEventListener('change', (e) => {
      persistChange({ [key]: e.target.value.trim() });
    });
  }

  document.querySelectorAll('.eye-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.target);
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  $('dualSubtitles').addEventListener('change', (e) => {
    persistChange({ dualSubtitles: e.target.checked });
  });

  $('fontSize').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    $('fontSizeVal').textContent = `${val}px`;
    persistChange({ fontSize: val });
  });

  $('bgOpacity').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    $('bgOpacityVal').textContent = `${val}%`;
    persistChange({ bgOpacity: val });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === MSG.STATUS_CHANGED && message.state) {
      renderState(message.state);
      if (message.state.status === 'model-ready') refreshSavedModels();
    }
  });
}

async function init() {
  populateLanguageSelects();
  currentSettings = await loadSettings();
  renderSettings(currentSettings);
  updateEpisodeVisibility();
  bindEvents();

  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS });
    if (res?.state) renderState(res.state);
  } catch {
    // Background waking up
  }

  if (currentSettings.mode === 'web') {
    hasAutoSearched = true;
    autoDetectAndSearch();
  }
}

init();
