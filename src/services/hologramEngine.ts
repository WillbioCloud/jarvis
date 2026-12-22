/**
 * Motor de Coreografia Holográfica Multi-Ator na GPU (Etapa 15)
 *
 * Transforma o Orbe de partículas do Jarvis em um palco de imaginação visual sincronizado
 * com a fala: compila múltiplos atores ('text', 'svg', 'preset') e trajetórias Bézier ('motion')
 * em buffers Float32Array para interpolação 100% em GLSL (THREE.Points + THREE.ShaderMaterial)
 * em uma única draw call (< 30 MB RAM/VRAM, 60 FPS na GPU Vega 7).
 */

export const HOLO_PARTICLE_COUNT = 10800;

export type HoloPresetName =
  | 'orb'
  | 'person'
  | 'phone'
  | 'whatsapp'
  | 'envelope'
  | 'clock'
  | 'car'
  | 'tree'
  | 'bird'
  | 'face';

export interface HoloActor {
  id: string;
  type: 'text' | 'svg' | 'preset';
  content?: string;        // para type: 'text' (ex: "15:00", "AGORA")
  path?: string;           // para type: 'svg' (<path d="..."/> livre gerado pelo LLM)
  preset?: HoloPresetName;
  pos: [number, number];   // coordenadas normalizadas [-1..1, -1..1]
  scale?: number;
  color?: string;          // hex (ex: "#25d366", "#00f0ff")
  weight?: number;         // proporção de partículas do pool alocada para este ator
}

export interface HoloMotion {
  id: string;
  type?: 'svg' | 'preset' | 'dot';
  path?: string;
  preset?: HoloActor['preset'];
  from: string | [number, number]; // id de um ator ou coordenada
  via?: string | [number, number]; // ponto intermediário opcional (ex: ícone do WhatsApp)
  to: string | [number, number];
  curve?: number;                  // altura do arco Bézier
  durationMs?: number;
  color?: string;
  loop?: boolean;
}

export interface HoloCue {
  mode?: 'orb' | 'stage';
  clear?: boolean;
  actors?: HoloActor[];
  motion?: HoloMotion;
  holdMs?: number;
}

export interface CompiledHoloMotionMeta {
  active: boolean;
  from: [number, number, number];
  via: [number, number, number];
  to: [number, number, number];
  curve: number;
  durationMs: number;
  loop: boolean;
  colorRgb: [number, number, number];
}

export interface CompiledHoloScene {
  particleCount: number;
  mode: 'orb' | 'stage';
  hasCustomTargets: boolean;
  targetPositions: Float32Array;     // length = particleCount * 3
  targetColors: Float32Array;        // length = particleCount * 3 (RGB 0..1)
  hasCustomColorFlags: Float32Array; // length = particleCount (1.0 se cor customizada, 0.0 se usa cor de estado)
  isMotionFlags: Float32Array;       // length = particleCount (1.0 se partícula pertence ao motion)
  motionMeta: CompiledHoloMotionMeta;
}

export interface ExtractedHoloCuesResult {
  cleanText: string;
  cues: HoloCue[];
  hasUnclosedHolo: boolean;
}

/**
 * Converte string hexadecimal (#RRGGBB ou #RGB) para [r, g, b] normalizado em [0..1].
 */
export function hexToRgbNormalized(hex?: string, fallback: [number, number, number] = [0.06, 0.73, 0.51]): [number, number, number] {
  if (!hex || typeof hex !== 'string') return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    return [r, g, b];
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
  }
  return fallback;
}

/**
 * Gerador pseudo-aleatório determinístico leve (Mulberry32) para reprodutibilidade nos testes e fluidez na GPU.
 */
function createDeterministicRng(seed = 1337): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Segment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  len: number;
}

/**
 * Amostra N pontos distribuídos uniformemente ao longo de uma lista de segmentos 2D,
 * adicionando micro-espessura volumétrica 3D (z) para visual de nuvem de plasma holográfico.
 */
function samplePointsFromSegments(
  segments: Segment2D[],
  count: number,
  seed = 42,
  jitter = 0.025
): Array<[number, number, number]> {
  const rng = createDeterministicRng(seed);
  if (segments.length === 0 || count <= 0) {
    const fallback: Array<[number, number, number]> = [];
    for (let i = 0; i < count; i++) {
      const a = (2 * Math.PI * i) / Math.max(1, count);
      fallback.push([Math.cos(a) * 0.3, Math.sin(a) * 0.3, (rng() - 0.5) * 0.08]);
    }
    return fallback;
  }

  let totalLen = 0;
  for (const seg of segments) {
    totalLen += Math.max(1e-4, seg.len);
  }

  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < count; i++) {
    let targetDist = (i / Math.max(1, count)) * totalLen;
    let chosen = segments[segments.length - 1];
    let localT = 0.5;
    for (const seg of segments) {
      const segLen = Math.max(1e-4, seg.len);
      if (targetDist <= segLen) {
        chosen = seg;
        localT = targetDist / segLen;
        break;
      }
      targetDist -= segLen;
    }

    const jx = (rng() - 0.5) * jitter;
    const jy = (rng() - 0.5) * jitter;
    const jz = (rng() - 0.5) * (jitter * 1.8);
    const x = chosen.x1 + (chosen.x2 - chosen.x1) * localT + jx;
    const y = chosen.y1 + (chosen.y2 - chosen.y1) * localT + jy;
    pts.push([x, y, jz]);
  }
  return pts;
}

