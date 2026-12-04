/**
 * Persistent local-model storage for the Free Local Whisper engine.
 *
 * Transformers.js normally caches weights in the browser Cache API. That storage is
 * quota-managed and best-effort, so 40-250 MB Whisper files get evicted and silently
 * re-downloaded on the next session. This module plugs an Origin Private File System
 * store into Transformers.js as a `customCache`, so every model file is downloaded
 * once and afterwards read back from the extension's own storage folder.
 *
 * It can also copy saved models out to the real extension directory ("models/..."),
 * which lets a model ship inside the extension and load with zero network access.
 */

const ROOT_DIR_NAME = 'livesub-models';
const LOCAL_MODELS_PREFIX = 'models/';
const PART_SUFFIX = '.part';

/** Memoized OPFS handle for this extension's saved models. */
let rootHandle = null;
let availabilityProbe = null;

/** Stats for the model load currently in flight (used to label progress honestly). */
let activeLoad = null;

function sanitizeSegment(segment) {
  const cleaned = String(segment ?? '')
    .replace(/[^a-zA-Z0-9._@-]+/g, '_')
    .replace(/^\.+/, '');
  return cleaned || '_';
}

/**
 * Turns whatever Transformers.js hands a cache (a remote URL, a bundled-extension path,
 * or a bare path) into a normalized descriptor.
 *
 * @param {string|{url?: string}} request
 * @returns {{kind: 'remote'|'local'|'other', raw: string, repoId?: string, revision?: string, filename?: string}}
 */
export function parseModelKey(request) {
  const raw = String(typeof request === 'string' ? request : request?.url ?? '').trim();
  if (!raw) return { kind: 'other', raw };

  let path = raw;
  const scheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\/[^/]*(?:\/|$)/.exec(raw);
  if (scheme) path = raw.slice(scheme[0].length);
  path = path.replace(/^\/+/, '');

  const resolveIdx = path.indexOf('/resolve/');
  if (resolveIdx !== -1) {
    const repoId = path.slice(0, resolveIdx);
    const rest = path.slice(resolveIdx + '/resolve/'.length);
    const slash = rest.indexOf('/');
    const revision = slash === -1 ? 'main' : rest.slice(0, slash);
    const filename = slash === -1 ? '' : rest.slice(slash + 1);
    if (repoId && filename) return { kind: 'remote', raw, repoId, revision, filename };
  }

  if (path.startsWith(LOCAL_MODELS_PREFIX)) {
    const segments = path
      .slice(LOCAL_MODELS_PREFIX.length)
      .split('/')
      .filter(Boolean);
    // Hugging Face model ids are always "<org>/<repo>", everything after is the filename.
    if (segments.length >= 3) {
      return {
        kind: 'local',
        raw,
        repoId: `${segments[0]}/${segments[1]}`,
        revision: 'main',
        filename: segments.slice(2).join('/'),
      };
    }
  }

  return { kind: 'other', raw };
}

/**
 * OPFS folder parts for a model, e.g. ['onnx-community', 'whisper-tiny@main'].
 * @param {string} repoId
 * @param {string} [revision]
 */
export function modelFolderParts(repoId, revision = 'main') {
  const segments = String(repoId ?? '')
    .split('/')
    .map(sanitizeSegment);
  const repo = segments.pop() || '_';
  const owner = segments.length ? segments : ['_'];
  return [...owner, `${repo}@${sanitizeSegment(revision)}`];
}

/**
 * Path segments (folders + file) for a cached filename inside a model folder.
 * @param {string} filename
 */
export function fileSegments(filename) {
  const segments = String(filename ?? '')
    .split('/')
    .map(sanitizeSegment)
    .filter(Boolean);
  return segments.length ? segments : ['_'];
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let unit = 0;
  let size = value;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  // Show one decimal place for values between 10 and 100 (exclusive of exact powers)
  const digits = size >= 100 || unit === 0 || size % 1 === 0 ? 0 : 1;
  return `${size.toFixed(digits)} ${units[unit]}`;
}

/**
 * Rolls per-file entries up into a human-friendly list of saved models.
 * @param {Array<{repoId: string, revision: string, filename: string, size: number, modified?: number}>} files
 */
