// Non-AI Web Subtitles engine:
// 1. Auto-detects Movie / TV Series title (+ season/episode) from browser tab metadata
// 2. Resolves IMDb ID via Cinemeta & IMDb public suggestions (no API key)
// 3. Searches OpenSubtitles v3 public catalog (no API key)
// 4. Downloads, decodes (UTF-8 / Windows-1256 / Windows-1252), and parses .srt / .vtt cues

// Map 2-letter ISO-639-1 codes -> 3-letter ISO-639-2 codes used by OpenSubtitles
export const ISO1_TO_ISO2 = {
  en: ['eng'],
  ar: ['ara'],
  fr: ['fre', 'fra'],
  es: ['spa'],
  de: ['ger', 'deu'],
  it: ['ita'],
  pt: ['por', 'pob'],
  ru: ['rus'],
  ja: ['jpn'],
  ko: ['kor'],
  zh: ['chi', 'zho', 'zht', 'zhe'],
  'zh-TW': ['zht', 'chi', 'zho'],
  tr: ['tur'],
  hi: ['hin'],
  ur: ['urd'],
  fa: ['per', 'fas'],
  nl: ['dut', 'nld'],
  pl: ['pol'],
  uk: ['ukr'],
  vi: ['vie'],
  th: ['tha'],
  id: ['ind'],
  ms: ['may', 'msa'],
  sv: ['swe'],
  no: ['nor'],
  da: ['dan'],
  fi: ['fin'],
  el: ['gre', 'ell'],
  he: ['heb'],
  cs: ['cze', 'ces'],
  ro: ['rum', 'ron'],
  hu: ['hun'],
  bg: ['bul'],
  hr: ['hrv'],
  sr: ['scc', 'srp'],
  bn: ['ben'],
  ta: ['tam'],
  tl: ['tgl'],
  sw: ['swa'],
};

const ISO2_LABELS = {
  eng: 'English',
  ara: 'Arabic',
  fre: 'French',
  fra: 'French',
  spa: 'Spanish',
  ger: 'German',
  deu: 'German',
  ita: 'Italian',
  por: 'Portuguese',
  pob: 'Portuguese (BR)',
  rus: 'Russian',
  jpn: 'Japanese',
  kor: 'Korean',
  chi: 'Chinese',
  zho: 'Chinese',
  zht: 'Chinese (Traditional)',
  zhe: 'Chinese (Bilingual)',
  tur: 'Turkish',
  hin: 'Hindi',
  urd: 'Urdu',
  per: 'Persian',
  fas: 'Persian',
  dut: 'Dutch',
  nld: 'Dutch',
  pol: 'Polish',
  ukr: 'Ukrainian',
  vie: 'Vietnamese',
  tha: 'Thai',
  ind: 'Indonesian',
  may: 'Malay',
  msa: 'Malay',
  swe: 'Swedish',
  nor: 'Norwegian',
  dan: 'Danish',
  fin: 'Finnish',
  gre: 'Greek',
  ell: 'Greek',
  heb: 'Hebrew',
  cze: 'Czech',
  ces: 'Czech',
  rum: 'Romanian',
  ron: 'Romanian',
  hun: 'Hungarian',
  bul: 'Bulgarian',
  hrv: 'Croatian',
  scc: 'Serbian',
  srp: 'Serbian',
  ben: 'Bengali',
  tam: 'Tamil',
  tgl: 'Filipino',
  swa: 'Swahili',
};

export function getIso2Label(code) {
  if (!code) return 'Unknown';
  const norm = code.toLowerCase().trim();
  return ISO2_LABELS[norm] || norm.toUpperCase();
}

export function matchesTargetLang(iso2Code, targetIso1) {
  if (!iso2Code || !targetIso1 || targetIso1 === 'custom') return false;
  const c = iso2Code.toLowerCase().trim();
  const candidates = ISO1_TO_ISO2[targetIso1] || [targetIso1.toLowerCase()];
  return candidates.includes(c) || c === targetIso1.toLowerCase();
}

/**
 * Cleans messy movie/streaming webpage titles into structured search metadata.
 */
