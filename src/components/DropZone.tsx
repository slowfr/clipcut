import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Upload } from 'lucide-react';

interface DropZoneProps {
  onFileSelected: (file: File) => void;
  isLoading: boolean;
  error: string | null;
}

export function DropZone({ onFileSelected, isLoading, error }: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFile = (file: File | undefined) => {
    if (!file || isLoading) return;
    onFileSelected(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    handleFile(e.dataTransfer.files?.[0]);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.currentTarget === e.target) setIsDragging(false);
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    handleFile(e.target.files?.[0]);
    e.target.value = '';
  };

  return (
    <section aria-label="Select video" className="w-full">
      <div
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={`rounded-2xl border-2 border-dashed p-8 sm:p-14 transition-colors ${
          isDragging
            ? 'border-accent bg-surface'
            : 'border-rule bg-surface'
        }`}
      >
        <div className="mx-auto flex max-w-2xl flex-col items-center gap-6 py-6 text-center">
          <div className="flex flex-col gap-3">
            <h1 className="font-display text-4xl font-black leading-[1.02] tracking-tight text-balance text-ink sm:text-6xl">
              Trim and compress video locally
            </h1>
            <p className="text-base leading-relaxed text-muted sm:text-lg">
              Drop one video file here or pick it from your device. Everything runs in this browser tab using WebCodecs, with no server and no uploads.
            </p>
          </div>

          <input
            ref={inputRef}
            id="video-file-input"
            type="file"
            accept="video/*,.mp4,.mov,.webm,.mkv,.m4v"
            onChange={handleChange}
            className="sr-only"
          />

          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              disabled={isLoading}
              onClick={() => inputRef.current?.click()}
              className="inline-flex min-h-[48px] cursor-pointer items-center gap-2 bg-accent px-6 py-3 text-base font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Upload className="h-5 w-5" aria-hidden="true" />
              <span>{isLoading ? 'Reading video...' : 'Choose video'}</span>
            </button>
            <span className="text-sm text-muted">
              MP4, MOV, WebM, or MKV. Exports MP4.
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="w-full border border-danger-rule bg-danger-bg px-4 py-3 text-sm text-danger-ink"
            >
              {error}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