function addLineSeg(list: Segment2D[], x1: number, y1: number, x2: number, y2: number) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len > 1e-5) {
    list.push({ x1, y1, x2, y2, len });
  }
}

function addArcSegs(
  list: Segment2D[],
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAng = 0,
  endAng = Math.PI * 2,
  steps = 24
) {
  for (let i = 0; i < steps; i++) {
    const a1 = startAng + ((endAng - startAng) * i) / steps;
    const a2 = startAng + ((endAng - startAng) * (i + 1)) / steps;
    addLineSeg(list, cx + Math.cos(a1) * rx, cy + Math.sin(a1) * ry, cx + Math.cos(a2) * rx, cy + Math.sin(a2) * ry);
  }
}

/**
 * Gera nuvem de pontos normalizada [-0.55..0.55] para cada um dos 10 presets vetoriais canônicos.
 */
export function generatePresetPoints(
  preset: HoloPresetName = 'orb',
  count: number,
  seed = 101
): Array<[number, number, number]> {
  const rng = createDeterministicRng(seed);
  if (preset === 'orb') {
    const pts: Array<[number, number, number]> = [];
    const golden = (1 + Math.sqrt(5)) / 2;
    for (let i = 0; i < count; i++) {
      const theta = (2 * Math.PI * i) / golden;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / Math.max(1, count));
      const r = 0.42 + (rng() - 0.5) * 0.06;
      pts.push([
        Math.sin(phi) * Math.cos(theta) * r,
        Math.sin(phi) * Math.sin(theta) * r,
        Math.cos(phi) * r,
      ]);
    }
    return pts;
  }

  const segs: Segment2D[] = [];
  switch (preset) {
    case 'person': {
      // Cabeça + ombros/tronco + braços + pernas
      addArcSegs(segs, 0, 0.34, 0.14, 0.14, 0, Math.PI * 2, 20);
      addLineSeg(segs, 0, 0.20, 0, -0.15);
      addLineSeg(segs, -0.24, 0.10, 0.24, 0.10);
      addLineSeg(segs, -0.24, 0.10, -0.30, -0.10);
      addLineSeg(segs, 0.24, 0.10, 0.30, -0.10);
      addLineSeg(segs, 0, -0.15, -0.18, -0.48);
      addLineSeg(segs, 0, -0.15, 0.18, -0.48);
      break;
    }
    case 'phone': {
      // Corpo do smartphone + tela + botão/speaker
      addLineSeg(segs, -0.22, -0.42, 0.22, -0.42);
      addLineSeg(segs, 0.22, -0.42, 0.22, 0.42);
      addLineSeg(segs, 0.22, 0.42, -0.22, 0.42);
      addLineSeg(segs, -0.22, 0.42, -0.22, -0.42);
      addLineSeg(segs, -0.08, 0.35, 0.08, 0.35);
      addArcSegs(segs, 0, -0.34, 0.04, 0.04, 0, Math.PI * 2, 10);
      break;
    }
    case 'whatsapp': {
      // Balão de conversa + cauda inferior esquerda + fone interno
      addArcSegs(segs, 0, 0.04, 0.38, 0.36, -0.2 * Math.PI, 1.3 * Math.PI, 28);
      addLineSeg(segs, -0.26, -0.22, -0.40, -0.42);
      addLineSeg(segs, -0.40, -0.42, -0.12, -0.30);
      addArcSegs(segs, 0, 0.04, 0.18, 0.14, 0.75 * Math.PI, 1.85 * Math.PI, 14);
      break;
    }
    case 'envelope': {
      // Retângulo do envelope + aba em V
      addLineSeg(segs, -0.42, -0.26, 0.42, -0.26);
      addLineSeg(segs, 0.42, -0.26, 0.42, 0.26);
      addLineSeg(segs, 0.42, 0.26, -0.42, 0.26);
      addLineSeg(segs, -0.42, 0.26, -0.42, -0.26);
      addLineSeg(segs, -0.42, 0.26, 0, -0.04);
      addLineSeg(segs, 0, -0.04, 0.42, 0.26);
      break;
    }
    case 'clock': {
      // Mostrador circular + ponteiros de hora e minuto
      addArcSegs(segs, 0, 0, 0.42, 0.42, 0, Math.PI * 2, 32);
      addLineSeg(segs, 0, 0, 0, 0.28);
      addLineSeg(segs, 0, 0, 0.22, -0.08);
      break;
    }
    case 'car': {
      // Silhueta automotiva + teto + 2 rodas
      addLineSeg(segs, -0.46, -0.10, 0.46, -0.10);
      addLineSeg(segs, -0.46, -0.10, -0.42, 0.06);
      addLineSeg(segs, -0.42, 0.06, -0.22, 0.08);
      addLineSeg(segs, -0.22, 0.08, -0.10, 0.24);
      addLineSeg(segs, -0.10, 0.24, 0.18, 0.24);
      addLineSeg(segs, 0.18, 0.24, 0.30, 0.08);
      addLineSeg(segs, 0.30, 0.08, 0.46, 0.04);
      addLineSeg(segs, 0.46, 0.04, 0.46, -0.10);
      addArcSegs(segs, -0.26, -0.14, 0.11, 0.11, 0, Math.PI * 2, 16);
      addArcSegs(segs, 0.26, -0.14, 0.11, 0.11, 0, Math.PI * 2, 16);
      break;
    }
    case 'tree': {
      // Tronco + copa em camadas
      addLineSeg(segs, -0.06, -0.45, -0.06, -0.08);
      addLineSeg(segs, 0.06, -0.45, 0.06, -0.08);
      addLineSeg(segs, -0.34, -0.08, 0.34, -0.08);
      addLineSeg(segs, -0.34, -0.08, 0, 0.20);
      addLineSeg(segs, 0.34, -0.08, 0, 0.20);
      addLineSeg(segs, -0.26, 0.10, 0.26, 0.10);
      addLineSeg(segs, -0.26, 0.10, 0, 0.42);
      addLineSeg(segs, 0.26, 0.10, 0, 0.42);
      break;
    }
    case 'bird': {
      // Asas abertas em voo + corpo
      addArcSegs(segs, -0.20, 0.04, 0.24, 0.18, 0.1 * Math.PI, 0.9 * Math.PI, 16);
      addArcSegs(segs, 0.20, 0.04, 0.24, 0.18, 0.1 * Math.PI, 0.9 * Math.PI, 16);
      addLineSeg(segs, 0, 0.12, 0, -0.14);
      addLineSeg(segs, 0, -0.14, -0.10, -0.24);
      addLineSeg(segs, 0, -0.14, 0.10, -0.24);
      break;
    }
    case 'face': {
      // Contorno facial holográfico + olhos + expressão
      addArcSegs(segs, 0, 0, 0.36, 0.42, 0, Math.PI * 2, 30);
      addArcSegs(segs, -0.13, 0.10, 0.05, 0.05, 0, Math.PI * 2, 12);
      addArcSegs(segs, 0.13, 0.10, 0.05, 0.05, 0, Math.PI * 2, 12);
      addArcSegs(segs, 0, -0.10, 0.16, 0.09, 1.15 * Math.PI, 1.85 * Math.PI, 14);
      break;
    }
  }

  return samplePointsFromSegments(segs, count, seed, 0.022);
}