export function summarizeSavedFiles(files) {
  const byModel = new Map();
  for (const entry of files || []) {
    if (!entry?.repoId || !entry?.filename) continue;
    const key = `${entry.repoId}@${entry.revision || 'main'}`;
    if (!byModel.has(key)) {
      byModel.set(key, {
        key,
        repoId: entry.repoId,
        revision: entry.revision || 'main',
        files: [],
        totalBytes: 0,
        onnxBytes: 0,
        newest: 0,
      });
    }
    const model = byModel.get(key);
    const size = Number(entry.size) || 0;
    model.files.push({ filename: entry.filename, size });
    model.totalBytes += size;
    if (entry.filename.endsWith('.onnx')) model.onnxBytes += size;
    model.newest = Math.max(model.newest, Number(entry.modified) || 0);
  }

  for (const model of byModel.values()) {
    model.files.sort((a, b) => a.filename.localeCompare(b.filename));
    model.sizeLabel = formatBytes(model.totalBytes);
    model.weightLabel = formatBytes(model.onnxBytes);
    // Whisper "tiny"/"base" style labels keep the popup readable.
    model.label = model.repoId.split('/').pop().replace(/^whisper-/i, 'Whisper ');
  }

  return [...byModel.values()].sort((a, b) => a.repoId.localeCompare(b.repoId));
}

// ---------------------------------------------------------------------------
// Origin Private File System plumbing
// ---------------------------------------------------------------------------

function hasOpfs() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    typeof Response !== 'undefined'
  );
}

/** @returns {Promise<boolean>} whether models can be persisted on this device. */
export function isModelStoreAvailable() {
  if (!availabilityProbe) {
    availabilityProbe = (async () => {
      if (!hasOpfs()) return false;
      try {
        await getRoot({ create: true });
        return true;
      } catch {
        return false;
      }
    })();
  }
  return availabilityProbe;
}

async function getRoot({ create = false } = {}) {
  if (rootHandle) return rootHandle;
  const fsRoot = await navigator.storage.getDirectory();
  rootHandle = await fsRoot.getDirectoryHandle(ROOT_DIR_NAME, { create });
  return rootHandle;
}

async function getDirectoryHandle(root, parts, create = true) {
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create });
  }
  return dir;
}

async function lookupFile(parsed) {
  const root = await getRoot({ create: false });
  let dir = root;
  const parts = modelFolderParts(parsed.repoId, parsed.revision);
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: false });
  }

  const segments = fileSegments(parsed.filename);
  const name = segments.pop();
  for (const segment of segments) {
    dir = await dir.getDirectoryHandle(segment, { create: false });
  }

  const handle = await dir.getFileHandle(name, { create: false });
  const file = await handle.getFile();
  return file;
}

/** Wraps an OPFS file in a Response that reports read progress (Transformers.js needs both). */
function toProgressResponse(file, onRead) {
  const reader = file.stream().getReader();
  let loaded = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        loaded += value?.byteLength ?? value?.length ?? 0;
        onRead?.(loaded, file.size);
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      reader.cancel(reason).catch(() => {});
    },
  });

  return new Response(stream, {
    status: 200,
    statusText: 'OK',
    headers: {
      // Content-Length is what Transformers.js uses to compute progress percentages.
      'Content-Length': String(file.size),
      'Content-Type': file.type || 'application/octet-stream',
    },
  });
}

async function writeAtomically(dir, name, writeBody) {
  const tempName = `${name}${PART_SUFFIX}`;
  const handle = await dir.getFileHandle(tempName, { create: true });
  const writable = await handle.createWritable();
  try {
    await writeBody(writable);
    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => {});
    await dir.removeEntry(tempName).catch(() => {});
    throw err;
  }

  try {
    await dir.removeEntry(name).catch(() => {});
  } catch {
    // Nothing stored under the final name yet.
  }

  if (typeof dir.move === 'function') {
    dir.move(tempName, name);
    return;
  }

  // Older Chromium: copy the finished temp file into place.
  const tempFile = await (await dir.getFileHandle(tempName)).getFile();
  const finalHandle = await dir.getFileHandle(name, { create: true });
  const finalWritable = await finalHandle.createWritable();
  await finalWritable.write(await tempFile.arrayBuffer());
  await finalWritable.close();
  await dir.removeEntry(tempName).catch(() => {});
}

