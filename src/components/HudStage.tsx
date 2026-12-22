import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { hologramEngine, type CompiledHoloScene } from '../services/hologramEngine';

export type HudMedia = { image: string } | { file: File };

export function safeImage(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Apenas coordenadas já compiladas. Nenhum caminho SVG, marcação ou instrução do modelo.
function drawing(scene: CompiledHoloScene) {
  const { particleCount, targetPositions, isMotionFlags } = scene;
  if (!scene.hasCustomTargets || !Number.isInteger(particleCount) || particleCount < 1 ||
      particleCount > 12000 || !(targetPositions instanceof Float32Array) ||
      targetPositions.length !== particleCount * 3 || isMotionFlags.length !== particleCount) return null;
  const points: number[] = [];
  // O compilador reserva os primeiros 14% para o núcleo do Orb.
  for (let i = Math.floor(particleCount * 0.14); i < particleCount; i += 3) {
    if (isMotionFlags[i]) continue;
    const x = targetPositions[3 * i], y = targetPositions[3 * i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 8 || Math.abs(y) > 8) return null;
    points.push(x, y);
  }
  return points.length ? { points, start: performance.now() } : null;
}

function Particles({ points, start }: { points: number[]; start: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let extent = 0.1;
    for (const value of points) extent = Math.max(extent, Math.abs(value));
    function paint() {
      const progress = motion.matches ? 1 : Math.min(1, (performance.now() - start) / 950);
      const spread = (1 - progress) ** 3;
      const w = canvas.width, h = canvas.height;
      const scale = Math.min(w, h) * 0.41 / extent;
      ctx!.clearRect(0, 0, w, h);
      ctx!.globalCompositeOperation = 'lighter';
      ctx!.fillStyle = 'rgba(10, 164, 255, .64)';
      const size = Math.max(1.3, Math.min(w, h) / 285);
      for (let i = 0; i < points.length; i += 2) {
        const x = points[i] * scale + Math.cos(i * 0.7) * w * spread;
        const y = points[i + 1] * scale + Math.sin(i * 0.9) * h * spread;
        ctx!.fillRect(w / 2 + x, h / 2 - y, size, size);
      }
      if (progress < 1) frame = requestAnimationFrame(paint);
    }
    function redraw() {
      cancelAnimationFrame(frame);
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      const ratio = Math.min(devicePixelRatio, 2);
      canvas.width = canvas.clientWidth * ratio;
      canvas.height = canvas.clientHeight * ratio;
      paint();
    }
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    motion.addEventListener('change', redraw);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      motion.removeEventListener('change', redraw);
    };
  }, [points, start]);
  return <canvas ref={ref} aria-label="Desenho de partículas" />;
}

function Media({ media }: { media: HudMedia }) {
  const [failed, setFailed] = useState(false);
  const [src, setSrc] = useState('');
  useEffect(() => {
    setFailed(false);
    if ('image' in media) {
      setSrc(safeImage(media.image) ? media.image : '');
      return;
    }
    if (!/^(image\/(jpeg|png|webp)|video\/(webm|mp4))$/.test(media.file.type)) {
      setFailed(true);
      return;
    }
    const url = URL.createObjectURL(media.file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [media]);
  if (failed) return <p role="alert">Não foi possível exibir esta mídia.</p>;
  if (!src) return null;
  return 'file' in media && media.file.type.startsWith('video/')
    ? <video src={src} controls preload="metadata" onError={() => setFailed(true)} />
    : <img src={src} alt="Imagem no palco" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export function HudStage({ visible, media, close }: { visible: boolean; media: HudMedia | null; close: () => void }) {
  const [scene, setScene] = useState<ReturnType<typeof drawing>>(null);
  useEffect(() => {
    return hologramEngine.subscribe((cue, compiled) => {
      setScene(cue?.actors?.length && !cue.clear ? drawing(compiled) : null);
    });
  }, []);
  if (!visible || (!media && !scene)) return null;
  return <div className="hud-scene">
    {media ? <Media media={media} /> : scene && <Particles {...scene} />}
    <button title="Limpar palco" onClick={() => { setScene(null); close(); }}><X /></button>
  </div>;
}
