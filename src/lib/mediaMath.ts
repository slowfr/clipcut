export type RotationAngle = 0 | 90 | 180 | 270;

export type ResolutionPreset = 'original' | '1080' | '720' | '480' | '360';

export interface EditSettings {
  start: number;
  end: number;
  mute: boolean;
  rotate: RotationAngle;
  resolution: ResolutionPreset;
  targetSizeMb: number | null;
}

export interface VideoMetadata {
  name: string;
  sizeBytes: number;
  durationSec: number;
  displayWidth: number;
  displayHeight: number;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
  audioChannels: number;
  audioSampleRate: number;
  frameRate: number | null;
}

export interface BitratePlan {
  targetBytes: number;
  videoBps: number;
  audioBps: number;
  totalBps: number;
  isTooSmall: boolean;
}

export const MIN_TRIM_GAP_SEC = 0.1;
export const BYTES_PER_MB = 1_000_000;
export const MIN_VIDEO_BPS = 60_000;
export const MIN_AUDIO_BPS = 32_000;
export const MAX_AUDIO_BPS = 128_000;

export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalCentis = Math.round(safe * 100);
  const centis = totalCentis % 100;
  const totalSecs = Math.floor(totalCentis / 100);
  const secs = totalSecs % 60;
  const totalMins = Math.floor(totalSecs / 60);
  const mins = totalMins % 60;
  const hours = Math.floor(totalMins / 60);

  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad2(mins)}:${pad2(secs)}.${pad2(centis)}`;
  }
  return `${pad2(mins)}:${pad2(secs)}.${pad2(centis)}`;
}

export function parseTimecode(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = trimmed.split(':');
  if (parts.length !== 2 && parts.length !== 3) return null;

  if (parts.length === 2) {
    const [mStr, sStr] = parts;
    if (!/^\d+$/.test(mStr) || !/^\d+(\.\d+)?$/.test(sStr)) return null;
    const m = Number(mStr);
    const s = Number(sStr);
    if (s >= 60) return null;
    return m * 60 + s;
  }

  const [hStr, mStr, sStr] = parts;
  if (!/^\d+$/.test(hStr) || !/^\d+$/.test(mStr) || !/^\d+(\.\d+)?$/.test(sStr)) {
    return null;
  }
  const h = Number(hStr);
  const m = Number(mStr);
  const s = Number(sStr);
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

export function clampTrimRange(
  start: number,
  end: number,
  duration: number,
  minGap = MIN_TRIM_GAP_SEC
): { start: number; end: number } {
  if (!Number.isFinite(duration) || duration <= 0) {
    return { start: 0, end: 0 };
  }
  const gap = Math.min(minGap, duration);
  const safeStart = Math.max(0, Math.min(start, duration - gap));
  const safeEnd = Math.min(duration, Math.max(end, safeStart + gap));
  return {
    start: Math.round(safeStart * 1000) / 1000,
    end: Math.round(safeEnd * 1000) / 1000,
  };
}

export function isTrimOnly(settings: EditSettings): boolean {
  return (
    !settings.mute &&
    settings.rotate === 0 &&
    settings.resolution === 'original' &&
    settings.targetSizeMb === null
  );
}

export function isVideoCopyOnly(settings: EditSettings): boolean {
  return (
    settings.rotate === 0 &&
    settings.resolution === 'original' &&
    settings.targetSizeMb === null
  );
}

function makeEven(n: number): number {
  const rounded = Math.max(2, Math.round(n));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

export function computeTargetDimensions(
  displayWidth: number,
  displayHeight: number,
  rotate: RotationAngle,
  preset: ResolutionPreset
): { width: number; height: number } {
  const rotatedW = rotate === 90 || rotate === 270 ? displayHeight : displayWidth;
  const rotatedH = rotate === 90 || rotate === 270 ? displayWidth : displayHeight;

  if (preset === 'original') {
    return { width: makeEven(rotatedW), height: makeEven(rotatedH) };
  }

  const maxShortEdge = Number(preset);
  const shortEdge = Math.min(rotatedW, rotatedH);
  if (shortEdge <= maxShortEdge) {
    return { width: makeEven(rotatedW), height: makeEven(rotatedH) };
  }

  const scale = maxShortEdge / shortEdge;
  return {
    width: makeEven(rotatedW * scale),
    height: makeEven(rotatedH * scale),
  };
}

// About 0.035 bits per pixel per frame at 30 fps is the floor below which encoders overshoot.
export function fitDimensionsToBitrate(
  width: number,
  height: number,
  videoBps: number
): { width: number; height: number } {
  const scale = Math.sqrt(videoBps / (0.035 * 30) / (width * height));
  if (scale >= 1) return { width, height };
  return { width: makeEven(width * scale), height: makeEven(height * scale) };
}

export interface AudioFormatTarget {
  numberOfChannels: number;
  sampleRate: number;
}

export function getAudioTargetCandidates(
  sourceChannels: number,
  sourceSampleRate: number
): AudioFormatTarget[] {
  const seen = new Set<string>();
  const out: AudioFormatTarget[] = [];
  const push = (numberOfChannels: number, sampleRate: number) => {
    const ch = Math.max(1, Math.min(8, Math.round(numberOfChannels)));
    const sr = Math.round(sampleRate);
    if (sr <= 0) return;
    const key = `${ch}:${sr}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ numberOfChannels: ch, sampleRate: sr });
    }
  };

  if (sourceChannels >= 1 && sourceSampleRate > 0) {
    push(sourceChannels, sourceSampleRate);
  }
  const downmix = sourceChannels >= 2 ? 2 : 1;
  push(downmix, 48_000);
  push(1, 48_000);
  push(downmix, 44_100);
  return out;
}

