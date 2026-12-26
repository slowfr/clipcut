import { Download, RotateCw, Volume2, VolumeX, X } from 'lucide-react';
import {
  buildOutputFilename,
  computeBitratePlan,
  computeTargetDimensions,
  type EditSettings,
  formatBytes,
  formatResolutionLabel,
  formatTimecode,
  isTrimOnly,
  isVideoCopyOnly,
  parseTargetSizeMb,
  type ResolutionPreset,
  type RotationAngle,
  type VideoMetadata,
} from '../lib/mediaMath';
import type { ProcessProgress, ProcessResult } from '../lib/videoProcessor';

interface ExportPanelProps {
  metadata: VideoMetadata;
  settings: EditSettings;
  targetSizeDraft: string;
  targetSizeError: string | null;
  onSettingsChange: (patch: Partial<EditSettings>) => void;
  onTargetSizeDraftChange: (value: string) => void;
  onExport: () => void;
  onCancel: () => void;
  isProcessing: boolean;
  progress: ProcessProgress | null;
  error: string | null;
  result: ProcessResult | null;
}

const ROTATION_OPTIONS: RotationAngle[] = [0, 90, 180, 270];
const RESOLUTION_OPTIONS: ResolutionPreset[] = ['original', '1080', '720', '480', '360'];

