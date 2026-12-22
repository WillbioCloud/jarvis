import { useCallback, useEffect, useRef, useState } from 'react';
import { bindHud, type HudPanel, type HudAppearance } from '../services/hudControl';

function createHudHost() {
  const popup = window.open('about:blank', 'jarvis-hud');
  if (!popup) return null;
  const doc = popup.document;
  doc.title = 'Jarvis — HUD';
  const base = doc.createElement('base');
  base.href = document.baseURI;
  doc.head.append(base);
  document.head.querySelectorAll('style,link[rel="stylesheet"]').forEach(style => {
    doc.head.append(doc.importNode(style, true));
  });
  const container = doc.createElement('div');
  container.id = 'root';
  doc.body.append(container);
  return container;
}

export function useHudHost(panel: HudPanel, select: (panel: HudPanel) => void) {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const current = useRef<HTMLElement | null>(null);
  const visible = useRef(false);
  const sequence = useRef(0);
  const show = useCallback(async (requested?: HudPanel) => {
    const id = ++sequence.current;
    const started = performance.now();
    const expected = requested ?? panel;
    const reuse = !!current.current?.ownerDocument.defaultView && !current.current.ownerDocument.defaultView.closed;
    let stage = reuse ? 'reuse' : 'create';
    let ok = false;
    try {
      const root = reuse ? current.current : createHudHost();
      if (!root) return false;
      if (!reuse) {
        current.current = root;
        root.ownerDocument.defaultView?.addEventListener('pagehide', () => {
          if (current.current !== root) return;
          current.current = null;
          visible.current = false;
          setContainer(null);
        }, { once: true });
        setContainer(root);
      }
      if (requested) select(requested);
      stage = 'show';
      const api = window.electronAPI;
      if (!api || !await api.hudWindow('show')) return false;

      // A janela pode estar visível antes do commit do portal e da aplicação do CSS.
      stage = 'mount';
      const mounted = () => {
        const section = root.querySelector('.hud-stage.hud-' + expected);
        const content = expected === 'chat' ? root.querySelector('.hud-compose') : section?.firstElementChild;
        return section && section.clientWidth > 0 && section.clientHeight > 0 &&
          content && content.getBoundingClientRect().height > 0;
      };
      while (id === sequence.current && root === current.current && performance.now() - started < 3000) {
        if (mounted()) {
          stage = 'visibility';
          const shown = await api.hudWindow('status');
          ok = shown && id === sequence.current && current.current === root && !!mounted();
          return ok;
        }
        await new Promise(resolve => setTimeout(resolve, 32));
      }
      return false;
    } catch {
      return false;
    } finally {
      console.info('[HUD]', JSON.stringify({
        action: requested ? 'open-panel' : 'show', panel: expected, reuse,
        result: ok ? 'ok' : 'failed', durationMs: Math.round(performance.now() - started),
        stage: ok ? 'ready' : stage,
      }));
    }
  }, [panel, select]);
  useEffect(() => window.electronAPI?.onHudWindowChange?.(state => {
    visible.current = state.visible;
  }), []);
  useEffect(() => bindHud({
    open: show,
    read() {
      const ui: HudAppearance = {};
      const orb = document.querySelector<HTMLElement>('[data-orb-state]');
      if (orb) ui.orb = { state: orb.dataset.orbState!, color: getComputedStyle(orb).backgroundColor };
      const hud = current.current?.querySelector<HTMLElement>('.hud');
      if (hud && visible.current) {
        const style = hud.ownerDocument.defaultView!.getComputedStyle(hud);
        ui.panel = panel;
        ui.theme = style.colorScheme;
        ui.background = style.backgroundImage === 'none' ? style.backgroundColor : style.backgroundImage;
        ui.signal = style.getPropertyValue('--signal').trim();
        ui.hudState = hud.dataset.state;
      }
      return ui;
    },
  }), [panel, select, show]);
  return { container, show, close: () => current.current?.ownerDocument.defaultView?.close() };
}
