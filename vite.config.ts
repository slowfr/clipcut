import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';

const FFMPEG_CORE_FILES = ['ffmpeg-core.js', 'ffmpeg-core.wasm'] as const;

function ffmpegCorePlugin(basePath: string): Plugin {
  const coreDir = path.resolve(__dirname, 'node_modules/@ffmpeg/core/dist/esm');
  const normalizedBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const urlPrefix = `${normalizedBase}ffmpeg/`;

  return {
    name: 'ffmpeg-core-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0] ?? '';
        if (!rawUrl.startsWith(urlPrefix)) {
          next();
          return;
        }
        const fileName = rawUrl.slice(urlPrefix.length);
        if (!FFMPEG_CORE_FILES.includes(fileName as (typeof FFMPEG_CORE_FILES)[number])) {
          next();
          return;
        }
        const filePath = path.join(coreDir, fileName);
        if (!fs.existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader(
          'Content-Type',
          fileName.endsWith('.wasm') ? 'application/wasm' : 'application/javascript'
        );
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle(error?: Error): void {
      if (error) return;
      const distFfmpeg = path.resolve(__dirname, 'dist/ffmpeg');
      if (!fs.existsSync(coreDir)) return;
      fs.mkdirSync(distFfmpeg, {recursive: true});
      for (const fileName of FFMPEG_CORE_FILES) {
        const src = path.join(coreDir, fileName);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(distFfmpeg, fileName));
        }
      }
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '');
  const basePath = env.VITE_BASE_PATH || process.env.VITE_BASE_PATH || '/';
  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      ffmpegCorePlugin(basePath),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    // Exclude @ffmpeg packages so Vite does not break dynamic module worker loading.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
      exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/core'],
    },
    worker: {
      format: 'es',
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
