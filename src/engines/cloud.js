import {
  getSourceLanguageLabel,
  getTargetLanguageLabel,
} from '../shared/constants.js';
import {
  encodeWav,
  isHallucination,
  parseSubtitleJson,
  uint8ToBase64,
} from './wav.js';

function normalizeLangCode(lang) {
  if (!lang) return '';
  return lang.toLowerCase().split(/[-_]/)[0];
}

function buildContextSnippet(recentContext) {
  if (!recentContext || recentContext.length === 0) return '';
  const lines = recentContext
    .slice(-2)
    .map((c) => c.translated || c.original)
    .filter(Boolean);
  if (lines.length === 0) return '';
  return `\nPrevious subtitle context (for continuity only, do NOT repeat):\n${lines.join('\n')}`;
}

let cachedGeminiModelsKey = '';
let cachedGeminiModels = [];
let temporaryGeminiOverride = { model: '', until: 0 };

export function pickGeminiFallbackModels(primaryModel, discoveredModels = []) {
  const cleanPrimary = (primaryModel || '').replace(/^models\//i, '').toLowerCase();
  const staticFallbacks = [
    'gemini-3.8-flash-lite',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
  ];

  const usableDiscovered = discoveredModels
    .filter((m) => {
      const name = (m?.name || '').replace(/^models\//i, '').toLowerCase();
      const methods = m?.supportedGenerationMethods || [];
      if (!methods.includes('generateContent')) return false;
      if (!name.includes('gemini') || !name.includes('flash')) return false;
      if (/(tts|image|embedding|aqa|vision-only|robotics|computer-use)/i.test(name)) return false;
      return true;
    })
    .map((m) => m.name.replace(/^models\//i, ''))
    .sort((a, b) => {
      // Prefer flash-lite during high demand, then newer versions
      const aLite = a.includes('lite') ? 0 : 1;
      const bLite = b.includes('lite') ? 0 : 1;
      if (aLite !== bLite) return aLite - bLite;
      return b.localeCompare(a);
    });

  const combined = [...usableDiscovered, ...staticFallbacks];
  const seen = new Set([cleanPrimary]);
  const out = [];
  for (const m of combined) {
    const key = m.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(m);
    }
  }
  return out;
}

async function discoverGeminiModels(apiKey) {
  if (cachedGeminiModelsKey === apiKey && cachedGeminiModels.length > 0) {
    return cachedGeminiModels;
  }
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      headers: { 'x-goog-api-key': apiKey },
    });
    if (!res.ok) return [];
    const data = await res.json();
    cachedGeminiModelsKey = apiKey;
    cachedGeminiModels = Array.isArray(data?.models) ? data.models : [];
    return cachedGeminiModels;
  } catch {
    return [];
  }
}

async function callGeminiOnce(model, apiKey, payload) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (res.ok) {
    return { ok: true, data: await res.json() };
  }

  const errText = await res.text().catch(() => '');
  let msg = `Gemini API error (${res.status})`;
  try {
    const parsed = JSON.parse(errText);
    if (parsed?.error?.message) msg = `Gemini: ${parsed.error.message}`;
  } catch {
    if (errText) msg += `: ${errText.slice(0, 140)}`;
  }
  return { ok: false, status: res.status, message: msg };
}

