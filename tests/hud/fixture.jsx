import { orbSessionController as orb } from '../../src/services/orbSessionController';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../src/App';
import { VaultPanel } from '../../src/components/VaultPanel';
import { hologramEngine } from '../../src/services/hologramEngine';
import { voiceRecorder } from '../../src/services/voiceRecorder';
import { wakeWordService } from '../../src/services/wakeWordService';
import { jarvisStreamService } from '../../src/services/geminiStream';
import { useHudTranscript } from '../../src/components/useHudTranscript';
import '../../src/index.css';

// Apenas no bundle de teste, sem rede, microfone, perfis reais ou consultas a modelos.
const test = window.hudTest = { frames: 0, starts: 0, sends: 0, errors: [] };
window.addEventListener('error', e => test.errors.push(e.message));
window.addEventListener('unhandledrejection', e => test.errors.push(String(e.reason)));
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = cb => {
  test.frameOrigin = new Error().stack;
  return raf(now => { test.frames++; cb(now); });
};
for (const method of ['init','resume','pause','healthCheck','stop']) wakeWordService[method] = () => {};
voiceRecorder.start = async () => { test.starts++; return true; };
voiceRecorder.stop = async () => new Blob([new Uint8Array(900)]);
voiceRecorder.cancel = () => {};
test.orb = orb;
const openWindow = window.open.bind(window);
window.open = (...args) => test.popup = openWindow(...args);
const voiceQuery = jarvisStreamService.streamAudioQuery.bind(jarvisStreamService);
test.voice = text => voiceQuery(null, {}, { manualSession: true, text });
test.panel = text => realQuery(text, {}, undefined, 'hud');
test.file = (text, name) => {
  const files = new DataTransfer();
  files.items.add(new File([text], name, { type:'text/plain' }));
  const picker = test.popup.document.querySelector('.hud-compose input[type=file]');
  picker.files = files.files;
  picker.dispatchEvent(new Event('change', { bubbles:true }));
};
voiceRecorder.startContinuousSession = async cb => { test.continuous = cb; test.opens = (test.opens || 0) + 1; return true; };
voiceRecorder.stopContinuousSession = () => { test.continuous = null; };
const realQuery = jarvisStreamService.streamQuery.bind(jarvisStreamService);
jarvisStreamService.speakTextFallback = async (text, cb) => {
  test.spoken = [...(test.spoken || []), text];
  cb?.onAudioStart?.();
  cb?.onAudioEnd?.();
  return true;
};
test.speech = () => {
  const stops = jarvisStreamService.stopCurrent.bind(jarvisStreamService);
  test.stops = 0;
  jarvisStreamService.stopCurrent = (...args) => { test.stops++; return stops(...args); };
  orb.updateSnapshot({ phase: 'speaking' });
};
test.ask = () => {
  jarvisStreamService.switchChannel(true);
  jarvisStreamService.recordEphemeralExchange('Qual o código?', 'Manda o print no chat');
};
test.orbSevenToChat = async () => {
  jarvisStreamService.switchChannel(true);
  const seven = [
    '1. Qual seu foco principal?',
    '2. Qual tecnologia prefere?',
    '3. Qual melhor horário?',
    '4. Que música prefere?',
    '5. Resumo ou detalhe?',
    '6. Livro marcante?',
    '7. Projeto pessoal do ano?',
  ].join('\n');
  jarvisStreamService.recordEphemeralExchange('Me faça sete perguntas', seven);
  await test.voice('Coloca este conteúdo no chat');
  if (test.popup.closed || !test.popup.document.querySelector('.hud-chat')) throw Error('Chat ausente');
  await jarvisStreamService.streamQuery('Coloca essas perguntas no chat', {}, undefined, 'orb');
  return seven;
};
jarvisStreamService.streamAudioQuery = async (_, cb) => {
  test.sends++;
  cb.onComplete('Registrado, senhor.', '[Whisper local] marcar reunião');
  cb.onAudioEnd();
};
jarvisStreamService.streamQuery = async (text, cb, image, channel) => {
  test.query = text;
  test.image = image?.mimeType;
  if (/HTML/i.test(text)) {
    const stream = jarvisStreamService.getStreamResponse;
    jarvisStreamService.getStreamResponse = async function* () {
      yield {text:'```html\n<html><body>Loja de biscoitos [[ACTION:save_note]]</body></html>\n```'};
    };
    try { return await realQuery(text, cb, image, channel); }
    finally { jarvisStreamService.getStreamResponse = stream; }
  }
  if (image || channel === "orb") return realQuery(text, cb, image, channel);
  cb.onToken('Sim', 'Sim');
  cb.onComplete('Sim, senhor.');
  cb.onAudioEnd();
};
test.draw = () => hologramEngine.dispatchCue({ actors: [{ type:'preset', preset:'tree', id:'a', pos:[0,0] }] });
test.clear = () => hologramEngine.clearSceneOnly();
test.invalid = () => window.dispatchEvent(new CustomEvent('jarvis:images-found', { detail: { images: ['javascript:alert(1)', 'data:text/html,bad', null] } }));
test.attach = (selector) => new Promise(resolve => {
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 200;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0,0,600,200);
  ctx.fillStyle = 'black';
  ctx.font = 'bold 72px Arial';
  ctx.fillText('ZX-4782', 90, 130);
  canvas.toBlob(blob => {
    const files = new DataTransfer();
    files.items.add(new File([blob], 'pixel.png', { type:'image/png' }));
    const el = test.popup.document.querySelector(selector);
    el.files = files.files;
    el.dispatchEvent(new Event('change', { bubbles:true }));
    resolve();
  });
});
// Testa o contrato da UI separadamente da captura, inclusive retornos fora da sessão.
function TranscriptProbe() {
  test.transcript = useHudTranscript();
  return null;
}
createRoot(document.getElementById('root')).render(
  location.search === '?guide'
    ? <VaultPanel initialTab="Avançado" busy={false} onClose={() => {}} />
    : <><App /><TranscriptProbe /></>
);
