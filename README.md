# Clipcut

Static video trimmer and compressor built with Vite, React, TypeScript, and Mediabunny (WebCodecs). Runs locally in the browser with no server, no uploads, no ads, no accounts, and no analytics.

## Features

- Drop or pick one video file (MP4, MOV, WebM, or MKV) and export MP4.
- Video preview with live rotation preview and trim-range playback.
- Two draggable touch-friendly and keyboard-accessible trim handles, plus typed start and end times.
- Mute, clockwise rotation (0, 90, 180, 270), resolution downscaling, and optional target size in MB.
- Target size computes bitrate from the trimmed duration and retries once at a lower bitrate if the first output is over target.
- Progress bar with cancel.
- Trim-only exports copy streams directly without re-encoding.
- Codec preflight checks show plain messages when the file or browser is unsupported, and audio is never silently dropped.

## Local development

```bash
npm ci
npm run dev
```

## Typecheck, test, and build

```bash
npm run lint
npx tsx --test src/lib/mediaMath.test.ts
VITE_BASE_PATH=/your-repo-name/ npm run build
```

Set `VITE_BASE_PATH` to the GitHub Pages subpath (including leading and trailing slashes) so generated asset URLs resolve under `https://<username>.github.io/<repo-name>/`. Leave it unset or `/` when hosting at a domain root.

## Deploy to GitHub Pages

1. Push this repository (including `package-lock.json` and `.github/workflows/deploy.yml`) to GitHub with `main` as the default branch.
2. In your repository on GitHub, open **Settings > Pages**.
3. Under **Build and deployment > Source**, select **GitHub Actions**.
4. Push to `main` (or trigger **Actions > Deploy to GitHub Pages > Run workflow**). The workflow runs `npm ci`, `npm run lint`, builds with `VITE_BASE_PATH=/${{ github.event.repository.name }}/`, uploads `./dist`, and deploys via the official GitHub Pages actions.

## Browser requirements and audio fallbacks

Exports run through four ordered paths without overlapping:

1. Direct stream copy when trimming without re-encoding.
2. Native WebCodecs video encoding, copying compatible source audio when it fits the target budget, or resampling/downmixing to standard channel layouts and sample rates (`48000` Hz, `44100` Hz) when needed.
3. Lazy `@mediabunny/aac-encoder` WASM AAC-LC polyfill (MPL-2.0 wrapper with LGPL-2.1+ encoder core), loaded only when native WebCodecs cannot encode any compatible audio track.
4. Lazy single-threaded `@ffmpeg/ffmpeg` / `@ffmpeg/core` fallback (MIT / GPL-2.0-or-later), served locally from `<VITE_BASE_PATH>/ffmpeg/` with no CDN or COOP/COEP headers required, loaded only when WebCodecs cannot handle the browser or file.

`dist/ffmpeg/ffmpeg-core.wasm` (~34 MB) is copied automatically during build and fits within GitHub Pages static asset limits.

