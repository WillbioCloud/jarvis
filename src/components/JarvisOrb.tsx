import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { backgroundTaskRunner } from '../services/backgroundTaskRunner';
import {
  HOLO_PARTICLE_COUNT,
  hologramEngine,
  CompiledHoloScene,
} from '../services/hologramEngine';

interface JarvisOrbProps {
  intensity: number; // 0 a 100
  state: 'idle' | 'listening' | 'thinking' | 'speaking';
  onClick?: () => void;
}

export const JarvisOrb: React.FC<JarvisOrbProps> = ({ intensity, state, onClick }) => {
  const hasRunningTasks = useSyncExternalStore(
    backgroundTaskRunner.subscribe,
    backgroundTaskRunner.getHasRunningTasks,
    backgroundTaskRunner.getHasRunningTasks
  );
  const mountRef = useRef<HTMLDivElement>(null);
  const intensityRef = useRef(intensity);
  const stateRef = useRef(state);
  const pulseClickRef = useRef(0);

  intensityRef.current = intensity;
  stateRef.current = state;

  const handleOrbClick = () => {
    pulseClickRef.current = 1.0; // Onda de choque tátil ao clicar
    if (onClick) onClick();
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    // Limpa qualquer canvas anterior (evita bug de duplicação / sombra no StrictMode)
    container.innerHTML = '';

    const size = 400;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.z = 5.8;

    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setSize(size, size);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(renderer.domElement);

    const mainGroup = new THREE.Group();
    scene.add(mainGroup);

    // 1. Núcleo Geodésico Holográfico (Wireframe energético interno)
    const coreGeo = new THREE.IcosahedronGeometry(0.55, 3);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0x1d4ed8, // Inicializa no azul normal (repouso)
      wireframe: true,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    mainGroup.add(coreMesh);

    // 2. Esfera de Plasma de Partículas + Motor Holográfico Multi-Ator na GPU (Etapa 15)
    // 10.800 partículas em uma única draw call (THREE.Points + THREE.ShaderMaterial GLSL na GPU Vega 7)
    const particleCount = HOLO_PARTICLE_COUNT;
    const partGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const baseDirs = new Float32Array(particleCount * 3);
    const targetPositions = new Float32Array(particleCount * 3);
    const targetColors = new Float32Array(particleCount * 3);
    const hasCustomColor = new Float32Array(particleCount);
    const isMotionAttr = new Float32Array(particleCount);
    const randomPhases = new Float32Array(particleCount);

    const goldenRatio = (1 + Math.sqrt(5)) / 2;

    for (let i = 0; i < particleCount; i++) {
      const theta = (2 * Math.PI * i) / goldenRatio;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / particleCount);

      const dx = Math.sin(phi) * Math.cos(theta);
      const dy = Math.sin(phi) * Math.sin(theta);
      const dz = Math.cos(phi);

      const r = 0.85 + (Math.random() - 0.5) * 0.15;

      positions[i * 3] = dx * r;
      positions[i * 3 + 1] = dy * r;
      positions[i * 3 + 2] = dz * r;

      baseDirs[i * 3] = dx;
      baseDirs[i * 3 + 1] = dy;
      baseDirs[i * 3 + 2] = dz;

      targetPositions[i * 3] = dx * r;
      targetPositions[i * 3 + 1] = dy * r;
      targetPositions[i * 3 + 2] = dz * r;

      targetColors[i * 3] = 0.06;
      targetColors[i * 3 + 1] = 0.72;
      targetColors[i * 3 + 2] = 0.51;

      hasCustomColor[i] = 0.0;
      isMotionAttr[i] = 0.0;
      randomPhases[i] = Math.random() * Math.PI * 2;
    }

    partGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    partGeo.setAttribute('aBaseDir', new THREE.BufferAttribute(baseDirs, 3));
    const targetPosBufferAttr = new THREE.BufferAttribute(targetPositions, 3);
    const targetColBufferAttr = new THREE.BufferAttribute(targetColors, 3);
    const hasCustomColBufferAttr = new THREE.BufferAttribute(hasCustomColor, 1);
    const isMotionBufferAttr = new THREE.BufferAttribute(isMotionAttr, 1);
    partGeo.setAttribute('aTargetPos', targetPosBufferAttr);
    partGeo.setAttribute('aTargetColor', targetColBufferAttr);
    partGeo.setAttribute('aHasCustomColor', hasCustomColBufferAttr);
    partGeo.setAttribute('aIsMotion', isMotionBufferAttr);
    partGeo.setAttribute('aPhase', new THREE.BufferAttribute(randomPhases, 1));

    const partUniforms = {
      uTime: { value: 0 },
      uMorph: { value: 0 },
      uVolume: { value: 0 },
      uPulseClick: { value: 0 },
      uIsIdle: { value: 1.0 },
      uPointSize: { value: 0.018 * (size / 2.2) },
      uBaseColor: { value: new THREE.Color(0x1d4ed8) },
      uHasMotion: { value: 0.0 },
      uMotionProgress: { value: 0.0 },
      uMotionFrom: { value: new THREE.Vector3(-0.6, 0, 0) },
      uMotionVia: { value: new THREE.Vector3(0, 0.35, 0) },
      uMotionTo: { value: new THREE.Vector3(0.6, 0, 0) },
    };

    const partMat = new THREE.ShaderMaterial({
      uniforms: partUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 aBaseDir;
        attribute vec3 aTargetPos;
        attribute vec3 aTargetColor;
        attribute float aHasCustomColor;
        attribute float aIsMotion;
        attribute float aPhase;

        uniform float uTime;
        uniform float uMorph;
        uniform float uVolume;
        uniform float uPulseClick;
        uniform float uIsIdle;
        uniform float uPointSize;
        uniform vec3 uBaseColor;
        uniform float uHasMotion;
        uniform float uMotionProgress;
        uniform vec3 uMotionFrom;
        uniform vec3 uMotionVia;
        uniform vec3 uMotionTo;

        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          // 1. Posição base na esfera com ondulação harmônica 3D reativa à voz
          float waveAmp = uIsIdle > 0.5
            ? 0.015
            : (0.03 + uVolume * 0.30 + uPulseClick * 0.15);
          float noise =
            sin(aBaseDir.x * 6.0 + uTime * 4.2 + aPhase * 0.25) *
            cos(aBaseDir.y * 6.0 + uTime * 3.4) *
            sin(aBaseDir.z * 6.0 + uTime * 3.8);
          float maxRadius = uIsIdle > 0.5 ? 0.90 : 1.15;
          float radius = min(maxRadius, 0.78 + noise * waveAmp + uVolume * 0.18 + uPulseClick * 0.10);
          vec3 spherePos = aBaseDir * radius;

          // 2. Posição alvo holográfica (atores estáticos ou trajetória Bézier quadrática)
          vec3 holoPos = aTargetPos;
          if (aIsMotion > 0.5 && uHasMotion > 0.5) {
            float mt = clamp(uMotionProgress, 0.0, 1.0);
            float inv = 1.0 - mt;
            vec3 bezierCenter = inv * inv * uMotionFrom + 2.0 * inv * mt * uMotionVia + mt * mt * uMotionTo;
            holoPos = bezierCenter + aTargetPos;
          }

          // Micro-vibração orgânica da imaginação holográfica ao falar
          holoPos += aBaseDir * (sin(uTime * 5.0 + aPhase) * (0.012 + uVolume * 0.035));

          float morphFactor = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));
          vec3 finalPos = mix(spherePos, holoPos, morphFactor);

          vec4 mvPosition = modelViewMatrix * vec4(finalPos, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = (uPointSize / max(1.2, -mvPosition.z)) * (1.0 + morphFactor * 0.25);

          vec3 actorCol = mix(uBaseColor, aTargetColor, aHasCustomColor);
          vColor = mix(uBaseColor, actorCol, morphFactor);
          vAlpha = 0.88 + morphFactor * 0.10;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec2 cxy = 2.0 * gl_PointCoord - 1.0;
          float r2 = dot(cxy, cxy);
          if (r2 > 1.0) discard;
          float glow = exp(-r2 * 2.4);
          gl_FragColor = vec4(vColor, vAlpha * glow);
        }
      `,
    });

    const particleSystem = new THREE.Points(partGeo, partMat);
    mainGroup.add(particleSystem);

    let targetMorph = 0.0;
    let currentMorph = 0.0;
    let activeMotionMeta = hologramEngine.getCurrentCompiledScene().motionMeta;
    let motionStartAt = performance.now();

    const applyCompiledHoloScene = (compiled: CompiledHoloScene) => {
      targetMorph = compiled.hasCustomTargets ? 1.0 : 0.0;
      activeMotionMeta = compiled.motionMeta;
      motionStartAt = performance.now();

      if (compiled.hasCustomTargets) {
        targetPosBufferAttr.array.set(compiled.targetPositions);
        targetPosBufferAttr.needsUpdate = true;

        targetColBufferAttr.array.set(compiled.targetColors);
        targetColBufferAttr.needsUpdate = true;

        hasCustomColBufferAttr.array.set(compiled.hasCustomColorFlags);
        hasCustomColBufferAttr.needsUpdate = true;

        isMotionBufferAttr.array.set(compiled.isMotionFlags);
        isMotionBufferAttr.needsUpdate = true;

        partUniforms.uHasMotion.value = compiled.motionMeta.active ? 1.0 : 0.0;
        partUniforms.uMotionFrom.value.set(...compiled.motionMeta.from);
        partUniforms.uMotionVia.value.set(...compiled.motionMeta.via);
        partUniforms.uMotionTo.value.set(...compiled.motionMeta.to);
      } else {
        partUniforms.uHasMotion.value = 0.0;
      }
    };

    const unsubscribeHolo = hologramEngine.subscribe((_cue, compiled) => {
      applyCompiledHoloScene(compiled);
    });

    // 3. Três Anéis Giroscópicos Magnéticos (Estilo MCU Jarvis)
    const createGyroRing = (radius: number, tube: number, opacity: number) => {
      const g = new THREE.TorusGeometry(radius, tube, 16, 100);
      const m = new THREE.MeshBasicMaterial({
        color: 0x1d4ed8,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
      });
      return new THREE.Mesh(g, m);
    };

    const ring1 = createGyroRing(1.12, 0.012, 0.6);
    const ring2 = createGyroRing(1.22, 0.008, 0.4);
    const ring3 = createGyroRing(1.32, 0.006, 0.25);

    ring1.rotation.x = Math.PI / 3;
    ring2.rotation.y = Math.PI / 4;
    ring3.rotation.z = Math.PI / 6;

    mainGroup.add(ring1, ring2, ring3);

    let animId: number;
    const startTime = performance.now();
    let smoothedVol = 0;

    const targetColor = new THREE.Color(0x1d4ed8);

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = (performance.now() - startTime) * 0.001;

      // Suavização ultra-reativa da intensidade de áudio (resposta imediata à fala)
      const rawVol = Math.min(100, Math.max(0, intensityRef.current)) / 100;
      smoothedVol += (rawVol - smoothedVol) * 0.45;

      // Decaimento do clique tátil
      if (pulseClickRef.current > 0.01) {
        pulseClickRef.current *= 0.88;
      } else {
        pulseClickRef.current = 0;
      }

      // Cores dinâmicas por estado
      if (stateRef.current === 'listening') {
        targetColor.setHex(0x00f5ff); // Azul Claro Elétrico Intenso (Modo de Ouvir / Escuta Ativa)
      } else if (stateRef.current === 'thinking') {
        targetColor.setHex(0xf59e0b); // Dourado Holográfico (Processando IA)
      } else if (stateRef.current === 'speaking') {
        targetColor.setHex(0x10b981); // Esmeralda Quântico (Falando)
      } else {
        targetColor.setHex(0x1d4ed8); // Azul Normal / Royal (Repouso)
      }

      partUniforms.uBaseColor.value.lerp(targetColor, 0.15);
      coreMat.color.lerp(targetColor, 0.15);
      (ring1.material as THREE.MeshBasicMaterial).color.lerp(targetColor, 0.15);
      (ring2.material as THREE.MeshBasicMaterial).color.lerp(targetColor, 0.15);
      (ring3.material as THREE.MeshBasicMaterial).color.lerp(targetColor, 0.15);

      // Interpolação suave do morph holográfico na GPU (uMorph 0..1)
      currentMorph += (targetMorph - currentMorph) * 0.12;
      if (Math.abs(targetMorph - currentMorph) < 0.001) {
        currentMorph = targetMorph;
      }
      partUniforms.uMorph.value = currentMorph;
      partUniforms.uTime.value = t;
      partUniforms.uVolume.value = smoothedVol;
      partUniforms.uPulseClick.value = pulseClickRef.current;
      partUniforms.uIsIdle.value = stateRef.current === 'idle' ? 1.0 : 0.0;
      partUniforms.uPointSize.value = (0.018 + smoothedVol * 0.016) * (size / 1.45);

      if (activeMotionMeta.active) {
        const elapsed = performance.now() - motionStartAt;
        const dur = Math.max(400, activeMotionMeta.durationMs);
        const prog = activeMotionMeta.loop
          ? (elapsed % dur) / dur
          : Math.min(1.0, elapsed / dur);
        partUniforms.uMotionProgress.value = prog;
      }

      // Velocidade de rotação reativa ao estado e à voz (estabiliza rotação do particleSystem durante projeção de atores)
      const speedMult =
        stateRef.current === 'thinking' ? 3.5 :
        stateRef.current === 'speaking' ? 2.0 + smoothedVol * 2.0 :
        stateRef.current === 'listening' ? 1.8 + smoothedVol * 3.0 : 0.7;

      coreMesh.rotation.y -= 0.01 * speedMult;
      coreMesh.rotation.z += 0.008 * speedMult;

      if (currentMorph > 0.05) {
        // Quando projetando hologramas/texto, alinha suavemente o plano frontal para leitura nítida
        particleSystem.rotation.y += (0 - particleSystem.rotation.y) * 0.14;
        particleSystem.rotation.x += (0 - particleSystem.rotation.x) * 0.14;
      } else {
        particleSystem.rotation.y += 0.005 * speedMult;
        particleSystem.rotation.x = Math.sin(t * 0.5) * 0.2;
      }

      ring1.rotation.z += 0.015 * speedMult;
      ring1.rotation.x += 0.008 * speedMult;

      ring2.rotation.y -= 0.018 * speedMult;
      ring2.rotation.z += 0.01 * speedMult;

      ring3.rotation.x -= 0.012 * speedMult;
      ring3.rotation.y += 0.014 * speedMult;

      // Expansão dinâmica de todo o grupo 3D com a voz (feedback pulsante imediato)
      const isIdleG = stateRef.current === 'idle';
      const groupScale = 1.0 + (isIdleG ? 0 : smoothedVol * 0.15 + pulseClickRef.current * 0.10);
      mainGroup.scale.set(groupScale, groupScale, groupScale);

      // Escala elástica do núcleo interno e anéis
      const coreScale = 1 + smoothedVol * 0.85 + pulseClickRef.current * 0.45;
      coreMesh.scale.set(coreScale, coreScale, coreScale);
      coreMat.opacity = (0.40 + smoothedVol * 0.45) * (1.0 - currentMorph * 0.45);

      const ringScale = 1 + smoothedVol * 0.30 + pulseClickRef.current * 0.25;
      ring1.scale.set(ringScale, ringScale, ringScale);
      ring2.scale.set(ringScale, ringScale, ringScale);
      ring3.scale.set(ringScale, ringScale, ringScale);

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      unsubscribeHolo();
      cancelAnimationFrame(animId);
      renderer.dispose();
      partGeo.dispose();
      partMat.dispose();
      coreGeo.dispose();
      coreMat.dispose();
      container.innerHTML = '';
    };
  }, []);

  const dragStateRef = useRef<{ dragging: boolean; startX: number; startY: number; originX: number; originY: number; moved: boolean }>({
    dragging: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    moved: false,
  });

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    window.electronAPI?.setDragging?.(true);
    dragStateRef.current = {
      dragging: true,
      startX: e.screenX,
      startY: e.screenY,
      originX: e.screenX,
      originY: e.screenY,
      moved: false,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.dragging) return;
    const totalDist = Math.hypot(e.screenX - dragStateRef.current.originX, e.screenY - dragStateRef.current.originY);
    if (totalDist > 6) {
      dragStateRef.current.moved = true;
      const dx = e.screenX - dragStateRef.current.startX;
      const dy = e.screenY - dragStateRef.current.startY;
      dragStateRef.current.startX = e.screenX;
      dragStateRef.current.startY = e.screenY;
      window.electronAPI?.moveWindowBy(dx, dy);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.dragging) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    window.electronAPI?.setDragging?.(false);
    dragStateRef.current.dragging = false;
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.dragging) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    window.electronAPI?.setDragging?.(false);
    dragStateRef.current.dragging = false;
  };

  const handleClick = () => {
    if (dragStateRef.current.moved) {
      dragStateRef.current.moved = false;
      return;
    }
    handleOrbClick();
  };

  return (
    <div 
      id="jarvis-orb-root" 
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClick={handleClick}
      title="Clique para falar/parar • Segure e arraste para mover o Orbe"
      className="relative flex items-center justify-center w-[400px] h-[400px] rounded-full select-none cursor-grab active:cursor-grabbing pointer-events-auto"
    >
      {/* Halo de Áudio / Shockwave Pulsante em tempo real com a voz do usuário */}
      <div
        className="absolute rounded-full border border-cyan-300/90 pointer-events-none transition-all duration-75"
        style={{
          width: `${130 + (intensity / 100) * 50}px`,
          height: `${130 + (intensity / 100) * 50}px`,
          opacity: state === 'listening' ? Math.min(1.0, 0.45 + (intensity / 100) * 0.55) : 0,
          boxShadow: `0 0 ${16 + (intensity / 100) * 28}px rgba(0, 245, 255, 0.95)`,
        }}
      />

      {/* Glow Central perfeitamente contido dentro da esfera do orbe */}
      <div
        className="absolute w-40 h-40 rounded-full pointer-events-none blur-xl transition-all duration-150"
        style={{
          background:
            state === 'listening'
              ? 'radial-gradient(circle, rgba(0,245,255,0.75) 0%, rgba(56,189,248,0.4) 40%, transparent 70%)'
              : state === 'thinking'
              ? 'radial-gradient(circle, rgba(245,158,11,0.55) 0%, transparent 70%)'
              : state === 'speaking'
              ? 'radial-gradient(circle, rgba(16,185,129,0.55) 0%, transparent 70%)'
              : 'radial-gradient(circle, rgba(29,78,216,0.45) 0%, transparent 70%)',
          transform: `scale(${1 + (intensity / 100) * 0.45})`,
        }}
      />

      {/* Canvas 3D Único */}
      <div ref={mountRef} className="w-[400px] h-[400px] flex items-center justify-center pointer-events-none overflow-hidden rounded-full" />

      {/* Micro-badge de Status Dinâmico */}
      {state === 'listening' && (
        <div className="absolute top-[calc(50%+96px)] px-2.5 py-0.5 rounded-full bg-cyan-950/90 border border-cyan-400 text-[8px] font-mono text-cyan-200 font-extrabold uppercase tracking-widest shadow-[0_0_12px_rgba(0,245,255,0.85)] pointer-events-none animate-pulse">
          OUVINDO
        </div>
      )}
      {state === 'thinking' && (
        <div className="absolute top-[calc(50%+96px)] px-2 py-0.5 rounded-full bg-amber-950/90 border border-amber-400 text-[8px] font-mono text-amber-300 font-extrabold uppercase tracking-widest shadow-[0_0_10px_rgba(245,158,11,0.7)] pointer-events-none animate-pulse">
          PENSANDO
        </div>
      )}
      {hasRunningTasks && (
        <div className="absolute top-[calc(50%-108px)] flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-950/90 border border-cyan-400/60 text-[8px] font-mono text-cyan-300 font-bold uppercase tracking-widest shadow-[0_0_10px_rgba(6,182,212,0.45)] pointer-events-none">
          <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-ping" />
          <span>2º PLANO</span>
        </div>
      )}
    </div>
  );
};