async function processWithGemini(pcm, settings, recentContext) {
  const apiKey = (settings.geminiApiKey || '').trim();
  if (!apiKey) {
    throw new Error('Missing Google Gemini API key. Open LiveSub settings to enter your key, or switch to Free Local mode.');
  }

  const rawModel = (settings.geminiModel || 'gemini-3.8-flash').trim();
  const primaryModel = rawModel.replace(/^models\//i, '');
  const targetLang = getTargetLanguageLabel(settings);
  const sourceLang = getSourceLanguageLabel(settings);
  const wavBytes = encodeWav(pcm, 16000);
  const base64Audio = uint8ToBase64(wavBytes);

  const sourceHint =
    sourceLang === 'auto'
      ? 'Automatically detect the spoken language.'
      : `The spoken language is likely ${sourceLang}.`;

  const prompt = [
    `You are a real-time movie subtitle engine.`,
    sourceHint,
    `Listen to this short film audio clip and output a natural, concise subtitle translated into ${targetLang}.`,
    `Rules:`,
    `1. If there is only silence, background music, sound effects, or unintelligible noise with no speech, return {"original":"","translated":""}.`,
    `2. Keep subtitles crisp and idiomatic for film dialogue.`,
    `3. Respond ONLY with valid JSON: {"original":"<exact speech transcript>","translated":"<subtitle in ${targetLang}>"}.`,
    buildContextSnippet(recentContext),
  ].join('\n');

  const payload = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          { inline_data: { mime_type: 'audio/wav', data: base64Audio } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 220,
      responseMimeType: 'application/json',
    },
  };

  // If a recent fallback model succeeded during a primary-model traffic spike, reuse it for 60s
  const startModel =
    temporaryGeminiOverride.model && Date.now() < temporaryGeminiOverride.until
      ? temporaryGeminiOverride.model
      : primaryModel;

  let attempt = await callGeminiOnce(startModel, apiKey, payload);

  // On transient high demand (503), rate limit (429), or retired/missing model (404),
  // automatically fail over to another available Flash/Flash-Lite model on this key!
  if (!attempt.ok && (attempt.status === 503 || attempt.status === 429 || attempt.status === 404)) {
    const discovered = await discoverGeminiModels(apiKey);
    const fallbacks = pickGeminiFallbackModels(startModel, discovered).slice(0, 4);

    for (const fallbackModel of fallbacks) {
      const nextAttempt = await callGeminiOnce(fallbackModel, apiKey, payload);
      if (nextAttempt.ok) {
        temporaryGeminiOverride = { model: fallbackModel, until: Date.now() + 60_000 };
        attempt = nextAttempt;
        break;
      }
      // Keep the most informative error if all fail
      if (nextAttempt.status !== 404) {
        attempt = nextAttempt;
      }
    }
  }

  if (!attempt.ok) {
    if (attempt.status === 503 || attempt.status === 429) {
      throw new Error(
        `${attempt.message} (Tip: try switching to Free Local mode or Groq while Gemini traffic spikes.)`
      );
    }
    throw new Error(attempt.message);
  }

  const data = attempt.data;
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const { original, translated } = parseSubtitleJson(text);

  if (isHallucination(translated) && isHallucination(original)) {
    return null;
  }

  return {
    original: isHallucination(original) ? '' : original,
    translated: isHallucination(translated) ? original : translated,
  };
}

async function transcribeOpenAICompat({ pcm, baseUrl, apiKey, sttModel, sourceLanguage }) {
  const wavBytes = encodeWav(pcm, 16000);
  const blob = new Blob([wavBytes], { type: 'audio/wav' });
  const form = new FormData();
  form.append('file', blob, 'chunk.wav');
  form.append('model', sttModel);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (sourceLanguage && sourceLanguage !== 'auto') {
    form.append('language', normalizeLangCode(sourceLanguage));
  }

  const headers = {};
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;
  const res = await fetch(endpoint, { method: 'POST', headers, body: form });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let msg = `Transcription API error (${res.status})`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed?.error?.message) msg = parsed.error.message;
    } catch {
      if (errText) msg += `: ${errText.slice(0, 140)}`;
    }
    throw new Error(msg);
  }

  const data = await res.json();

  // Filter out high no_speech_prob silence segments if returned by Whisper verbose_json
  if (Array.isArray(data.segments) && data.segments.length > 0) {
    const avgNoSpeech =
      data.segments.reduce((acc, s) => acc + (s.no_speech_prob ?? 0), 0) / data.segments.length;
    if (avgNoSpeech > 0.78) {
      return { text: '', detectedLanguage: data.language || '' };
    }
  }

  return {
    text: (data.text || '').trim(),
    detectedLanguage: (data.language || '').toLowerCase(),
  };
}

