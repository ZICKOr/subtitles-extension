#!/usr/bin/env node
/**
 * Fetch a Whisper model from Hugging Face and save it into `src/models/<id>/...`
 * so it ships inside the extension and loads with zero network access.
 *
 * Usage:
 *   npm run model:fetch onnx-community/whisper-tiny [--dtype q8|fp32]
 *
 * The script uses Transformers.js in Node (which has FS access) to resolve and
 * download exactly the files the pipeline needs for the requested dtype/device.
 */

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { env, AutoModel, AutoTokenizer, AutoProcessor } from '@huggingface/transformers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const SRC_MODELS = join(ROOT, 'src', 'models');

// Set up Transformers.js to use the filesystem cache at src/models/<id>/
env.useBrowserCache = false;
env.useCustomCache = false;
env.allowRemoteModels = true;
env.allowLocalModels = true;
env.useFS = true;
env.cacheDir = SRC_MODELS;

async function fetchModel(modelId, options = {}) {
  const { dtype = 'q8', device = 'wasm' } = options;

  console.log(`Fetching ${modelId} (dtype=${dtype}, device=${device})...`);
  console.log(`Cache directory: ${SRC_MODELS}`);

  // Force the exact dtype mapping Transformers.js expects for this model.
  // For whisper, the pipeline requests encoder_model and decoder_model_merged.
  const whisperDtype = device === 'webgpu'
    ? { encoder_model: 'fp32', decoder_model_merged: 'q4' }
    : dtype;

  // Import the model to trigger downloads. We only need the config/weights,
  // not a working inference session (onnxruntime-node might not be installed).
  // AutoModel.from_pretrained will download all files into env.cacheDir.
  try {
    await AutoModel.from_pretrained(modelId, {
      dtype: whisperDtype,
      config: { model_type: 'whisper' }, // whisper pipelines expect this
      // return_path makes it skip session creation but still download files
      return_path: true,
    });
    console.log(`✓ Model files downloaded for ${modelId}`);
  } catch (err) {
    // We expect this to fail at the session-creation step if onnxruntime-node is absent.
    // The downloads have already happened by then.
    if (!err.message.includes('onnxruntime') && !err.message.includes('ORT')) {
      console.error(`✗ Unexpected error during download: ${err.message}`);
      throw err;
    }
    console.log(`✓ Model weights downloaded (session creation skipped: ${err.message})`);
  }

  // Also fetch tokenizer/processor files used by the pipeline
  try {
    await AutoTokenizer.from_pretrained(modelId);
    console.log(`✓ Tokenizer files downloaded`);
  } catch (err) {
    console.warn(`Tokenizer fetch warning: ${err.message}`);
  }
  try {
    await AutoProcessor.from_pretrained(modelId);
    console.log(`✓ Processor files downloaded`);
  } catch (err) {
    console.warn(`Processor fetch warning: ${err.message}`);
  }

  // List what we got
  const { readdirSync, statSync } = await import('node:fs');
  function listFiles(dir, prefix = '') {
    if (!readdirSync(dir, { withFileTypes: true }).length) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        listFiles(full, `${prefix}${entry.name}/`);
      } else {
        const size = statSync(full).size;
        console.log(`  ${prefix}${entry.name}  (${formatBytes(size)})`);
      }
    }
  }
  const modelDir = join(SRC_MODELS, modelId);
  if (readdirSync(modelDir, { withFileTypes: true }).length) {
    console.log('\nSaved under src/models/:');
    listFiles(modelDir);
  }
}

function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

// CLI
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: npm run model:fetch <model-id> [--dtype q8|fp32] [--device wasm|webgpu]');
  console.error('Example: npm run model:fetch onnx-community/whisper-tiny');
  process.exit(1);
}

const modelId = args[0];
const dtype = args.includes('--dtype') ? args[args.indexOf('--dtype') + 1] : 'q8';
const device = args.includes('--device') ? args[args.indexOf('--device') + 1] : 'wasm';

fetchModel(modelId, { dtype, device })
  .then(() => console.log('\nDone! Run `npm run build` to copy into dist/'))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });