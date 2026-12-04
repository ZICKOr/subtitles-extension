import { DEFAULT_SETTINGS } from './constants.js';

const STORAGE_KEY = 'livesub_settings_v1';

export async function loadSettings() {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const merged = { ...DEFAULT_SETTINGS, ...(result[STORAGE_KEY] || {}) };
    // Auto-migrate retired Gemini 2.5 Flash default to Gemini 3.8 Flash
    if (!merged.geminiModel || merged.geminiModel === 'gemini-2.5-flash') {
      merged.geminiModel = DEFAULT_SETTINGS.geminiModel;
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}
