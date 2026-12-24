import { categories, categoryLabels, organizeAtom } from '../services/memoryCategories';
import { MemoryAtom, MemoryCategory } from '../services/memoryCompressor';
import { ARM_COUNT, spiralPoint } from './spiralGalaxy';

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
  orbit?: {arm:number; distance:number; offset:number};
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
  perfil: {
    label: categoryLabels.perfil, color:'#67e8f9', glow:'rgba(103,232,249,0.5)',
    border:'border-cyan-300/40', bg:'bg-cyan-300/10 text-cyan-200',
    description:'Identidade, localização, profissão, datas e características pessoais',
  },
  relacoes: {
    label: categoryLabels.relacoes, color:'#c4b5fd', glow:'rgba(196,181,253,0.5)',
    border:'border-violet-300/40', bg:'bg-violet-300/10 text-violet-200',
    description:'Familiares, amigos e outros vínculos do perfil',
  },
  preferencias: {
    label: categoryLabels.preferencias,
    color: '#10b981',
    glow: 'rgba(16, 185, 129, 0.5)',
    border: 'border-emerald-500/40',
    bg: 'bg-emerald-500/10 text-emerald-400',
    description: 'Tom de voz, estilo de resposta e regras de conduta do usuário',
  },
  projetos: {
    label: categoryLabels.projetos,
    color: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.5)',
    border: 'border-sky-500/40',
    bg: 'bg-sky-500/10 text-sky-400',
    description: 'Aplicações ativas, arquitetura de sistemas e repositórios',
  },
  decisoes: {
    label: categoryLabels.decisoes,
    color: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.5)',
    border: 'border-amber-500/40',
    bg: 'bg-amber-500/10 text-amber-400',
    description: 'Escolhas arquiteturais, padrões técnicos e notas estratégicas',
  },
  ferramentas: {
    label: categoryLabels.ferramentas,
    color: '#a855f7',
    glow: 'rgba(168, 85, 247, 0.5)',
    border: 'border-violet-500/40',
    bg: 'bg-violet-500/10 text-violet-400',
    description: 'APIs, integrações de SO, automações e utilitários',
  },
  sistema: {
    label: categoryLabels.sistema,
    color: '#06b6d4',
    glow: 'rgba(6, 182, 212, 0.5)',
    border: 'border-cyan-500/40',
    bg: 'bg-cyan-500/10 text-cyan-400',
    description: 'Atalhos globais, janelas e configurações do assistente',
  },
  conhecimentos: {
    label: categoryLabels.conhecimentos,
    color: '#ec4899',
    glow: 'rgba(236, 72, 153, 0.5)',
    border: 'border-pink-500/40',
    bg: 'bg-pink-500/10 text-pink-400',
    description: 'Noções técnicas, fundamentos de artes, regras de design e frameworks',
  },
  comportamento: {
    label: categoryLabels.comportamento,
    color: '#f43f5e',
    glow: 'rgba(244, 63, 94, 0.5)',
    border: 'border-rose-500/40',
    bg: 'bg-rose-500/10 text-rose-400',
    description: 'Hábitos do usuário, pontos de atenção, prazos e rotinas de produtividade',
  },
  biometria: {
    label: categoryLabels.biometria,
    color: '#14b8a6',
    glow: 'rgba(20, 184, 166, 0.5)',
    border: 'border-teal-500/40',
    bg: 'bg-teal-500/10 text-teal-400',
    description: 'Rosto e voz associados ao perfil. A autenticação depende do mecanismo de reconhecimento.',
  },
  comercial: {
    label: categoryLabels.comercial,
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

// Categorias ocupam a parte interna. Cada nova memória prolonga o braço seguinte.
// Ordenar pela criação mantém a sequência mesmo quando a importância de um fato muda.
function placeSpiral(nodes: GraphNode[], centerX: number, centerY: number, radius: number) {
  const hubs = nodes.filter(n=>n.type==='category');
  const stars = nodes.filter(n=>n.type==='branch' || n.type==='atom').sort((a,b)=>{
    const created = (n: GraphNode) => n.originalAtom?.created_at ?? n.originalAtom?.t ?? 0;
    return created(a) - created(b) || a.id.localeCompare(b.id);
  });
  function place(node: GraphNode, index: number, r: number, spread: number) {
    const arm = index % ARM_COUNT;
    const offset = spread * (deterministicHash('arm:'+node.id+':dust') - 0.5);
    const point = spiralPoint(arm, r, offset);
    node.x = centerX + point.x * radius;
    node.y = centerY + point.y * radius;
    node.orbit = {arm, distance:r, offset};
  }
  hubs.forEach((n,i)=>place(n,i,0.17 + Math.floor(i / ARM_COUNT)*0.054,0));
  const start = 0.24 + Math.floor((hubs.length-1) / ARM_COUNT)*0.054;
  const rows = Math.ceil(stars.length/ARM_COUNT);
  stars.forEach((n,i)=>{
    const row = Math.floor(i/ARM_COUNT);
    const r = Math.sqrt(start*start + (1-start*start)*(row+0.5)/rows);
    place(n,i,r,Math.min(0.18,0.05 + rows*0.002));
  });

  // Separam-se apenas os pontos. A visibilidade dos rótulos depende do zoom no canvas.
  const gap = Math.max(19, radius * 0.039);
  for (let pass=0; pass<12; pass++) {
    let moved = false;
    for (let i=1; i<nodes.length; i++) {
      const a = nodes[i];
      for (let j=i+1; j<nodes.length; j++) {
        const b = nodes[j];
        const dx = b.x-a.x, dy = b.y-a.y;
        if (Math.abs(dx)>=gap || Math.abs(dy)>=gap) continue;
        const distance = Math.hypot(dx,dy);
        if (distance>=gap-0.01) continue;
        const shift = (gap-distance)*0.5 / (distance || 1);
        a.x -= dx*shift; a.y -= dy*shift;
        b.x += dx*shift; b.y += dy*shift;
        moved = true;
      }
    }
    if (!moved) break;
  }
}

export function computeStaticNeuralLayout(
  rawAtoms: MemoryAtom[],
  width: number,
  height: number,
  profileName?: string
): { nodes: GraphNode[]; links: GraphLink[]; radius:number } {
  const radius = Math.max(340, Math.sqrt(rawAtoms.length)*47);
  const centerX = width / 2;
  const centerY = height / 2;
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];

  const rootNode: GraphNode = {
    id: 'root',
    label: 'Núcleo Central',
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

  rawAtoms = rawAtoms.map(a=>organizeAtom({...a}));
  const activeCats = categories.filter(cat=>rawAtoms.some(a=>a.c===cat || (cat==='perfil' && (a.c==='biometria'||a.c==='relacoes'))));
  if (activeCats.length === 0) {
    return { nodes, links, radius };
  }

  const branchMap = new Map<string, GraphNode>();
  activeCats.forEach((cat, cIdx) => {
    const config = CATEGORY_CONFIG[cat];
    const personal = cat==='biometria' || cat==='relacoes';
    const parentId = personal ? 'cat_perfil' : 'root';
    const catId = `cat_${cat}`;

    const catAtoms = rawAtoms
      .filter((a) => (a.c || 'sistema') === cat)
      .sort((a, b) => a.k.localeCompare(b.k));

    const catNode: GraphNode = {
      id: catId,
      label: cat==='perfil' && profileName ? 'Perfil · '+profileName.split(' ')[0] : config.label,
      sublabel: `${catAtoms.length} fatos`,
      type: 'category',
      category: cat,
      weight: 8,
      x: centerX,
      y: centerY,
      vx: 0,
      vy: 0,
      radius: 9,
      color: config.color,
      glowColor: config.glow,
      parentId,
    };
    nodes.push(catNode);

    links.push({
      sourceId: parentId,
      targetId: catId,
      type: 'tree',
      length: 0,
      strength: 0,
      color: hexToRgba(config.color, 0.34),
      curvature: (cIdx % 2 === 0 ? 1 : -1) * 18,
    });

    catAtoms.forEach((atom, aIdx) => {
      let parentNodeId = catId;

      if (atom.hierarchyPath && atom.hierarchyPath.length > 2) {
        const branchSegments = atom.hierarchyPath.slice(2, atom.hierarchyPath.length - 1);
        branchSegments.forEach((segment, sIdx) => {
          const branchKey = `branch_${cat}_${branchSegments.slice(0, sIdx + 1).join('_')}`;
          let branchNode = branchMap.get(branchKey);
          if (!branchNode) {
            branchNode = {
              id: branchKey,
              label: segment.toUpperCase(),
              sublabel: `Ramo: ${segment}`,
              type: 'branch',
              category: cat,
              weight: 6,
              x: centerX,
              y: centerY,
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
              length: 0,
              strength: 0,
              color: hexToRgba(config.color, 0.28),
              curvature: (sIdx % 2 === 0 ? 1 : -1) * 14,
            });
          }
          parentNodeId = branchKey;
        });
      }

      const atomId = `atom_${atom.k}`;
      const nodeRadius = 4.5 + (Math.max(1, Math.min(10, atom.w)) / 10) * 2.5;

      const atomNode: GraphNode = {
        id: atomId,
        label: atom.title || atom.k.replace(/_/g, ' '),
        sublabel: atom.v,
        type: 'atom',
        category: cat,
        weight: atom.w,
        x: centerX,
        y: centerY,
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
        length: 0,
        strength: 0,
        color: hexToRgba(config.color, 0.22),
        curvature: ((aIdx % 3) - 1) * 16 + (deterministicHash(atom.k + '_c') - 0.5) * 10,
      });
    });
  });

  // Conexões sinápticas cruzadas (Cross-links por tags em comum)
  const atomNodes = nodes.filter((n) => n.type === 'atom' && n.originalAtom);
  const crossMap = new Map<string, number>();
  const byKey = new Map(atomNodes.map(n=>[n.originalAtom!.k,n]));
  const explicitLinks = new Set<string>();
  for (const child of atomNodes) {
    const parent = byKey.get(child.originalAtom!.parentKey || '');
    if (!parent || parent===child || parent.originalAtom!.vault_id!==child.originalAtom!.vault_id) continue;
    const pair = [parent.id,child.id].sort().join('|');
    if (explicitLinks.has(pair)) continue;
    explicitLinks.add(pair);
    links.push({sourceId:parent.id,targetId:child.id,type:'cross',length:120,strength:0,
      color:hexToRgba(parent.color,0.55),curvature:12});
  }

  for (let i = 0; i < atomNodes.length; i++) {
    const a1 = atomNodes[i];
    const tags1 = a1.originalAtom!.tags || [];

    for (let j = i + 1; j < atomNodes.length; j++) {
      const a2 = atomNodes[j];
      if (a1.category==='biometria'||a2.category==='biometria'||explicitLinks.has([a1.id,a2.id].sort().join('|'))) continue;
      const count1 = crossMap.get(a1.id) || 0;
      const count2 = crossMap.get(a2.id) || 0;
      if (count1 >= 2) break;
      if (count2 >= 2) continue;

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

  placeSpiral(nodes,centerX,centerY,radius);
  const byId = new Map(nodes.map(n=>[n.id,n]));
  for (const link of links) {
    const source = byId.get(link.sourceId)!, target = byId.get(link.targetId)!;
    link.length = Math.hypot(target.x-source.x,target.y-source.y);
  }

  return { nodes, links, radius };
}