/**
 * Parser e amostrador vetorial de `<path d="..."/>` SVG livre gerado pelo LLM.
 * Suporta comandos M, L, H, V, C, Q, Z (absolutos e relativos) e normaliza para [-0.5..0.5].
 */
export function sampleSvgPathPoints(
  d: string,
  count: number,
  seed = 202
): Array<[number, number, number]> {
  const raw = (d || '').trim();
  if (!raw || count <= 0) {
    return generatePresetPoints('orb', count, seed);
  }

  const tokenRegex = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/g;
  const tokens: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(raw)) !== null) {
    tokens.push(m[0]);
  }

  const segs: Segment2D[] = [];
  let idx = 0;
  let cmd = 'M';
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;

  const nextNum = (): number => {
    if (idx >= tokens.length) return 0;
    const v = parseFloat(tokens[idx++]);
    return Number.isFinite(v) ? v : 0;
  };

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      idx++;
    }

    switch (cmd) {
      case 'M': {
        curX = nextNum();
        curY = nextNum();
        startX = curX;
        startY = curY;
        cmd = 'L';
        break;
      }
      case 'm': {
        curX += nextNum();
        curY += nextNum();
        startX = curX;
        startY = curY;
        cmd = 'l';
        break;
      }
      case 'L': {
        const nx = nextNum();
        const ny = nextNum();
        addLineSeg(segs, curX, curY, nx, ny);
        curX = nx;
        curY = ny;
        break;
      }
      case 'l': {
        const nx = curX + nextNum();
        const ny = curY + nextNum();
        addLineSeg(segs, curX, curY, nx, ny);
        curX = nx;
        curY = ny;
        break;
      }
      case 'H': {
        const nx = nextNum();
        addLineSeg(segs, curX, curY, nx, curY);
        curX = nx;
        break;
      }
      case 'h': {
        const nx = curX + nextNum();
        addLineSeg(segs, curX, curY, nx, curY);
        curX = nx;
        break;
      }
      case 'V': {
        const ny = nextNum();
        addLineSeg(segs, curX, curY, curX, ny);
        curY = ny;
        break;
      }
      case 'v': {
        const ny = curY + nextNum();
        addLineSeg(segs, curX, curY, curX, ny);
        curY = ny;
        break;
      }
      case 'Q':
      case 'q': {
        const isRel = cmd === 'q';
        const cx1 = (isRel ? curX : 0) + nextNum();
        const cy1 = (isRel ? curY : 0) + nextNum();
        const nx = (isRel ? curX : 0) + nextNum();
        const ny = (isRel ? curY : 0) + nextNum();
        const steps = 10;
        let px = curX;
        let py = curY;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const inv = 1 - t;
          const qx = inv * inv * curX + 2 * inv * t * cx1 + t * t * nx;
          const qy = inv * inv * curY + 2 * inv * t * cy1 + t * t * ny;
          addLineSeg(segs, px, py, qx, qy);
          px = qx;
          py = qy;
        }
        curX = nx;
        curY = ny;
        break;
      }
      case 'C':
      case 'c': {
        const isRel = cmd === 'c';
        const cx1 = (isRel ? curX : 0) + nextNum();
        const cy1 = (isRel ? curY : 0) + nextNum();
        const cx2 = (isRel ? curX : 0) + nextNum();
        const cy2 = (isRel ? curY : 0) + nextNum();
        const nx = (isRel ? curX : 0) + nextNum();
        const ny = (isRel ? curY : 0) + nextNum();
        const steps = 12;
        let px = curX;
        let py = curY;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const inv = 1 - t;
          const bx =
            inv * inv * inv * curX +
            3 * inv * inv * t * cx1 +
            3 * inv * t * t * cx2 +
            t * t * t * nx;
          const by =
            inv * inv * inv * curY +
            3 * inv * inv * t * cy1 +
            3 * inv * t * t * cy2 +
            t * t * t * ny;
          addLineSeg(segs, px, py, bx, by);
          px = bx;
          py = by;
        }
        curX = nx;
        curY = ny;
        break;
      }
      case 'Z':
      case 'z': {
        addLineSeg(segs, curX, curY, startX, startY);
        curX = startX;
        curY = startY;
        break;
      }
      default: {
        // Consome 1 número se comando desconhecido para evitar loop infinito
        nextNum();
        break;
      }
    }
  }

  if (segs.length === 0) {
    return generatePresetPoints('orb', count, seed);
  }

  // Normaliza bounding box para [-0.45..0.45] e inverte eixo Y do SVG (Y para baixo -> Y 3D para cima)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s.x1, s.x2);
    maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2);
    maxY = Math.max(maxY, s.y1, s.y2);
  }
  const span = Math.max(1e-4, maxX - minX, maxY - minY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const normSegs: Segment2D[] = segs.map((s) => {
    const x1 = ((s.x1 - cx) / span) * 0.85;
    const y1 = -((s.y1 - cy) / span) * 0.85;
    const x2 = ((s.x2 - cx) / span) * 0.85;
    const y2 = -((s.y2 - cy) / span) * 0.85;
    return { x1, y1, x2, y2, len: Math.hypot(x2 - x1, y2 - y1) };
  });

  return samplePointsFromSegments(normSegs, count, seed, 0.018);
}

