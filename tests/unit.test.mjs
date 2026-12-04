import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  encodeWav,
  uint8ToBase64,
  SpeechChunker,
  isHallucination,
  parseSubtitleJson,
} from '../src/engines/wav.js';
import {
  LANGUAGES,
  DEFAULT_SETTINGS,
  getTargetLanguageLabel,
} from '../src/shared/constants.js';
import { pickGeminiFallbackModels } from '../src/engines/cloud.js';
import zlib from 'node:zlib';
import {
  parseMediaTitle,
  parseSubtitles,
  findActiveCue,
  matchesTargetLang,
  decodeSubtitleBytes,
  maybeDecompressGzip,
} from '../src/engines/websubs.js';
import {
  parseModelKey,
  modelFolderParts,
  fileSegments,
  formatBytes,
  summarizeSavedFiles,
  beginModelLoad,
  endModelLoad,
  getLoadStats,
  getLoadSource,
} from '../src/shared/model-store.js';

test('encodeWav produces valid 16-bit mono 16kHz RIFF/WAVE header and payload', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
  const wav = encodeWav(samples, 16000);

  assert.equal(wav.length, 44 + samples.length * 2);
  assert.equal(Buffer.from(wav.slice(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wav.slice(8, 12)).toString('ascii'), 'WAVE');
  assert.equal(Buffer.from(wav.slice(12, 16)).toString('ascii'), 'fmt ');
  assert.equal(Buffer.from(wav.slice(36, 40)).toString('ascii'), 'data');

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // Mono
  assert.equal(view.getUint32(24, true), 16000); // Sample rate
  assert.equal(view.getUint32(40, true), samples.length * 2);
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(44 + 6, true), 32767);
  assert.equal(view.getInt16(44 + 8, true), -32768);

  const b64 = uint8ToBase64(wav);
  assert.ok(b64.startsWith('UklGR')); // "RIFF" in base64
});

test('SpeechChunker ignores silence and flushes cleanly on natural speech pause', () => {
  const chunker = new SpeechChunker({
    vadThreshold: 0.02,
    minSpeechMs: 500,
    minFlushMs: 1000,
    silenceFlushMs: 400,
    maxChunkSec: 3.5,
  });

  const frame = (val) => new Float32Array(1600).fill(val);

  // Pure silence should never flush
  for (let i = 0; i < 20; i++) {
    assert.equal(chunker.push(frame(0.001), 0.001), null);
  }

  // 1.2s of speech (12 frames)
  for (let i = 0; i < 12; i++) {
    assert.equal(chunker.push(frame(0.1), 0.1), null);
  }

  // 400ms of silence (4 frames) triggers natural pause flush
  let emitted = null;
  for (let i = 0; i < 4; i++) {
    emitted = chunker.push(frame(0.001), 0.001);
  }

  assert.ok(emitted instanceof Float32Array);
  // 2 pre-roll + 12 speech + 4 silence = 18 frames * 1600 samples
  assert.equal(emitted.length, 18 * 1600);
});

test('SpeechChunker flushes at maxChunkSec during uninterrupted speech with tail overlap', () => {
  const chunker = new SpeechChunker({
    vadThreshold: 0.01,
    maxChunkSec: 2.0, // 20 frames
    preRollFrames: 0,
    overlapFrames: 2,
  });

  const frame = new Float32Array(1600).fill(0.08);
  let flushed = null;
  for (let i = 0; i < 20; i++) {
    flushed = chunker.push(frame, 0.08);
  }
  assert.ok(flushed instanceof Float32Array);
  assert.equal(flushed.length, 20 * 1600);
  // Overlap retains 2 frames in active buffer
  assert.equal(chunker.activeFrames.length, 2);
});

test('isHallucination filters silence artifacts but keeps real film dialogue', () => {
  assert.equal(isHallucination(''), true);
  assert.equal(isHallucination('   ...  '), true);
  assert.equal(isHallucination('Thank you for watching.'), true);
  assert.equal(isHallucination('[Music]'), true);
  assert.equal(isHallucination('Subtitles by Amara.org'), true);
  assert.equal(isHallucination('ご視聴ありがとうございました'), true);

  assert.equal(isHallucination('We need to get out of here now!'), false);
  assert.equal(isHallucination('مرحباً، هل أنت بخير؟'), false);
  assert.equal(isHallucination('Je ne comprends pas.'), false);
});

