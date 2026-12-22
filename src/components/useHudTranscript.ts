import { useCallback, useEffect, useRef, useState } from 'react';

export function cleanTranscript(text: string) {
  return text.replace(/^(?:\s*\[(?:whisper|stt|groq|parakeet|transcri[cç][aã]o)[^\]\r\n]{0,60}\]\s*:?\s*)+/i, '').trim();
}

export function useHudTranscript() {
  const session = useRef(0);
  const [caption, setCaption] = useState({ text: '', final: false });
  const reset = useCallback(() => {
    session.current++;
    setCaption({ text: '', final: false });
  }, []);

  useEffect(() => {
    if (!caption.final) return;
    const timer = window.setTimeout(reset, 4000);
    return () => window.clearTimeout(timer);
  }, [caption, reset]);

  // Um snapshot substitui o anterior. O serviço ainda não emite parciais.
  const update = useCallback((id: number, text: string, final: boolean) => {
    if (id !== session.current || typeof text !== 'string') return;
    if (final) session.current++;
    const clean = cleanTranscript(text);
    setCaption({ text: clean === 'Comando de voz' ? '' : clean, final });
  }, []);

  return { session, caption, reset, update };
}
