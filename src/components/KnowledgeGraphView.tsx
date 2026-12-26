import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { 
  X, 
  Sparkles, 
  RefreshCw, 
  Zap, 
  Database, 
  MessageSquare, 
  Search, 
  ZoomIn, 
  ZoomOut, 
  Maximize2, 
  Trash2, 
  Check, 
  Info,
  ChevronRight,
  Sliders,
  Plus,
  Edit3,
  Save,
  Tag,
  Activity,
  Compass,
  ArrowRight
} from 'lucide-react';
import { vaults } from '../services/vaults';
import { filterRecords } from '../services/memoryQuery';
import { useMemoryInventory } from './useMemoryInventory';
import { memoryCompressor, MemoryAtom, MemoryCategory } from '../services/memoryCompressor';
import { useHudWindow } from './hudWindow';
import { drawGalaxy, spiralPoint, DISC_HEIGHT } from './spiralGalaxy';
import {
  GraphNode,
  GraphLink,
  CATEGORY_CONFIG,
  computeStaticNeuralLayout,
} from './neuralGraphLayout';

interface KnowledgeGraphViewProps {
  onClose: () => void;
}



export const KnowledgeGraphView: React.FC<KnowledgeGraphViewProps> = ({ onClose }) => {
  const { visible } = useHudWindow();
  const [loading,setLoading] = useState(true);
  const layoutSize = useRef('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redrawStatic = useRef<(() => void) | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [activeCategory, setActiveCategory] = useState<MemoryCategory | 'all'>('all');
  const [showLabels, setShowLabels] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchInfo, setShowArchInfo] = useState(false);

  // Painel Lateral (Drawer) de Criação / Edição
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'inspect' | 'create' | 'edit'>('inspect');
  
  // Estado do Formulário de Criação / Edição
  const [formKey, setFormKey] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formValue, setFormValue] = useState('');
  const [formCategory, setFormCategory] = useState<MemoryCategory>('projetos');
  const [formWeight, setFormWeight] = useState(9);
  const [formSuccessMessage, setFormSuccessMessage] = useState('');
  const [saveError, setSaveError] = useState('');

  // Zoom e Pan
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const transformRef = useRef({ scale: 1, x: 0, y: 0 });
  transformRef.current = transform;
  useEffect(() => { redrawStatic.current?.(); }, [transform]);

  // Estado estático de nós e arestas + rastreamento de crescimento de novos neurônios
  const graphRef = useRef<{
    radius: number;
    nodes: GraphNode[];
    links: GraphLink[];
    draggedNode: GraphNode | null;
    hoveredNode: GraphNode | null;
    isPanning: boolean;
    panStart: { x: number; y: number };
    knownNodeIds: Set<string>;
    nodeGrowthStart: Map<string, number>;
    initialized: boolean;
  }>({
    radius: 0,
    nodes: [],
    links: [],
    draggedNode: null,
    hoveredNode: null,
    isPanning: false,
    panStart: { x: 0, y: 0 },
    knownNodeIds: new Set<string>(),
    nodeGrowthStart: new Map<string, number>(),
    initialized: false,
  });

  const {atoms, groups,version,history} = useMemoryInventory();
  const vaultId=version.profile;
  const atomsVersion=[version.session,version.revision,version.asOf].join('/');
  const formVersion=useRef(version);
  const matches=useMemo(()=>new Set(filterRecords(atoms,searchQuery).map(a=>a.k)),[atoms,searchQuery]);
  useEffect(()=>{
    if (!selectedNode?.originalAtom || drawerMode!=='inspect') return;
    const atom=atoms.find(a=>a.id===selectedNode.originalAtom?.id);
    if (!atom) {setSelectedNode(null);setIsDrawerOpen(false);return;}
    formVersion.current=version;
    setSelectedNode(previous=>previous ? {...previous,originalAtom:atom} : null);
  },[atoms,version]);

  // Constrói layout neural estático, orgânico e sem vibração contínua
  const buildGraphData = useCallback((width: number, height: number) => {
    const { nodes, links, radius } = computeStaticNeuralLayout(atoms, width, height, vaults.active.name,vaultId);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (graphRef.current.initialized) {
      for (const n of nodes) {
        if (!graphRef.current.knownNodeIds.has(n.id)) {
          graphRef.current.nodeGrowthStart.set(n.id, now);
        }
      }
    }
    graphRef.current.knownNodeIds = new Set(nodes.map((n) => n.id));
    graphRef.current.initialized = true;
    graphRef.current.nodes = nodes;
    graphRef.current.links = links;
    graphRef.current.radius = radius;
    graphRef.current.hoveredNode = null;
    const rightInset = width < 600 ? 64 : 0;
    const scale = Math.max(1,Math.min((width-rightInset)/2.24, height/(2*DISC_HEIGHT+0.19)))/radius;
    const fit = {scale,x:width*(1-scale)/2-rightInset/2,y:height*(1-scale)/2};
    transformRef.current = fit;
    setTransform(fit);
  }, [atoms]);

  // Montagem do Canvas e Loop de Renderização Estática (apenas pulsos sinápticos e crescimento de novos neurônios)
  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    // O HUD pode ser um portal em outra janela do Electron.
    const view = canvas.ownerDocument.defaultView || window;
    const reduced = view.matchMedia('(prefers-reduced-motion: reduce)');

    const handleResize = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio || 1;
      const key = [rect.width, rect.height, dpr, atomsVersion, vaultId].join('/');
      if (layoutSize.current === key) return false;
      layoutSize.current = key;
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      buildGraphData(rect.width, rect.height);
      return true;
    };

    let firstFrame = true;

    const GROWTH_DURATION_MS = 460;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();



      const { nodes, links, hoveredNode, nodeGrowthStart, radius:discRadius } = graphRef.current;
      if (!nodes.length) return;
      const core = nodes[0];
      const { scale, x: panX, y: panY } = transformRef.current;

      const nodeMap = new Map<string, GraphNode>();
      nodes.forEach((n) => nodeMap.set(n.id, n));

      // Calcula posição atual (congelada em n.x/n.y, exceto animação única de crescimento de neurônios recém-criados)
      const renderPos = new Map<string, { x: number; y: number; growth: number }>();
      for (const node of nodes) {
        const startTs = nodeGrowthStart.get(node.id);
        let growth = 1;
        if (!reduced.matches && startTs !== undefined) {
          const rawT = Math.min(1, Math.max(0, (now - startTs) / GROWTH_DURATION_MS));
          growth = 1 - Math.pow(1 - rawT, 3); // easeOutCubic
          if (rawT >= 1) {
            nodeGrowthStart.delete(node.id);
          }
        }
        const orbit = node.orbit;
        if (orbit && growth<1) {
          const p = spiralPoint(orbit.arm, orbit.distance*(0.82+0.18*growth), orbit.offset);
          const end = spiralPoint(orbit.arm, orbit.distance, orbit.offset);
          renderPos.set(node.id,{x:node.x+(p.x-end.x)*discRadius,y:node.y+(p.y-end.y)*discRadius,growth});
        } else {
          renderPos.set(node.id, {x:node.x,y:node.y,growth});
        }
      }

      // --- RENDERIZAÇÃO NEURAL ESTÁTICA ORGÂNICA ---
      ctx.clearRect(0, 0, width, height);

      // Fundo opaco do mapa de conexões.
      ctx.fillStyle = '#050612';
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.translate(panX, panY);
      ctx.scale(scale, scale);
      ctx.globalAlpha = activeCategory==='all' && !searchQuery.trim() ? 1 : 0.52;
      drawGalaxy(ctx, core.x, core.y, discRadius);
      ctx.globalAlpha = 1;

      const startX = -panX / scale - 60;
      const endX = (width - panX) / scale + 60;
      const startY = -panY / scale - 60;
      const endY = (height - panY) / scale + 60;

      // Identifica nó ativo no momento (hovered ou selected)
      const activeNode = hoveredNode || selectedNode;
      const overview = discRadius*scale < 510 && nodes.length > 22;

      // Conexões do mapa.
      for (const link of links) {
        const source = nodeMap.get(link.sourceId);
        const target = nodeMap.get(link.targetId);
        if (!source || !target) continue;

        const sp = renderPos.get(source.id) || { x: source.x, y: source.y, growth: 1 };
        const tp = renderPos.get(target.id) || { x: target.x, y: target.y, growth: 1 };

        const margin = 2 / scale;
        if (Math.max(sp.x, tp.x) + margin < startX || Math.min(sp.x, tp.x) - margin > endX ||
            Math.max(sp.y, tp.y) + margin < startY || Math.min(sp.y, tp.y) - margin > endY) continue;
        const isConnectedToActive =
          activeNode && (activeNode.id === source.id || activeNode.id === target.id);

        const isDimmed =
          activeCategory !== 'all' &&
          source.category !== 'all' &&
          source.category !== activeCategory &&
          target.category !== activeCategory;

        if (isDimmed && !isConnectedToActive) continue;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(sp.x,sp.y);
        const bend = link.type==='tree' ? 0.18 : -0.08;
        ctx.quadraticCurveTo((sp.x+tp.x)/2 - (tp.y-sp.y)*bend,(sp.y+tp.y)/2 + (tp.x-sp.x)*bend,tp.x,tp.y);
        ctx.strokeStyle = isConnectedToActive ? '#e1f4ff' : target.color;
        ctx.globalAlpha = isConnectedToActive ? 0.76 : overview ? 0.1 : 0.25;
        ctx.lineWidth = (isConnectedToActive ? 1.25 : 0.7)/scale;
        if(link.type==='cross') ctx.setLineDash([3/scale,4/scale]);
        ctx.stroke();
        ctx.restore();
      }

      // Rótulos em pixels de tela. Priorize o foco e o núcleo ao reduzir o zoom.
      const labels: {text:string; x:number; y:number; priority:number; opacity:number}[] = [];
      for (const node of nodes) {
        const pos = renderPos.get(node.id) || { x: node.x, y: node.y, growth: 1 };
        const nxPos = pos.x;
        const nyPos = pos.y;
        if (nxPos < startX - 90 || nxPos > endX + 90 || nyPos < startY - 30 || nyPos > endY + 30) continue;
        const isHovered = hoveredNode === node;
        const isSelected = selectedNode?.id === node.id;
        const isRoot = node.type === 'root';
        const isCategory = node.type === 'category';

        const isDimmed =
          activeCategory !== 'all' &&
          node.category !== 'all' &&
          node.category !== activeCategory;

        const isMatchSearch =
          searchQuery.trim().length > 0 &&
          (node.originalAtom ? matches.has(node.originalAtom.k) : node.label.toLowerCase().includes(searchQuery.toLowerCase()));

        const highlight = isHovered || isSelected || isMatchSearch;
        const muted = isDimmed || (searchQuery.trim() && !isRoot && !isMatchSearch);
        const opacity = (muted && !highlight ? 0.18 : 1) * (0.25 + pos.growth * 0.75);

        ctx.save();
        ctx.globalAlpha = opacity;

        const minSize = isRoot ? 4.5 : isCategory ? 3.4 : nodes.length>150 ? 1.35 : 2.15;
        const radius = Math.max(minSize, Math.min(node.radius*scale, minSize*1.7)) / scale;
        const tint = isRoot ? '#ffce91' : node.color;
        const halo = radius*(highlight ? 6 : 4.6);
        const glow = ctx.createRadialGradient(nxPos,nyPos,0,nxPos,nyPos,halo);
        glow.addColorStop(0,tint);
        glow.addColorStop(1,'transparent');
        ctx.fillStyle = glow;
        ctx.globalAlpha = opacity * (highlight ? 1 : 0.64);
        ctx.fillRect(nxPos-halo,nyPos-halo,halo*2,halo*2);
        ctx.globalAlpha = opacity;
        ctx.beginPath();
        ctx.arc(nxPos, nyPos, radius, 0, Math.PI * 2);
        ctx.fillStyle = isRoot || highlight ? '#ffffff' : isCategory ? tint : '#e5eeff';
        ctx.fill();
        if (isCategory || highlight) {
          ctx.strokeStyle = highlight ? '#fff' : tint;
          ctx.lineWidth = 1/scale;
          ctx.beginPath();
          ctx.arc(nxPos,nyPos,radius+(highlight ? 4 : 2)/scale,0,Math.PI*2);
          ctx.stroke();
        }
        if (highlight || (showLabels && !muted && (isRoot || isCategory || !overview || activeCategory!=='all'))) {
          labels.push({
            text: node.label.length > 24 && !highlight ? node.label.slice(0,22)+'…' : node.label,
            x: nxPos * scale + panX,
            y: (nyPos + radius) * scale + panY + 11,
            priority: isHovered ? 5 : isSelected ? 4 : isRoot ? 3 : isMatchSearch ? 2 : isCategory ? 1 : 0,
            opacity,
          });
        }
        ctx.restore();
      }
      ctx.restore();

      const placed: {x:number; y:number; half:number}[] = [];
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#080919';
      for (const {text, x, y, priority, opacity} of labels.sort((a,b) => b.priority - a.priority)) {
        ctx.font = (priority >= 3 ? '600 11px' : '10px') + ' "Instrument Sans Variable", sans-serif';
        const half = Math.min(width - 8, ctx.measureText(text).width) / 2;
        const center = Math.max(half + 4, Math.min(x, width - half - 4));
        if (y > height - 6 || y < 6 || x < 0 || x > width) continue;
        if (placed.some(p => Math.abs(p.y-y) < 14 && Math.abs(p.x-center) < half+p.half+5)) continue;
        placed.push({x:center, y, half});
        ctx.globalAlpha = opacity;
        ctx.strokeText(text, center, y, width - 8);
        ctx.fillStyle = priority >= 2 ? '#e5e2e1' : '#c7c6cb';
        ctx.fillText(text, center, y, width - 8);
      }
      ctx.restore();
      if (firstFrame && nodes.length) { firstFrame = false; setLoading(false); }

      if (!reduced.matches && [...renderPos.values()].some(pos=>pos.growth<1)) animId = view.requestAnimationFrame(render);
    };

    const refresh = () => {
      view.cancelAnimationFrame(animId);
      animId = view.requestAnimationFrame(render);
    };
    redrawStatic.current = refresh;
    // Render on the next frame even if ResizeObserver hasn't fired yet.
    animId = view.requestAnimationFrame(() => { handleResize(); render(); });
    const observer = new view.ResizeObserver(() => {
      if (handleResize()) {
        view.cancelAnimationFrame(animId);
        render();
      }
    });
    observer.observe(canvas);
    view.addEventListener('resize', handleResize);
    reduced.addEventListener('change', refresh);

    return () => {
      view.cancelAnimationFrame(animId);
      observer.disconnect();
      view.removeEventListener('resize', handleResize);
      reduced.removeEventListener('change', refresh);
      redrawStatic.current = null;
    };
  }, [visible, buildGraphData, activeCategory, showLabels, searchQuery, selectedNode, atomsVersion]);

  // Conversão de coordenadas da tela para as coordenadas virtuais do Canvas
  const screenToWorld = (screenX: number, screenY: number) => {
    const { scale, x: panX, y: panY } = transformRef.current;
    return {
      x: (screenX - panX) / scale,
      y: (screenY - panY) / scale,
    };
  };

  const getNodeAt = (worldX: number, worldY: number): GraphNode | null => {
    const nodes = graphRef.current.nodes;
    let closest: GraphNode | null = null;
    let minDistance = Infinity;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const dx = worldX - n.x;
      const dy = worldY - n.y;
      const hitRadius = Math.max(5 / transformRef.current.scale, n.radius + 10);
      const distance = dx * dx + dy * dy;
      if (distance <= hitRadius * hitRadius && distance < minDistance) {
        closest = n;
        minDistance = distance;
      }
    }
    return closest;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;
    const world = screenToWorld(screenX, screenY);

    const clicked = getNodeAt(world.x, world.y);
    if (clicked && clicked.type!=='root') {
      graphRef.current.draggedNode = clicked;
      setSelectedNode(clicked);
      if (clicked.type === 'atom' && clicked.originalAtom) {
        formVersion.current=version;
        setDrawerMode('inspect');
        setIsDrawerOpen(true);
      }
    } else {
      // Inicia Pan do canvas
      graphRef.current.isPanning = true;
      graphRef.current.panStart = { x: screenX - transform.x, y: screenY - transform.y };
      setSelectedNode(null);
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    if (graphRef.current.isPanning) {
      setTransform((prev) => ({
        ...prev,
        x: screenX - graphRef.current.panStart.x,
        y: screenY - graphRef.current.panStart.y,
      }));
      return;
    }

    const world = screenToWorld(screenX, screenY);

    if (graphRef.current.draggedNode) {
      graphRef.current.draggedNode.x = world.x;
      graphRef.current.draggedNode.y = world.y;
      graphRef.current.draggedNode.vx = 0;
      graphRef.current.draggedNode.vy = 0;
      redrawStatic.current?.();
    } else {
      const hovered = getNodeAt(world.x, world.y);
      if (hovered !== graphRef.current.hoveredNode) redrawStatic.current?.();
      graphRef.current.hoveredNode = hovered;
      if (canvasRef.current) {
        canvasRef.current.style.cursor = hovered ? 'pointer' : 'default';
      }
    }
  };

  const handleMouseUp = () => {
    graphRef.current.draggedNode = null;
    graphRef.current.isPanning = false;
  };

  const handleZoom = (delta:number, pointer?:React.WheelEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if(!rect)return;
    const x = pointer ? pointer.clientX-rect.left : rect.width/2;
    const y = pointer ? pointer.clientY-rect.top : rect.height/2;
    setTransform(prev=>{
      const scale = Math.min(2.5,Math.max(.04,prev.scale*(1+delta)));
      return {scale,x:x-(x-prev.x)*scale/prev.scale,y:y-(y-prev.y)*scale/prev.scale};
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    handleZoom(e.deltaY < 0 ? 0.1 : -0.1, e);
  };

  const handleResetView = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect) {
      buildGraphData(rect.width, rect.height);
    }
  };

  // Exclusão de átomo
  const handleDeleteAtom = async (key: string) => {
    const atom=atoms.find(a=>a.k===key);
    const saved = atom && await memoryCompressor.mutate(formVersion.current,{action:'delete',id:atom.id??key});
    if (!saved) {
      setSaveError(vaults.error || 'Não foi possível confirmar a exclusão.');
      return;
    }
    setSelectedNode(null);
    setIsDrawerOpen(false);
  };

  // Abertura do formulário de criação de memória
  const handleOpenCreateDrawer = () => {
    formVersion.current=version;
    setSaveError('');
    setFormKey('');
    setFormTitle('');
    setFormValue('');
    setFormCategory(activeCategory==='all'?'conhecimentos':activeCategory);
    setFormWeight(9);
    setFormSuccessMessage('');
    setDrawerMode('create');
    setIsDrawerOpen(true);
  };

  // Preparação para edição de átomo existente
  const handleStartEditingAtom = (atom: MemoryAtom) => {
    setSaveError('');
    setFormKey(atom.k);
    setFormTitle(atom.title || atom.k.replace(/_/g, ' '));
    setFormValue(atom.v);
    setFormCategory(atom.c || 'projetos');
    setFormWeight(atom.w);
    setFormSuccessMessage('');
    setDrawerMode('edit');
  };

  // Submissão do formulário (Criação ou Edição)
  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formValue.trim()) return;

    let key = formKey.trim();
    if (!key) {
      const prefix = formCategory === 'preferencias' ? 'pref' : formCategory === 'projetos' ? 'proj' : 'nota';
      key = memoryCompressor.generateSemanticKey(prefix, formTitle || formValue);
    }

    const title = formTitle.trim() || memoryCompressor.generateTitle(formValue);

    if(drawerMode==='create' && [...atoms,...history].some(a=>a.k===key)) key+='_'+crypto.randomUUID();
    setSaveError('');
    setFormSuccessMessage('');
    const fields={value:formValue,weight:formWeight,category:formCategory,title};
    const saved = await memoryCompressor.mutate(formVersion.current,drawerMode==='create'
      ? {action:'create',key,...fields}
      : {action:'edit',id:selectedNode?.originalAtom?.id??key,...fields});
    if (!saved) {
      setSaveError(vaults.error || 'Não foi possível confirmar a gravação.');
      return;
    }
    const confirmed=memoryCompressor.inventory().version;
    setFormSuccessMessage('Memória salva no Grafo!');

    setTimeout(() => {
      if(!memoryCompressor.current(confirmed)) return;
      formVersion.current=confirmed;
      setFormSuccessMessage('');
      setDrawerMode('inspect');
      // Seleciona o novo nó
      const updatedAtom = memoryCompressor.inventory().atoms.find((a) => a.k === key);
      if (updatedAtom) {
        const foundNode = graphRef.current.nodes.find((n) => n.id === `atom_${key}`);
        if (foundNode) setSelectedNode(foundNode);
      }
    }, 700);
  };

  const totalAtoms = atoms.length;

  return (
    <div className="memory-map flex-1 flex flex-col relative w-full h-full overflow-hidden select-none">
      <div className="graph-toolbar">
        <div className="graph-heading">
          <button type="button" onClick={onClose}>← Voltar</button>
          <h1>Grafo da memória</h1>
          <span className="count-chip">{totalAtoms} nós</span>
          <span className="map-ready" role="status" title={saveError || undefined}>{saveError ? 'Falha ao salvar' : 'Ativa'}</span>
          <label><Search size={15}/><input type="search" value={searchQuery} onChange={e=>setSearchQuery(e.target.value)} placeholder="Buscar nós..." aria-label="Buscar nós"/></label>
          <button type="button" className="tool-primary" disabled={vaultId==='guest'} onClick={handleOpenCreateDrawer}><Plus size={16}/>Nova memória</button>
        </div>
        <div className="map-filters">
          <button aria-pressed={activeCategory==='all'} onClick={()=>setActiveCategory('all')}>Todas <span>{totalAtoms}</span></button>
          {(Object.keys(CATEGORY_CONFIG) as MemoryCategory[]).map(cat=>
            <button key={cat} aria-pressed={activeCategory===cat} onClick={()=>setActiveCategory(cat)}>
              {CATEGORY_CONFIG[cat].label} <span>{groups.get(cat)?.length ?? 0}</span>
            </button>)}
          <button aria-pressed={showLabels} onClick={()=>setShowLabels(!showLabels)}>Rótulos</button>
          <button aria-pressed={showArchInfo} title="Como funciona" onClick={()=>setShowArchInfo(!showArchInfo)}><Info size={14}/></button>
        </div>
      </div>

      {/* 2. Banner de Arquitetura da Memória */}
      {showArchInfo && (
        <div className="px-5 py-3 border-b border-cyan-500/20 bg-[#080d1a]/95 backdrop-blur-md grid grid-cols-1 md:grid-cols-3 gap-3 z-10 animate-slide-down">
          <div className="p-2.5 rounded-lg bg-[#0e1424]/90 border border-emerald-500/20">
            <div className="flex items-center gap-1.5 text-emerald-400 text-[11px] font-mono font-bold mb-1">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              1. Captação Heurística
            </div>
            <p className="text-[10px] text-slate-300 font-sans leading-relaxed">
              Detecta preferências, projetos e regras no diálogo e gera chaves semânticas dinâmicas com fatos em linguagem natural.
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-[#0e1424]/90 border border-sky-500/20">
            <div className="flex items-center gap-1.5 text-sky-400 text-[11px] font-mono font-bold mb-1">
              <span className="w-2 h-2 rounded-full bg-sky-400" />
              2. Rede Sináptica Cruzada
            </div>
            <p className="text-[10px] text-slate-300 font-sans leading-relaxed">
              Cria pontes e conexões cruzadas automáticas entre fatos que compartilham tecnologias, tags e contexto.
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-[#0e1424]/90 border border-amber-500/20">
            <div className="flex items-center gap-1.5 text-amber-400 text-[11px] font-mono font-bold mb-1">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              3. Injeção Estruturada
            </div>
            <p className="text-[10px] text-slate-300 font-sans leading-relaxed">
              Agrupa os átomos mais relevantes por categoria no prompt do Gemini, permitindo contextualização imediata sem ruído.
            </p>
          </div>
        </div>
      )}

      {/* 3. Área do Canvas Interativo */}
      <div className="map-canvas relative flex-1 w-full min-h-0 overflow-hidden">
        {loading && <span role="status" className="absolute inset-0 grid place-items-center text-cyan-300 text-sm animate-pulse">Carregando grafo…</span>}
        <canvas
          ref={canvasRef}
          className="w-full h-full block cursor-default"
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onWheel={handleWheel}
        />

        {/* Drawer Flutuante Lateral Direito (Estilo Tesus Inspector & Quick Add) */}
        {isDrawerOpen && (
          <div className="absolute top-0 right-0 bottom-0 w-88 sm:w-96 backdrop-blur-2xl bg-[#0b101b]/92 border-l border-white/10 shadow-2xl z-30 flex flex-col animate-slide-left text-slate-200">
            {/* Header do Drawer */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 bg-[#0e1526]/80">
              <div className="flex items-center gap-2">
                <div className="p-1 rounded bg-cyan-500/20 text-cyan-400">
                  {drawerMode === 'create' ? <Plus className="w-4 h-4" /> : <Database className="w-4 h-4" />}
                </div>
                <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                  {drawerMode === 'create'
                    ? 'Nova Memória Sináptica'
                    : drawerMode === 'edit'
                    ? 'Editar Memória'
                    : 'Inspetor de Fato Neural'}
                </h3>
              </div>
              <button
                onClick={() => {
                  setIsDrawerOpen(false);
                  setSelectedNode(null);
                }}
                className="text-slate-400 hover:text-white p-1 rounded-md hover:bg-slate-800/60 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Conteúdo do Drawer */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {drawerMode === 'inspect' && selectedNode?.originalAtom && (
                <>
                  {/* Categoria e Peso */}
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-[10px] uppercase font-mono font-bold px-2.5 py-1 rounded-lg border ${
                        selectedNode.category !== 'all'
                          ? CATEGORY_CONFIG[selectedNode.category].border
                          : 'border-cyan-500/40'
                      } ${
                        selectedNode.category !== 'all'
                          ? CATEGORY_CONFIG[selectedNode.category].bg
                          : 'text-cyan-400 bg-cyan-950/50'
                      } flex items-center gap-1.5`}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            selectedNode.category !== 'all'
                              ? CATEGORY_CONFIG[selectedNode.category].color
                              : '#00f0ff',
                        }}
                      />
                      {selectedNode.category !== 'all'
                        ? CATEGORY_CONFIG[selectedNode.category].label
                        : 'SISTEMA'}
                    </span>

                    <div className="text-right">
                      <span className="text-[10px] font-mono text-slate-400">Relevância: </span>
                      <span className="text-[11px] font-mono font-bold text-white">
                        {selectedNode.originalAtom.w}/10
                      </span>
                    </div>
                  </div>

                  {/* Barra de Progresso Fina da Relevância */}
                  <div className="w-full bg-slate-800/80 rounded-full h-1 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${(selectedNode.originalAtom.w / 10) * 100}%`,
                        backgroundColor:
                          selectedNode.category !== 'all'
                            ? CATEGORY_CONFIG[selectedNode.category].color
                            : '#00f0ff',
                      }}
                    />
                  </div>

                  {/* Título e Chave Semântica */}
                  <div className="bg-[#101728]/70 border border-white/5 rounded-xl p-3.5 space-y-1.5">
                    <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block">
                      Rótulo / Título
                    </span>
                    <h4 className="font-sans font-bold text-base text-white">
                      {selectedNode.originalAtom.title || selectedNode.originalAtom.k.replace(/_/g, ' ')}
                    </h4>
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400">
                      <span>Chave:</span>
                      <code className="text-cyan-300 bg-cyan-950/60 px-1.5 py-0.5 rounded border border-cyan-500/20">
                        {selectedNode.originalAtom.k}
                      </code>
                    </div>
                  </div>

                  {/* Hierarquia Cognitiva Multi-Nível */}
                  {selectedNode.originalAtom.hierarchyPath && selectedNode.originalAtom.hierarchyPath.length > 0 && (
                    <div className="bg-[#101728]/70 border border-white/5 rounded-xl p-3 space-y-1.5">
                      <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block">
                        Hierarquia Cognitiva
                      </span>
                      <div className="flex items-center flex-wrap gap-1 text-[11px] font-mono">
                        {selectedNode.originalAtom.hierarchyPath.map((step, idx, arr) => (
                          <React.Fragment key={idx}>
                            <span className={idx === arr.length - 1 ? 'font-bold text-cyan-300' : 'text-slate-400'}>
                              {step}
                            </span>
                            {idx < arr.length - 1 && <span className="text-slate-600">›</span>}
                          </React.Fragment>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Fato Armazenado (Português Natural) */}
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block">
                      Fato Consolidado
                    </span>
                    <div className="p-3.5 rounded-xl bg-[#101728]/90 border-l-2 border-cyan-400/70 border-r border-t border-b border-white/5 text-[12px] font-sans text-slate-200 leading-relaxed">
                      "{selectedNode.originalAtom.v}"
                    </div>
                  </div>

                  {/* Tags Sinápticas */}
                  {selectedNode.originalAtom.tags && selectedNode.originalAtom.tags.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block flex items-center gap-1">
                        <Tag className="w-3 h-3 text-cyan-400" />
                        Conexões Sinápticas (Tags)
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedNode.originalAtom.tags.map((tag) => (
                          <button
                            key={tag}
                            onClick={() => setSearchQuery(tag)}
                            className="px-2 py-0.5 rounded-md text-[9px] font-mono bg-cyan-950/40 border border-cyan-500/20 text-cyan-300 hover:border-cyan-400 hover:bg-cyan-900/50 transition-colors"
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Ações: Editar e Excluir */}
                  <div className="pt-3 border-t border-white/10 flex items-center gap-2">
                    <button
                      onClick={() => handleStartEditingAtom(selectedNode.originalAtom!)}
                      className="flex-1 py-2 px-3 rounded-xl bg-cyan-950/60 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-900/80 hover:text-white text-xs font-mono font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Editar Memória</span>
                    </button>
                    <button
                      onClick={() => handleDeleteAtom(selectedNode.originalAtom!.k)}
                      className="py-2 px-3 rounded-xl bg-rose-950/40 border border-rose-500/30 text-rose-300 hover:bg-rose-900/60 hover:text-white text-xs font-mono font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                      title="Excluir átomo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Excluir</span>
                    </button>
                  </div>
                </>
              )}

              {/* Modo de Criação ou Edição de Memória */}
              {(drawerMode === 'create' || drawerMode === 'edit') && (
                <form onSubmit={handleSaveForm} className="space-y-4">
                  {/* Categoria */}
                  <div>
                    <label className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5">
                      Categoria
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(Object.keys(CATEGORY_CONFIG) as MemoryCategory[]).map((cat) => {
                        const cfg = CATEGORY_CONFIG[cat];
                        const isSelected = formCategory === cat;
                        return (
                          <button
                            type="button"
                            key={cat}
                            onClick={() => setFormCategory(cat)}
                            className={`p-2 rounded-lg text-left text-[10px] font-mono transition-all flex items-center gap-2 cursor-pointer ${
                              isSelected
                                ? `${cfg.bg} border ${cfg.border} shadow-sm`
                                : 'bg-[#101728]/70 border border-white/5 text-slate-400 hover:bg-slate-800/40'
                            }`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: cfg.color }}
                            />
                            <span className="truncate">{cfg.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Título Legível (2 a 4 palavras) */}
                  <div>
                    <label className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5">
                      Título Curto do Nó (até 24 caracteres)
                    </label>
                    <input
                      type="text"
                      maxLength={24}
                      value={formTitle}
                      onChange={(e) => {
                        setFormTitle(e.target.value);
                        if (drawerMode === 'create' && !formKey) {
                          const prefix = formCategory === 'preferencias' ? 'pref' : formCategory === 'projetos' ? 'proj' : 'nota';
                          setFormKey(memoryCompressor.generateSemanticKey(prefix, e.target.value));
                        }
                      }}
                      placeholder="Ex: Jarvis Desktop OS"
                      className="w-full px-3 py-2 bg-[#060a14] border border-slate-700/80 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500/60"
                      required
                    />
                  </div>

                  {/* Fato Completo em Português Natural */}
                  <div>
                    <label className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5">
                      Fato em Linguagem Natural (v)
                    </label>
                    <textarea
                      rows={3}
                      maxLength={400}
                      value={formValue}
                      onChange={(e) => setFormValue(e.target.value)}
                      placeholder="Ex: Assistente Jarvis operando em Electron com WebGL e Gemini 2.5."
                      className="w-full px-3 py-2 bg-[#060a14] border border-slate-700/80 rounded-xl text-xs font-sans text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500/60 resize-none leading-relaxed"
                      required
                    />
                  </div>

                  {/* Chave Semântica (atom.k) */}
                  <div>
                    <label className="text-[10px] font-mono text-slate-400 uppercase tracking-wider block mb-1.5 flex items-center justify-between">
                      <span>Chave Semântica Única (Slug)</span>
                      <button
                        type="button"
                        disabled={drawerMode==='edit'}
                        onClick={() => {
                          const prefix = formCategory === 'preferencias' ? 'pref' : formCategory === 'projetos' ? 'proj' : 'nota';
                          setFormKey(memoryCompressor.generateSemanticKey(prefix, formTitle || formValue));
                        }}
                        className="text-[9px] text-cyan-400 hover:underline cursor-pointer"
                      >
                        Auto-gerar
                      </button>
                    </label>
                    <input
                      type="text"
                      readOnly={drawerMode==='edit'}
                      value={formKey}
                      onChange={(e) => setFormKey(e.target.value.toLowerCase().replace(/[^\w-]/g, '_'))}
                      placeholder="Ex: proj_jarvis_os"
                      className="w-full px-3 py-2 bg-[#060a14] border border-slate-700/80 rounded-xl text-xs font-mono text-cyan-300 placeholder-slate-500 focus:outline-none focus:border-cyan-500/60"
                      required
                    />
                  </div>

                  {/* Relevância / Peso (1 a 10) */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[10px] font-mono text-slate-400 uppercase tracking-wider">
                        Relevância (Peso: {formWeight}/10)
                      </label>
                      <span className="text-[10px] font-mono text-cyan-400">
                        {formWeight >= 9 ? 'Crítico (Top 1)' : formWeight >= 7 ? 'Relevante' : 'Secundário'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={formWeight}
                      onChange={(e) => setFormWeight(Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                  </div>

                  {/* Mensagem de Sucesso */}
                  {formSuccessMessage && (
                    <div className="p-2.5 rounded-xl bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 text-xs font-mono flex items-center gap-2">
                      <Check className="w-4 h-4 text-emerald-400" />
                      <span>{formSuccessMessage}</span>
                    </div>
                  )}

                  {/* Botões do Formulário */}
                  <div className="pt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (drawerMode === 'edit' && selectedNode?.originalAtom) {
                          setDrawerMode('inspect');
                        } else {
                          setIsDrawerOpen(false);
                        }
                      }}
                      className="flex-1 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-xs font-mono transition-all cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="flex-1 py-2 rounded-xl bg-cyan-500/20 border border-cyan-400/50 hover:bg-cyan-500/30 text-cyan-200 text-xs font-mono font-bold transition-all shadow-[0_0_12px_rgba(0,240,255,0.2)] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Salvar Fato</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Controles Flutuantes de Zoom e Centralização (Tesus Floating Controls) */}
        <div className="absolute bottom-5 right-5 flex flex-col gap-1.5 bg-[#0a0f1d]/90 p-1.5 rounded-xl border border-slate-800 shadow-xl backdrop-blur-md z-20">
          <button
            onClick={() => handleZoom(0.2)}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/60 rounded-lg transition-all cursor-pointer"
            title="Aumentar Zoom (+)"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            onClick={() => handleZoom(-0.2)}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/60 rounded-lg transition-all cursor-pointer"
            title="Diminuir Zoom (-)"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            onClick={handleResetView}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/60 rounded-lg transition-all cursor-pointer"
            title="Recentralizar Grafo (⌖)"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
