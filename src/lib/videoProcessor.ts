import {
  ALL_FORMATS,
  type AudioCodec,
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  canEncodeVideo,
  Conversion,
  ConversionCanceledError,
  type ConversionAudioOptions,
  type ConversionVideoOptions,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  type VideoCodec,
} from 'mediabunny';
import { ensureAacWasmEncoder } from './audioEncoders';
import { runFfmpegFallback } from './ffmpegFallback';
import {
  type AudioFormatTarget,
  canCopyAudioUnderTarget,
  computeBitratePlan,
  computeTargetDimensions,
  fitDimensionsToBitrate,
  describeDiscardReason,
  type EditSettings,
  getAudioTargetCandidates,
  isTrimOnly,
  isVideoCopyOnly,
  type VideoMetadata,
} from './mediaMath';

export type ExportEngine = 'copy' | 'webcodecs' | 'webcodecs-wasm-aac' | 'ffmpeg-wasm';

export interface ProcessResult {
  blob: Blob;
  url: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  mode: 'copy' | 'transcode';
  engine: ExportEngine;
  videoCodec: string | null;
  audioCodec: string | null;
  retried: boolean;
  targetBytes: number | null;
  metTarget: boolean;
}

export interface ProcessProgress {
  progress: number;
  label: string;
  attempt: 1 | 2;
}

const PREFERRED_VIDEO_CODECS: VideoCodec[] = ['avc', 'vp9', 'av1'];
const PREFERRED_AUDIO_CODECS: AudioCodec[] = ['aac', 'opus', 'mp3', 'flac'];

const STALL_MS = 10_000;
class StallError extends Error {}

// Some hardware encoders stop emitting frames without raising an error, so watch progress ourselves.
function executeWithStallGuard(
  conversion: Conversion,
  signal: AbortSignal,
  onAdvance: (progress: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    let last = 0;
    let since = Date.now();
    const finish = (err?: unknown) => {
      clearInterval(timer);
      signal.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve();
    };
    const stop = (err: Error) => {
      void conversion.cancel().catch(() => {});
      finish(err);
    };
    const abort = () => stop(new ConversionCanceledError());
    const timer = setInterval(() => {
      // Past 99% the muxer is writing the file and reports nothing.
      if (document.hidden || last >= 0.99) since = Date.now();
      else if (Date.now() - since > STALL_MS) stop(new StallError('Encoder stalled'));
    }, 500);
    signal.addEventListener('abort', abort, { once: true });
    conversion.onProgress = (progress) => {
      if (progress > last) {
        last = progress;
        since = Date.now();
      }
      onAdvance(progress);
    };
    conversion.execute().then(() => finish(), finish);
  });
}

const mp4Format = new Mp4OutputFormat({ fastStart: 'in-memory' });
const MP4_VIDEO_CODECS = new Set<string>(mp4Format.getSupportedVideoCodecs());
const MP4_AUDIO_CODECS = new Set<string>(mp4Format.getSupportedAudioCodecs());

export function hasWebCodecsSupport(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.VideoDecoder === 'function' &&
    typeof window.VideoEncoder === 'function'
  );
}

export async function inspectVideoFile(file: File): Promise<VideoMetadata> {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error('This file does not contain a video track.');
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    const durationSec = await input.computeDuration();
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      throw new Error('Could not read a valid duration from this video file.');
    }

    const [
      displayWidth,
      displayHeight,
      videoCodec,
      frameRateMetrics,
      audioCodec,
      audioChannels,
      audioSampleRate,
    ] = await Promise.all([
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
      videoTrack.getCodec(),
      videoTrack.computeFrameRateMetrics({ targetPacketCount: 120 }).catch(() => null),
      audioTrack ? audioTrack.getCodec() : Promise.resolve(null),
      audioTrack ? audioTrack.getNumberOfChannels() : Promise.resolve(0),
      audioTrack ? audioTrack.getSampleRate() : Promise.resolve(0),
    ]);

    return {
      name: file.name,
      sizeBytes: file.size,
      durationSec,
      displayWidth,
      displayHeight,
      videoCodec,
      audioCodec,
      hasAudio: Boolean(audioTrack),
      audioChannels,
      audioSampleRate,
      frameRate: frameRateMetrics?.bestGuessFrameRate ?? null,
    };
  } catch (err) {
    if (err instanceof Error && err.message.includes('video track')) {
      throw err;
    }
    if (err instanceof Error && err.message.includes('duration')) {
      throw err;
    }
    throw new Error(
      'This file format is not supported or the file could not be read. Try an MP4, MOV, WebM, or MKV video.'
    );
  } finally {
    input.dispose();
  }
}