/**
 * Traços vetoriais 2D para caracteres alfanuméricos e símbolos comuns (funciona 100% em Node e Browser).
 */
const GLYPH_STROKES: Record<string, Array<[number, number, number, number]>> = {
  '0': [[0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0]],
  '1': [[0.5, 0, 0.5, 1], [0.2, 0.8, 0.5, 1], [0.2, 0, 0.8, 0]],
  '2': [[0, 1, 1, 1], [1, 1, 1, 0.5], [1, 0.5, 0, 0.5], [0, 0.5, 0, 0], [0, 0, 1, 0]],
  '3': [[0, 1, 1, 1], [1, 1, 1, 0], [0.2, 0.5, 1, 0.5], [0, 0, 1, 0]],
  '4': [[0, 1, 0, 0.5], [0, 0.5, 1, 0.5], [1, 1, 1, 0]],
  '5': [[1, 1, 0, 1], [0, 1, 0, 0.5], [0, 0.5, 1, 0.5], [1, 0.5, 1, 0], [1, 0, 0, 0]],
  '6': [[1, 1, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 1, 0.5], [1, 0.5, 0, 0.5]],
  '7': [[0, 1, 1, 1], [1, 1, 0.3, 0]],
  '8': [[0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0], [0, 0.5, 1, 0.5]],
  '9': [[1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0.5], [0, 0.5, 1, 0.5]],
  ':': [[0.45, 0.25, 0.55, 0.35], [0.45, 0.65, 0.55, 0.75]],
  A: [[0, 0, 0.5, 1], [0.5, 1, 1, 0], [0.2, 0.4, 0.8, 0.4]],
  B: [[0, 0, 0, 1], [0, 1, 0.8, 1], [0.8, 1, 0.8, 0.5], [0, 0.5, 0.9, 0.5], [0.9, 0.5, 0.9, 0], [0.9, 0, 0, 0]],
  C: [[1, 1, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0]],
  D: [[0, 0, 0, 1], [0, 1, 0.8, 0.85], [0.8, 0.85, 0.8, 0.15], [0.8, 0.15, 0, 0]],
  E: [[1, 1, 0, 1], [0, 1, 0, 0], [0, 0.5, 0.8, 0.5], [0, 0, 1, 0]],
  F: [[1, 1, 0, 1], [0, 1, 0, 0], [0, 0.5, 0.8, 0.5]],
  G: [[1, 1, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 1, 0.5], [0.5, 0.5, 1, 0.5]],
  H: [[0, 0, 0, 1], [1, 0, 1, 1], [0, 0.5, 1, 0.5]],
  I: [[0.2, 1, 0.8, 1], [0.5, 0, 0.5, 1], [0.2, 0, 0.8, 0]],
  J: [[1, 1, 1, 0.1], [1, 0.1, 0.5, 0], [0.5, 0, 0, 0.2]],
  K: [[0, 0, 0, 1], [0, 0.5, 1, 1], [0, 0.5, 1, 0]],
  L: [[0, 1, 0, 0], [0, 0, 1, 0]],
  M: [[0, 0, 0, 1], [0, 1, 0.5, 0.4], [0.5, 0.4, 1, 1], [1, 1, 1, 0]],
  N: [[0, 0, 0, 1], [0, 1, 1, 0], [1, 0, 1, 1]],
  O: [[0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0]],
  P: [[0, 0, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0.5], [1, 0.5, 0, 0.5]],
  Q: [[0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0], [0.6, 0.3, 1.1, -0.1]],
  R: [[0, 0, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0.5], [1, 0.5, 0, 0.5], [0.4, 0.5, 1, 0]],
  S: [[1, 1, 0, 1], [0, 1, 0, 0.5], [0, 0.5, 1, 0.5], [1, 0.5, 1, 0], [1, 0, 0, 0]],
  T: [[0, 1, 1, 1], [0.5, 1, 0.5, 0]],
  U: [[0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 1, 1]],
  V: [[0, 1, 0.5, 0], [0.5, 0, 1, 1]],
  W: [[0, 1, 0.25, 0], [0.25, 0, 0.5, 0.6], [0.5, 0.6, 0.75, 0], [0.75, 0, 1, 1]],
  X: [[0, 1, 1, 0], [0, 0, 1, 1]],
  Y: [[0, 1, 0.5, 0.5], [1, 1, 0.5, 0.5], [0.5, 0.5, 0.5, 0]],
  Z: [[0, 1, 1, 1], [1, 1, 0, 0], [0, 0, 1, 0]],
  '?': [[0, 0.8, 0.5, 1], [0.5, 1, 1, 0.8], [1, 0.8, 0.5, 0.4], [0.5, 0.4, 0.5, 0.25], [0.5, 0.08, 0.5, 0]],
  '!': [[0.5, 1, 0.5, 0.3], [0.5, 0.1, 0.5, 0]],
  '+': [[0.5, 0.15, 0.5, 0.85], [0.15, 0.5, 0.85, 0.5]],
  '-': [[0.15, 0.5, 0.85, 0.5]],
};

