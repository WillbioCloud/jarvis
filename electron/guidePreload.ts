import { ipcRenderer } from 'electron';

// Sandboxed local document. No bridge to the ordinary chat, tools or renderer.
window.addEventListener('DOMContentLoaded', () => {
  const target = document.querySelector<HTMLSelectElement>('#target')!;
  const model = document.querySelector<HTMLSelectElement>('#model')!;
  const provider = document.querySelector<HTMLElement>('#provider')!;
  const destination = document.querySelector<HTMLElement>('#destination')!;
  const consent = document.querySelector<HTMLInputElement>('#consent')!;
  const question = document.querySelector<HTMLInputElement>('#question')!;
  const ask = document.querySelector<HTMLButtonElement>('#ask')!;
  const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
  const output = document.querySelector('output')!;
  let busy = false;
  function sync() {
    model.disabled = question.disabled = consent.disabled = refresh.disabled = busy;
    target.title = target.selectedOptions[0]?.text ?? '';
    const option = model.selectedOptions[0];
    provider.textContent = destination.textContent = option?.dataset.provider ?? '';
    model.title = option?.title ?? '';
    ask.disabled =
      busy || !provider.textContent || !consent.checked || !target.value || !question.value.trim();
  }
  function clear() {
    consent.checked = false;
    sync();
  }
  function list() {
    target.replaceChildren(new Option('Selecionar janela…', ''));
    clear();
    ipcRenderer.send('guide:list');
  }
  type OptionInfo = { selection: string; model: string; provider: string; label: string };
  ipcRenderer.on('guide:models', (_, options: OptionInfo[], selected: string, defaultSelection: string) => {
    model.replaceChildren(
      ...options.map((info) => {
        const option = new Option(
          info.label + (info.selection === defaultSelection ? ' (padrão)' : ''),
          info.selection,
        );
        option.title = info.model;
        option.dataset.provider = info.provider;
        return option;
      }),
    );
    model.value = selected;
    clear();
  });
  ipcRenderer.on('guide:choices', (_, titles: string[]) => {
    titles.forEach((title, i) => target.add(new Option(title, String(i))));
    sync();
  });
  ipcRenderer.on('guide:status', (_, text: string, active: boolean) => {
    busy = active;
    output.textContent = text;
    sync();
  });
  refresh.onclick = list;
  model.onchange = () => {
    clear();
    ipcRenderer.send('guide:select-model', model.value);
  };
  target.onchange = () => {
    if (busy) ipcRenderer.send('guide:stop', 'target');
    clear();
  };
  question.oninput = sync;
  consent.onchange = sync;
  ask.onclick = (event) => {
    if (!event.isTrusted || ask.disabled) return;
    busy = true;
    ipcRenderer.send('guide:ask', Number(target.value), question.value.trim(), consent.checked, model.value);
    clear();
  };
  const stop = () => {
    clear();
    ipcRenderer.send('guide:stop');
  };
  document.querySelector('button#stop')!.addEventListener('click', stop);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') stop();
  });
  list();
});
