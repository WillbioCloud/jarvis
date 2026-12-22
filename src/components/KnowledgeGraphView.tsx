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
import { memoryCompressor, MemoryAtom, MemoryCategory } from '../services/memoryCompressor';
import { useHudWindow } from './hudWindow';
import {
  GraphNode,
  GraphLink,
  CATEGORY_CONFIG,
  hexToRgba,
  computeStaticNeuralLayout,
} from './neuralGraphLayout';

interface KnowledgeGraphViewProps {
  onClose: () => void;
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  if (typeof (ctx as any).roundRect === 'function') {
    (ctx as any).roundRect(x, y, w, h, r);
  } else {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }
}

export const KnowledgeGraphView: React.FC<KnowledgeGraphViewProps> = ({ onClose }) => {
  const { visible } = useHudWindow();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redrawStatic = useRef<(() => void) | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [activeCategory, setActiveCategory] = useState<MemoryCategory | 'all'>('all');
  const [showLabels, setShowLabels] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchInfo, setShowArchInfo] = useState(false);
  const [atomsVersion, setAtomsVersion] = useState(0);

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

  // Zoom e Pan
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const transformRef = useRef({ scale: 1, x: 0, y: 0 });
  transformRef.current = transform;
  useEffect(() => { redrawStatic.current?.(); }, [transform]);

  // Estado estático de nós e arestas + rastreamento de crescimento de novos neurônios
  const graphRef = useRef<{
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

  // Reage a alterações externas do repositório de memória
  useEffect(() => {
    return memoryCompressor.subscribe(() => {
      setAtomsVersion((v) => v + 1);
    });
  }, []);

  // Constrói layout neural estático, orgânico e sem vibração contínua
  const buildGraphData = useCallback((width: number, height: number) => {
    const rawAtoms = memoryCompressor.store?.atoms || [];
    const { nodes, links } = computeStaticNeuralLayout(rawAtoms, width, height);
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
  }, []);

  // Montagem do Canvas e Loop de Renderização Estática (apenas pulsos sinápticos e crescimento de novos neurônios)
  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');

    const handleResize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      buildGraphData(rect.width, rect.height);
    };

    let pulseTime = 0;
    const GROWTH_DURATION_MS = 650;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      const centerX = width / 2;
      const centerY = height / 2;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

      if (!reduced.matches) pulseTime += 0.022;

      const { nodes, links, hoveredNode, nodeGrowthStart } = graphRef.current;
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
        const parent = node.parentId ? nodeMap.get(node.parentId) : undefined;
        const rx = parent && growth < 1 ? parent.x + (node.x - parent.x) * growth : node.x;
        const ry = parent && growth < 1 ? parent.y + (node.y - parent.y) * growth : node.y;
        renderPos.set(node.id, { x: rx, y: ry, growth });
      }

      // --- RENDERIZAÇÃO NEURAL ESTÁTICA ORGÂNICA ---
      ctx.clearRect(0, 0, width, height);

      // Fundo Espacial Profundo com Vinheta Radial (#0a1020 -> #05070d)
      const bgGrad = ctx.createRadialGradient(
        centerX,
        centerY,
        40,
        centerX,
        centerY,
        Math.max(width, height) * 0.75
      );
      bgGrad.addColorStop(0, '#0a1020');
      bgGrad.addColorStop(1, '#05070d');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.translate(panX, panY);
      ctx.scale(scale, scale);

      // Grade Pontilhada Sutil (rgba(148, 163, 184, 0.07))
      ctx.fillStyle = 'rgba(148, 163, 184, 0.07)';
      const dotSpacing = 30;
      const startX = -panX / scale - 60;
      const endX = (width - panX) / scale + 60;
      const startY = -panY / scale - 60;
      const endY = (height - panY) / scale + 60;

      for (let x = Math.floor(startX / dotSpacing) * dotSpacing; x < endX; x += dotSpacing) {
        for (let y = Math.floor(startY / dotSpacing) * dotSpacing; y < endY; y += dotSpacing) {
          ctx.beginPath();
          ctx.arc(x, y, 0.75, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Identifica nó ativo no momento (hovered ou selected)
      const activeNode = hoveredNode || selectedNode;

      // Desenha Axônios e Dendritos Orgânicos (Curvas Bézier Cúbicas Suaves)
      for (const link of links) {
        const source = nodeMap.get(link.sourceId);
        const target = nodeMap.get(link.targetId);
        if (!source || !target) continue;

        const sp = renderPos.get(source.id) || { x: source.x, y: source.y, growth: 1 };
        const tp = renderPos.get(target.id) || { x: target.x, y: target.y, growth: 1 };

        const isConnectedToActive =
          activeNode && (activeNode.id === source.id || activeNode.id === target.id);

        const isDimmed =
          activeCategory !== 'all' &&
          source.category !== 'all' &&
          source.category !== activeCategory &&
          target.category !== activeCategory;

        const dx = tp.x - sp.x;
        const dy = tp.y - sp.y;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = -dy / dist;
        const ny = dx / dist;

        const curveSign = link.curvature >= 0 ? 1 : -1;
        const curveMag = Math.abs(link.curvature) * 1.15;
        const c1x = sp.x + dx * 0.32 + nx * curveMag * curveSign;
        const c1y = sp.y + dy * 0.32 + ny * curveMag * curveSign;
        const c2x = sp.x + dx * 0.68 - nx * curveMag * 0.45 * curveSign;
        const c2y = sp.y + dy * 0.68 - ny * curveMag * 0.45 * curveSign;

        const evalCubic = (t: number) => {
          const mt = 1 - t;
          return {
            x: mt * mt * mt * sp.x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * tp.x,
            y: mt * mt * mt * sp.y + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * tp.y,
          };
        };

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y);
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tp.x, tp.y);

        if (isConnectedToActive) {
          ctx.strokeStyle = activeNode.color || '#00f0ff';
          ctx.lineWidth = source.type === 'root' ? 2.2 : 1.6;
          ctx.shadowColor = activeNode.color || '#00f0ff';
          ctx.shadowBlur = 12;
          ctx.stroke();

          const pulsePos = (pulseTime * 0.72 + (source.x * 0.02 + target.y * 0.02)) % 1;
          const pt = evalCubic(pulsePos);

          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 2.3, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = '#00f0ff';
          ctx.shadowBlur = 8;
          ctx.fill();
        } else if (isDimmed) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
          ctx.lineWidth = 0.7;
          ctx.stroke();
        } else {
          ctx.strokeStyle = link.color;
          ctx.lineWidth = link.type === 'cross' ? 0.85 : source.type === 'root' ? 1.8 : 1.2;
          if (link.type === 'cross') {
            ctx.setLineDash([3, 4]);
          }
          ctx.stroke();

          // Pulso sináptico viajando suavemente ao longo do dendrito estático
          const pulsePos = (pulseTime * 0.28 + (source.x * 0.01 + target.y * 0.01)) % 1;
          const pt = evalCubic(pulsePos);

          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 1.3, 0, Math.PI * 2);
          ctx.fillStyle = tp.growth < 1 ? '#00f0ff' : 'rgba(255, 255, 255, 0.65)';
          ctx.fill();
        }
        ctx.restore();
      }

      // Desenha Neurônios (Soma, Hubs e Dendritos Terminais em Coordenadas Estáticas)
      for (const node of nodes) {
        const pos = renderPos.get(node.id) || { x: node.x, y: node.y, growth: 1 };
        const nxPos = pos.x;
        const nyPos = pos.y;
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
          (node.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
            (node.sublabel && node.sublabel.toLowerCase().includes(searchQuery.toLowerCase())));

        const opacity = (isDimmed && !isMatchSearch ? 0.22 : 1) * Math.min(1, 0.25 + pos.growth * 0.75);

        ctx.save();
        ctx.globalAlpha = opacity;

        if (isRoot) {
          ctx.beginPath();
          ctx.arc(nxPos, nyPos, 24, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(0, 240, 255, 0.12)';
          ctx.shadowColor = '#00f0ff';
          ctx.shadowBlur = 20;
          ctx.fill();
          ctx.shadowBlur = 0;

          ctx.save();
          ctx.translate(nxPos, nyPos);

          ctx.rotate(pulseTime * 0.45);
          ctx.strokeStyle = 'rgba(0, 240, 255, 0.7)';
          ctx.lineWidth = 1;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.arc(0, 0, 18, 0, Math.PI * 2);
          ctx.stroke();

          ctx.rotate(-pulseTime * 0.8);
          ctx.strokeStyle = 'rgba(0, 240, 255, 0.4)';
          ctx.lineWidth = 0.8;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.arc(0, 0, 25, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();

          ctx.beginPath();
          ctx.arc(nxPos, nyPos, node.radius, 0, Math.PI * 2);
          ctx.fillStyle = '#00f0ff';
          ctx.shadowColor = '#00f0ff';
          ctx.shadowBlur = isHovered || isSelected ? 22 : 14;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(nxPos, nyPos, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.shadowBlur = 0;
        } else if (isCategory) {
          ctx.beginPath();
          ctx.arc(nxPos, nyPos, node.radius + 3, 0, Math.PI * 2);
          ctx.strokeStyle = hexToRgba(node.color, 0.5);
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(nxPos, nyPos, node.radius + 6.5, 0, Math.PI * 2);
          ctx.strokeStyle = hexToRgba(node.color, 0.25);
          ctx.lineWidth = 0.8;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(nxPos, nyPos, node.radius, 0, Math.PI * 2);
          ctx.fillStyle = node.color;
          ctx.shadowColor = node.color;
          ctx.shadowBlur = isHovered || isSelected ? 16 : 8;
          ctx.fill();
          ctx.shadowBlur = 0;
        } else {
          ctx.beginPath();
          ctx.arc(nxPos, nyPos, node.radius * 2.4, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(node.color, 0.14);
          ctx.fill();

          if (isHovered || isSelected || isMatchSearch || pos.growth < 1) {
            ctx.beginPath();
            ctx.arc(nxPos, nyPos, node.radius + 5, 0, Math.PI * 2);
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1;
            ctx.shadowColor = node.color;
            ctx.shadowBlur = 16;
            ctx.stroke();
            ctx.shadowBlur = 0;
          }

          ctx.beginPath();
          ctx.arc(nxPos, nyPos, node.radius, 0, Math.PI * 2);
          ctx.fillStyle = node.color;
          ctx.shadowColor = node.color;
          ctx.shadowBlur = isHovered || isSelected ? 12 : 5;
          ctx.fill();

          if (isHovered || isSelected) {
            ctx.beginPath();
            ctx.arc(nxPos, nyPos, node.radius * 0.45, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
          }
          ctx.shadowBlur = 0;
        }

        // --- TIPOGRAFIA EM PÍLULA ESTÁTICA ---
        if (showLabels || isHovered || isSelected || isRoot || isCategory || isMatchSearch) {
          const fontName = "'Plus Jakarta Sans', Inter, -apple-system, sans-serif";
          ctx.font = isRoot
            ? `bold 10px ${fontName}`
            : isCategory
            ? `bold 9.5px ${fontName}`
            : `9px ${fontName}`;

          const displayText =
            node.label.length > 22 ? node.label.slice(0, 20) + '…' : node.label;
          const textMetrics = ctx.measureText(displayText);
          const tw = textMetrics.width;
          const th = 14;

          const pillX = nxPos - tw / 2 - 6;
          const pillY = nyPos + node.radius + 7;
          const pillW = tw + 12;
          const pillH = th;

          ctx.beginPath();
          drawRoundRect(ctx, pillX, pillY, pillW, pillH, 4);
          ctx.fillStyle = isHovered || isSelected ? 'rgba(15, 23, 42, 0.92)' : 'rgba(9, 13, 22, 0.78)';
          ctx.fill();
          ctx.strokeStyle = isHovered || isSelected ? hexToRgba(node.color, 0.6) : 'rgba(255, 255, 255, 0.08)';
          ctx.lineWidth = 0.8;
          ctx.stroke();

          ctx.fillStyle = isHovered || isSelected ? '#ffffff' : isRoot ? '#00f0ff' : '#cbd5e1';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(displayText, nxPos, pillY + pillH / 2);
        }

        ctx.restore();
      }

      ctx.restore();

      if (!reduced.matches) animId = requestAnimationFrame(render);
    };

    const refresh = () => {
      cancelAnimationFrame(animId);
      animId = requestAnimationFrame(render);
    };
    redrawStatic.current = () => { if (reduced.matches) refresh(); };
    const observer = new ResizeObserver(() => { handleResize(); refresh(); });
    observer.observe(canvas);
    reduced.addEventListener('change', refresh);

    return () => {
      cancelAnimationFrame(animId);
      observer.disconnect();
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
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const dx = worldX - n.x;
      const dy = worldY - n.y;
      const hitRadius = Math.max(16, n.radius + 10);
      if (dx * dx + dy * dy <= hitRadius * hitRadius) {
        return n;
      }
    }
    return null;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;
    const world = screenToWorld(screenX, screenY);

    const clicked = getNodeAt(world.x, world.y);
    if (clicked) {
      graphRef.current.draggedNode = clicked;
      setSelectedNode(clicked);
      if (clicked.type === 'atom' && clicked.originalAtom) {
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

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
    setTransform((prev) => {
      const newScale = Math.max(0.4, Math.min(2.5, prev.scale * zoomFactor));
      return { ...prev, scale: newScale };
    });
  };

  const handleZoom = (delta: number) => {
    setTransform((prev) => ({
      ...prev,
      scale: Math.max(0.4, Math.min(2.5, prev.scale + delta)),
    }));
  };

  const handleResetView = () => {
    setTransform({ scale: 1, x: 0, y: 0 });
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect) {
      buildGraphData(rect.width, rect.height);
    }
  };

  // Exclusão de átomo
  const handleDeleteAtom = (key: string) => {
    memoryCompressor.deleteAtom(key);
    setSelectedNode(null);
    setIsDrawerOpen(false);
    setAtomsVersion((v) => v + 1);
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect) {
      buildGraphData(rect.width, rect.height);
    }
  };

  // Abertura do formulário de criação de memória
  const handleOpenCreateDrawer = () => {
    setFormKey('');
    setFormTitle('');
    setFormValue('');
    setFormCategory('projetos');
    setFormWeight(9);
    setFormSuccessMessage('');
    setDrawerMode('create');
    setIsDrawerOpen(true);
  };

  // Preparação para edição de átomo existente
  const handleStartEditingAtom = (atom: MemoryAtom) => {
    setFormKey(atom.k);
    setFormTitle(atom.title || atom.k.replace(/_/g, ' '));
    setFormValue(atom.v);
    setFormCategory(atom.c || 'projetos');
    setFormWeight(atom.w);
    setFormSuccessMessage('');
    setDrawerMode('edit');
  };

  // Submissão do formulário (Criação ou Edição)
  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formValue.trim()) return;

    let key = formKey.trim();
    if (!key) {
      const prefix = formCategory === 'preferencias' ? 'pref' : formCategory === 'projetos' ? 'proj' : 'nota';
      key = memoryCompressor.generateSemanticKey(prefix, formTitle || formValue);
    }

    const title = formTitle.trim() || memoryCompressor.generateTitle(formValue);

    memoryCompressor.upsertAtom(key, formValue, formWeight, formCategory, title);
    setFormSuccessMessage('Memória salva no Grafo!');
    setAtomsVersion((v) => v + 1);

    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect) {
      buildGraphData(rect.width, rect.height);
    }

    setTimeout(() => {
      setFormSuccessMessage('');
      setDrawerMode('inspect');
      // Seleciona o novo nó
      const updatedAtom = memoryCompressor.store.atoms.find((a) => a.k === key);
      if (updatedAtom) {
        const foundNode = graphRef.current.nodes.find((n) => n.id === `atom_${key}`);
        if (foundNode) setSelectedNode(foundNode);
      }
    }, 700);
  };

  const totalAtoms = memoryCompressor.store.atoms.length;

  return (
    <div className="flex-1 flex flex-col relative w-full h-full overflow-hidden bg-[#05070d] select-none animate-fade-in font-sans">
      {/* 1. Header Técnico e Minimalista (Estilo Tesus / Linear) */}
      <div className="flex flex-wrap items-center justify-between px-5 py-2.5 border-b border-cyan-500/15 bg-[#080d19]/85 backdrop-blur-xl z-10 gap-3">
        {/* Esquerda: Identificação e Status da Memória */}
        <div className="flex items-center gap-3">
          <div className="p-1.5 rounded-lg bg-cyan-950/80 border border-cyan-500/30 text-cyan-400 shadow-[0_0_12px_rgba(0,240,255,0.25)]">
            <Database className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono tracking-wider uppercase font-bold text-slate-100">
                REDE NEURAL DE MEMÓRIA
              </span>
              <span className="flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-500/30 text-emerald-400 font-mono font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                ATIVA
              </span>
            </div>
            <p className="text-[10px] text-slate-400 font-mono">
              {totalAtoms} Átomos Sinápticos
            </p>
          </div>
        </div>

        {/* Centro: Filtro de Categorias em Pílulas (Pills estilo Tesus) */}
        <div className="flex flex-wrap items-center gap-1 bg-[#050811]/80 p-1 rounded-xl border border-slate-800/80 max-w-full">
          <button
            onClick={() => setActiveCategory('all')}
            className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-medium transition-all cursor-pointer flex items-center gap-1.5 ${
              activeCategory === 'all'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-[0_0_8px_rgba(0,240,255,0.25)]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-cyan-400" />
            Todas
          </button>

          {(Object.keys(CATEGORY_CONFIG) as MemoryCategory[]).map((cat) => {
            const cfg = CATEGORY_CONFIG[cat];
            const isActive = activeCategory === cat;
            return (
              <button
                key={cat}
                onClick={() => setActiveCategory(cat)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-medium transition-all cursor-pointer flex items-center gap-1.5 ${
                  isActive
                    ? `${cfg.bg} border ${cfg.border} shadow-[0_0_8px_rgba(255,255,255,0.08)]`
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                }`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: cfg.color }}
                />
                {cfg.label}
              </button>
            );
          })}
        </div>

        {/* Direita: Ações, Busca e Botão + Nova Memória */}
        <div className="flex items-center gap-2">
          {/* Campo de Busca Rápida */}
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 absolute left-2.5 text-slate-500 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar nós..."
              className="pl-8 pr-2.5 py-1 bg-[#060a14] border border-slate-800 rounded-lg text-[10px] font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500/50 w-28 focus:w-36 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-slate-500 hover:text-slate-300 text-xs"
              >
                ×
              </button>
            )}
          </div>

          {/* Botão + Nova Memória */}
          <button
            onClick={handleOpenCreateDrawer}
            className="px-2.5 py-1 rounded-lg border border-cyan-400/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 hover:border-cyan-400/60 transition-all text-[10px] font-mono font-bold flex items-center gap-1.5 cursor-pointer shadow-[0_0_10px_rgba(0,240,255,0.18)]"
            title="Adicionar novo fato atômico à memória permanente"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>NOVA MEMÓRIA</span>
          </button>

          {/* Toggle Mostrar Rótulos */}
          <button
            onClick={() => setShowLabels((prev) => !prev)}
            className={`px-2 py-1 rounded-lg border text-[10px] font-mono transition-all flex items-center gap-1.5 cursor-pointer ${
              showLabels
                ? 'bg-slate-800/70 border-cyan-500/30 text-cyan-300'
                : 'bg-[#060a14] border-slate-800 text-slate-400'
            }`}
            title="Alternar visibilidade dos nomes dos nós"
          >
            <span
              className={`w-2 h-2 rounded-sm border ${
                showLabels ? 'bg-cyan-400 border-cyan-300' : 'border-slate-600'
              }`}
            />
            <span>Rótulos</span>
          </button>

          {/* Botão de Como Funciona (Arquitetura) */}
          <button
            onClick={() => setShowArchInfo((prev) => !prev)}
            className={`p-1.5 rounded-lg border text-[10px] font-mono transition-all flex items-center gap-1 cursor-pointer ${
              showArchInfo
                ? 'bg-cyan-950/80 border-cyan-500/50 text-cyan-300'
                : 'bg-[#060a14] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
            title="Ver arquitetura de memória e fluxo de injeção"
          >
            <Info className="w-3.5 h-3.5" />
          </button>

          {/* Voltar ao Chat */}
          <button
            onClick={onClose}
            className="px-3 py-1 rounded-lg border border-cyan-500/30 bg-cyan-950/60 text-cyan-300 hover:bg-cyan-900/80 hover:text-white transition-all text-[11px] font-mono font-bold flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <MessageSquare className="w-3.5 h-3.5 text-cyan-400" />
            <span>CHAT</span>
          </button>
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
      <div className="relative flex-1 w-full h-full overflow-hidden">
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