/**
 * Amostra pontos 3D formando o texto solicitado (ex: "15:00", "AGORA", "OK").
 */
export function sampleTextPoints(
  text: string,
  count: number,
  seed = 303
): Array<[number, number, number]> {
  const clean = (text || 'JARVIS')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim()
    .slice(0, 18);

  if (!clean || count <= 0) {
    return generatePresetPoints('orb', count, seed);
  }

  const chars = Array.from(clean);
  const charAdv = 1.32;
  const totalWidth = Math.max(1, chars.length * charAdv - 0.32);
  const scaleFactor = Math.min(0.32, 0.92 / totalWidth);
  const segs: Segment2D[] = [];

  for (let cIdx = 0; cIdx < chars.length; cIdx++) {
    const ch = chars[cIdx];
    if (ch === ' ') continue;
    const strokes = GLYPH_STROKES[ch] || GLYPH_STROKES['O'];
    const baseX = (cIdx * charAdv - totalWidth / 2) * scaleFactor;
    const baseY = -0.5 * scaleFactor;
    for (const [x1, y1, x2, y2] of strokes) {
      addLineSeg(
        segs,
        baseX + x1 * scaleFactor,
        baseY + y1 * scaleFactor * 1.35,
        baseX + x2 * scaleFactor,
        baseY + y2 * scaleFactor * 1.35
      );
    }
  }

  return samplePointsFromSegments(segs, count, seed, 0.014);
}

/**
 * Compila um `HoloCue` (atores + motion) em buffers Float32Array prontos para upload em 1 draw call WebGL.
 * Preserva um núcleo vivo do Orbe (~16% das partículas) enquanto ~84% fluem para formar os atores e gestos.
 */
