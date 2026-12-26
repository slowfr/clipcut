import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  clampTrimRange,
  formatTimecode,
  MIN_TRIM_GAP_SEC,
  parseTimecode,
  type RotationAngle,
} from '../lib/mediaMath';
import { useFilmstrip } from '../lib/useFilmstrip';

interface TrimTimelineProps {
  src: string;
  rotate: RotationAngle;
  duration: number;
  start: number;
  end: number;
  currentTime: number;
  onChange: (next: { start: number; end: number }) => void;
  onSeek: (time: number) => void;
  disabled?: boolean;
}

export function TrimTimeline({
  src,
  rotate,
  duration,
  start,
  end,
  currentTime,
  onChange,
  onSeek,
  disabled = false,
}: TrimTimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const frames = useFilmstrip(src, duration, rotate);
  const [dragging, setDragging] = useState<'start' | 'end' | null>(null);
  const [startDraft, setStartDraft] = useState(() => formatTimecode(start));
  const [endDraft, setEndDraft] = useState(() => formatTimecode(end));
  const [startError, setStartError] = useState<string | null>(null);
  const [endError, setEndError] = useState<string | null>(null);

  useEffect(() => {
    setStartDraft(formatTimecode(start));
    setStartError(null);
  }, [start]);

  useEffect(() => {
    setEndDraft(formatTimecode(end));
    setEndError(null);
  }, [end]);

  const timeFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el || duration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const handlePointerDown = (
    handle: 'start' | 'end',
    e: PointerEvent<HTMLDivElement>
  ) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(handle);
    e.currentTarget.focus();
  };

  const handlePointerMove = (
    handle: 'start' | 'end',
    e: PointerEvent<HTMLDivElement>
  ) => {
    if (dragging !== handle || disabled) return;
    const t = timeFromClientX(e.clientX);
    if (handle === 'start') {
      const clamped = clampTrimRange(t, end, duration);
      const nextStart = Math.min(clamped.start, end - Math.min(MIN_TRIM_GAP_SEC, duration));
      const safe = clampTrimRange(nextStart, end, duration);
      onChange(safe);
      onSeek(safe.start);
    } else {
      const nextEnd = Math.max(t, start + Math.min(MIN_TRIM_GAP_SEC, duration));
      const safe = clampTrimRange(start, nextEnd, duration);
      onChange(safe);
      onSeek(safe.end);
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setDragging(null);
    }
  };

  const handleTrackClick = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || dragging) return;
    onSeek(timeFromClientX(e.clientX));
  };

  const handleKeyDown = (handle: 'start' | 'end', e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || duration <= 0) return;
    const step = e.shiftKey ? 1 : 0.1;
    let handled = true;

    if (handle === 'start') {
      let next = start;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = start - step;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = start + step;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = Math.max(0, end - MIN_TRIM_GAP_SEC);
      else handled = false;

      if (handled) {
        e.preventDefault();
        const capped = Math.max(0, Math.min(next, end - Math.min(MIN_TRIM_GAP_SEC, duration)));
        const safe = clampTrimRange(capped, end, duration);
        onChange(safe);
        onSeek(safe.start);
      }
    } else {
      let next = end;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = end - step;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = end + step;
      else if (e.key === 'Home') next = Math.min(duration, start + MIN_TRIM_GAP_SEC);
      else if (e.key === 'End') next = duration;
      else handled = false;

      if (handled) {
        e.preventDefault();
        const capped = Math.min(duration, Math.max(next, start + Math.min(MIN_TRIM_GAP_SEC, duration)));
        const safe = clampTrimRange(start, capped, duration);
        onChange(safe);
        onSeek(safe.end);
      }
    }
  };

  const commitStart = () => {
    const parsed = parseTimecode(startDraft);
    if (parsed === null) {
      setStartError('Use seconds or mm:ss.cc');
      return;
    }
    if (parsed >= end) {
      setStartError('Must be before end time');
      return;
    }
    setStartError(null);
    const safe = clampTrimRange(parsed, end, duration);
    onChange(safe);
    onSeek(safe.start);
  };

  const commitEnd = () => {
    const parsed = parseTimecode(endDraft);
    if (parsed === null) {
      setEndError('Use seconds or mm:ss.cc');
      return;
    }
    if (parsed <= start) {
      setEndError('Must be after start time');
      return;
    }
    setEndError(null);
    const safe = clampTrimRange(start, Math.min(parsed, duration), duration);
    onChange(safe);
    onSeek(safe.end);
  };

  const startPct = duration > 0 ? (start / duration) * 100 : 0;
  const endPct = duration > 0 ? (end / duration) * 100 : 100;
  const playPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const clipLength = Math.max(0, end - start);

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-rule bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-2xl font-extrabold leading-none text-ink">
          Trim range
        </h2>
        <div className="font-mono text-sm tabular-nums text-muted">
          <span>Selected </span>
          <span className="font-semibold text-ink">{formatTimecode(clipLength)}</span>
          <span className="mx-1.5" aria-hidden="true">/</span>
          <span>Total {formatTimecode(duration)}</span>
        </div>
      </div>

      {/* Scrub track with two draggable touch-friendly handles */}
      <div className="px-4 py-2">
        <div
          ref={trackRef}
          onPointerDown={handleTrackClick}
          className="relative h-16 w-full cursor-pointer select-none bg-raised touch-pan-none"
        >
          <div className="pointer-events-none absolute inset-0 flex overflow-hidden" data-testid="filmstrip">
            {frames.map((frame, i) => (
              <img key={i} src={frame} alt="" className="h-full w-[10%] object-cover" />
            ))}
          </div>

          {/* Excluded regions */}
          <div
            className="pointer-events-none absolute inset-y-0 left-0 bg-black/70"
            style={{ width: `${startPct}%` }}
          />
          <div
            className="pointer-events-none absolute inset-y-0 right-0 bg-black/70"
            style={{ width: `${100 - endPct}%` }}
          />

          {/* Selected range */}
          <div
            className="pointer-events-none absolute inset-y-0 border-y-4 border-accent"
            style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }}
          />

          {/* Playhead */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-0.5 bg-white"
            style={{ left: `${playPct}%` }}
          />

          {/* Start handle */}
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Trim start time"
            aria-valuemin={0}
            aria-valuemax={Number(Math.max(0, end - MIN_TRIM_GAP_SEC).toFixed(2))}
            aria-valuenow={Number(start.toFixed(2))}
            aria-valuetext={formatTimecode(start)}
            aria-disabled={disabled}
            data-testid="trim-handle-start"
            onPointerDown={(e) => handlePointerDown('start', e)}
            onPointerMove={(e) => handlePointerMove('start', e)}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={(e) => handleKeyDown('start', e)}
            className="absolute top-1/2 flex h-16 w-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center touch-pan-none"
            style={{ left: `${startPct}%` }}
          >
            <span className="flex h-16 w-4 items-center justify-center rounded bg-accent">
              <span className="h-6 w-0.5 bg-on-accent" aria-hidden="true" />
            </span>
          </div>

          {/* End handle */}
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Trim end time"
            aria-valuemin={Number(Math.min(duration, start + MIN_TRIM_GAP_SEC).toFixed(2))}
            aria-valuemax={Number(duration.toFixed(2))}
            aria-valuenow={Number(end.toFixed(2))}
            aria-valuetext={formatTimecode(end)}
            aria-disabled={disabled}
            data-testid="trim-handle-end"
            onPointerDown={(e) => handlePointerDown('end', e)}
            onPointerMove={(e) => handlePointerMove('end', e)}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={(e) => handleKeyDown('end', e)}
            className="absolute top-1/2 flex h-16 w-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center touch-pan-none"
            style={{ left: `${endPct}%` }}
          >
            <span className="flex h-16 w-4 items-center justify-center rounded bg-accent">
              <span className="h-6 w-0.5 bg-on-accent" aria-hidden="true" />
            </span>
          </div>
        </div>
      </div>

      {/* Typed start/end inputs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="trim-start-input" className="text-sm font-semibold text-ink">
            Start time
          </label>
          <input
            id="trim-start-input"
            type="text"
            inputMode="decimal"
            disabled={disabled}
            value={startDraft}
            onChange={(e) => {
              setStartDraft(e.target.value);
              if (startError) setStartError(null);
            }}
            onBlur={commitStart}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="min-h-[44px] w-full border border-rule bg-paper px-3 py-2 font-mono text-base tabular-nums text-ink disabled:opacity-60"
            aria-invalid={Boolean(startError)}
          />
          {startError ? (
            <span className="text-xs text-danger-ink" role="alert">{startError}</span>
          ) : (
            <span className="text-xs text-muted">Seconds or mm:ss.cc. Arrow keys nudge handles.</span>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="trim-end-input" className="text-sm font-semibold text-ink">
            End time
          </label>
          <input
            id="trim-end-input"
            type="text"
            inputMode="decimal"
            disabled={disabled}
            value={endDraft}
            onChange={(e) => {
              setEndDraft(e.target.value);
              if (endError) setEndError(null);
            }}
            onBlur={commitEnd}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="min-h-[44px] w-full border border-rule bg-paper px-3 py-2 font-mono text-base tabular-nums text-ink disabled:opacity-60"
            aria-invalid={Boolean(endError)}
          />
          {endError ? (
            <span className="text-xs text-danger-ink" role="alert">{endError}</span>
          ) : (
            <span className="text-xs text-muted">Hold Shift with arrow keys for 1s steps.</span>
          )}
        </div>
      </div>
    </div>
  );
}