export function parseMediaTitle(rawTitle = '', url = '') {
  let text = String(rawTitle || '').trim();

  // If title is generic or empty, try extracting slug from URL path
  if (!text || /^(home|watch|video|player|embed|stream)$/i.test(text)) {
    try {
      const u = new URL(url);
      const parts = u.pathname
        .split('/')
        .filter((p) => p && !/^(watch|movie|movies|film|tv|series|show|embed|e|v|video)$/i.test(p));
      if (parts.length > 0) {
        text = decodeURIComponent(parts[parts.length - 1]).replace(/[-_]+/g, ' ');
      }
    } catch {
      // ignore invalid URL
    }
  }

  let season = null;
  let episode = null;
  let year = null;

  // Detect Season & Episode patterns: S01E02, S1 E2, 1x02, Season 1 Episode 2
  const sePatterns = [
    /\bS(\d{1,2})\s*[.\-_]?\s*E(\d{1,3})\b/i,
    /\bSeason\s*(\d{1,2})\s*(?:[,\-–—|:]\s*)?(?:Episode|Ep\.?)\s*(\d{1,3})\b/i,
    /\b(\d{1,2})x(\d{1,3})\b/i,
  ];
  for (const re of sePatterns) {
    const m = text.match(re);
    if (m) {
      season = Number(m[1]);
      episode = Number(m[2]);
      text = text.replace(m[0], ' ');
      break;
    }
  }

  // Fallback: single "Episode 5" / "Ep 5" (assume Season 1)
  if (episode == null) {
    const epOnly = text.match(/\b(?:Episode|Ep\.?)\s*(\d{1,3})\b/i);
    if (epOnly) {
      season = 1;
      episode = Number(epOnly[1]);
      text = text.replace(epOnly[0], ' ');
    }
  }

  // Extract release year (1920..2035)
  const yearMatch = text.match(/[\[(]?\b(19[2-9]\d|20[0-3]\d)\b[\])]?/);
  if (yearMatch) {
    year = Number(yearMatch[1]);
    text = text.replace(yearMatch[0], ' ');
  }

  // Strip site names after separators like " - Netflix", " | YouTube", " — Watch Online"
  text = text.split(/\s+[|\u2014\u2013]\s+/)[0];
  text = text.replace(
    /\s+-\s+(watch|free|online|stream|streaming|hd|full|movie|movies|film|netflix|youtube|prime video|disney\+?|hulu|crunchyroll|fmovies|soap2day|123movies|flixhq|lookmovie|himovies|gomovies|putlocker|vidsrc|tubi|plex).*$/i,
    ''
  );

  // Strip leading "Watch " / "Stream " and trailing streaming/quality noise
  text = text.replace(/^\s*(watch|stream|download)\s+/i, '');
  text = text.replace(
    /\b(watch online|online free|free online|full movie|full hd|hdrip|webrip|web-dl|bluray|brrip|1080p|720p|480p|4k|uhd|x264|x265|hevc|eng sub|subbed|dubbed|free streaming|online|hd)\b/gi,
    ' '
  );

  // Remove empty brackets/parens and collapse spaces
  text = text
    .replace(/[\[\(]\s*[\]\)]/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s*[-:]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: text,
    year,
    season,
    episode,
    type: season != null || episode != null ? 'series' : 'movie',
  };
}

/**
 * Searches Cinemeta + IMDb public suggestion endpoints to resolve a movie/series title to IMDb IDs.
 */