export function compileHoloScene(
  cue: HoloCue | null | undefined,
  particleCount: number = HOLO_PARTICLE_COUNT
): CompiledHoloScene {
  const targetPositions = new Float32Array(particleCount * 3);
  const targetColors = new Float32Array(particleCount * 3);
  const hasCustomColorFlags = new Float32Array(particleCount);
  const isMotionFlags = new Float32Array(particleCount);

  const defaultMotionMeta: CompiledHoloMotionMeta = {
    active: false,
    from: [-0.6, 0, 0],
    via: [0, 0.35, 0],
    to: [0.6, 0, 0],
    curve: 0.35,
    durationMs: 1800,
    loop: true,
    colorRgb: [0.0, 0.96, 1.0],
  };

  if (!cue || cue.clear || ((!cue.actors || cue.actors.length === 0) && !cue.motion)) {
    const orbPts = generatePresetPoints('orb', particleCount, 77);
    for (let i = 0; i < particleCount; i++) {
      const p = orbPts[i];
      targetPositions[i * 3] = p[0] * 2.0;
      targetPositions[i * 3 + 1] = p[1] * 2.0;
      targetPositions[i * 3 + 2] = p[2] * 2.0;
    }
    return {
      particleCount,
      mode: cue?.mode || 'orb',
      hasCustomTargets: false,
      targetPositions,
      targetColors,
      hasCustomColorFlags,
      isMotionFlags,
      motionMeta: defaultMotionMeta,
    };
  }

  const mode = cue.mode || 'orb';
  const actors = Array.isArray(cue.actors) ? cue.actors : [];
  const hasMotion = Boolean(cue.motion);

  // Reserva ~14% das partículas para manter a alma central do Orbe pulsando e ~12% para o projétil/fluxo de motion
  const motionCount = hasMotion ? Math.floor(particleCount * 0.12) : 0;
  const orbAnchorCount = actors.length > 0 ? Math.floor(particleCount * 0.14) : particleCount - motionCount;
  const actorsPoolCount = Math.max(0, particleCount - orbAnchorCount - motionCount);

  let writeCursor = 0;

  // 1. Núcleo de ancoragem do Orbe (mantém o Orbe vivo enquanto imagina os objetos ao redor)
  const anchorPts = generatePresetPoints('orb', orbAnchorCount, 88);
  for (let i = 0; i < orbAnchorCount && writeCursor < particleCount; i++, writeCursor++) {
    const p = anchorPts[i];
    targetPositions[writeCursor * 3] = p[0] * 1.15;
    targetPositions[writeCursor * 3 + 1] = p[1] * 1.15;
    targetPositions[writeCursor * 3 + 2] = p[2] * 1.15;
    hasCustomColorFlags[writeCursor] = 0.0;
  }

  // Mapa de coordenadas de cada ator para resolver motion.from / via / to por ID
  const actorCoordsMap = new Map<string, [number, number]>();
  for (const act of actors) {
    if (act.id && Array.isArray(act.pos) && act.pos.length >= 2) {
      actorCoordsMap.set(act.id, [Number(act.pos[0]) || 0, Number(act.pos[1]) || 0]);
    }
  }

  // 2. Atores Holográficos
  if (actors.length > 0 && actorsPoolCount > 0) {
    const totalWeight = actors.reduce((acc, a) => acc + Math.max(0.05, Number(a.weight) || 1), 0);
    let remainingActorParticles = actorsPoolCount;

    for (let aIdx = 0; aIdx < actors.length; aIdx++) {
      const actor = actors[aIdx];
      const w = Math.max(0.05, Number(actor.weight) || 1);
      const countForActor =
        aIdx === actors.length - 1
          ? remainingActorParticles
          : Math.max(16, Math.floor((w / totalWeight) * actorsPoolCount));
      remainingActorParticles = Math.max(0, remainingActorParticles - countForActor);

      let localPts: Array<[number, number, number]>;
      if (actor.type === 'text') {
        localPts = sampleTextPoints(actor.content || actor.id || 'JARVIS', countForActor, 400 + aIdx);
      } else if (actor.type === 'svg' && actor.path) {
        localPts = sampleSvgPathPoints(actor.path, countForActor, 500 + aIdx);
      } else {
        localPts = generatePresetPoints(actor.preset || 'orb', countForActor, 600 + aIdx);
      }

      const scale = Math.max(0.2, Math.min(3.0, Number(actor.scale) || 1.0));
      const posOffsetX = (Array.isArray(actor.pos) ? Number(actor.pos[0]) || 0 : 0) * 1.25;
      const posOffsetY = (Array.isArray(actor.pos) ? Number(actor.pos[1]) || 0 : 0) * 1.25;
      const hasColor = Boolean(actor.color);
      const [cr, cg, cb] = hexToRgbNormalized(actor.color);

      for (let i = 0; i < localPts.length && writeCursor < particleCount; i++, writeCursor++) {
        const lp = localPts[i];
        targetPositions[writeCursor * 3] = posOffsetX + lp[0] * scale;
        targetPositions[writeCursor * 3 + 1] = posOffsetY + lp[1] * scale;
        targetPositions[writeCursor * 3 + 2] = lp[2] * scale;
        if (hasColor) {
          targetColors[writeCursor * 3] = cr;
          targetColors[writeCursor * 3 + 1] = cg;
          targetColors[writeCursor * 3 + 2] = cb;
          hasCustomColorFlags[writeCursor] = 1.0;
        } else {
          hasCustomColorFlags[writeCursor] = 0.0;
        }
      }
    }
  }

  // 3. Partículas de Movimento (Arco Bézier `from -> via -> to`)
  const resolvePoint = (ref: string | [number, number] | undefined, fallback: [number, number]): [number, number, number] => {
    if (!ref) return [fallback[0] * 1.25, fallback[1] * 1.25, 0.12];
    if (Array.isArray(ref) && ref.length >= 2) {
      return [(Number(ref[0]) || 0) * 1.25, (Number(ref[1]) || 0) * 1.25, 0.12];
    }
    if (typeof ref === 'string' && actorCoordsMap.has(ref)) {
      const c = actorCoordsMap.get(ref)!;
      return [c[0] * 1.25, c[1] * 1.25, 0.12];
    }
    return [fallback[0] * 1.25, fallback[1] * 1.25, 0.12];
  };

  let motionMeta = defaultMotionMeta;
  if (cue.motion && motionCount > 0) {
    const m = cue.motion;
    const fromPt = resolvePoint(m.from, [-0.6, 0]);
    const toPt = resolvePoint(m.to, [0.6, 0]);
    const curveHeight = typeof m.curve === 'number' ? m.curve : 0.35;
    const viaPt: [number, number, number] = m.via
      ? resolvePoint(m.via, [(fromPt[0] + toPt[0]) / 2.5, (fromPt[1] + toPt[1]) / 2.5 + curveHeight])
      : [(fromPt[0] + toPt[0]) * 0.5, (fromPt[1] + toPt[1]) * 0.5 + curveHeight, 0.22];
    const colorRgb = hexToRgbNormalized(m.color, [0.0, 0.96, 1.0]);

    motionMeta = {
      active: true,
      from: fromPt,
      via: viaPt,
      to: toPt,
      curve: curveHeight,
      durationMs: Math.max(400, Number(m.durationMs) || 1800),
      loop: m.loop !== false,
      colorRgb,
    };

    const motionShapePts =
      m.type === 'svg' && m.path
        ? sampleSvgPathPoints(m.path, motionCount, 901)
        : m.type === 'preset' && m.preset
        ? generatePresetPoints(m.preset, motionCount, 902)
        : generatePresetPoints('orb', motionCount, 903);

    const motionScale = m.type === 'dot' || !m.type ? 0.22 : 0.36;
    for (let i = 0; i < motionShapePts.length && writeCursor < particleCount; i++, writeCursor++) {
      const mp = motionShapePts[i];
      // Posição local relativa ao centro do projétil Bézier
      targetPositions[writeCursor * 3] = mp[0] * motionScale;
      targetPositions[writeCursor * 3 + 1] = mp[1] * motionScale;
      targetPositions[writeCursor * 3 + 2] = mp[2] * motionScale;
      targetColors[writeCursor * 3] = colorRgb[0];
      targetColors[writeCursor * 3 + 1] = colorRgb[1];
      targetColors[writeCursor * 3 + 2] = colorRgb[2];
      hasCustomColorFlags[writeCursor] = 1.0;
      isMotionFlags[writeCursor] = 1.0;
    }
  }

  return {
    particleCount,
    mode,
    hasCustomTargets: true,
    targetPositions,
    targetColors,
    hasCustomColorFlags,
    isMotionFlags,
    motionMeta,
  };
}