export interface CodecPreflight {
  supported: boolean;
  reason?: string;
  fallbackToFfmpeg: boolean;
  mode: 'copy' | 'transcode';
  engine: ExportEngine;
  videoCodec: VideoCodec | null;
  audioCodec: AudioCodec | null;
  audioTarget: AudioFormatTarget | null;
  sourceAudioChannels: number;
  sourceAudioSampleRate: number;
  sourceAudioBps: number | null;
  audioCopyCompatible: boolean;
  videoCopyPossible: boolean;
  audioCopyPossible: boolean;
  reservedAudioBps?: number;
  videoBitrateMode: 'constant' | 'variable';
  audioBitrateMode: 'constant' | 'variable';
}

async function resolveSourceAudioBitrate(
  audioTrack: Awaited<ReturnType<Input['getPrimaryAudioTrack']>>
): Promise<number | null> {
  if (!audioTrack) return null;
  const avg = await audioTrack.getAverageBitrate().catch(() => null);
  if (avg && Number.isFinite(avg) && avg > 0) return avg;
  const peak = await audioTrack.getBitrate().catch(() => null);
  if (peak && Number.isFinite(peak) && peak > 0) return peak;
  const stats = await audioTrack.computePacketStats(120).catch(() => null);
  if (stats && Number.isFinite(stats.averageBitrate) && stats.averageBitrate > 0) {
    return stats.averageBitrate;
  }
  return null;
}

function makeUnsupported(
  base: Pick<
    CodecPreflight,
    | 'sourceAudioChannels'
    | 'sourceAudioSampleRate'
    | 'sourceAudioBps'
    | 'audioCopyCompatible'
    | 'videoCopyPossible'
    | 'audioCopyPossible'
  >,
  reason: string,
  fallbackToFfmpeg: boolean,
  videoCodec: VideoCodec | null = null,
  videoBitrateMode: 'constant' | 'variable' = 'variable'
): CodecPreflight {
  return {
    supported: false,
    reason,
    fallbackToFfmpeg,
    mode: 'transcode',
    engine: fallbackToFfmpeg ? 'ffmpeg-wasm' : 'webcodecs',
    videoCodec,
    audioCodec: null,
    audioTarget: null,
    ...base,
    videoBitrateMode,
    audioBitrateMode: 'variable',
  };
}

async function pickAudioEncoder(params: {
  codecs: AudioCodec[];
  candidates: AudioFormatTarget[];
  targetBps?: number;
}): Promise<{
  codec: AudioCodec;
  target: AudioFormatTarget;
  bitrateMode: 'constant' | 'variable';
} | null> {
  const { codecs, candidates, targetBps } = params;
  for (const target of candidates) {
    const codec = await getFirstEncodableAudioCodec(codecs, {
      numberOfChannels: target.numberOfChannels,
      sampleRate: target.sampleRate,
      ...(targetBps !== undefined
        ? { quality: new Quality({ bitrate: targetBps, bitrateMode: 'variable' }) }
        : {}),
    });
    if (!codec) continue;

    let bitrateMode: 'constant' | 'variable' = 'variable';
    if (targetBps !== undefined) {
      const cbrOk = await canEncodeAudio(codec, {
        numberOfChannels: target.numberOfChannels,
        sampleRate: target.sampleRate,
        quality: new Quality({ bitrate: targetBps, bitrateMode: 'constant' }),
      });
      bitrateMode = cbrOk ? 'constant' : 'variable';
    }
    return { codec, target, bitrateMode };
  }
  return null;
}

