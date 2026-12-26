import { useEffect, useRef, useState } from 'react';
import {
  Maximize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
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
  onSeek: (time: number) => void;
  isProcessing: boolean;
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
  onSeek,
  isProcessing,
  seekRequest,
}: VideoPreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const [volume, setVolume] = useState(1);
  const [silenced, setSilenced] = useState(false);

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
  }, [volume]);

  // Free the decoder while exporting.
  useEffect(() => {
    if (isProcessing) videoRef.current?.pause();
  }, [isProcessing]);

  const skip = (seconds: number) =>
    onSeek(Math.max(0, Math.min(metadata.durationSec, currentTime + seconds)));

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !seekRequest) return;
    el.currentTime = Math.max(0, Math.min(seekRequest.time, metadata.durationSec));
  }, [seekRequest, metadata.durationSec]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.currentTime < start - 0.01 || el.currentTime > end + 0.01) {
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
  const stageClass = `stage group relative flex w-full items-center justify-center overflow-hidden bg-stage ${
    isQuarterTurn ? 'h-[360px] sm:h-[460px]' : 'min-h-[260px]'
  }`;
  const button =
    'inline-flex h-11 min-w-11 cursor-pointer items-center justify-center text-white hover:bg-white/15';
  const silent = mute || silenced;

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-rule bg-surface">
      <div ref={stageRef} className={stageClass}>
        <video
          ref={videoRef}
          src={src}
          muted={silent}
          playsInline
          preload="metadata"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onTimeUpdate={handleTimeUpdate}
          onClick={() => void togglePlayback()}
          className={`cursor-pointer object-contain ${
            isQuarterTurn
              ? 'max-h-[300px] max-w-[300px] sm:max-h-[420px] sm:max-w-[420px]'
              : 'max-h-[480px] w-full'
          }`}
          style={{ transform: rotate === 0 ? undefined : `rotate(${rotate}deg)` }}
        />

        <div
          className={`absolute inset-x-0 bottom-0 bg-black/75 px-2 pt-1 pb-1 transition-opacity ${
            isPlaying ? 'opacity-0 group-hover:opacity-100 focus-within:opacity-100' : ''
          }`}
        >
          <input
            type="range"
            aria-label="Seek"
            aria-valuetext={formatTimecode(currentTime)}
            min={0}
            max={metadata.durationSec}
            step={0.01}
            value={currentTime}
            onChange={(e) => onSeek(Number(e.target.value))}
            className="block h-6 w-full cursor-pointer accent-accent"
          />
          <div className="flex items-center">
            <button type="button" className={button} onClick={() => skip(-5)} aria-label="Back 5 seconds">
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={button}
              onClick={() => void togglePlayback()}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
            >
              {isPlaying ? (
                <Pause className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Play className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
            <button type="button" className={button} onClick={() => skip(5)} aria-label="Forward 5 seconds">
              <RotateCw className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="ml-1 font-mono text-xs tabular-nums text-white">
              {formatTimecode(currentTime)}
              <span className="hidden text-white/60 sm:inline"> / {formatTimecode(metadata.durationSec)}</span>
            </span>
            <button
              type="button"
              className={`${button} ml-auto disabled:opacity-40`}
              disabled={mute || !metadata.hasAudio}
              onClick={() => setSilenced(!silenced)}
              aria-label={silent ? 'Unmute preview' : 'Mute preview'}
            >
              {silent ? (
                <VolumeX className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Volume2 className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              aria-label="Preview volume"
              min={0}
              max={1}
              step={0.05}
              value={silent ? 0 : volume}
              disabled={mute || !metadata.hasAudio}
              onChange={(e) => {
                setVolume(Number(e.target.value));
                setSilenced(false);
              }}
              className="hidden w-20 cursor-pointer accent-accent sm:block"
            />
            {document.fullscreenEnabled && (
              <button
                type="button"
                className={button}
                aria-label="Toggle fullscreen"
                onClick={() =>
                  void (document.fullscreenElement
                    ? document.exitFullscreen()
                    : stageRef.current?.requestFullscreen())
                }
              >
                <Maximize className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex justify-end border-t border-rule px-2">
        <button
          type="button"
          onClick={onReplaceFile}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 px-3 text-sm font-semibold text-muted hover:text-ink"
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
