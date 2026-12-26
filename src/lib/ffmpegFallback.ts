import { ConversionCanceledError } from 'mediabunny';
import {
  buildFfmpegArgs,
  canCopyAudioUnderTarget,
  computeBitratePlan,
  computeTargetDimensions,
  type EditSettings,
  fitDimensionsToBitrate,
  type VideoMetadata,
} from './mediaMath';
import type { ProcessProgress } from './videoProcessor';

function getFfmpegAssetUrls(): { coreURL: string; wasmURL: string } {
  const baseUrl = new URL(import.meta.env.BASE_URL, window.location.origin);
  return {
    coreURL: new URL('ffmpeg/ffmpeg-core.js', baseUrl).href,
    wasmURL: new URL('ffmpeg/ffmpeg-core.wasm', baseUrl).href,
  };
}

function getFileExtension(name: string): string {
  const match = name.match(/\.([a-z0-9]{1,8})$/i);
  return match ? `.${match[1].toLowerCase()}` : '.mp4';
}

export async function runFfmpegFallback(params: {
  file: File;
  metadata: VideoMetadata;
  settings: EditSettings;
  audioCopyCompatible: boolean;
  sourceAudioBps: number | null;
  signal: AbortSignal;
  onProgress: (p: ProcessProgress) => void;
}): Promise<{
  blob: Blob;
  retried: boolean;
  targetBytes: number | null;
}> {
  const {
    file,
    metadata,
    settings,
    audioCopyCompatible,
    sourceAudioBps,
    signal,
    onProgress,
  } = params;

  if (signal.aborted) {
    throw new ConversionCanceledError();
  }

  onProgress({ progress: 0, label: 'Loading FFmpeg fallback', attempt: 1 });

  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const ffmpeg = new FFmpeg();

  const onAbort = () => {
    ffmpeg.terminate();
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const inputName = `input${getFileExtension(file.name)}`;
  const outputName = 'output.mp4';
  const trimDuration = Math.max(0.1, settings.end - settings.start);
  const keepAudio = metadata.hasAudio && !settings.mute;
  const dims = computeTargetDimensions(
    metadata.displayWidth,
    metadata.displayHeight,
    settings.rotate,
    settings.resolution
  );

  const copyAudio =
    keepAudio &&
    canCopyAudioUnderTarget({
      isMp4Compatible: audioCopyCompatible,
      targetSizeMb: settings.targetSizeMb,
      sourceAudioBps,
      durationSec: trimDuration,
    });

  const reservedAudioBps = copyAudio && sourceAudioBps ? sourceAudioBps : undefined;
  let currentAttempt: 1 | 2 = 1;

  ffmpeg.on('progress', ({ progress }) => {
    const safe = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
    onProgress({
      progress: safe,
      label:
        currentAttempt === 2
          ? 'Retrying in FFmpeg with lower bitrate'
          : 'Encoding MP4 with FFmpeg',
      attempt: currentAttempt,
    });
  });

  try {
    const { coreURL, wasmURL } = getFfmpegAssetUrls();
    await ffmpeg.load({ coreURL, wasmURL }, { signal });

    if (signal.aborted) throw new ConversionCanceledError();

    const inputBytes = new Uint8Array(await file.arrayBuffer());
    await ffmpeg.writeFile(inputName, inputBytes);

    const executeAttempt = async (
      attempt: 1 | 2,
      previousOutputBytes?: number,
      previousVideoBps?: number
    ): Promise<{ blob: Blob; targetBytes: number | null; videoBps?: number }> => {
      currentAttempt = attempt;
      if (signal.aborted) throw new ConversionCanceledError();

      let targetBytes: number | null = null;
      let videoBps: number | undefined;
      let audioBps: number | undefined;
      let outDims = dims;
      let shouldScale = settings.resolution !== 'original';

      if (settings.targetSizeMb !== null) {
        const plan = computeBitratePlan({
          targetSizeMb: settings.targetSizeMb,
          durationSec: trimDuration,
          hasAudio: keepAudio,
          reservedAudioBps,
          attempt,
          previousOutputBytes,
          previousVideoBps,
        });
        targetBytes = plan.targetBytes;
        videoBps = plan.videoBps;
        audioBps = plan.audioBps;

        if (attempt === 2 && settings.resolution === 'original') {
          outDims = fitDimensionsToBitrate(dims.width, dims.height, plan.videoBps);
          if (outDims.width !== dims.width || outDims.height !== dims.height) {
            shouldScale = true;
          }
        }
      }

      const args = buildFfmpegArgs({
        inputName,
        outputName,
        start: settings.start,
        end: settings.end,
        mute: settings.mute,
        rotate: settings.rotate,
        width: outDims.width,
        height: outDims.height,
        scale: shouldScale,
        copyAudio,
        hasAudio: metadata.hasAudio,
        videoBps,
        audioBps,
      });

      onProgress({
        progress: 0,
        label:
          attempt === 2
            ? 'Retrying in FFmpeg with lower bitrate'
            : 'Encoding MP4 with FFmpeg',
        attempt,
      });

      const exitCode = await ffmpeg.exec(args, -1, { signal });
      if (signal.aborted) throw new ConversionCanceledError();
      if (exitCode !== 0) {
        throw new Error('FFmpeg could not convert this video file.');
      }

      const outData = await ffmpeg.readFile(outputName);
      if (!(outData instanceof Uint8Array) || outData.byteLength === 0) {
        throw new Error('FFmpeg produced an empty MP4 file.');
      }

      await ffmpeg.deleteFile(outputName).catch(() => {});

      const copied = new Uint8Array(outData.byteLength);
      copied.set(outData);

      return {
        blob: new Blob([copied], { type: 'video/mp4' }),
        targetBytes,
        videoBps,
      };
    };

    let run = await executeAttempt(1);
    let retried = false;

    if (run.targetBytes !== null && run.blob.size > run.targetBytes && !signal.aborted) {
      retried = true;
      run = await executeAttempt(2, run.blob.size, run.videoBps);
    }

    return {
      blob: run.blob,
      retried,
      targetBytes: run.targetBytes,
    };
  } catch (err) {
    if (signal.aborted || err instanceof ConversionCanceledError) {
      throw new ConversionCanceledError();
    }
    throw err;
  } finally {
    signal.removeEventListener('abort', onAbort);
    ffmpeg.terminate();
  }
}
