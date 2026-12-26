import { useEffect, useState } from 'react';
import type { RotationAngle } from './mediaMath';

const FRAME_COUNT = 10;

// Uses a hidden <video> rather than WebCodecs so thumbnails never compete with export for the decoder.
export function useFilmstrip(src: string, duration: number, rotate: RotationAngle): string[] {
  const [frames, setFrames] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = src;
    const canvas = document.createElement('canvas');

    const once = (event: string) =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 4000);
        video.addEventListener(
          event,
          () => {
            clearTimeout(timer);
            resolve(true);
          },
          { once: true }
        );
      });

    void (async () => {
      setFrames([]);
      if (!(await once('loadeddata'))) return;
      const turned = rotate === 90 || rotate === 270;
      const w = video.videoWidth;
      const h = video.videoHeight;
      canvas.height = 96;
      canvas.width = Math.max(1, Math.round((96 * (turned ? h : w)) / (turned ? w : h)));
      const scale = 96 / (turned ? w : h);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const next: string[] = [];
      for (let i = 0; i < FRAME_COUNT && !cancelled; i++) {
        const seeked = once('seeked');
        video.currentTime = ((i + 0.5) / FRAME_COUNT) * duration;
        if (!(await seeked) || cancelled) return;
        ctx.setTransform(1, 0, 0, 1, canvas.width / 2, canvas.height / 2);
        ctx.rotate((rotate * Math.PI) / 180);
        ctx.drawImage(video, (-w * scale) / 2, (-h * scale) / 2, w * scale, h * scale);
        next.push(canvas.toDataURL('image/jpeg', 0.6));
        setFrames([...next]);
      }
    })();

    return () => {
      cancelled = true;
      video.removeAttribute('src');
      video.load();
    };
  }, [src, duration, rotate]);

  return frames;
}