/**
 * Extrai e remove blocos `<holo>{JSON}</holo>` do texto do LLM, retendo tags `<holo` abertas durante o streaming
 * para que o JSON de coreografia jamais seja pronunciado pelo TTS ou exibido cru no chat.
 */
export function extractHoloCues(text: string): ExtractedHoloCuesResult {
  if (!text) {
    return { cleanText: '', cues: [], hasUnclosedHolo: false };
  }

  const cues: HoloCue[] = [];
  let working = text.replace(/<holo\b[^>]*>([\s\S]*?)<\/holo>/gi, (_match, jsonBody) => {
    const rawJson = (jsonBody || '').trim();
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        if (parsed && typeof parsed === 'object') {
          cues.push(parsed as HoloCue);
        }
      } catch {
        // Tolerância a JSON parcial ou malformado: ignora silenciosamente sem vazar no TTS
      }
    }
    return ' ';
  });

  let hasUnclosedHolo = false;
  const openHoloMatch =
    working.match(/<holo(?:\b[^>]*>|\s|$)[\s\S]*$/i) ||
    working.match(/<(?:h|ho|hol|holo)$/i);
  if (openHoloMatch && openHoloMatch.index !== undefined) {
    hasUnclosedHolo = true;
    working = working.slice(0, openHoloMatch.index);
  }

  const cleanText = working
    .replace(/<\/holo>/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanText, cues, hasUnclosedHolo };
}

/**
 * Imaginação gestual automática do Jarvis quando ele fala sem tag `<holo>` explícita:
 * projeta formas sutis no próprio Orbe de acordo com o tema semântico da frase falada.
 */
export function inferGestureHoloCueFromSpeech(sentence: string): HoloCue | null {
  const s = (sentence || '').trim();
  if (s.length < 4) return null;

  const norm = s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // 1. Horário / Relógio
  const timeMatch = s.match(/\b(\d{1,2})\s*(?:h|:|horas?)\s*(?:e\s*(\d{1,2}))?/i);
  if (timeMatch || /\b(?:horas?\s+sao|relogio|horario|meio-dia|meia-noite)\b/.test(norm)) {
    const hh = timeMatch ? timeMatch[1].padStart(2, '0') : '';
    const mm = timeMatch && timeMatch[2] ? timeMatch[2].padStart(2, '0') : '00';
    const label = hh ? `${hh}:${mm}` : 'AGORA';
    return {
      mode: 'orb',
      actors: [
        { id: 'clock_icon', type: 'preset', preset: 'clock', pos: [-0.36, 0.08], scale: 0.72, color: '#00f5ff', weight: 0.45 },
        { id: 'time_txt', type: 'text', content: label, pos: [0.28, -0.05], scale: 0.85, color: '#10b981', weight: 0.55 },
      ],
    };
  }

  // 2. WhatsApp / Mensagem / Envio
  if (/\b(?:whatsapp|mensagem|enviei|enviar|recado|contato|celular|telefone)\b/.test(norm)) {
    return {
      mode: 'orb',
      actors: [
        { id: 'sender', type: 'preset', preset: 'person', pos: [-0.55, -0.05], scale: 0.65, color: '#00f5ff', weight: 0.35 },
        { id: 'wa', type: 'preset', preset: 'whatsapp', pos: [0.0, 0.28], scale: 0.65, color: '#25d366', weight: 0.3 },
        { id: 'phone', type: 'preset', preset: 'phone', pos: [0.55, -0.05], scale: 0.65, color: '#10b981', weight: 0.35 },
      ],
      motion: {
        id: 'msg_flow',
        type: 'preset',
        preset: 'envelope',
        from: 'sender',
        via: 'wa',
        to: 'phone',
        curve: 0.32,
        durationMs: 1600,
        color: '#25d366',
        loop: true,
      },
    };
  }

  // 3. E-mail / Carta / Nota
  if (/\b(?:e-?mail|nota|anotacao|bloco\s+de\s+notas|lembrete|compromisso|agenda)\b/.test(norm)) {
    return {
      mode: 'orb',
      actors: [
        { id: 'env', type: 'preset', preset: 'envelope', pos: [0, 0.05], scale: 0.9, color: '#10b981', weight: 1.0 },
      ],
    };
  }

  // 4. Carro / Trânsito / Rota / Viagem
  if (/\b(?:carro|transito|rota|viagem|estrada|caminho|caldas\s+novas)\b/.test(norm)) {
    return {
      mode: 'orb',
      actors: [
        { id: 'car_act', type: 'preset', preset: 'car', pos: [0, 0], scale: 0.95, color: '#00f5ff', weight: 1.0 },
      ],
    };
  }

  // 5. Clima / Natureza / Árvore / Pássaro
  if (/\b(?:clima|tempo|natureza|arvore|parque|chuva|sol)\b/.test(norm)) {
    return {
      mode: 'orb',
      actors: [
        { id: 'tree_act', type: 'preset', preset: 'tree', pos: [-0.28, -0.05], scale: 0.85, color: '#10b981', weight: 0.6 },
        { id: 'bird_act', type: 'preset', preset: 'bird', pos: [0.32, 0.25], scale: 0.65, color: '#00f5ff', weight: 0.4 },
      ],
    };
  }

  // 6. Família / Pessoas / Identidade
  if (/\b(?:familia|mae|pai|patricia|visitante|amigo|voz\s+salva|reconheco)\b/.test(norm)) {
    return {
      mode: 'orb',
      actors: [
        { id: 'person_act', type: 'preset', preset: 'person', pos: [0, 0], scale: 0.9, color: '#00f5ff', weight: 1.0 },
      ],
    };
  }

  return null;
}