async function translateOpenAICompat({ text, targetLang, baseUrl, apiKey, chatModel, recentContext }) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: chatModel,
      temperature: 0.1,
      max_tokens: 180,
      messages: [
        {
          role: 'system',
          content: `You are a live movie subtitle translator. Translate the user's film dialogue naturally and concisely into ${targetLang}. Output ONLY the translated subtitle text with no quotes, notes, or explanations.${buildContextSnippet(recentContext)}`,
        },
        { role: 'user', content: text },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Translation API error (${res.status}): ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  return (data?.choices?.[0]?.message?.content || '').trim();
}

function sameLanguage(detected, targetCode, targetLabel) {
  if (!detected) return false;
  const d = detected.toLowerCase();
  const tc = (targetCode || '').toLowerCase();
  const tl = (targetLabel || '').toLowerCase();
  return d === tc || d === tl || d.startsWith(tc + '-') || tl.startsWith(d);
}

async function processWithGroq(pcm, settings, recentContext) {
  const apiKey = (settings.groqApiKey || '').trim();
  if (!apiKey) {
    throw new Error('Missing Groq API key. Open LiveSub settings to enter your key, or switch to Free Local mode.');
  }

  const baseUrl = 'https://api.groq.com/openai/v1';
  const targetLang = getTargetLanguageLabel(settings);

  const { text, detectedLanguage } = await transcribeOpenAICompat({
    pcm,
    baseUrl,
    apiKey,
    sttModel: settings.groqWhisperModel || 'whisper-large-v3-turbo',
    sourceLanguage: settings.sourceLanguage,
  });

  if (isHallucination(text)) return null;

  if (
    settings.targetLanguage !== 'custom' &&
    sameLanguage(detectedLanguage, settings.targetLanguage, targetLang)
  ) {
    return { original: text, translated: text };
  }

  const translated = await translateOpenAICompat({
    text,
    targetLang,
    baseUrl,
    apiKey,
    chatModel: settings.groqLlmModel || 'llama-3.1-8b-instant',
    recentContext,
  });

  return {
    original: text,
    translated: translated || text,
  };
}

async function processWithOpenAI(pcm, settings, recentContext) {
  const apiKey = (settings.openaiApiKey || '').trim();
  const baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').trim();
  const isOfficialOpenAI = baseUrl.includes('api.openai.com');

  if (isOfficialOpenAI && !apiKey) {
    throw new Error('Missing OpenAI API key. Enter your key in settings, or set a local server Base URL.');
  }

  const targetLang = getTargetLanguageLabel(settings);

  const { text, detectedLanguage } = await transcribeOpenAICompat({
    pcm,
    baseUrl,
    apiKey,
    sttModel: settings.openaiSttModel || 'whisper-1',
    sourceLanguage: settings.sourceLanguage,
  });

  if (isHallucination(text)) return null;

  if (
    settings.targetLanguage !== 'custom' &&
    sameLanguage(detectedLanguage, settings.targetLanguage, targetLang)
  ) {
    return { original: text, translated: text };
  }

  const translated = await translateOpenAICompat({
    text,
    targetLang,
    baseUrl,
    apiKey,
    chatModel: settings.openaiChatModel || 'gpt-4o-mini',
    recentContext,
  });

  return {
    original: text,
    translated: translated || text,
  };
}

export async function processCloudAudio(pcm, settings, recentContext) {
  switch (settings.cloudProvider) {
    case 'groq':
      return processWithGroq(pcm, settings, recentContext);
    case 'openai':
      return processWithOpenAI(pcm, settings, recentContext);
    case 'gemini':
    default:
      return processWithGemini(pcm, settings, recentContext);
  }
}