export async function checkCodecSupport(
  file: File,
  settings: EditSettings,
  onStatus?: (label: string) => void
): Promise<CodecPreflight> {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      return makeUnsupported(
        {
          sourceAudioChannels: 0,
          sourceAudioSampleRate: 0,
          sourceAudioBps: null,
          audioCopyCompatible: false,
          videoCopyPossible: false,
          audioCopyPossible: false,
        },
        'This file does not contain a video track.',
        false
      );
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    const keepAudio = Boolean(audioTrack && !settings.mute);
    const trimDuration = Math.max(0.1, settings.end - settings.start);

    const [
      srcVideoCodec,
      srcAudioCodec,
      displayWidth,
      displayHeight,
      audioChannels,
      audioSampleRate,
      sourceAudioBps,
    ] = await Promise.all([
      videoTrack.getCodec(),
      audioTrack ? audioTrack.getCodec() : Promise.resolve(null),
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
      audioTrack ? audioTrack.getNumberOfChannels() : Promise.resolve(0),
      audioTrack ? audioTrack.getSampleRate() : Promise.resolve(0),
      resolveSourceAudioBitrate(audioTrack),
    ]);

    const audioCopyCompatible = Boolean(
      keepAudio && srcAudioCodec && MP4_AUDIO_CODECS.has(srcAudioCodec)
    );
    const videoCopyPossible = Boolean(
      isVideoCopyOnly(settings) && srcVideoCodec && MP4_VIDEO_CODECS.has(srcVideoCodec)
    );
    // Tier 2a: Copy MP4-compatible audio even with a target size when it leaves budget for video.
    const audioCopyPossible =
      !keepAudio ||
      canCopyAudioUnderTarget({
        isMp4Compatible: audioCopyCompatible,
        targetSizeMb: settings.targetSizeMb,
        sourceAudioBps,
        durationSec: trimDuration,
      });

    const baseInfo = {
      sourceAudioChannels: audioChannels,
      sourceAudioSampleRate: audioSampleRate,
      sourceAudioBps,
      audioCopyCompatible,
      videoCopyPossible,
      audioCopyPossible,
    };

    // Tier 1: Direct stream copy (no decode, no encode, no WASM).
    if (videoCopyPossible && audioCopyPossible) {
      return {
        supported: true,
        fallbackToFfmpeg: false,
        mode: 'copy',
        engine: 'copy',
        videoCodec: srcVideoCodec as VideoCodec,
        audioCodec: (keepAudio ? srcAudioCodec : null) as AudioCodec | null,
        audioTarget: null,
        ...baseInfo,
        videoBitrateMode: 'variable',
        audioBitrateMode: 'variable',
      };
    }

    if (!hasWebCodecsSupport()) {
      const hint = isTrimOnly(settings)
        ? 'This file cannot be stream-copied directly into MP4, and your browser does not support WebCodecs to re-encode it.'
        : 'Your browser does not support WebCodecs, which is required to re-encode, rotate, resize, or compress video.';
      return makeUnsupported(baseInfo, `${hint} Try a current version of Chrome, Edge, or Safari.`, true);
    }

    const canDecodeVideo = await videoTrack.canDecode();
    if (!canDecodeVideo) {
      return makeUnsupported(
        baseInfo,
        `This browser cannot decode the video codec (${srcVideoCodec ?? 'unknown'}) in this file.`,
        true
      );
    }

    const dims = computeTargetDimensions(
      displayWidth,
      displayHeight,
      settings.rotate,
      settings.resolution
    );

    const encodableVideoCodec = await getFirstEncodableVideoCodec(PREFERRED_VIDEO_CODECS, {
      width: dims.width,
      height: dims.height,
    });
    if (!encodableVideoCodec) {
      return makeUnsupported(
        baseInfo,
        `This browser cannot encode an MP4 video track at ${dims.width}x${dims.height}.`,
        true
      );
    }

    const reservedAudioBps =
      keepAudio && audioCopyPossible && settings.targetSizeMb !== null && sourceAudioBps
        ? sourceAudioBps
        : undefined;

    let videoBitrateMode: 'constant' | 'variable' = 'variable';
    let plannedAudioBps: number | undefined;
    if (settings.targetSizeMb !== null) {
      const plan = computeBitratePlan({
        targetSizeMb: settings.targetSizeMb,
        durationSec: trimDuration,
        hasAudio: keepAudio,
        reservedAudioBps,
        attempt: 1,
      });
      plannedAudioBps = plan.audioBps;
      const cbrOk = await canEncodeVideo(encodableVideoCodec, {
        width: dims.width,
        height: dims.height,
        quality: new Quality({ bitrate: plan.videoBps, bitrateMode: 'constant' }),
      });
      videoBitrateMode = cbrOk ? 'constant' : 'variable';
    }

    let engine: ExportEngine = 'webcodecs';
    let encodableAudioCodec: AudioCodec | null = null;
    let audioTarget: AudioFormatTarget | null = null;
    let audioBitrateMode: 'constant' | 'variable' = 'variable';

    if (keepAudio && audioTrack) {
      if (audioCopyPossible && srcAudioCodec) {
        encodableAudioCodec = srcAudioCodec;
      } else {
        const canDecodeAudio = await audioTrack.canDecode();
        if (!canDecodeAudio) {
          return makeUnsupported(
            baseInfo,
            `This browser cannot decode the audio track (${srcAudioCodec ?? 'unknown'}). Enable Mute if you want to export video only.`,
            true,
            encodableVideoCodec,
            videoBitrateMode
          );
        }

        const candidates = getAudioTargetCandidates(audioChannels, audioSampleRate);
        const probeBps = plannedAudioBps ?? 96_000;

        // Tier 2b: Native WebCodecs audio encoder with automatic surround/sample-rate resampling.
        if (typeof window.AudioEncoder === 'function') {
          const nativePick = await pickAudioEncoder({
            codecs: PREFERRED_AUDIO_CODECS,
            candidates,
            targetBps: settings.targetSizeMb !== null ? probeBps : undefined,
          });
          if (nativePick) {
            encodableAudioCodec = nativePick.codec;
            audioTarget = nativePick.target;
            audioBitrateMode = nativePick.bitrateMode;
          }
        }

        // Tier 2c: Lazy WASM AAC-LC polyfill only if native WebCodecs could not encode audio.
        if (!encodableAudioCodec) {
          onStatus?.('Loading AAC audio encoder');
          const loaded = await ensureAacWasmEncoder();
          if (loaded) {
            const wasmPick = await pickAudioEncoder({
              codecs: ['aac'],
              candidates,
              targetBps: probeBps,
            });
            if (wasmPick) {
              engine = 'webcodecs-wasm-aac';
              encodableAudioCodec = wasmPick.codec;
              audioTarget = wasmPick.target;
              audioBitrateMode = 'variable';
            }
          }
        }

        if (!encodableAudioCodec) {
          return makeUnsupported(
            baseInfo,
            'This browser cannot encode a compatible MP4 audio track. Enable Mute to export video only.',
            true,
            encodableVideoCodec,
            videoBitrateMode
          );
        }
      }
    }

    return {
      supported: true,
      fallbackToFfmpeg: false,
      mode: 'transcode',
      engine,
      videoCodec: encodableVideoCodec,
      audioCodec: encodableAudioCodec,
      audioTarget,
      ...baseInfo,
      reservedAudioBps,
      videoBitrateMode,
      audioBitrateMode,
    };
  } finally {
    input.dispose();
  }
}