test('parseSubtitleJson handles raw JSON, fenced JSON, and plain text fallback', () => {
  assert.deepEqual(
    parseSubtitleJson('{"original":"Bonjour","translated":"Hello"}'),
    { original: 'Bonjour', translated: 'Hello' }
  );

  assert.deepEqual(
    parseSubtitleJson('```json\n{"original":"Hola","translated":"Hi there"}\n```'),
    { original: 'Hola', translated: 'Hi there' }
  );

  assert.deepEqual(parseSubtitleJson('Plain subtitle line'), {
    original: '',
    translated: 'Plain subtitle line',
  });
});

test('Language resolution supports preset and custom languages', () => {
  assert.ok(LANGUAGES.length >= 35);
  assert.equal(getTargetLanguageLabel({ ...DEFAULT_SETTINGS, targetLanguage: 'ar' }), 'Arabic');
  assert.equal(
    getTargetLanguageLabel({
      ...DEFAULT_SETTINGS,
      targetLanguage: 'custom',
      customTargetLanguage: 'Moroccan Darija',
    }),
    'Moroccan Darija'
  );
});

test('pickGeminiFallbackModels excludes primary/non-speech models and prioritizes flash-lite', () => {
  const discovered = [
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
  ];
  const fallbacks = pickGeminiFallbackModels('gemini-3.8-flash', discovered);
  assert.ok(!fallbacks.includes('gemini-3.8-flash'));
  assert.ok(!fallbacks.some((m) => m.includes('tts') || m.includes('image') || m.includes('embedding')));
  assert.equal(fallbacks[0], 'gemini-3.8-flash-lite');
  assert.equal(fallbacks[1], 'gemini-2.5-flash-lite');
});

test('parseMediaTitle extracts clean movie and series metadata from noisy streaming titles', () => {
  assert.deepEqual(parseMediaTitle('Watch Inception 2010 Online Free Full HD - Soap2Day'), {
    title: 'Inception',
    year: 2010,
    season: null,
    episode: null,
    type: 'movie',
  });

  assert.deepEqual(parseMediaTitle('Breaking Bad S02E04 Watch Online | FlixHQ'), {
    title: 'Breaking Bad',
    year: null,
    season: 2,
    episode: 4,
    type: 'series',
  });

  assert.deepEqual(parseMediaTitle('Attack on Titan Season 3 Episode 12 (2018) Eng Sub'), {
    title: 'Attack on Titan',
    year: 2018,
    season: 3,
    episode: 12,
    type: 'series',
  });
});

test('parseSubtitles parses SRT and WebVTT formats and findActiveCue locates cues accurately', () => {
  const srt = `\uFEFF1\r\n00:00:01,500 --> 00:00:04,000\r\n<i>Hello world!</i>\r\nSecond line\r\n\r\n2\r\n00:01:05,250 --> 00:01:08,500\r\n{\\an8}Another line\r\n`;
  const srtCues = parseSubtitles(srt);
  assert.equal(srtCues.length, 2);
  assert.equal(srtCues[0].start, 1.5);
  assert.equal(srtCues[0].end, 4.0);
  assert.equal(srtCues[0].text, 'Hello world!\nSecond line');
  assert.equal(srtCues[1].start, 65.25);
  assert.equal(srtCues[1].text, 'Another line');

  assert.equal(findActiveCue(srtCues, 0.5), null);
  assert.equal(findActiveCue(srtCues, 2.2)?.text, 'Hello world!\nSecond line');
  assert.equal(findActiveCue(srtCues, 10.0), null);
  assert.equal(findActiveCue(srtCues, 66.0)?.text, 'Another line');

  const vtt = `WEBVTT\n\n00:02.000 --> 00:05.500\nWebVTT short timestamp\n`;
  const vttCues = parseSubtitles(vtt);
  assert.equal(vttCues.length, 1);
  assert.equal(vttCues[0].start, 2.0);
  assert.equal(vttCues[0].end, 5.5);
  assert.equal(vttCues[0].text, 'WebVTT short timestamp');

  // Whitespace-only blank lines and HTML entities (very common on OpenSubtitles!)
  const messySrt = `1\r\n00:00:01,000 --> 00:00:03,000\r\nDon&#39;t go &amp; stay!\r\n   \r\n2\r\n00:00:04,000 --> 00:00:06,500\r\nSecond cue after spaced blank line\r\n`;
  const messyCues = parseSubtitles(messySrt);
  assert.equal(messyCues.length, 2);
  assert.equal(messyCues[0].text, "Don't go & stay!");
  assert.equal(messyCues[1].text, 'Second cue after spaced blank line');

  // ASS/SSA Dialogue format
  const ass = `[Script Info]\nTitle: Test\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:10.00,0:00:13.50,Default,,0,0,0,,{\\i1}Hello\\NWorld\n`;
  const assCues = parseSubtitles(ass);
  assert.equal(assCues.length, 1);
  assert.equal(assCues[0].start, 10);
  assert.equal(assCues[0].end, 13.5);
  assert.equal(assCues[0].text, 'Hello\nWorld');
});

