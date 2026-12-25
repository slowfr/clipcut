import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import {
  formatBytes,
  formatTimecode,
  type RotationAngle,
  type VideoMetadata,
} from '../lib/mediaMath';

interface VideoPreviewProps {
  src: string;
  metadata: VideoMetadata;
  start: number;
  end: number;
  mute: boolean;
  rotate: RotationAngle;
  currentTime: number;
  onTimeUpdate: (time: number) => void;
  onReplaceFile: () => void;
  seekRequest: { time: number; seq: number } | null;
}

export function VideoPreview({
  src,
  metadata,
  start,
  end,
  mute,
  rotate,
  currentTime,
  onTimeUpdate,
  onReplaceFile,
  seekRequest,
}: VideoPreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !seekRequest) return;
    el.currentTime = Math.max(0, Math.min(seekRequest.time, metadata.durationSec));
  }, [seekRequest, metadata.durationSec]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.currentTime < start || el.currentTime >= end) {
      el.currentTime = start;
      onTimeUpdate(start);
    }
  }, [start, end, onTimeUpdate]);

  const togglePlayback = async () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      if (el.currentTime < start || el.currentTime >= end - 0.05) {
        el.currentTime = start;
      }
      try {
        await el.play();
      } catch {
        setIsPlaying(false);
      }
    } else {
      el.pause();
    }
  };

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button') {
        return;
      }
      if (target?.getAttribute('role') === 'slider') return;
      e.preventDefault();
      void togglePlayback();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    if (!el.paused && el.currentTime >= end) {
      el.pause();
      el.currentTime = start;
      onTimeUpdate(start);
      return;
    }
    onTimeUpdate(el.currentTime);
  };

  const isQuarterTurn = rotate === 90 || rotate === 270;
  const stageClass = isQuarterTurn
    ? 'relative flex h-[300px] w-full items-center justify-center overflow-hidden bg-stage sm:h-[400px]'
    : 'relative flex max-h-[420px] min-h-[220px] w-full items-center justify-center overflow-hidden bg-stage';

  return (
    <div className="flex flex-col border border-ink bg-surface">
      <div className={stageClass}>
        <video
          ref={videoRef}
          src={src}
          muted={mute}
          playsInline
          preload="metadata"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onTimeUpdate={handleTimeUpdate}
          onClick={() => void togglePlayback()}
          className={`cursor-pointer object-contain transition-transform duration-150 ${
            isQuarterTurn ? 'max-h-[260px] max-w-[260px] sm:max-h-[360px] sm:max-w-[360px]' : 'max-h-[420px] max-w-full'
          }`}
          style={{
            transform: rotate === 0 ? undefined : `rotate(${rotate}deg)`,
          }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule px-4 py-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void togglePlayback()}
            aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
            className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-2 border border-ink bg-paper px-4 text-sm font-semibold text-ink transition-colors hover:bg-ink hover:text-white"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <span className="font-mono text-sm tabular-nums text-ink">
            {formatTimecode(currentTime)}
          </span>
        </div>

        <button
          type="button"
          onClick={onReplaceFile}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 px-3 text-sm font-semibold text-ink underline underline-offset-4 hover:text-accent"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          <span>Change video</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule bg-paper px-4 py-2.5 text-xs text-muted">
        <span className="max-w-[240px] truncate font-semibold text-ink" title={metadata.name}>
          {metadata.name}
        </span>
        <span className="font-mono tabular-nums">{formatBytes(metadata.sizeBytes)}</span>
        <span className="font-mono tabular-nums">
          {metadata.displayWidth}x{metadata.displayHeight}
        </span>
        <span>{metadata.videoCodec ? metadata.videoCodec.toUpperCase() : 'Unknown video'}</span>
        <span>
          {metadata.hasAudio
            ? `${metadata.audioCodec ? metadata.audioCodec.toUpperCase() : 'Audio'} audio`
            : 'No audio track'}
        </span>
      </div>
    </div>
  );
}