async function runSingleConversion(params: {
  file: File;
  settings: EditSettings;
  preflight: CodecPreflight;
  hasAudio: boolean;
  attempt: 1 | 2;
  previousOutputBytes?: number;
  previousVideoBps?: number;
  software: boolean;
  signal: AbortSignal;
  onProgress: (p: ProcessProgress) => void;
}): Promise<{
  blob: Blob;
  videoBps?: number;
  mode: 'copy' | 'transcode';
  targetBytes: number | null;
}> {
  const {
    file,
    settings,
    preflight,
    hasAudio,
    attempt,
    previousOutputBytes,
    previousVideoBps,
    software,
    signal,
    onProgress,
  } = params;

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target,
  });

  const keepAudio = hasAudio && !settings.mute;
  const trimDuration = Math.max(0.1, settings.end - settings.start);
  let chosenVideoBps: number | undefined;
  let targetBytes: number | null = null;

  let videoOptions: ConversionVideoOptions = {};
  let audioOptions: ConversionAudioOptions = settings.mute ? { discard: true } : {};

  if (preflight.mode === 'copy') {
    videoOptions = {};
    audioOptions = settings.mute ? { discard: true } : {};
  } else {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      input.dispose();
      throw new Error('This file does not contain a video track.');
    }
    const [displayWidth, displayHeight] = await Promise.all([
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
    ]);
    const dims = computeTargetDimensions(
      displayWidth,
      displayHeight,
      settings.rotate,
      settings.resolution
    );

    const resampleOpts =
      preflight.audioTarget &&
      (preflight.audioTarget.numberOfChannels !== preflight.sourceAudioChannels ||
        preflight.audioTarget.sampleRate !== preflight.sourceAudioSampleRate)
        ? {
            numberOfChannels: preflight.audioTarget.numberOfChannels,
            sampleRate: preflight.audioTarget.sampleRate,
          }
        : {};

    if (settings.targetSizeMb !== null) {
      const plan = computeBitratePlan({
        targetSizeMb: settings.targetSizeMb,
        durationSec: trimDuration,
        hasAudio: keepAudio,
        reservedAudioBps: preflight.reservedAudioBps,
        attempt,
        previousOutputBytes,
        previousVideoBps,
      });
      chosenVideoBps = plan.videoBps;
      targetBytes = plan.targetBytes;
      // On the retry, a resolution left on "Original" is lowered so the bitrate can actually fit.
      const fitted =
        attempt === 2 && settings.resolution === 'original'
          ? fitDimensionsToBitrate(dims.width, dims.height, plan.videoBps)
          : dims;

      videoOptions = {
        forceTranscode: true,
        codec: preflight.videoCodec ?? undefined,
        ...(settings.resolution !== 'original' || fitted.width !== dims.width
          ? { width: fitted.width, height: fitted.height, fit: 'contain' as const }
          : {}),
        rotate: settings.rotate,
        allowTransformationMetadata: false,
        quality: new Quality({
          bitrate: plan.videoBps,
          bitrateMode: preflight.videoBitrateMode,
        }),
      };

      if (keepAudio) {
        audioOptions = preflight.audioCopyPossible
          ? {}
          : {
              forceTranscode: true,
              codec: preflight.audioCodec ?? undefined,
              ...resampleOpts,
              quality: new Quality({
                bitrate: plan.audioBps,
                bitrateMode: preflight.audioBitrateMode,
              }),
            };
      } else {
        audioOptions = { discard: true };
      }
    } else {
      videoOptions = {
        forceTranscode: true,
        codec: preflight.videoCodec ?? undefined,
        ...(settings.resolution !== 'original'
          ? { width: dims.width, height: dims.height, fit: 'contain' as const }
          : {}),
        rotate: settings.rotate,
        allowTransformationMetadata: false,
        quality: new Quality({ quality: 'high' }),
      };

      if (keepAudio) {
        audioOptions = preflight.audioCopyPossible
          ? {}
          : {
              forceTranscode: true,
              codec: preflight.audioCodec ?? undefined,
              ...resampleOpts,
              quality:
                preflight.engine === 'webcodecs-wasm-aac'
                  ? new Quality({ bitrate: 96_000, bitrateMode: 'variable' })
                  : new Quality({ quality: 'high' }),
            };
      } else {
        audioOptions = { discard: true };
      }
    }
  }

  if (software && preflight.mode === 'transcode') {
    videoOptions.hardwareAcceleration = 'prefer-software';
  }

  if (signal.aborted) {
    input.dispose();
    throw new ConversionCanceledError();
  }

  try {
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      trim: {
        start: settings.start,
        end: settings.end,
      },
      copy:
        preflight.mode === 'copy'
          ? {
              mode: 'forced',
              shiftTolerance: Infinity,
              boundaryPolicy: 'expand',
            }
          : {
              mode: 'preferred',
              shiftTolerance: Infinity,
              boundaryPolicy: 'expand',
            },
      video: videoOptions,
      audio: audioOptions,
      showWarnings: false,
    });

    if (keepAudio) {
      const droppedAudio = conversion.discardedTracks.find(
        (d) => d.track.type === 'audio' && d.reason !== 'discarded_by_user'
      );
      if (droppedAudio) {
        throw new Error(describeDiscardReason(droppedAudio.reason, 'audio'));
      }
      const hasUtilizedAudio = conversion.utilizedTracks.some((t) => t.type === 'audio');
      if (!hasUtilizedAudio) {
        throw new Error(
          'The audio track could not be included in the output MP4. Enable Mute to export video only.'
        );
      }
    }

    if (!conversion.isValid) {
      const firstIssue = conversion.discardedTracks.find(
        (d) => d.reason !== 'discarded_by_user'
      );
      if (firstIssue) {
        throw new Error(describeDiscardReason(firstIssue.reason, firstIssue.track.type));
      }
      throw new Error('This conversion could not be started with the selected options.');
    }

    if (signal.aborted) {
      await conversion.cancel();
      throw new ConversionCanceledError();
    }

    const label =
      preflight.mode === 'copy'
        ? 'Copying streams without re-encoding'
        : software
          ? 'Encoding in software (slower)'
          : attempt === 2
          ? 'Retrying with lower bitrate'
          : 'Encoding MP4';

    onProgress({ progress: 0, label, attempt });

    await executeWithStallGuard(conversion, signal, (progress) => {
      onProgress({ progress: Math.max(0, Math.min(1, progress)), label, attempt });
    });

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('The browser produced an empty MP4 file.');
    }

    return {
      blob: new Blob([buffer], { type: 'video/mp4' }),
      videoBps: chosenVideoBps,
      mode: preflight.mode,
      targetBytes,
    };
  } finally {
    input.dispose();
  }
}

