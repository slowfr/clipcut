import { useCallback, useEffect, useRef, useState } from 'react';
import { ConversionCanceledError } from 'mediabunny';
import { DropZone } from './components/DropZone';
import { ExportPanel } from './components/ExportPanel';
import { TrimTimeline } from './components/TrimTimeline';
import { VideoPreview } from './components/VideoPreview';
import {
  type EditSettings,
  parseTargetSizeMb,
  type VideoMetadata,
} from './lib/mediaMath';
import {
  hasWebCodecsSupport,
  inspectVideoFile,
  processVideo,
  type ProcessProgress,
  type ProcessResult,
} from './lib/videoProcessor';

const INITIAL_SETTINGS: EditSettings = {
  start: 0,
  end: 0,
  mute: false,
  rotate: 0,
  resolution: 'original',
  targetSizeMb: null,
};

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [settings, setSettings] = useState<EditSettings>(INITIAL_SETTINGS);
  const [targetSizeDraft, setTargetSizeDraft] = useState('');
  const [targetSizeError, setTargetSizeError] = useState<string | null>(null);

  const [currentTime, setCurrentTime] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<ProcessProgress | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const webCodecsAvailable = hasWebCodecsSupport();

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    return () => {
      if (result?.url) URL.revokeObjectURL(result.url);
    };
  }, [result]);

  const clearResult = useCallback(() => {
    setResult((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  const handleFileSelected = async (nextFile: File) => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setIsLoadingFile(true);
    setLoadError(null);
    setExportError(null);
    clearResult();

    try {
      const meta = await inspectVideoFile(nextFile);
      const nextUrl = URL.createObjectURL(nextFile);
      setFile(nextFile);
      setMetadata(meta);
      setVideoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setSettings({
        start: 0,
        end: meta.durationSec,
        mute: false,
        rotate: 0,
        resolution: 'original',
        targetSizeMb: null,
      });
      setTargetSizeDraft('');
      setTargetSizeError(null);
      setCurrentTime(0);
      setSeekRequest({ time: 0, seq: Date.now() });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not open this video file.';
      setLoadError(message);
    } finally {
      setIsLoadingFile(false);
    }
  };

  const handleReplaceFile = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsProcessing(false);
    setProgress(null);
    setExportError(null);
    setLoadError(null);
    clearResult();
    setFile(null);
    setMetadata(null);
    setVideoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  };

  const handleSettingsChange = (patch: Partial<EditSettings>) => {
    setExportError(null);
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const handleTargetSizeDraftChange = (value: string) => {
    setTargetSizeDraft(value);
    setExportError(null);
    const parsed = parseTargetSizeMb(value);
    if (Number.isNaN(parsed)) {
      setTargetSizeError('Enter a positive number in MB (e.g. 8 or 2.5).');
      setSettings((prev) => ({ ...prev, targetSizeMb: null }));
    } else {
      setTargetSizeError(null);
      setSettings((prev) => ({ ...prev, targetSizeMb: parsed }));
    }
  };

  const handleTrimChange = (next: { start: number; end: number }) => {
    setExportError(null);
    setSettings((prev) => ({ ...prev, start: next.start, end: next.end }));
  };

  const handleSeek = (time: number) => {
    setCurrentTime(time);
    setSeekRequest((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleExport = async () => {
    if (!file || !metadata || targetSizeError) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsProcessing(true);
    setExportError(null);
    setProgress({ progress: 0, label: 'Checking codec support', attempt: 1 });
    clearResult();

    try {
      const processed = await processVideo({
        file,
        metadata,
        settings,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setResult(processed);
    } catch (err) {
      if (err instanceof ConversionCanceledError || controller.signal.aborted) {
        setExportError('Export canceled.');
      } else {
        const message =
          err instanceof Error ? err.message : 'Export failed in this browser.';
        setExportError(message);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsProcessing(false);
      setProgress(null);
    }
  };

  const handleCancel = () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
  };

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="border-b border-rule bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <span className="font-display text-2xl font-black tracking-tight text-ink whitespace-nowrap shrink-0">
            Clipcut
          </span>
          <span className="text-xs text-muted whitespace-nowrap shrink-0">
            In browser, no uploads
          </span>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
        {!webCodecsAvailable && (
          <div
            role="status"
            className="border border-danger-rule bg-danger-bg px-4 py-3 text-sm text-danger-ink"
          >
            WebCodecs is not available in this browser. Trim-only MP4 cuts still stream-copy directly; rotating, resizing, and compressing will use the slower single-threaded FFmpeg WASM fallback.
          </div>
        )}

        {!file || !videoUrl || !metadata ? (
          <DropZone
            onFileSelected={(f) => void handleFileSelected(f)}
            isLoading={isLoadingFile}
            error={loadError}
          />
        ) : (
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
            <div className="flex min-w-0 flex-col gap-5 lg:col-span-8">
              <VideoPreview
                src={videoUrl}
                metadata={metadata}
                start={settings.start}
                end={settings.end}
                mute={settings.mute}
                rotate={settings.rotate}
                currentTime={currentTime}
                onTimeUpdate={setCurrentTime}
                onReplaceFile={handleReplaceFile}
                onSeek={handleSeek}
                isProcessing={isProcessing}
                seekRequest={seekRequest}
              />

              <TrimTimeline
                src={videoUrl}
                rotate={settings.rotate}
                duration={metadata.durationSec}
                start={settings.start}
                end={settings.end}
                currentTime={currentTime}
                onChange={handleTrimChange}
                onSeek={handleSeek}
                disabled={isProcessing}
              />
            </div>

            <div className="min-w-0 lg:col-span-4">
              <ExportPanel
                metadata={metadata}
                settings={settings}
                targetSizeDraft={targetSizeDraft}
                targetSizeError={targetSizeError}
                onSettingsChange={handleSettingsChange}
                onTargetSizeDraftChange={handleTargetSizeDraftChange}
                onExport={() => void handleExport()}
                onCancel={handleCancel}
                isProcessing={isProcessing}
                progress={progress}
                error={exportError}
                result={result}
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