export function ExportPanel({
  metadata,
  settings,
  targetSizeDraft,
  targetSizeError,
  onSettingsChange,
  onTargetSizeDraftChange,
  onExport,
  onCancel,
  isProcessing,
  progress,
  error,
  result,
}: ExportPanelProps) {
  const trimDuration = Math.max(0.1, settings.end - settings.start);
  const trimOnly = isTrimOnly(settings);
  const videoCopyOnly = isVideoCopyOnly(settings);
  const outDims = computeTargetDimensions(
    metadata.displayWidth,
    metadata.displayHeight,
    settings.rotate,
    settings.resolution
  );

  const parsedTarget = parseTargetSizeMb(targetSizeDraft);
  const bitratePlan =
    parsedTarget !== null && !Number.isNaN(parsedTarget)
      ? computeBitratePlan({
          targetSizeMb: parsedTarget,
          durationSec: trimDuration,
          hasAudio: metadata.hasAudio && !settings.mute,
          attempt: 1,
        })
      : null;

  const canExport = !isProcessing && !targetSizeError;

  return (
    <aside className="flex flex-col gap-5 rounded-xl border border-rule bg-surface p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-display text-2xl font-extrabold leading-none text-ink">
          Export options
        </h2>
        <span className="font-mono text-xs tabular-nums text-muted">
          {outDims.width}x{outDims.height}
        </span>
      </div>

      {/* Mute */}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-ink">Audio</span>
        <button
          type="button"
          disabled={isProcessing || !metadata.hasAudio}
          aria-pressed={settings.mute}
          onClick={() => onSettingsChange({ mute: !settings.mute })}
          className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between border px-3.5 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            settings.mute
              ? 'border-ink bg-ink text-paper'
              : 'border-rule bg-paper text-ink hover:bg-ink/5'
          }`}
        >
          <span className="flex items-center gap-2">
            {settings.mute ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {!metadata.hasAudio
                ? 'No audio track in source'
                : settings.mute
                  ? 'Muted (remove audio)'
                  : 'Keep audio track'}
            </span>
          </span>
        </button>
      </div>

      {/* Rotate */}
      <fieldset disabled={isProcessing} className="flex flex-col gap-2">
        <legend className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          <span>Rotate clockwise</span>
        </legend>
        <div className="grid grid-cols-4 gap-1.5">
          {ROTATION_OPTIONS.map((angle) => {
            const active = settings.rotate === angle;
            return (
              <button
                key={angle}
                type="button"
                aria-pressed={active}
                onClick={() => onSettingsChange({ rotate: angle })}
                className={`min-h-[44px] cursor-pointer border font-mono text-sm font-semibold tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  active
                    ? 'border-ink bg-ink text-paper'
                    : 'border-rule bg-paper text-ink hover:border-rule'
                }`}
              >
                {angle}°
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* Resolution */}
      <div className="flex flex-col gap-2">
        <label htmlFor="resolution-select" className="text-sm font-semibold text-ink">
          Resolution
        </label>
        <select
          id="resolution-select"
          disabled={isProcessing}
          value={settings.resolution}
          onChange={(e) =>
            onSettingsChange({ resolution: e.target.value as ResolutionPreset })
          }
          className="min-h-[44px] w-full border border-rule bg-paper px-3 py-2 text-sm font-semibold text-ink disabled:opacity-60"
        >
          {RESOLUTION_OPTIONS.map((preset) => {
            const dims = computeTargetDimensions(
              metadata.displayWidth,
              metadata.displayHeight,
              settings.rotate,
              preset
            );
            return (
              <option key={preset} value={preset}>
                {formatResolutionLabel(preset)} ({dims.width}x{dims.height})
              </option>
            );
          })}
        </select>
      </div>

      {/* Target size MB */}
      <div className="flex flex-col gap-2">
        <label htmlFor="target-size-input" className="text-sm font-semibold text-ink">
          Target size in MB (optional)
        </label>
        <input
          id="target-size-input"
          type="text"
          inputMode="decimal"
          placeholder="Leave blank to keep quality"
          disabled={isProcessing}
          value={targetSizeDraft}
          onChange={(e) => onTargetSizeDraftChange(e.target.value)}
          aria-invalid={Boolean(targetSizeError)}
          className="min-h-[44px] w-full border border-rule bg-paper px-3 py-2 font-mono text-base tabular-nums text-ink placeholder:font-sans placeholder:text-sm placeholder:text-muted disabled:opacity-60"
        />
        {targetSizeError ? (
          <span className="text-xs text-danger-ink" role="alert">
            {targetSizeError}
          </span>
        ) : bitratePlan ? (
          <span className="text-xs text-muted">
            Budget: {Math.round(bitratePlan.videoBps / 1000)} kbps video
            {bitratePlan.audioBps > 0
              ? ` + ${Math.round(bitratePlan.audioBps / 1000)} kbps audio`
              : ''}
            {bitratePlan.isTooSmall ? '. Target is very tight for this length.' : '.'}
          </span>
        ) : (
          <span className="text-xs text-muted">
            Computes bitrate from the trimmed length. Retries once lower if over target.
          </span>
        )}
      </div>

      {/* Mode note */}
      <div className="border-t border-rule pt-3 text-xs leading-relaxed text-muted">
        {trimOnly ? (
          <span>
            Mode: direct stream copy with no re-encoding. Cuts snap to nearby keyframes.
          </span>
        ) : videoCopyOnly ? (
          <span>
            Mode: direct video copy with audio removed. Cuts snap to nearby keyframes.
          </span>
        ) : (
          <span>
            Mode: re-encode to MP4 using WebCodecs in this browser.
          </span>
        )}
      </div>

      {/* Primary CTA / Cancel */}
      {!isProcessing ? (
        <button
          type="button"
          disabled={!canExport}
          onClick={onExport}
          className="min-h-[48px] w-full cursor-pointer bg-accent px-5 py-3 text-base font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          Export MP4
        </button>
      ) : (
        <div className="flex flex-col gap-3 border border-rule bg-paper p-3.5">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-semibold text-ink">
              {progress?.label ?? 'Working'}
            </span>
            <span className="font-mono tabular-nums text-ink">
              {Math.round((progress?.progress ?? 0) * 100)}%
            </span>
          </div>

          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((progress?.progress ?? 0) * 100)}
            aria-label={progress?.label ?? 'Export progress'}
            className="h-3 w-full overflow-hidden border border-rule bg-surface"
          >
            <div
              className="h-full bg-accent transition-[width] duration-100"
              style={{ width: `${Math.round((progress?.progress ?? 0) * 100)}%` }}
            />
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 border border-rule bg-surface px-4 text-sm font-semibold text-ink hover:bg-ink hover:text-paper"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span>Cancel</span>
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="border border-danger-rule bg-danger-bg px-3.5 py-3 text-sm text-danger-ink"
        >
          {error}
        </div>
      )}

      {result && !isProcessing && (
        <div
          data-testid="export-result"
          className="flex flex-col gap-3 border border-ok-rule bg-ok-bg p-4 text-sm text-ink"
        >
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-ok-ink">
              {result.engine === 'copy'
                ? 'Exported by stream copy'
                : result.engine === 'ffmpeg-wasm'
                  ? result.retried
                    ? 'Exported with FFmpeg WASM after bitrate retry'
                    : 'Exported with FFmpeg WASM'
                  : result.engine === 'webcodecs-wasm-aac'
                    ? result.retried
                      ? 'Exported with WASM AAC after bitrate retry'
                      : 'Exported with WASM AAC'
                    : result.retried
                      ? 'Exported after bitrate retry'
                      : 'Exported MP4 ready'}
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs tabular-nums text-ink">
              <span>{formatBytes(result.sizeBytes)}</span>
              <span>{formatTimecode(result.durationSec)}</span>
              <span>
                {result.width}x{result.height}
              </span>
              <span>
                {result.hasAudio
                  ? result.audioCodec
                    ? `Audio kept (${result.audioCodec.toUpperCase()})`
                    : 'Audio kept'
                  : 'No audio'}
              </span>
            </div>
            {result.targetBytes !== null && (
              <span
                className={`text-xs ${
                  result.metTarget ? 'text-ok-ink' : 'text-danger-ink'
                }`}
              >
                {result.metTarget
                  ? `Under target (${formatBytes(result.targetBytes)})`
                  : `Still above target (${formatBytes(result.targetBytes)}) after retry`}
              </span>
            )}
          </div>

          <a
            href={result.url}
            download={buildOutputFilename(metadata.name)}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 bg-ink px-4 py-2.5 text-sm font-semibold text-paper transition-colors hover:bg-ink/85"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Download MP4</span>
          </a>
        </div>
      )}
    </aside>
  );
}