export function canCopyAudioUnderTarget(params: {
  isMp4Compatible: boolean;
  targetSizeMb: number | null;
  sourceAudioBps: number | null;
  durationSec: number;
}): boolean {
  const { isMp4Compatible, targetSizeMb, sourceAudioBps, durationSec } = params;
  if (!isMp4Compatible) return false;
  if (targetSizeMb === null) return true;
  if (!sourceAudioBps || !Number.isFinite(sourceAudioBps) || sourceAudioBps <= 0) {
    return false;
  }

  const targetBytes = Math.max(10_000, Math.floor(targetSizeMb * BYTES_PER_MB));
  const containerOverhead = Math.min(targetBytes * 0.2, targetBytes * 0.08 + 16_000);
  const usableBytes = Math.max(1_000, targetBytes - containerOverhead);
  const estimatedAudioBytes = (sourceAudioBps * Math.max(0.1, durationSec)) / 8;

  // Only keep original audio stream when it leaves at least 65% of usable budget for video.
  return estimatedAudioBytes <= usableBytes * 0.35;
}

export function computeBitratePlan(params: {
  targetSizeMb: number;
  durationSec: number;
  hasAudio: boolean;
  attempt: 1 | 2;
  reservedAudioBps?: number;
  previousOutputBytes?: number;
  previousVideoBps?: number;
}): BitratePlan {
  const {
    targetSizeMb,
    durationSec,
    hasAudio,
    attempt,
    reservedAudioBps,
    previousOutputBytes,
    previousVideoBps,
  } = params;

  const targetBytes = Math.max(10_000, Math.floor(targetSizeMb * BYTES_PER_MB));
  const safeDuration = Math.max(0.1, durationSec);

  // Reserve 8% plus 16 KB for MP4 container boxes and rate-control overshoot.
  const containerOverhead = Math.min(targetBytes * 0.2, targetBytes * 0.08 + 16_000);
  const usableBytes = Math.max(1_000, targetBytes - containerOverhead);
  const rawTotalBps = Math.floor((usableBytes * 8) / safeDuration);

  const audioLocked = hasAudio && reservedAudioBps !== undefined && reservedAudioBps > 0;
  let audioBps = 0;
  if (audioLocked) {
    audioBps = Math.round(reservedAudioBps);
  } else if (hasAudio) {
    const preferredAudio = Math.min(MAX_AUDIO_BPS, Math.floor(rawTotalBps * 0.16));
    audioBps = Math.max(MIN_AUDIO_BPS, preferredAudio);
    if (audioBps >= rawTotalBps * 0.5) {
      audioBps = Math.max(16_000, Math.floor(rawTotalBps * 0.35));
    }
  }

  let videoBps = Math.max(MIN_VIDEO_BPS, rawTotalBps - audioBps);

  if (attempt === 2 && previousOutputBytes && previousOutputBytes > targetBytes) {
    const ratio = (targetBytes / previousOutputBytes) * 0.84;
    const prevVideo = previousVideoBps ?? videoBps;
    videoBps = Math.max(24_000, Math.floor(Math.min(prevVideo, videoBps) * ratio));
    if (hasAudio && !audioLocked) {
      audioBps = Math.max(24_000, Math.floor(audioBps * Math.max(0.5, ratio)));
    }
  }

  const isTooSmall = rawTotalBps < MIN_VIDEO_BPS + (hasAudio ? Math.min(audioBps, MIN_AUDIO_BPS) : 0);

  return {
    targetBytes,
    videoBps,
    audioBps,
    totalBps: videoBps + audioBps,
    isTooSmall,
  };
}

