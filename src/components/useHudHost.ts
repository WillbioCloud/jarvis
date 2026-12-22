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
  const show = useCallback(() => {
    if (current.current && !current.current.ownerDocument.defaultView?.closed) {
      void window.electronAPI?.hudWindow('show');
      return true;
    }
    const root = createHudHost();
    if (!root) return false;
    current.current = root;
    visible.current = true;
    root.ownerDocument.defaultView?.addEventListener('pagehide', () => {
      if (current.current !== root) return;
      current.current = null;
      visible.current = false;
      setContainer(null);
    }, { once: true });
    setContainer(root);
    return true;
  }, []);

  useEffect(() => window.electronAPI?.onHudWindowChange?.(state => {
    visible.current = state.visible;
  }), []);
  useEffect(() => bindHud({
    open(next) {
      if (!show()) return false;
      select(next);
      return true;
    },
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
