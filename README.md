<div align="center">

<img src="assets/logo.png" width="160" alt="LiveSub AI logo" />

# LiveSub AI

**Real-time AI subtitles and translation for any film or video in Chrome.**

Works on YouTube, Netflix, streaming sites, embedded iframe players, live streams, and fullscreen video.

[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](#)
[![No build server](https://img.shields.io/badge/runs-100%25%20in%20your%20browser-10B981)](#privacy)
[![License](https://img.shields.io/badge/license-see%20repo-lightgrey)](#)

</div>

---

## Why it's different

- **Three engines, one extension** — pick whatever fits the moment: instant subtitle files, a free offline AI, or a cloud API.
- **Models are downloaded once and saved** — the local Whisper weights are persisted in the extension's own storage, so later sessions load from disk instead of re-downloading hundreds of megabytes.
- **Fullscreen everywhere** — a Shadow DOM overlay is injected into fullscreen containers, cross-origin `<iframe>` players, and native `<video>` fullscreen.
- **No backend** — no account, no server, no tracking. Your audio and API keys never touch anything but the provider you choose.

## The three modes

| Mode | What it does | Needs a key? |
| --- | --- | --- |
| **Web Subs** | Detects the movie/series (even `S01E02`) from the tab, finds its IMDb ID, searches OpenSubtitles, and syncs the `.srt` to the playing `<video>` — with `±0.5s / ±2s` offset, FPS-drift fix, `G`/`H` hotkeys, and local `.srt`/`.vtt` upload. | No |
| **Free Local AI** | Runs Whisper (`tiny` or `base`) inside the browser via **WebGPU**, falling back to **WASM**. Translates to English offline, or to 40+ languages through Chrome's on-device Translator and a free fallback. | No |
| **Cloud AI** | Google **Gemini** (`gemini-3.8-flash`, auto-failover to Flash-Lite), **Groq** (`whisper-large-v3-turbo` + `llama-3.1-8b-instant`), or any **OpenAI-compatible** endpoint (including your own local server). | Yes |

## Install (Chrome / Edge / Brave)

```bash
git clone https://github.com/ZICKOr/subtitles-extension.git
cd subtitles-extension
npm install
npm run build
```

1. Open `chrome://extensions/`
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select the **`dist`** folder.
4. Pin **LiveSub AI** to the toolbar.

## Use it

1. Open a tab playing a movie, anime, or video.
2. Click the **LiveSub AI** icon.
3. Pick your **Subtitle Language** (40+ presets, or *Other* to type any language).
4. Choose **Web Subs**, **Free Local**, or **Cloud AI** (paste your key if needed).
5. Press **Start Live AI Subtitles**. Subtitles stay visible in fullscreen — drag them to reposition.

## Local models: downloaded once, then loaded from disk

The Free Local engine needs Whisper weights (~40 MB for *tiny*, ~75 MB for *base*). Instead of relying on the browser's evictable HTTP cache, the extension saves every model file into its **own persistent storage**:

- **First run** — files stream in and are written to the extension's storage folder: `Downloading Whisper model (42%)… it is kept on this device for next time`.
- **Every later run** — files are read straight from disk: `Loading saved Whisper model from this device (98%)…`. No network traffic, works offline.
- **Manage them** — the *Free Local* panel lists every saved model with its size, lets you switch models, has a **Download & save** button so you can fetch the model before you start watching, and lets you delete a saved copy to reclaim space.
- Storage is marked persistent (`unlimitedStorage` + `navigator.storage.persist()`), so Chrome will not silently evict the weights under disk pressure.

### Optional: ship a model inside the extension

To make the extension work with **zero downloads ever** (e.g. for offline machines), pre-bundle a model into the extension folder:

```bash
npm run model:fetch onnx-community/whisper-tiny
npm run build
```

This stores the files under `src/models/<model-id>/...`, and `npm run build` copies them to `dist/models/`. At runtime the extension detects the bundled model and loads it directly — the UI shows *“bundled with the extension”*.

> The browser cannot write to an installed extension's folder at runtime (that folder is read-only), so "saved models" live in the extension's persistent storage; the `src/models/` route is how you put them in the extension folder itself.

## Development

```bash
npm run build   # bundle src/ -> dist/ (also regenerates icons and assets/logo.png)
npm test        # unit tests (Node test runner, no browser needed)
npm run model:fetch <model-id>   # optional: pre-bundle a Whisper model
```

### Project structure

```
src/
  manifest.json          Chrome MV3 manifest
  background.js          service worker: capture lifecycle, web-subs search, model manager
  offscreen.js           audio capture + Whisper pipeline host
  content.js             Shadow DOM subtitle overlay / TextTrack sync
  popup.html/js/css      toolbar UI (modes, settings, saved models)
  audio-processor.js     AudioWorklet -> 16 kHz PCM frames
  engines/
    local.js             Transformers.js Whisper (WebGPU -> WASM) + translation
    cloud.js             Gemini / Groq / OpenAI providers
    websubs.js           OpenSubtitles search, SRT/VTT/ASS parsing
    wav.js               WAV encoding + VAD speech chunker
  shared/
    model-store.js       persistent OPFS model cache + bundled-model detection
    constants.js         message types, languages, defaults
    storage.js           chrome.storage settings
scripts/
  fetch-model.mjs        downloads a model into src/models/ for offline shipping
tests/unit.test.mjs      parser, chunker, model-store tests
assets/logo.svg|png      logo
```

## Privacy

- **Web Subs** talks only to subtitle search/download endpoints.
- **Free Local** runs entirely on-device; model weights come from the Hugging Face CDN once, then never again.
- **Cloud AI** sends audio only to the provider you select. API keys are stored in `chrome.storage.local` and are never sent anywhere else.

No analytics, no telemetry, no accounts.

## Troubleshooting

- **“Cannot display subtitles on this browser page”** — Chrome internal pages (`chrome://`, `edge://`, the Web Store) cannot be captured. Use a normal video tab.
- **Local mode is slow on first start** — WebGPU is used when available, otherwise WASM. The first run also downloads the model; later runs load from disk.
- **Subtitles out of sync** — use the `±` buttons or `G` / `H`; for 23.976 ↔ 25 fps drift pick the matching FPS fix.
- **Cloud mode errors** — check the API key, quota, and model name in the Cloud panel.

<div align="center">
<sub>Built for people who just want the subtitles to work.</sub>
</div>
