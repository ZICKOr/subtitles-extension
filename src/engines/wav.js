// Pure audio & text utility helpers (WAV encoding, smart VAD chunker, hallucination filter, JSON parser)

export function encodeWav(samples, sampleRate = 16000) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2; // 16-bit PCM
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    let s = samples[i];
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

export function concatFloat32(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

/**
 * Energy-based VAD & natural-pause chunker for live film dialogue.
 * Expects 100ms Float32Array frames at 16 kHz.
 */
export class SpeechChunker {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate || 16000;
    this.frameMs = options.frameMs || 100;
    this.vadThreshold = options.vadThreshold ?? 0.011;
    this.minSpeechMs = options.minSpeechMs ?? 500;
    this.minFlushMs = options.minFlushMs ?? 1000;
    this.silenceFlushMs = options.silenceFlushMs ?? 450;
    this.maxChunkMs = (options.maxChunkSec ?? 3.6) * 1000;
    this.preRollFrames = options.preRollFrames ?? 2; // 200ms before speech starts
    this.overlapFrames = options.overlapFrames ?? 2; // 200ms overlap on forced max-length flush

    this.preRoll = [];
    this.activeFrames = [];
    this.speechMs = 0;
    this.silenceMs = 0;
    this.inSpeech = false;
  }

  updateConfig(options = {}) {
    if (options.vadThreshold != null) this.vadThreshold = options.vadThreshold;
    if (options.maxChunkSec != null) this.maxChunkMs = options.maxChunkSec * 1000;
  }

  reset() {
    this.preRoll = [];
    this.activeFrames = [];
    this.speechMs = 0;
    this.silenceMs = 0;
    this.inSpeech = false;
  }

  /**
   * Push one frame ({ pcm: Float32Array, rms: number }).
   * Returns a Float32Array chunk ready for transcription, or null.
   */
  push(pcm, rms) {
    const isVoice = rms >= this.vadThreshold;

    if (!this.inSpeech) {
      if (isVoice) {
        this.inSpeech = true;
        this.activeFrames = [...this.preRoll, pcm];
        this.preRoll = [];
        this.speechMs = this.frameMs;
        this.silenceMs = 0;
      } else {
        this.preRoll.push(pcm);
        if (this.preRoll.length > this.preRollFrames) {
          this.preRoll.shift();
        }
      }
      return null;
    }

    // Currently collecting speech
    this.activeFrames.push(pcm);
    if (isVoice) {
      this.speechMs += this.frameMs;
      this.silenceMs = 0;
    } else {
      this.silenceMs += this.frameMs;
    }

    const totalMs = this.activeFrames.length * this.frameMs;

    // 1. Natural pause flush (end of spoken phrase)
    if (this.silenceMs >= this.silenceFlushMs) {
      if (this.speechMs >= this.minSpeechMs && totalMs >= this.minFlushMs) {
        const chunk = concatFloat32(this.activeFrames);
        this.reset();
        return chunk;
      }
      // Too short (e.g. a click/cough) -> discard
      if (this.silenceMs >= this.silenceFlushMs * 1.5) {
        this.reset();
      }
      return null;
    }

    // 2. Max chunk length reached during continuous speech -> flush with slight tail overlap
    if (totalMs >= this.maxChunkMs) {
      const chunk = concatFloat32(this.activeFrames);
      const tail = this.activeFrames.slice(-this.overlapFrames);
      this.activeFrames = tail;
      this.speechMs = tail.length * this.frameMs;
      this.silenceMs = 0;
      return chunk;
    }

    return null;
  }
}

const HALLUCINATION_PATTERNS = [
  /^[\s.,!?;:\-–—…'"()\[\]*♪♫~]+$/,
  /^(thank you|thanks)( for watching| for listening| very much| so much)?[.!]*$/i,
  /^(please )?(subscribe|like and subscribe)[.!]*$/i,
  /^(subtitles? by|transcribed by|captions? by|translated by)\b/i,
  /^amara\.org/i,
  /^mbc\s*뉴스/i,
  /^시청해\s*주셔서\s*감사합니다/i,
  /^ご視聴ありがとうございました/,
  /^字幕(提供|制作)/,
  /^sous-titres?\s+(réalisés?|par)\b/i,
  /^\[?(music|applause|laughter|silence|inaudible|no speech|blank_audio|background noise)\]?$/i,
  /^\((music|applause|laughter|silence|inaudible|no speech)\)$/i,
  /^(you|the|a|um|uh|hmm)[.!]*$/i,
];

export function isHallucination(text) {
  if (!text || typeof text !== 'string') return true;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;
  if (cleaned.length <= 1) return true;
  for (const re of HALLUCINATION_PATTERNS) {
    if (re.test(cleaned)) return true;
  }
  return false;
}

export function parseSubtitleJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { original: '', translated: '' };
  }
  const trimmed = rawText.trim();

  // Strip markdown fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  // Try direct JSON parse or first {...} block
  const jsonStart = candidate.indexOf('{');
  const jsonEnd = candidate.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(candidate.slice(jsonStart, jsonEnd + 1));
      return {
        original: typeof parsed.original === 'string' ? parsed.original.trim() : '',
        translated: typeof parsed.translated === 'string' ? parsed.translated.trim() : '',
      };
    } catch {
      // fall through
    }
  }

  return { original: '', translated: candidate };
}