test('maybeDecompressGzip unpacks raw gzipped subtitle payloads transparently', async () => {
  const sample = '1\n00:00:01,000 --> 00:00:02,000\nGzipped cue\n';
  const gz = zlib.gzipSync(Buffer.from(sample, 'utf8'));
  const ab = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength);
  const unpacked = await maybeDecompressGzip(ab);
  const text = decodeSubtitleBytes(unpacked, 'eng');
  const cues = parseSubtitles(text);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, 'Gzipped cue');
});

test('matchesTargetLang and decodeSubtitleBytes handle ISO-639-2 codes and UTF-8', () => {
  assert.equal(matchesTargetLang('ara', 'ar'), true);
  assert.equal(matchesTargetLang('fre', 'fr'), true);
  assert.equal(matchesTargetLang('fra', 'fr'), true);
  assert.equal(matchesTargetLang('eng', 'en'), true);
  assert.equal(matchesTargetLang('spa', 'ar'), false);

  const utf8Buf = new TextEncoder().encode('مرحباً بالعالم').buffer;
  assert.equal(decodeSubtitleBytes(utf8Buf, 'ara'), 'مرحباً بالعالم');
});

test('Built dist/ extension contains all required Chrome MV3 artifacts', () => {
  const distDir = path.resolve(import.meta.dirname, '..', 'dist');
  const requiredFiles = [
    'manifest.json',
    'background.js',
    'offscreen.html',
    'offscreen.js',
    'audio-processor.js',
    'content.js',
    'popup.html',
    'popup.css',
    'popup.js',
    'icons/icon16.png',
    'icons/icon48.png',
    'icons/icon128.png',
  ];

  for (const file of requiredFiles) {
    const full = path.join(distDir, file);
    assert.ok(fs.existsSync(full), `Missing built file: ${file}`);
    assert.ok(fs.statSync(full).size > 0, `Empty built file: ${file}`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('tabCapture'));
  assert.ok(manifest.permissions.includes('offscreen'));

  const wasmFiles = fs.readdirSync(path.join(distDir, 'ort-wasm'));
  assert.ok(
    wasmFiles.some((f) => f.endsWith('.wasm')),
    'Missing ONNX Runtime .wasm files in dist/ort-wasm/'
  );
});

test('model-store: parseModelKey normalizes remote HF URLs and bundled paths', () => {
  // Remote with revision
  const r1 = parseModelKey('https://huggingface.co/onnx-community/whisper-tiny/resolve/main/onnx/encoder_model_q8.onnx');
  assert.equal(r1.kind, 'remote');
  assert.equal(r1.repoId, 'onnx-community/whisper-tiny');
  assert.equal(r1.revision, 'main');
  assert.equal(r1.filename, 'onnx/encoder_model_q8.onnx');

  // Remote without revision (default)
  const r2 = parseModelKey('https://hf.co/Xenova/whisper-base/resolve/main/config.json');
  assert.equal(r2.repoId, 'Xenova/whisper-base');
  assert.equal(r2.revision, 'main');
  assert.equal(r2.filename, 'config.json');

  // Bundled extension path
  const r3 = parseModelKey('chrome-extension://abc123/models/onnx-community/whisper-tiny/config.json');
  assert.equal(r3.kind, 'local');
  assert.equal(r3.repoId, 'onnx-community/whisper-tiny');
  assert.equal(r3.revision, 'main');
  assert.equal(r3.filename, 'config.json');

  // Bundled with subfolder
  const r4 = parseModelKey('https://example.com/models/Xenova/whisper-base/onnx/decoder.onnx');
  assert.equal(r4.kind, 'local');
  assert.equal(r4.repoId, 'Xenova/whisper-base');
  assert.equal(r4.filename, 'onnx/decoder.onnx');

  // Unknown
  const r5 = parseModelKey('not-a-known-pattern');
  assert.equal(r5.kind, 'other');
});

test('model-store: modelFolderParts and fileSegments produce safe path parts', () => {
  const parts = modelFolderParts('onnx-community/whisper-tiny', 'main');
  assert.deepEqual(parts, ['onnx-community', 'whisper-tiny@main']);

  const parts2 = modelFolderParts('Xenova/whisper-base', 'abc123');
  assert.deepEqual(parts2, ['Xenova', 'whisper-base@abc123']);

  const segs = fileSegments('onnx/encoder_model_q8.onnx');
  assert.deepEqual(segs, ['onnx', 'encoder_model_q8.onnx']);
});

test('model-store: formatBytes produces human-readable sizes', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1024 * 1024), '1 MB');
  assert.equal(formatBytes(42 * 1024 * 1024), '42 MB');
  assert.equal(formatBytes(256 * 1024 * 1024), '256 MB');
});

