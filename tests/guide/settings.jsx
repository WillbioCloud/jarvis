import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { OrbBar } from '../../src/components/OrbBar';
import { Agenda } from '../../src/components/HudTools';
import { NotesEditor } from '../../src/components/NotesEditor';
import { Hud, Reactor, SymbolIcon } from '../../src/components/Hud';
import { VaultPanel } from '../../src/components/VaultPanel';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import '../../src/index.css';

function TestHud() {
  const [panel, open] = useState('memory');
  const close = () => open('chat');
  const items = [
    {
      id: '1',
      title: 'Revisar notas da reunião',
      content: 'Conferir os próximos passos do projeto.',
      dueAt: new Date(2026, 11, 21, 9).getTime(),
      status: 'pending',
    },
  ];
  return (
    <Hud
      state="idle"
      caption={{ text: '' }}
      open={open}
      panel={panel}
      pending={panel === 'agenda' ? 1 : 0}
      toolView={
        panel === 'memory' ? (
          <VaultPanel busy={false} onClose={close} />
        ) : panel === 'agenda' ? (
          <Agenda items={items} close={close} />
        ) : panel === 'notes' ? (
          <NotesEditor mode="fullscreen" onClose={close} />
        ) : null
      }
    >
      <div className="hud-messages">
        <article className="hud-message user">
          <div className="hud-bubble">Quais são os meus próximos lembretes?</div>
          <time>08:30</time>
        </article>
        <article className="hud-message jarvis">
          <header>
            <Reactor />
            Assistente <time>08:30</time>
          </header>
          <div className="hud-bubble">Você tem um lembrete para revisar as notas da reunião às 9h.</div>
        </article>
      </div>
      <form className="hud-compose">
        <button type="button">
          <SymbolIcon name="attach_file" size={18} />
        </button>
        <input type="text" placeholder="Digite sua mensagem…" />
        <button type="button">
          <SymbolIcon name="mic" size={18} />
        </button>
        <button type="submit">
          <SymbolIcon name="arrow_upward" />
        </button>
      </form>
    </Hud>
  );
}

function TestBar() {
  const [active, setActive] = useState(false);
  const [phase, setPhase] = useState('listening');
  window.setTestPhase = setPhase;
  return (
    <OrbBar
      sessionActive={active}
      capturingSpeech={phase === 'capturing_speech'}
      transcript={phase === 'thinking' ? 'Abrir aplicativo' : ''}
      operationalState={active ? (phase === 'capturing_speech' ? 'listening' : phase) : 'idle'}
      onToggleSession={() => setActive(!active)}
      onSubmitText={() => {}}
    />
  );
}

memoryCompressor.ready.then(() => {
  memoryCompressor.store.atoms = Array.from({ length: 300 }, (_, i) => ({
    k: 'item_' + i,
    v: 'Exemplo ' + i,
    c: ['projetos', 'preferencias', 'sistema'][i % 3],
    w: 6,
    t: 1,
    tags: ['grupo' + (i % 20)],
  }));
  const target = window.testHud.document;
  const initial = memoryCompressor.store.atoms;
  window.testGalaxy = (count) => {
    memoryCompressor.store.atoms = count === 300 ? initial : initial.slice(0,count).map((a,i)=>({
      ...a, t:i+1, c:i<42 ? 'projetos' : ['perfil','relacoes','preferencias','sistema','decisoes','ferramentas'][i%6],
    }));
    memoryCompressor.notify();
  };
  target.head.appendChild(target.importNode(document.querySelector('style'), true));
  const host = target.createElement('div');
  host.style.height = '100vh';
  target.body.appendChild(host);
  createRoot(document.getElementById('root')).render(
    <>
      <TestBar />
      {createPortal(<TestHud />, host)}
    </>,
  );
});