// ---------------------------------------------------------------------------
// Load accounting (lets the UI say "loading saved model" instead of "downloading")
// ---------------------------------------------------------------------------

export function beginModelLoad() {
  activeLoad = { cacheHits: 0, cacheBytes: 0, misses: 0, savedFiles: 0, networkBytes: 0 };
  return activeLoad;
}

/**
 * Where the weights for the in-flight load are coming from.
 * @returns {'download'|'saved'|'bundled'|'pending'}
 */
export function getLoadSource({ bundled = false } = {}) {
  const stats = activeLoad;
  if (!stats) return bundled ? 'bundled' : 'pending';
  if (stats.misses > 0 || stats.networkBytes > 0) return 'download';
  if (stats.cacheHits > 0) return 'saved';
  return bundled ? 'bundled' : 'pending';
}

export function getLoadStats() {
  return activeLoad;
}

export function endModelLoad() {
  const stats = activeLoad;
  activeLoad = null;
  return stats;
}

/**
 * Transformers.js custom cache (Web Cache API subset).
 * @see https://developer.mozilla.org/en-US/docs/Web/API/Cache
 */
export const modelCache = {
  async match(request) {
    const parsed = parseModelKey(request);
    // Bundled extension files are already local - never shadow or duplicate them.
    if (parsed.kind !== 'remote') return undefined;
    try {
      const file = await lookupFile(parsed);
      if (!file) return undefined;
      if (activeLoad) {
        activeLoad.cacheHits += 1;
        activeLoad.cacheBytes += file.size;
      }
      return toProgressResponse(file, (loaded, total) => {
        if (activeLoad) activeLoad.readBytes = Math.max(activeLoad.readBytes || 0, total);
      });
    } catch {
      if (activeLoad) activeLoad.misses += 1;
      return undefined;
    }
  },

  async put(request, response, progress) {
    const parsed = parseModelKey(request);
    if (parsed.kind !== 'remote') return;
    if (!response || response.status !== 200) return;

    const root = await getRoot({ create: true });
    const modelDir = await getDirectoryHandle(root, modelFolderParts(parsed.repoId, parsed.revision));
    const segments = fileSegments(parsed.filename);
    const name = segments.pop();
    let dir = modelDir;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment, { create: true });
    }

    const buffer = new Uint8Array(await response.arrayBuffer());
    const CHUNK = 8 * 1024 * 1024;
    let written = 0;
    await writeAtomically(dir, name, async (writable) => {
      for (let offset = 0; offset < buffer.length; offset += CHUNK) {
        await writable.write(buffer.subarray(offset, offset + CHUNK));
        written = Math.min(offset + CHUNK, buffer.length);
        progress?.({
          progress: buffer.length ? (written / buffer.length) * 100 : 100,
          loaded: written,
          total: buffer.length,
        });
      }
    });

    if (activeLoad) {
      activeLoad.savedFiles += 1;
      activeLoad.networkBytes += buffer.length;
    }
  },

  async delete(request) {
    const parsed = parseModelKey(request);
    if (parsed.kind !== 'remote') return false;
    try {
      const root = await getRoot({ create: false });
      let dir = root;
      const parts = modelFolderParts(parsed.repoId, parsed.revision);
      for (const part of parts) {
        dir = await dir.getDirectoryHandle(part, { create: false });
      }
      const segments = fileSegments(parsed.filename);
      const name = segments.pop();
      for (const segment of segments) {
        dir = await dir.getDirectoryHandle(segment, { create: false });
      }
      await dir.removeEntry(name);
      return true;
    } catch {
      return false;
    }
  },
};

/** Ask the browser not to evict our saved models under storage pressure. */
export async function requestPersistentStorage() {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return (await navigator.storage.persist()) === true;
  } catch {
    return false;
  }
}

async function collectFiles(dir, prefix, out) {
  for await (const entry of dir.values()) {
    if (entry.kind === 'file') {
      if (entry.name.endsWith(PART_SUFFIX)) continue;
      const file = await entry.getFile();
      out.push({ relative: [...prefix, entry.name].join('/'), file });
    } else {
      await collectFiles(entry, [...prefix, entry.name], out);
    }
  }
  return out;
}