export async function searchMedia(query, preferredType = 'auto') {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) return [];

  const encoded = encodeURIComponent(cleanQuery);
  const requests = [];

  // 1. Cinemeta movie & series catalogs
  if (preferredType === 'auto' || preferredType === 'movie') {
    requests.push(
      fetch(`https://v3-cinemeta.strem.io/catalog/movie/top/search=${encoded}.json`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) =>
          (data?.metas || []).slice(0, 6).map((m) => ({
            imdbId: m.imdb_id || m.id,
            title: m.name,
            year: m.releaseInfo ? parseInt(String(m.releaseInfo), 10) || null : null,
            type: 'movie',
          }))
        )
        .catch(() => [])
    );
  }

  if (preferredType === 'auto' || preferredType === 'series') {
    requests.push(
      fetch(`https://v3-cinemeta.strem.io/catalog/series/top/search=${encoded}.json`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) =>
          (data?.metas || []).slice(0, 6).map((m) => ({
            imdbId: m.imdb_id || m.id,
            title: m.name,
            year: m.releaseInfo ? parseInt(String(m.releaseInfo), 10) || null : null,
            type: 'series',
          }))
        )
        .catch(() => [])
    );
  }

  // 2. IMDb public suggestion endpoint (great fuzzy matching & backup)
  const imdbSlug = encodeURIComponent(cleanQuery.toLowerCase().replace(/\s+/g, '_'));
  requests.push(
    fetch(`https://v3.sg.media-imdb.com/suggestion/x/${imdbSlug}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) =>
        (data?.d || [])
          .filter((item) => item?.id && /^tt\d+$/.test(item.id))
          .slice(0, 8)
          .map((item) => {
            const qid = (item.qid || item.q || '').toLowerCase();
            const isSeries =
              qid.includes('tv') || qid.includes('series') || qid.includes('mini');
            return {
              imdbId: item.id,
              title: item.l,
              year: item.y || null,
              type: isSeries ? 'series' : 'movie',
            };
          })
      )
      .catch(() => [])
  );

  const settled = await Promise.all(requests);
  const all = settled.flat().filter((item) => item.imdbId && /^tt\d+$/.test(item.imdbId));

  // Deduplicate by IMDb ID
  const byId = new Map();
  for (const item of all) {
    if (!byId.has(item.imdbId)) {
      byId.set(item.imdbId, item);
    }
  }

  const lowerQuery = cleanQuery.toLowerCase();
  const list = Array.from(byId.values());

  // Score: exact title match + preferred type match
  list.sort((a, b) => {
    const score = (item) => {
      let s = 0;
      const t = (item.title || '').toLowerCase();
      if (t === lowerQuery) s += 100;
      else if (t.startsWith(lowerQuery)) s += 50;
      else if (t.includes(lowerQuery)) s += 20;
      if (preferredType !== 'auto' && item.type === preferredType) s += 30;
      return s;
    };
    return score(b) - score(a);
  });

  return list.slice(0, 10);
}

/**
 * Fetches available subtitle tracks from Stremio's public OpenSubtitles v3 addon (no API key).
 */
export async function fetchWebSubtitles({
  imdbId,
  type = 'movie',
  season = 1,
  episode = 1,
  targetLanguage = 'en',
}) {
  if (!imdbId || !/^tt\d+$/.test(imdbId)) {
    throw new Error('Invalid IMDb ID for subtitle lookup.');
  }

  const mediaType = type === 'series' ? 'series' : 'movie';
  const idSegment =
    mediaType === 'series'
      ? `${imdbId}:${Math.max(1, Number(season) || 1)}:${Math.max(1, Number(episode) || 1)}`
      : imdbId;

  const url = `https://opensubtitles-v3.strem.io/subtitles/${mediaType}/${encodeURIComponent(idSegment)}.json`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Subtitle catalog request failed (${res.status}).`);
  }

  const data = await res.json();
  const rawSubs = Array.isArray(data?.subtitles) ? data.subtitles : [];

  const tracks = rawSubs
    .filter((s) => s && s.url)
    .map((s, idx) => {
      const langCode = (s.lang || 'und').toLowerCase();
      const isTarget = matchesTargetLang(langCode, targetLanguage);
      const isEnglish = matchesTargetLang(langCode, 'en');
      return {
        id: String(s.id || idx),
        url: s.url,
        langCode,
        langLabel: getIso2Label(langCode),
        source: 'OpenSubtitles',
        isTarget,
        isEnglish,
      };
    });

  // Sort: user's chosen language first, then English, then alphabetical
  tracks.sort((a, b) => {
    if (a.isTarget !== b.isTarget) return a.isTarget ? -1 : 1;
    if (a.isEnglish !== b.isEnglish) return a.isEnglish ? -1 : 1;
    return a.langLabel.localeCompare(b.langLabel);
  });

  return tracks;
}

/**
 * Decodes subtitle bytes with UTF-8 validation and sensible legacy encoding fallback
 * (fixes garbled Arabic/French/Spanish .srt files from OpenSubtitles).
 */