test('model-store: summarizeSavedFiles groups by model and computes totals', () => {
  const files = [
    { repoId: 'onnx-community/whisper-tiny', revision: 'main', filename: 'config.json', size: 1000, modified: 1000 },
    { repoId: 'onnx-community/whisper-tiny', revision: 'main', filename: 'onnx/encoder_model_q8.onnx', size: 40000000, modified: 2000 },
    { repoId: 'onnx-community/whisper-tiny', revision: 'main', filename: 'onnx/decoder_model_merged_q8.onnx', size: 41000000, modified: 3000 },
    { repoId: 'Xenova/whisper-base', revision: 'main', filename: 'config.json', size: 2000, modified: 4000 },
  ];
  const summary = summarizeSavedFiles(files);
  assert.equal(summary.length, 2);

  const tiny = summary.find((m) => m.repoId === 'onnx-community/whisper-tiny');
  assert.ok(tiny);
  assert.equal(tiny.files.length, 3);
  assert.equal(tiny.onnxBytes, 81000000);
  assert.ok(tiny.totalBytes > 81000000);

  const base = summary.find((m) => m.repoId === 'Xenova/whisper-base');
  assert.ok(base);
  assert.equal(base.files.length, 1);
});

test('model-store: cache key survives a remote -> disk -> bundled round trip', () => {
  const remote = parseModelKey(
    'https://huggingface.co/onnx-community/whisper-tiny/resolve/main/onnx/encoder_model_q8.onnx'
  );
  const folder = modelFolderParts(remote.repoId, remote.revision);
  const segments = fileSegments(remote.filename);
  const bundledPath = `chrome-extension://id/models/${remote.repoId}/${segments.join('/')}`;
  const bundled = parseModelKey(bundledPath);

  assert.equal(bundled.kind, 'local');
  assert.equal(bundled.repoId, remote.repoId);
  assert.equal(bundled.filename, remote.filename);
  // Folder layout is org/repo@revision, so listing can rebuild the model id.
  assert.equal(folder[0], 'onnx-community');
  assert.equal(folder[1], 'whisper-tiny@main');
});

test('model-store: load source reports download vs saved vs bundled', () => {
  beginModelLoad();
  assert.equal(getLoadSource(), 'pending');
  assert.equal(getLoadSource({ bundled: true }), 'bundled');

  getLoadStats().cacheHits = 2;
  assert.equal(getLoadSource(), 'saved');
  assert.equal(getLoadSource({ bundled: true }), 'saved');

  getLoadStats().misses = 1;
  assert.equal(getLoadSource(), 'download');

  endModelLoad();
  assert.equal(getLoadSource(), 'pending');
  assert.equal(getLoadSource({ bundled: true }), 'bundled');
});
