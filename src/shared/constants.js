export const MSG = {
  START_CAPTURE: 'START_CAPTURE',
  STOP_CAPTURE: 'STOP_CAPTURE',
  GET_STATUS: 'GET_STATUS',
  UPDATE_SETTINGS: 'UPDATE_SETTINGS',
  STATUS_CHANGED: 'STATUS_CHANGED',

  OFFSCREEN_START: 'OFFSCREEN_START',
  OFFSCREEN_STOP: 'OFFSCREEN_STOP',
  OFFSCREEN_UPDATE_SETTINGS: 'OFFSCREEN_UPDATE_SETTINGS',
  OFFSCREEN_STATUS: 'OFFSCREEN_STATUS',

  SUBTITLE_UPDATE: 'SUBTITLE_UPDATE',
  SUBTITLE_STATUS: 'SUBTITLE_STATUS',
  SUBTITLE_SETTINGS: 'SUBTITLE_SETTINGS',
  SUBTITLE_CLEAR: 'SUBTITLE_CLEAR',

  // Non-AI Web Subtitles messages
  DETECT_PAGE_MEDIA: 'DETECT_PAGE_MEDIA',
  WEB_SUBS_SEARCH: 'WEB_SUBS_SEARCH',
  WEB_SUBS_FETCH_TRACKS: 'WEB_SUBS_FETCH_TRACKS',
  WEB_SUBS_LOAD_URL: 'WEB_SUBS_LOAD_URL',
  WEB_SUBS_LOAD_RAW: 'WEB_SUBS_LOAD_RAW',
  WEB_SUBS_SET_OFFSET: 'WEB_SUBS_SET_OFFSET',
  WEB_SUBS_STOP: 'WEB_SUBS_STOP',
  WEB_SUBS_SYNC_LOAD: 'WEB_SUBS_SYNC_LOAD',
  WEB_SUBS_SYNC_OFFSET: 'WEB_SUBS_SYNC_OFFSET',
  WEB_SUBS_SYNC_STOP: 'WEB_SUBS_SYNC_STOP',
  WEB_SUBS_IFRAME_CUE: 'WEB_SUBS_IFRAME_CUE',
  WEB_SUBS_VIDEO_STATE: 'WEB_SUBS_VIDEO_STATE',
  WEB_SUBS_RESCAN: 'WEB_SUBS_RESCAN',

  // Local model manager actions
  GET_SAVED_MODELS: 'GET_SAVED_MODELS',
  PRELOAD_MODEL: 'PRELOAD_MODEL',
  OFFSCREEN_PRELOAD: 'OFFSCREEN_PRELOAD',
  DELETE_MODEL: 'DELETE_MODEL',
};

export const LANGUAGES = [
  { code: 'en', name: 'English', native: 'English' },
  { code: 'ar', name: 'Arabic', native: 'العربية' },
  { code: 'fr', name: 'French', native: 'Français' },
  { code: 'es', name: 'Spanish', native: 'Español' },
  { code: 'de', name: 'German', native: 'Deutsch' },
  { code: 'it', name: 'Italian', native: 'Italiano' },
  { code: 'pt', name: 'Portuguese', native: 'Português' },
  { code: 'ru', name: 'Russian', native: 'Русский' },
  { code: 'ja', name: 'Japanese', native: '日本語' },
  { code: 'ko', name: 'Korean', native: '한국어' },
  { code: 'zh', name: 'Chinese (Simplified)', native: '简体中文' },
  { code: 'zh-TW', name: 'Chinese (Traditional)', native: '繁體中文' },
  { code: 'tr', name: 'Turkish', native: 'Türkçe' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी' },
  { code: 'ur', name: 'Urdu', native: 'اردو' },
  { code: 'fa', name: 'Persian', native: 'فارسی' },
  { code: 'nl', name: 'Dutch', native: 'Nederlands' },
  { code: 'pl', name: 'Polish', native: 'Polski' },
  { code: 'uk', name: 'Ukrainian', native: 'Українська' },
  { code: 'vi', name: 'Vietnamese', native: 'Tiếng Việt' },
  { code: 'th', name: 'Thai', native: 'ไทย' },
  { code: 'id', name: 'Indonesian', native: 'Bahasa Indonesia' },
  { code: 'ms', name: 'Malay', native: 'Bahasa Melayu' },
  { code: 'sv', name: 'Swedish', native: 'Svenska' },
  { code: 'no', name: 'Norwegian', native: 'Norsk' },
  { code: 'da', name: 'Danish', native: 'Dansk' },
  { code: 'fi', name: 'Finnish', native: 'Suomi' },
  { code: 'el', name: 'Greek', native: 'Ελληνικά' },
  { code: 'he', name: 'Hebrew', native: 'עברית' },
  { code: 'cs', name: 'Czech', native: 'Čeština' },
  { code: 'ro', name: 'Romanian', native: 'Română' },
  { code: 'hu', name: 'Hungarian', native: 'Magyar' },
  { code: 'bg', name: 'Bulgarian', native: 'Български' },
  { code: 'hr', name: 'Croatian', native: 'Hrvatski' },
  { code: 'sr', name: 'Serbian', native: 'Српски' },
  { code: 'bn', name: 'Bengali', native: 'বাংলা' },
  { code: 'ta', name: 'Tamil', native: 'தமிழ்' },
  { code: 'tl', name: 'Filipino / Tagalog', native: 'Tagalog' },
  { code: 'sw', name: 'Swahili', native: 'Kiswahili' },
  { code: 'custom', name: 'Other (Custom Language...)', native: '' },
];

export const SOURCE_LANGUAGES = [
  { code: 'auto', name: 'Auto-Detect (Any Film Language)', native: '' },
  ...LANGUAGES.filter((l) => l.code !== 'custom'),
];

export const DEFAULT_SETTINGS = {
  mode: 'web', // 'web' | 'local' | 'cloud'
  cloudProvider: 'gemini', // 'gemini' | 'groq' | 'openai'

  // API keys stored locally in chrome.storage.local (never sent anywhere except the chosen API)
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash',

  groqApiKey: '',
  groqWhisperModel: 'whisper-large-v3-turbo',
  groqLlmModel: 'llama-3.1-8b-instant',

  openaiApiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiSttModel: 'whisper-1',
  openaiChatModel: 'gpt-4o-mini',

  // Local free Whisper model
  localModel: 'onnx-community/whisper-tiny', // 'onnx-community/whisper-tiny' | 'onnx-community/whisper-base'

  // Languages
  sourceLanguage: 'auto',
  targetLanguage: 'en',
  customTargetLanguage: '',

  // Subtitle overlay appearance & behavior
  dualSubtitles: false,
  fontSize: 24,
  bgOpacity: 75,
  bottomOffset: 8, // percentage from bottom
  subtitleTimeoutSec: 7,

  // Audio chunking tuning
  maxChunkSec: 3.6,
  vadThreshold: 0.011,
};

export function getTargetLanguageLabel(settings) {
  if (settings.targetLanguage === 'custom') {
    return (settings.customTargetLanguage || 'English').trim() || 'English';
  }
  const found = LANGUAGES.find((l) => l.code === settings.targetLanguage);
  return found ? found.name : settings.targetLanguage || 'English';
}

export function getSourceLanguageLabel(settings) {
  if (!settings.sourceLanguage || settings.sourceLanguage === 'auto') {
    return 'auto';
  }
  const found = LANGUAGES.find((l) => l.code === settings.sourceLanguage);
  return found ? found.name : settings.sourceLanguage;
}