function stallMessage(err: unknown): unknown {
  return err instanceof StallError
    ? new Error(
        'The video encoder stopped responding. Try a lower resolution, close other video tabs, or use another browser.'
      )
    : err;
}

export async function processVideo(params: {
  file: File;
  metadata: VideoMetadata;
  settings: EditSettings;
  signal: AbortSignal;
  onProgress: (p: ProcessProgress) => void;
}): Promise<ProcessResult> {
  const { file, metadata, settings, signal, onProgress } = params;

  onProgress({ progress: 0, label: 'Checking codec support', attempt: 1 });
  let preflight = await checkCodecSupport(file, settings, (label) => {
    onProgress({ progress: 0, label, attempt: 1 });
  });

  let blob: Blob;
  let mode: 'copy' | 'transcode';
  let engine: ExportEngine;
  let retried = false;
  let targetBytes: number | null = null;

  if (!preflight.supported) {
    if (!preflight.fallbackToFfmpeg) {
      throw new Error(preflight.reason ?? 'This file or browser is not supported.');
    }
    // Tier 3: Single-threaded FFmpeg WASM fallback, isolated from Mediabunny.
    const fallbackRun = await runFfmpegFallback({
      file,
      metadata,
      settings,
      audioCopyCompatible: preflight.audioCopyCompatible,
      sourceAudioBps: preflight.sourceAudioBps,
      signal,
      onProgress,
    });
    blob = fallbackRun.blob;
    mode = 'transcode';
    engine = 'ffmpeg-wasm';
    retried = fallbackRun.retried;
    targetBytes = fallbackRun.targetBytes;
  } else {
    let software = false;
    const runWithFallback = async (
      extra: { attempt: 1 | 2; previousOutputBytes?: number; previousVideoBps?: number }
    ) => {
      const base = { file, settings, hasAudio: metadata.hasAudio, signal, onProgress, ...extra };
      try {
        return await runSingleConversion({ ...base, preflight, software });
      } catch (err) {
        if (!(err instanceof StallError) || software) throw stallMessage(err);
        software = true;
        // The software encoder may not offer the same codec (often no H.264), so pick again.
        const dims = computeTargetDimensions(
          metadata.displayWidth,
          metadata.displayHeight,
          settings.rotate,
          settings.resolution
        );
        const wanted = { ...dims, hardwareAcceleration: 'prefer-software' as const };
        const videoCodec = await getFirstEncodableVideoCodec(PREFERRED_VIDEO_CODECS, wanted);
        if (!videoCodec) throw stallMessage(err);
        preflight = { ...preflight, videoCodec, videoBitrateMode: 'variable' };
        try {
          return await runSingleConversion({ ...base, preflight, software });
        } catch (again) {
          throw stallMessage(again);
        }
      }
    };

    let run = await runWithFallback({ attempt: 1 });

    if (
      run.targetBytes !== null &&
      run.blob.size > run.targetBytes &&
      !signal.aborted
    ) {
      retried = true;
      run = await runWithFallback({
        attempt: 2,
        previousOutputBytes: run.blob.size,
        previousVideoBps: run.videoBps,
      });
    }

    blob = run.blob;
    mode = run.mode;
    engine = preflight.engine;
    targetBytes = run.targetBytes;
  }

  // Verify the written MP4 by reading its real container metadata back.
  const verifyInput = new Input({
    source: new BlobSource(blob),
    formats: ALL_FORMATS,
  });

  let outDuration = Math.max(0, settings.end - settings.start);
  let outWidth = metadata.displayWidth;
  let outHeight = metadata.displayHeight;
  let outHasAudio = false;
  let outVideoCodec: string | null = null;
  let outAudioCodec: string | null = null;

  try {
    outDuration = await verifyInput.computeDuration();
    const vt = await verifyInput.getPrimaryVideoTrack();
    const at = await verifyInput.getPrimaryAudioTrack();
    if (vt) {
      outWidth = await vt.getDisplayWidth();
      outHeight = await vt.getDisplayHeight();
      outVideoCodec = await vt.getCodec();
    }
    if (at) {
      outHasAudio = true;
      outAudioCodec = await at.getCodec();
    }
  } finally {
    verifyInput.dispose();
  }

  if (metadata.hasAudio && !settings.mute && !outHasAudio) {
    throw new Error(
      'Audio track was unexpectedly missing from the output MP4. Export aborted so audio is never silently dropped.'
    );
  }

  return {
    blob,
    url: URL.createObjectURL(blob),
    sizeBytes: blob.size,
    durationSec: outDuration,
    width: outWidth,
    height: outHeight,
    hasAudio: outHasAudio,
    mode,
    engine,
    videoCodec: outVideoCodec,
    audioCodec: outAudioCodec,
    retried,
    targetBytes,
    metTarget: targetBytes === null ? true : blob.size <= targetBytes,
  };
}
