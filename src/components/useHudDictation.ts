import { useCallback, useEffect, useRef, useState } from 'react';
import { voiceRecorder } from '../services/voiceRecorder';
import { transcriptionAudio } from '../services/captureInput';
import { wakeWordService } from '../services/wakeWordService';
import { orbSessionController } from '../services/orbSessionController';
import { observeEngine } from '../services/hudControl';
import { vaults } from '../services/vaults';
import { cleanTranscript } from './useHudTranscript';

type Phase = 'idle' | 'recording' | 'transcribing';

export function useHudDictation(append: (text: string) => void, notify: (text: string) => void) {
  const [phase, setPhase] = useState<Phase>('idle');
  const current = useRef<{ finish: () => Promise<void> } | null>(null);

  const cancel = useCallback(() => {
    if (!current.current) return;
    current.current = null;
    if (!orbSessionController.sessionActive) {
      voiceRecorder.cancel();
      voiceRecorder.lastWavBuffer = null;
      window.electronAPI?.cancelOrbStt?.();
      wakeWordService.setManualSessionActive(false);
    }
    setPhase('idle');
  }, []);
  useEffect(() => cancel, [cancel]);

  const toggle = async () => {
    if (current.current) return current.current.finish();
    if (orbSessionController.sessionActive) {
      notify('O Orb está usando o microfone. Desligue a escuta no Orb para ditar aqui.');
      return;
    }
    if (wakeWordService.enrollingVoice || voiceRecorder.hasLiveMicrophoneTrack) {
      notify('O microfone já está em uso.');
      return;
    }
    notify('');
    const profile = vaults.active;
    let finishing = false;
    const active = () => current.current === task && vaults.active === profile && !orbSessionController.sessionActive;
    const fail = () => {
      if (!active()) return;
      notify('Não consegui abrir o microfone. Confira a permissão de gravação.');
      cancel();
    };
    async function finish() {
      if (finishing || !active()) return;
      finishing = true;
      setPhase('transcribing');
      try {
        const audio = await voiceRecorder.stop(true);
        if (!active()) return;
        voiceRecorder.lastWavBuffer = null;
        if (!audio) return notify('Não detectei fala. Tente ditar novamente.');
        const buffer = await audio.arrayBuffer();
        if (!active()) return;
        const result = await window.electronAPI?.transcribeAudio(buffer, 'active', {
          id: profile.vault_id, words: [], localOnly: true, skipSpeakerAuth: true, filteredStt:transcriptionAudio.get(audio),
        });
        if (!active()) return;
        if (!result?.success) throw Error();
        const text = cleanTranscript(result.text || '');
        if (text) {
          observeEngine('stt', profile.vault_id, result.provider);
          append(text);
        }
        else notify('Não detectei fala. Tente ditar novamente.');
      } catch {
        if (active()) notify('O Whisper local não conseguiu transcrever. Nenhum áudio saiu do computador.');
      } finally {
        if (active()) cancel();
      }
    }
    const task = { finish };
    current.current = task;
    wakeWordService.setManualSessionActive(true);
    setPhase('recording');
    try {
      if (!await voiceRecorder.start({ purpose:'dictation',onNoSpeech: finish, onSilenceDetected: finish, onError: fail })) fail();
    } catch { fail(); }
  };
  return { phase, toggle, cancel, isActive: () => current.current !== null };
}