export function decodeSubtitleBytes(arrayBuffer, langCode = '') {
  const bytes = new Uint8Array(arrayBuffer);

  // Check UTF-16 BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }

  // Try strict UTF-8 first
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Fallback legacy Windows codepage based on language
    const lc = (langCode || '').toLowerCase();
    const fallbackMap = {
      ara: 'windows-1256',
      per: 'windows-1256',
      fas: 'windows-1256',
      urd: 'windows-1256',
      heb: 'windows-1255',
      rus: 'windows-1251',
      ukr: 'windows-1251',
      bul: 'windows-1251',
      tur: 'windows-1254',
      gre: 'windows-1253',
      ell: 'windows-1253',
      pol: 'windows-1250',
      cze: 'windows-1250',
      ces: 'windows-1250',
      hun: 'windows-1250',
      rum: 'windows-1250',
      ron: 'windows-1250',
      hrv: 'windows-1250',
      vie: 'windows-1258',
    };
    const enc = fallbackMap[lc] || 'windows-1252';
    try {
      return new TextDecoder(enc).decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

function parseTimestamp(ts) {
  const clean = ts.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return NaN;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function cleanCueText(raw) {
  return decodeHtmlEntities(raw)
    .replace(/\{\\[^}]*\}/g, '') // strip ASS/SSA style tags like {\an8}
    .replace(/\\N|\\n/g, '\n') // ASS explicit line breaks
    .replace(/<[^>]+>/g, '') // strip HTML tags like <i>, <font>
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function parseAssSubtitles(text) {
  const cues = [];
  const lines = text.split('\n');
  for (const line of lines) {
    if (!/^Dialogue:/i.test(line)) continue;
    // Dialogue: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    const body = line.replace(/^Dialogue:\s*/i, '');
    const parts = body.split(',');
    if (parts.length < 10) continue;
    const start = parseTimestamp(parts[1]);
    const end = parseTimestamp(parts[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const cueText = cleanCueText(parts.slice(9).join(','));
    if (!cueText) continue;
    cues.push({ start, end, text: cueText });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

/**
 * Line-by-line parser supporting SRT, WebVTT, and ASS/SSA subtitle formats.
 * Resilient to whitespace-only blank lines, missing blank lines, BOMs, and VTT cue settings.
 */
export function parseSubtitles(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];

  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  // Detect ASS/SSA script format
  if (/\[Events\]/i.test(text) && /^Dialogue:/im.test(text)) {
    const assCues = parseAssSubtitles(text);
    if (assCues.length > 0) return assCues;
  }

  const lines = text.split('\n');
  const cues = [];
  const timeRe =
    /((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/;

  let current = null;

  const flushCurrent = () => {
    if (!current) return;
    // Strip trailing blank lines and a trailing numeric SRT cue index belonging to the NEXT cue
    while (current.lines.length > 0 && current.lines[current.lines.length - 1].trim() === '') {
      current.lines.pop();
    }
    if (
      current.lines.length > 1 &&
      /^\d+$/.test(current.lines[current.lines.length - 1].trim())
    ) {
      current.lines.pop();
    }
    const body = cleanCueText(current.lines.join('\n'));
    if (body && current.end > current.start) {
      cues.push({ start: current.start, end: current.end, text: body });
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const match = trimmed.match(timeRe);

    if (match) {
      flushCurrent();
      const start = parseTimestamp(match[1]);
      const end = parseTimestamp(match[2]);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        current = { start, end, lines: [] };
      }
      continue;
    }

    if (!current) continue;

    // A truly empty/whitespace-only line ends the current cue cleanly
    if (trimmed === '') {
      flushCurrent();
      continue;
    }

    current.lines.push(line);
  }

  flushCurrent();
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export async function maybeDecompressGzip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  // GZIP magic header: 0x1f 0x8b
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return await new Response(stream).arrayBuffer();
    }
  }
  return arrayBuffer;
}

/**
 * Downloads an SRT/VTT/ASS subtitle from a URL (auto-handling GZIP & encodings) and returns parsed cues.
 */
export async function downloadAndParseSubtitle(url, langCode = '') {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Could not download subtitle file (${res.status}).`);
  }
  const rawBuf = await res.arrayBuffer();
  const buf = await maybeDecompressGzip(rawBuf);
  const text = decodeSubtitleBytes(buf, langCode);

  if (/^\s*<!doctype\s+html|^\s*<html/i.test(text)) {
    throw new Error('Subtitle server returned an HTML page instead of an SRT file. Try another track (#2 or #3).');
  }

  const cues = parseSubtitles(text);
  if (cues.length === 0) {
    throw new Error('Subtitle file downloaded but contained no readable cues. Try another track (#2 or #3).');
  }
  return cues;
}

export function formatTimeShort(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Binary-search lookup for active cue(s) at `timeSec` (supports overlapping cues).
 */
export function findActiveCue(cues, timeSec) {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(timeSec)) {
    return null;
  }

  // Binary search for the rightmost cue with start <= timeSec
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= timeSec) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return null;

  // Scan back a few cues in case of overlapping dialogue lines
  const active = [];
  for (let i = Math.max(0, candidate - 4); i <= candidate; i++) {
    const cue = cues[i];
    if (timeSec >= cue.start && timeSec <= cue.end) {
      active.push(cue);
    }
  }

  if (active.length === 0) return null;
  if (active.length === 1) return active[0];

  return {
    start: active[0].start,
    end: active[active.length - 1].end,
    text: active.map((c) => c.text).join('\n'),
  };
}
