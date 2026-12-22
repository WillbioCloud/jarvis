import { useEffect, useState } from 'react';

export function useHudWindow() {
  const [state, setState] = useState({ visible: !window.electronAPI?.onHudWindowChange, maximized: false });
  const [shown, setShown] = useState(!document.hidden);
  useEffect(() => {
    const sync = () => setShown(!document.hidden);
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onHudWindowChange) return;
    const unsubscribe = api.onHudWindowChange(setState);
    void api.hudWindow('status');
    return unsubscribe;
  }, []);
  return { visible: shown && state.visible, maximized: state.maximized };
}
