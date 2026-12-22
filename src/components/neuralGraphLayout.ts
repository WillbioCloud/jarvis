import { MemoryAtom, MemoryCategory } from '../services/memoryCompressor';

export interface GraphNode {
  id: string;
  label: string;
  sublabel?: string;
  type: 'root' | 'category' | 'branch' | 'atom';
  category: MemoryCategory | 'all';
  weight: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  glowColor: string;
  parentId?: string;
  originalAtom?: MemoryAtom;
}

export interface GraphLink {
  sourceId: string;
  targetId: string;
  type: 'tree' | 'cross';
  length: number;
  strength: number;
  color: string;
  curvature: number;
  commonTags?: string[];
}

export const CATEGORY_CONFIG: Record<
  MemoryCategory,
  { label: string; color: string; glow: string; border: string; bg: string; description: string }
> = {
  preferencias: {
    label: 'Preferências',
    color: '#10b981',
    glow: 'rgba(16, 185, 129, 0.5)',
    border: 'border-emerald-500/40',
    bg: 'bg-emerald-500/10 text-emerald-400',
    description: 'Tom de voz, estilo de resposta e regras de conduta do usuário',
  },
  projetos: {
    label: 'Projetos',
    color: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.5)',
    border: 'border-sky-500/40',
    bg: 'bg-sky-500/10 text-sky-400',
    description: 'Aplicações ativas, arquitetura de sistemas e repositórios',
  },
  decisoes: {
    label: 'Decisões',
    color: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.5)',
    border: 'border-amber-500/40',
    bg: 'bg-amber-500/10 text-amber-400',
    description: 'Escolhas arquiteturais, padrões técnicos e notas estratégicas',
  },
  ferramentas: {
    label: 'Ferramentas',
    color: '#a855f7',
    glow: 'rgba(168, 85, 247, 0.5)',
    border: 'border-violet-500/40',
    bg: 'bg-violet-500/10 text-violet-400',
    description: 'APIs, integrações de SO, automações e utilitários',
  },
  sistema: {
    label: 'Sistema',
    color: '#06b6d4',
    glow: 'rgba(6, 182, 212, 0.5)',
    border: 'border-cyan-500/40',
    bg: 'bg-cyan-500/10 text-cyan-400',
    description: 'Atalhos globais, janelas e configurações do assistente',
  },
  conhecimentos: {
    label: 'Conhecimentos',
    color: '#ec4899',
    glow: 'rgba(236, 72, 153, 0.5)',
    border: 'border-pink-500/40',
    bg: 'bg-pink-500/10 text-pink-400',
    description: 'Noções técnicas, fundamentos de artes, regras de design e frameworks',
  },
  comportamento: {
    label: 'Comportamento',
    color: '#f43f5e',
    glow: 'rgba(244, 63, 94, 0.5)',
    border: 'border-rose-500/40',
    bg: 'bg-rose-500/10 text-rose-400',
    description: 'Hábitos do usuário, pontos de atenção, prazos e rotinas de produtividade',
  },
  biometria: {
    label: 'Biometria',
    color: '#14b8a6',
    glow: 'rgba(20, 184, 166, 0.5)',
    border: 'border-teal-500/40',
    bg: 'bg-teal-500/10 text-teal-400',
    description: 'Perfis vocais, similaridade biométrica ECAPA-TDNN e controle de acesso',
  },
  comercial: {
    label: 'Comercial',
    color: '#eab308',
    glow: 'rgba(234, 179, 8, 0.5)',
    border: 'border-yellow-500/40',
    bg: 'bg-yellow-500/10 text-yellow-400',
    description: 'Clientes, propostas, preços, negociações e receios de fechamento',
  },
};

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.substring(0, 2), 16) || 0;
  const g = parseInt(clean.substring(2, 4), 16) || 0;
  const b = parseInt(clean.substring(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Hash determinístico simples para variar levemente comprimentos e ângulos de dendritos sem aleatoriedade.
 */
function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/**
 * Calcula layout neural estático, determinístico e livre de sobreposição em camadas dendríticas:
 * - NÚCLEO JARVIS fixo ao centro
 * - Cada categoria recebe um setor angular dedicado proporcional à quantidade de memórias
 * - Resolução anti-colisão síncrona em 150 iterações levando em conta raio + largura estimada de rótulo
 * - Coordenadas congeladas (vx = 0, vy = 0) para zero vibração no canvas
 */
export function computeStaticNeuralLayout(
  rawAtoms: MemoryAtom[],
  width: number,
  height: number
): { nodes: GraphNode[]; links: GraphLink[] } {
  const centerX = width / 2;
  const centerY = height / 2;
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];

  const rootNode: GraphNode = {
    id: 'root',
    label: 'NÚCLEO JARVIS',
    sublabel: `${rawAtoms.length} Fatos Sinápticos`,
    type: 'root',
    category: 'all',
    weight: 10,
    x: centerX,
    y: centerY,
    vx: 0,
    vy: 0,
    radius: 12,
    color: '#00f0ff',
    glowColor: 'rgba(0, 240, 255, 0.65)',
  };
  nodes.push(rootNode);

  const categories: MemoryCategory[] = [
    'preferencias',
    'projetos',
    'decisoes',
    'ferramentas',
    'sistema',
    'conhecimentos',
    'comportamento',
    'biometria',
    'comercial',
  ];

  const activeCats = categories.filter((cat) => rawAtoms.some((a) => (a.c || 'sistema') === cat));
  if (activeCats.length === 0) {
    return { nodes, links };
  }

  // Distribui setores angulares proporcionais ao peso de cada categoria (com piso mínimo para leitura)
  const sectorWeights = activeCats.map((cat) => {
    const count = rawAtoms.filter((a) => (a.c || 'sistema') === cat).length;
    return Math.max(1.5, Math.sqrt(count) + count * 0.25);
  });
  const totalSectorWeight = sectorWeights.reduce((acc, w) => acc + w, 0) || 1;
  const branchMap = new Map<string, GraphNode>();

  let currentSectorStart = -Math.PI / 2;
  const baseRadiusScale = Math.max(0.85, Math.min(1.4, Math.min(width, height) / 680));

  activeCats.forEach((cat, cIdx) => {
    const config = CATEGORY_CONFIG[cat];
    const sectorSpan = (sectorWeights[cIdx] / totalSectorWeight) * Math.PI * 2;
    const sectorCenterAngle = currentSectorStart + sectorSpan / 2;
    currentSectorStart += sectorSpan;

    const catDist = 145 * baseRadiusScale;
    const catX = centerX + Math.cos(sectorCenterAngle) * catDist;
    const catY = centerY + Math.sin(sectorCenterAngle) * catDist;
    const catId = `cat_${cat}`;

    const catAtoms = rawAtoms
      .filter((a) => (a.c || 'sistema') === cat)
      .sort((a, b) => a.k.localeCompare(b.k));

    const catNode: GraphNode = {
      id: catId,
      label: config.label.toUpperCase(),
      sublabel: `${catAtoms.length} fatos`,
      type: 'category',
      category: cat,
      weight: 8,
      x: catX,
      y: catY,
      vx: 0,
      vy: 0,
      radius: 9,
      color: config.color,
      glowColor: config.glow,
      parentId: 'root',
    };
    nodes.push(catNode);

    links.push({
      sourceId: 'root',
      targetId: catId,
      type: 'tree',
      length: catDist,
      strength: 0,
      color: hexToRgba(config.color, 0.34),
      curvature: (cIdx % 2 === 0 ? 1 : -1) * 18,
    });

    const usableSpan = Math.max(0.28, sectorSpan * 0.84);

    catAtoms.forEach((atom, aIdx) => {
      const ratio = catAtoms.length === 1 ? 0 : (aIdx / (catAtoms.length - 1)) - 0.5;
      const atomAngle = sectorCenterAngle + ratio * usableSpan;
      let parentNodeId = catId;
      let currentDist = catDist;

      if (atom.hierarchyPath && atom.hierarchyPath.length > 2) {
        const branchSegments = atom.hierarchyPath.slice(2, atom.hierarchyPath.length - 1);
        branchSegments.forEach((segment, sIdx) => {
          const branchKey = `branch_${cat}_${branchSegments.slice(0, sIdx + 1).join('_')}`;
          currentDist += 58 * baseRadiusScale;
          let branchNode = branchMap.get(branchKey);
          if (!branchNode) {
            const bAngle = sectorCenterAngle + ratio * usableSpan * 0.72;
            const bX = centerX + Math.cos(bAngle) * currentDist;
            const bY = centerY + Math.sin(bAngle) * currentDist;
            branchNode = {
              id: branchKey,
              label: segment.toUpperCase(),
              sublabel: `Ramo: ${segment}`,
              type: 'branch',
              category: cat,
              weight: 6,
              x: bX,
              y: bY,
              vx: 0,
              vy: 0,
              radius: 6.5,
              color: config.color,
              glowColor: config.glow,
              parentId: parentNodeId,
            };
            nodes.push(branchNode);
            branchMap.set(branchKey, branchNode);

            links.push({
              sourceId: parentNodeId,
              targetId: branchKey,
              type: 'tree',
              length: 58 * baseRadiusScale,
              strength: 0,
              color: hexToRgba(config.color, 0.28),
              curvature: (sIdx % 2 === 0 ? 1 : -1) * 14,
            });
          }
          parentNodeId = branchKey;
        });
      }

      const ringLayer = Math.floor(aIdx / 4);
      const jitterOffset = (deterministicHash(atom.k) - 0.5) * 18;
      const atomDist =
        currentDist + (92 + (aIdx % 2) * 44 + ringLayer * 38) * baseRadiusScale + jitterOffset;
      const atomX = centerX + Math.cos(atomAngle) * atomDist;
      const atomY = centerY + Math.sin(atomAngle) * atomDist;
      const atomId = `atom_${atom.k}`;
      const nodeRadius = 4.5 + (Math.max(1, Math.min(10, atom.w)) / 10) * 2.5;

      const atomNode: GraphNode = {
        id: atomId,
        label: atom.title || atom.k.replace(/_/g, ' '),
        sublabel: atom.v,
        type: 'atom',
        category: cat,
        weight: atom.w,
        x: atomX,
        y: atomY,
        vx: 0,
        vy: 0,
        radius: nodeRadius,
        color: config.color,
        glowColor: config.glow,
        parentId: parentNodeId,
        originalAtom: atom,
      };
      nodes.push(atomNode);

      links.push({
        sourceId: parentNodeId,
        targetId: atomId,
        type: 'tree',
        length: Math.hypot(atomX - centerX, atomY - centerY),
        strength: 0,
        color: hexToRgba(config.color, 0.22),
        curvature: ((aIdx % 3) - 1) * 16 + (deterministicHash(atom.k + '_c') - 0.5) * 10,
      });
    });
  });

  // Conexões sinápticas cruzadas (Cross-links por tags em comum)
  const atomNodes = nodes.filter((n) => n.type === 'atom' && n.originalAtom);
  const crossMap = new Map<string, number>();

  for (let i = 0; i < atomNodes.length; i++) {
    const a1 = atomNodes[i];
    const tags1 = a1.originalAtom!.tags || [];

    for (let j = i + 1; j < atomNodes.length; j++) {
      const a2 = atomNodes[j];
      const count1 = crossMap.get(a1.id) || 0;
      const count2 = crossMap.get(a2.id) || 0;
      if (count1 >= 2 || count2 >= 2) continue;

      const tags2 = a2.originalAtom!.tags || [];
      const common = tags1.filter((t) => tags2.includes(t));
      if (common.length > 0) {
        links.push({
          sourceId: a1.id,
          targetId: a2.id,
          type: 'cross',
          length: 160,
          strength: 0,
          color: 'rgba(56, 189, 248, 0.16)',
          curvature: (deterministicHash(a1.id + a2.id) > 0.5 ? 1 : -1) * 24,
          commonTags: common,
        });
        crossMap.set(a1.id, count1 + 1);
        crossMap.set(a2.id, count2 + 1);
      }
    }
  }

  // Resolução anti-colisão síncrona única (150 iterações) considerando raio + largura da pílula de rótulo
  const pillHalfWidth = (n: GraphNode) => {
    const chars = Math.min(22, (n.label || '').length);
    return Math.max(n.radius + 14, chars * 3.0 + 12);
  };
  const pillHalfHeight = (n: GraphNode) => n.radius + 20;

  const nodeMap = new Map<string, GraphNode>();
  nodes.forEach((n) => nodeMap.set(n.id, n));

  for (let iter = 0; iter < 150; iter++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const n1 = nodes[i];
        const n2 = nodes[j];

        const dx = n2.x - n1.x;
        const dy = n2.y - n1.y;
        const minReqX = (pillHalfWidth(n1) + pillHalfWidth(n2)) * 0.72 + 10;
        const minReqY = pillHalfHeight(n1) + pillHalfHeight(n2) + 8;

        const normDist = Math.hypot(dx / minReqX, dy / minReqY);
        if (normDist < 1.0) {
          const safeDx = Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01 ? (j % 2 === 0 ? 1 : -1) : dx;
          const safeDy = Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01 ? (i % 2 === 0 ? 1 : -1) : dy;
          const len = Math.hypot(safeDx, safeDy) || 1;
          const overlap = (1.0 - normDist) * 16;

          const ux = (safeDx / len) * overlap;
          const uy = (safeDy / len) * overlap;

          if (n1.type === 'root') {
            n2.x += ux * 1.1;
            n2.y += uy * 1.1;
          } else if (n2.type === 'root') {
            n1.x -= ux * 1.1;
            n1.y -= uy * 1.1;
          } else {
            const w1 = n1.type === 'category' ? 0.25 : 0.5;
            const w2 = n2.type === 'category' ? 0.25 : 0.5;
            n1.x -= ux * w1;
            n1.y -= uy * w1;
            n2.x += ux * w2;
            n2.y += uy * w2;
          }
        }
      }
    }

    // Mantém nós filhos levemente ancorados ao ângulo de seu nó pai para preservar forma dendrítica
    for (const node of nodes) {
      if (node.type === 'root' || !node.parentId) continue;
      const parent = nodeMap.get(node.parentId);
      if (!parent) continue;
      const distFromParent = Math.hypot(node.x - parent.x, node.y - parent.y);
      const minParentGap = node.type === 'category' ? 120 * baseRadiusScale : 54;
      if (distFromParent < minParentGap) {
        const dx = node.x - parent.x || 1;
        const dy = node.y - parent.y || 1;
        const l = Math.hypot(dx, dy) || 1;
        node.x += (dx / l) * ((minParentGap - distFromParent) * 0.35);
        node.y += (dy / l) * ((minParentGap - distFromParent) * 0.35);
      }
    }
  }

  // Congela velocidades após convergência
  for (const n of nodes) {
    n.vx = 0;
    n.vy = 0;
  }

  return { nodes, links };
}
