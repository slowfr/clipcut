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
import {
  computeBitratePlan,
  computeTargetDimensions,
  fitDimensionsToBitrate,
  describeDiscardReason,
  type EditSettings,
  isTrimOnly,
  isVideoCopyOnly,
  type VideoMetadata,
} from './mediaMath';

export interface ProcessResult {
  blob: Blob;
  url: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  mode: 'copy' | 'transcode';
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
  mode: 'copy' | 'transcode';
  videoCodec: VideoCodec | null;
  audioCodec: AudioCodec | null;
  videoCopyPossible: boolean;
  audioCopyPossible: boolean;
  videoBitrateMode: 'constant' | 'variable';
  audioBitrateMode: 'constant' | 'variable';
}

export async function checkCodecSupport(
  file: File,
  settings: EditSettings
): Promise<CodecPreflight> {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      return {
        supported: false,
        reason: 'This file does not contain a video track.',
        mode: 'transcode',
        videoCodec: null,
        audioCodec: null,
        videoCopyPossible: false,
        audioCopyPossible: false,
        videoBitrateMode: 'variable',
        audioBitrateMode: 'variable',
      };
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    const keepAudio = Boolean(audioTrack && !settings.mute);

    const [
      srcVideoCodec,
      srcAudioCodec,
      displayWidth,
      displayHeight,
      audioChannels,
      audioSampleRate,
    ] = await Promise.all([
      videoTrack.getCodec(),
      audioTrack ? audioTrack.getCodec() : Promise.resolve(null),
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
      audioTrack ? audioTrack.getNumberOfChannels() : Promise.resolve(2),
      audioTrack ? audioTrack.getSampleRate() : Promise.resolve(48000),
    ]);

    const videoCopyPossible = Boolean(
      isVideoCopyOnly(settings) && srcVideoCodec && MP4_VIDEO_CODECS.has(srcVideoCodec)
    );
    const audioCopyPossible = Boolean(
      !keepAudio ||
        (srcAudioCodec &&
          MP4_AUDIO_CODECS.has(srcAudioCodec) &&
          settings.targetSizeMb === null)
    );

    if (videoCopyPossible && audioCopyPossible) {
      return {
        supported: true,
        mode: 'copy',
        videoCodec: srcVideoCodec as VideoCodec,
        audioCodec: (keepAudio ? srcAudioCodec : null) as AudioCodec | null,
        videoCopyPossible: true,
        audioCopyPossible: true,
        videoBitrateMode: 'variable',
        audioBitrateMode: 'variable',
      };
    }

    if (!hasWebCodecsSupport()) {
      const hint = isTrimOnly(settings)
        ? 'This file cannot be stream-copied directly into MP4, and your browser does not support WebCodecs to re-encode it.'
        : 'Your browser does not support WebCodecs, which is required to re-encode, rotate, resize, or compress video.';
      return {
        supported: false,
        reason: `${hint} Try a current version of Chrome, Edge, or Safari.`,
        mode: 'transcode',
        videoCodec: null,
        audioCodec: null,
        videoCopyPossible,
        audioCopyPossible,
        videoBitrateMode: 'variable',
        audioBitrateMode: 'variable',
      };
    }

    const canDecodeVideo = await videoTrack.canDecode();
    if (!canDecodeVideo) {
      return {
        supported: false,
        reason: `This browser cannot decode the video codec (${srcVideoCodec ?? 'unknown'}) in this file.`,
        mode: 'transcode',
        videoCodec: null,
        audioCodec: null,
        videoCopyPossible,
        audioCopyPossible,
        videoBitrateMode: 'variable',
        audioBitrateMode: 'variable',
      };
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
      return {
        supported: false,
        reason: `This browser cannot encode an MP4 video track at ${dims.width}x${dims.height}.`,
        mode: 'transcode',
        videoCodec: null,
        audioCodec: null,
        videoCopyPossible,
        audioCopyPossible,
        videoBitrateMode: 'variable',
        audioBitrateMode: 'variable',
      };
    }

    let videoBitrateMode: 'constant' | 'variable' = 'variable';
    if (settings.targetSizeMb !== null) {
      const plan = computeBitratePlan({
        targetSizeMb: settings.targetSizeMb,
        durationSec: Math.max(0.1, settings.end - settings.start),
        hasAudio: keepAudio,
        attempt: 1,
      });
      const cbrOk = await canEncodeVideo(encodableVideoCodec, {
        width: dims.width,
        height: dims.height,
        quality: new Quality({ bitrate: plan.videoBps, bitrateMode: 'constant' }),
      });
      videoBitrateMode = cbrOk ? 'constant' : 'variable';
    }

    let encodableAudioCodec: AudioCodec | null = null;
    let audioBitrateMode: 'constant' | 'variable' = 'variable';

    if (keepAudio && audioTrack) {
      if (audioCopyPossible && srcAudioCodec) {
        encodableAudioCodec = srcAudioCodec;
      } else {
        const canDecodeAudio = await audioTrack.canDecode();
        if (!canDecodeAudio) {
          return {
            supported: false,
            reason: `This browser cannot decode the audio track (${srcAudioCodec ?? 'unknown'}). Enable Mute if you want to export video only.`,
            mode: 'transcode',
            videoCodec: encodableVideoCodec,
            audioCodec: null,
            videoCopyPossible,
            audioCopyPossible,
            videoBitrateMode,
            audioBitrateMode,
          };
        }

        if (typeof window.AudioEncoder !== 'function') {
          return {
            supported: false,
            reason: 'This browser cannot re-encode audio tracks with WebCodecs. Enable Mute to export video only.',
            mode: 'transcode',
            videoCodec: encodableVideoCodec,
            audioCodec: null,
            videoCopyPossible,
            audioCopyPossible,
            videoBitrateMode,
            audioBitrateMode,
          };
        }

        encodableAudioCodec = await getFirstEncodableAudioCodec(PREFERRED_AUDIO_CODECS, {
          numberOfChannels: audioChannels,
          sampleRate: audioSampleRate,
        });

        if (!encodableAudioCodec) {
          return {
            supported: false,
            reason: 'This browser cannot encode a compatible MP4 audio track. Enable Mute to export video only.',
            mode: 'transcode',
            videoCodec: encodableVideoCodec,
            audioCodec: null,
            videoCopyPossible,
            audioCopyPossible,
            videoBitrateMode,
            audioBitrateMode,
          };
        }

        if (settings.targetSizeMb !== null) {
          const plan = computeBitratePlan({
            targetSizeMb: settings.targetSizeMb,
            durationSec: Math.max(0.1, settings.end - settings.start),
            hasAudio: true,
            attempt: 1,
          });
          const cbrAudioOk = await canEncodeAudio(encodableAudioCodec, {
            numberOfChannels: audioChannels,
            sampleRate: audioSampleRate,
            quality: new Quality({ bitrate: plan.audioBps, bitrateMode: 'constant' }),
          });
          audioBitrateMode = cbrAudioOk ? 'constant' : 'variable';
        }
      }
    }

    return {
      supported: true,
      mode: 'transcode',
      videoCodec: encodableVideoCodec,
      audioCodec: encodableAudioCodec,
      videoCopyPossible,
      audioCopyPossible,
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

    if (settings.targetSizeMb !== null) {
      const plan = computeBitratePlan({
        targetSizeMb: settings.targetSizeMb,
        durationSec: trimDuration,
        hasAudio: keepAudio,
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
        audioOptions = {
          forceTranscode: true,
          codec: preflight.audioCodec ?? undefined,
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
              quality: new Quality({ quality: 'high' }),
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
  let preflight = await checkCodecSupport(file, settings);

  if (!preflight.supported) {
    throw new Error(preflight.reason ?? 'This file or browser is not supported.');
  }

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

  let retried = false;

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

  // Verify the written MP4 by reading its real container metadata back.
  const verifyInput = new Input({
    source: new BlobSource(run.blob),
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
    blob: run.blob,
    url: URL.createObjectURL(run.blob),
    sizeBytes: run.blob.size,
    durationSec: outDuration,
    width: outWidth,
    height: outHeight,
    hasAudio: outHasAudio,
    mode: run.mode,
    videoCodec: outVideoCodec,
    audioCodec: outAudioCodec,
    retried,
    targetBytes: run.targetBytes,
    metTarget: run.targetBytes === null ? true : run.blob.size <= run.targetBytes,
  };
}