export type HoloCueListener = (cue: HoloCue | null, compiled: CompiledHoloScene) => void;

export class HologramEngine {
  private currentCue: HoloCue | null = null;
  private currentCompiled: CompiledHoloScene = compileHoloScene(null, HOLO_PARTICLE_COUNT);
  private queuedCues: HoloCue[] = [];
  private listeners = new Set<HoloCueListener>();
  private stageReturnTimer: ReturnType<typeof setTimeout> | null = null;
  private holdClearTimer: ReturnType<typeof setTimeout> | null = null;
  private isInStageMode = false;

  public subscribe(listener: HoloCueListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getCurrentCue(): HoloCue | null {
    return this.currentCue;
  }

  public getCurrentCompiledScene(): CompiledHoloScene {
    return this.currentCompiled;
  }

  public enqueueCues(cues: HoloCue[]): void {
    if (!Array.isArray(cues) || cues.length === 0) return;
    this.queuedCues.push(...cues);
  }

  public dequeueNextCue(): HoloCue | null {
    return this.queuedCues.shift() || null;
  }

  public getQueuedCount(): number {
    return this.queuedCues.length;
  }

  /**
   * Dispara uma cena holográfica imediatamente na GPU e gerencia transição de modo 'stage' se solicitado.
   */
  public dispatchCue(cue: HoloCue | null): CompiledHoloScene {
    if (this.stageReturnTimer) {
      clearTimeout(this.stageReturnTimer);
      this.stageReturnTimer = null;
    }
    if (this.holdClearTimer) {
      clearTimeout(this.holdClearTimer);
      this.holdClearTimer = null;
    }

    if (!cue || cue.clear) {
      this.currentCue = null;
      this.currentCompiled = compileHoloScene(null, HOLO_PARTICLE_COUNT);
      this.notifyListeners();
      return this.currentCompiled;
    }

    this.currentCue = cue;
    this.currentCompiled = compileHoloScene(cue, HOLO_PARTICLE_COUNT);

    if (cue.mode === 'stage') {
      this.enterStageMode();
    }

    if (typeof cue.holdMs === 'number' && cue.holdMs > 0) {
      this.holdClearTimer = setTimeout(() => {
        this.clearSceneOnly();
      }, cue.holdMs);
    }

    this.notifyListeners();
    return this.currentCompiled;
  }

  /**
   * Acionado no início de cada sentença falada pelo TTS:
   * consome o próximo `<holo>` enfileirado ou infere um gesto visual orgânico da própria fala.
   */
  public triggerForSpokenSentence(sentence: string): CompiledHoloScene | null {
    const explicitCue = this.dequeueNextCue();
    if (explicitCue) {
      return this.dispatchCue(explicitCue);
    }
    const inferred = inferGestureHoloCueFromSpeech(sentence);
    if (inferred) {
      return this.dispatchCue(inferred);
    }
    return null;
  }

  public clearSceneOnly(): void {
    this.currentCue = null;
    this.currentCompiled = compileHoloScene(null, HOLO_PARTICLE_COUNT);
    this.notifyListeners();
  }

  /**
   * Ao término da fala do Jarvis: dissolve os atores suavemente de volta para a esfera do Orbe
   * e, se estiver em modo 'stage', retorna para 'orb' 440x440 após 3 segundos.
   */
  public onSpeechEnded(stageReturnDelayMs = 3000): void {
    this.queuedCues = [];
    this.clearSceneOnly();
    if (this.isInStageMode) {
      if (this.stageReturnTimer) clearTimeout(this.stageReturnTimer);
      this.stageReturnTimer = setTimeout(() => {
        this.exitStageModeToOrb();
      }, Math.max(0, stageReturnDelayMs));
    }
  }

  /**
   * Em interrupção / barge-in: limpa fila imediatamente e restaura o Orbe 440x440 sem esperar 3s.
   */
  public onInterrupted(): void {
    this.queuedCues = [];
    if (this.stageReturnTimer) {
      clearTimeout(this.stageReturnTimer);
      this.stageReturnTimer = null;
    }
    if (this.holdClearTimer) {
      clearTimeout(this.holdClearTimer);
      this.holdClearTimer = null;
    }
    this.clearSceneOnly();
    if (this.isInStageMode) {
      this.exitStageModeToOrb();
    }
  }

  private enterStageMode(): void {
    this.isInStageMode = true;
    try {
      if (typeof window !== 'undefined' && (window as any).electronAPI?.setWindowMode) {
        (window as any).electronAPI.setWindowMode('stage');
      }
    } catch {}
  }

  private exitStageModeToOrb(): void {
    this.isInStageMode = false;
    try {
      if (typeof window !== 'undefined' && (window as any).electronAPI?.setWindowMode) {
        (window as any).electronAPI.setWindowMode('orb');
      }
    } catch {}
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.currentCue, this.currentCompiled);
      } catch {}
    }
  }
}

export const hologramEngine = new HologramEngine();