export function buildFfmpegArgs(params: {
  inputName: string;
  outputName: string;
  start: number;
  end: number;
  mute: boolean;
  rotate: RotationAngle;
  width: number;
  height: number;
  scale: boolean;
  copyAudio: boolean;
  hasAudio: boolean;
  videoBps?: number;
  audioBps?: number;
}): string[] {
  const {
    inputName,
    outputName,
    start,
    end,
    mute,
    rotate,
    width,
    height,
    scale,
    copyAudio,
    hasAudio,
    videoBps,
    audioBps,
  } = params;

  const duration = Math.max(0.1, end - start);
  const args: string[] = [
    '-i',
    inputName,
    '-ss',
    start.toFixed(3),
    '-t',
    duration.toFixed(3),
  ];

  const filters: string[] = [];
  if (rotate === 90) filters.push('transpose=1');
  else if (rotate === 180) filters.push('transpose=1,transpose=1');
  else if (rotate === 270) filters.push('transpose=2');
  if (scale) filters.push(`scale=${width}:${height}`);

  if (filters.length > 0) {
    args.push('-vf', filters.join(','));
  }

  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p');

  if (videoBps !== undefined && videoBps > 0) {
    const k = Math.max(24, Math.round(videoBps / 1000));
    args.push('-b:v', `${k}k`, '-maxrate', `${Math.round(k * 1.15)}k`, '-bufsize', `${k * 2}k`);
  } else {
    args.push('-crf', '23');
  }

  if (mute || !hasAudio) {
    args.push('-an');
  } else if (copyAudio) {
    args.push('-c:a', 'copy');
  } else {
    const ak = Math.max(32, Math.round((audioBps ?? 96_000) / 1000));
    args.push('-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', `${ak}k`);
  }

  args.push('-movflags', '+faststart', outputName);
  return args;
}

export function buildOutputFilename(originalName: string): string {
  const base = originalName.replace(/\.[^/.]+$/, '').trim() || 'video';
  const cleaned = base.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return `${cleaned || 'video'}-clip.mp4`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1_000_000) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

export function formatResolutionLabel(preset: ResolutionPreset): string {
  if (preset === 'original') return 'Original';
  return `${preset}p`;
}

export function parseTargetSizeMb(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return NaN;
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val <= 0) return NaN;
  return val;
}

export function describeDiscardReason(reason: string, trackType: string): string {
  const label = trackType === 'audio' ? 'audio track' : 'video track';
  switch (reason) {
    case 'unknown_source_codec':
      return `This file's ${label} uses a codec that this browser tool cannot read.`;
    case 'undecodable_source_codec':
      return `This browser cannot decode the file's ${label}. Try Chrome, Edge, or Safari, or convert the source file first.`;
    case 'no_encodable_target_codec':
      return `This browser cannot encode a compatible MP4 ${label}.`;
    case 'cannot_copy':
      return `This file's ${label} cannot be stream-copied directly into MP4.`;
    case 'max_track_count_reached':
    case 'max_track_count_of_type_reached':
      return `The MP4 container could not hold this ${label}.`;
    default:
      return `The ${label} could not be included in the output file.`;
  }
}