/**
 * All models already saved inside the extension's storage folder.
 * @returns {Promise<Array<object>>} summarized, newest-first per model.
 */
export async function listSavedModels() {
  if (!(await isModelStoreAvailable())) return [];
  const root = await getRoot({ create: false });

  const flat = [];
  for await (const owner of root.values()) {
    if (owner.kind !== 'directory') continue;
    for await (const modelDir of owner.values()) {
      if (modelDir.kind !== 'directory') continue;
      const atIndex = modelDir.name.lastIndexOf('@');
      const repo = atIndex === -1 ? modelDir.name : modelDir.name.slice(0, atIndex);
      const revision = atIndex === -1 ? 'main' : modelDir.name.slice(atIndex + 1);
      const repoId = owner.name === '_' ? repo : `${owner.name}/${repo}`;

      const files = await collectFiles(modelDir, [], []);
      for (const { relative, file } of files) {
        flat.push({
          repoId,
          revision,
          filename: relative,
          size: file.size,
          modified: Number(file.lastModified) || 0,
          handle: file,
        });
      }
    }
  }

  return summarizeSavedFiles(flat);
}

/**
 * Drop a saved model so it will be downloaded again on next use.
 * @param {{repoId: string, revision?: string}} model
 */
export async function deleteSavedModel(model) {
  if (!model?.repoId || !(await isModelStoreAvailable())) return false;
  const root = await getRoot({ create: false });
  const parts = modelFolderParts(model.repoId, model.revision || 'main');
  try {
    let parent = root;
    for (const part of parts.slice(0, -1)) {
      parent = await parent.getDirectoryHandle(part, { create: false });
    }
    await parent.removeEntry(parts[parts.length - 1], { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies saved model files into `<pickedFolder>/models/<repo-id>/...` so they can live
 * in the actual extension directory and load with zero downloads.
 *
 * @param {{repoId: string, revision?: string}} model
 * @param {FileSystemDirectoryHandle} baseDir handle returned by showDirectoryPicker()
 * @param {(pct: number, filename: string) => void} [onProgress]
 * @returns {Promise<{files: number, bytes: number}>}
 */
export async function exportModelToExtensionFolder(model, baseDir, onProgress) {
  if (!model?.repoId || !baseDir) throw new Error('No saved model or destination folder selected.');
  const saved = await listSavedModels();
  const match = saved.find((m) => m.repoId === model.repoId);
  if (!match) throw new Error('This model has not been saved yet.');

  let target = await baseDir.getDirectoryHandle(LOCAL_MODELS_PREFIX.replace(/\/$/, ''), {
    create: true,
  });
  for (const segment of match.repoId.split('/').filter(Boolean)) {
    target = await target.getDirectoryHandle(sanitizeSegment(segment), { create: true });
  }

  let bytes = 0;
  const entries = match.files.filter((file) => file.filename && file.filename !== '_');
  let done = 0;
  for (const entry of entries) {
    const segments = fileSegments(entry.filename);
    const name = segments.pop();
    let dir = target;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment, { create: true });
    }
    const source = await lookupFile({
      repoId: match.repoId,
      revision: match.revision,
      filename: entry.filename,
    });
    const buffer = await source.arrayBuffer();
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(buffer);
    await writable.close();
    bytes += buffer.byteLength;
    done += 1;
    onProgress?.(Math.min(99, Math.round((done / entries.length) * 100)), entry.filename);
  }

  onProgress?.(100, '');
  return { files: entries.length, bytes };
}

/**
 * True when the model ships inside the extension folder (`<extension>/models/<id>/config.json`),
 * meaning Transformers.js can load it without touching the network.
 * @param {string} repoId
 */
export async function hasBundledModel(repoId) {
  if (!repoId) return false;
  if (typeof fetch !== 'function') return false;
  const baseUrl =
    typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL(LOCAL_MODELS_PREFIX)
      : null;
  if (!baseUrl) return false;
  try {
    const res = await fetch(`${baseUrl}${repoId}/config.json`, { cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}

/** Storage used by the extension (for the popup's "space used" line). */
export async function getStorageUsage() {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota, label: formatBytes(usage) };
  } catch {
    return null;
  }
}
