import { ipcRenderer } from 'electron';

window.addEventListener('DOMContentLoaded', () => {
  const id = (name: string) => document.getElementById(name)!;
  const draft = id('draft') as HTMLTextAreaElement;
  const status = id('status');
  const rows = id('rows');
  let generation = 0;
  let revision = 0;
  function orient(pos:{side:string;shift:number;target:boolean}) {
    const tail = id('tail');
    tail.hidden = false;
    tail.className = pos.side;
    tail.style.translate = ['left','right'].includes(pos.side) ? '0 '+pos.shift+'px' : pos.shift+'px 0';
    id('pointer').toggleAttribute('hidden',!pos.target);
  }
  function review() {
    revision++;
    ipcRenderer.send('local:review', generation);
    id('title').textContent = 'Quer ajustar o prompt?';
    draft.readOnly = false;
    status.textContent = 'Copie a versão final para o Antigravity.';
    draft.focus();
  }
  ipcRenderer.on('local:show', (_, data) => {
    generation = data.generation;
    revision++;
    const isDraft = !!data.draft;
    document.body.classList.toggle('speech',isDraft);
    id('title').textContent = isDraft ? 'Quer revisar este prompt?' : data.title;
    status.textContent = isDraft ? 'Envie pelo Antigravity.' : data.message;
    draft.hidden = !isDraft;
    draft.readOnly = true;
    draft.value = data.draft || '';
    rows.hidden = isDraft;
    rows.replaceChildren();
    for (const entry of data.items || []) {
      const row = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = entry.name;
      row.append(name, document.createTextNode(entry.path));
      rows.append(row);
    }
    for (const button of ['copy','review','send']) id(button).hidden = !isDraft;
    id('cancel').textContent = isDraft ? 'Cancelar' : 'Fechar';
    if (isDraft) orient(data.pos);
    ipcRenderer.send('local:ready',generation);
  });
  ipcRenderer.on('local:status', (_, token, message, pointer) => {
    if (token !== generation) return;
    status.textContent = message;
    orient(pointer);
  });
  ipcRenderer.on('local:edit', review);
  id('review').onclick = review;
  id('cancel').onclick = () => ipcRenderer.send('local:cancel', generation);
  id('copy').onclick = async () => {
    const rev = revision;
    const text = draft.value;
    if (!text.trim()) return;
    const ok = await ipcRenderer.invoke('local:copy', generation, text);
    if (rev === revision && draft.value === text)
      status.textContent = ok ? 'Copiado. Envie no Antigravity.' : 'Selecione o texto para copiar.';
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') ipcRenderer.send('local:cancel', generation);
  });
});
