import { gptLive } from './gptLive';
import { traceCommand, traceEngine } from './log';
import { discover } from './discovery';
import { app, ipcMain, safeStorage, type BrowserWindow } from 'electron';
import { EngineCatalog, EngineError, errorText, identity } from './catalog';
import {
  resolve,
  supports,
  isLocal,
  type EngineCommand,
  type EngineResult,
  type MemoryRequest,
} from './schema';
import { probe, synthesize, transcribe } from './providers';
import { MemoryIndex, download, benchmark, compatibility } from './semantic';
import { liveSession } from './realtime';

import { cheaperLive } from './schema';
import { cheaperModels, cheaperDraft, cheaperSession, fetchCheaperModels } from './cheaper';
export function registerEngines(
  main: () => BrowserWindow | null,
  voice?: () => { stt: string; tts: string },
) {
  const store = new EngineCatalog(app.getPath('userData'), safeStorage, process.env);
  const index = new MemoryIndex();
  const trusted = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    !!main() && event.senderFrame === main()?.webContents.mainFrame;
  let realtime: AbortController | undefined;
  let liveClosed: Promise<void> | undefined;
  app.once('before-quit', () => realtime?.abort());
  let activeTest = false;
  ipcMain.handle('engines:command', async (event, command: EngineCommand): Promise<EngineResult> => {
    if (!trusted(event)) throw Error('Janela inválida.');
    const prev = store.view();
    const finish = traceCommand(prev, command);
    const respond = (result: EngineResult) => {
      finish?.(result);
      return result;
    };
    let message: string | undefined;
    let testing = false;
    let ciController: AbortController | undefined;
    try {
      if (command.op === 'migrate' && voice) {
        const base = voice();
        store.migrate(command.previous, base.stt, base.tts);
      }
      if (command.op === 'save-connection' || command.op === 'remove-connection')
        await store.saveConnection(command.connection, command.op === 'remove-connection');
      if (command.op === 'discover' || command.op === 'check-connection') {
        const found = await discover(store, command.connection, command.op === 'check-connection');
        return respond({ catalog: store.view(), found });
      }
      if (command.op === 'cheaper-list')
        return respond({ catalog: store.view(), listed: await cheaperModels(store, command.draft) });
      if (command.op === 'save') {
        const d = command.draft;
        const validated = d.provider === 'cheaper' ? cheaperDraft(d, await cheaperModels(store, d)) : d;
        if (store.view().revision !== prev.revision)
          throw new EngineError('A seleção mudou. Salve novamente.');
        await store.save(validated);
      }
      if (command.op === 'remove') store.remove(command.id);
      if (command.op === 'assign') store.assign(command.choices, command.approve);
      const state = store.view();
      if (prev.revision !== state.revision) {
        realtime?.abort();
        const before = resolve(prev, 'embedding'),
          after = store.selected('embedding');
        if ((before && identity(before)) !== (after && identity(after))) index.reset();
        main()?.webContents.send('engines:changed', state);
        message = 'Alterações aplicadas.';
      }
      if (['compare', 'compatibility', 'pull', 'test'].includes(command.op)) {
        if (activeTest) throw new EngineError('Há outro teste ou download em andamento.');
        testing = activeTest = true;
      }
      if (command.op === 'test') {
        const m = store.model(command.id);
        const cap = command.cap;
        const ci = cap === 'realtime' && m.provider === 'cheaper' && m.audio?.includes('realtime');
        if (
          !cap ||
          (cap === 'stt' || cap === 'tts' || cap === 'realtime'
            ? !ci && !supports(m, cap)
            : !m.caps.includes(cap))
        )
          throw new EngineError('Capacidade indisponível.');
        const start = Date.now();
        if (ci) {
          if (realtime) throw new EngineError('Outra sessão está ativa.');
          ciController = realtime = new AbortController();
          const rows = await fetchCheaperModels(await store.key(m));
          if (!rows.some((row) => row.id === m.model && cheaperLive(row)))
            throw new EngineError('O catálogo atual não oferece tempo real para este modelo.');
          ciController.signal.throwIfAborted();
        }
        const detail = ciController
          ? supports(m, 'realtime')
            ? 'Catálogo Live confirmado. Nenhuma sessão aberta'
            : await cheaperSession(m, await store.key(m), 'Diga apenas OK.', ciController.signal)
          : cap === 'realtime'
            ? await liveSession(m, await store.key(m), null, () => {}, new AbortController().signal)
            : await probe(m, await store.key(m), cap);
        message = detail + ' · ' + (Date.now() - start) + ' ms';
      }
      if (command.op === 'pull') message = await download(store.model(command.id));
      if (command.op === 'compare') message = await benchmark(store.view().models);
      if (command.op === 'compatibility') {
        const m = store.view().models.find((v) => v.model.endsWith('nemotron-3.5-embed-1b:free'));
        if (!m) throw new EngineError('Adicione a opção gratuita ao catálogo.');
        message = await compatibility(store.view().models, m, await store.key(m));
      }
      return respond({ catalog: store.view(), message });
    } catch (e) {
      return respond({ catalog: store.view(), error: errorText(e) });
    } finally {
      if (ciController && realtime === ciController) realtime = undefined;
      if (testing) activeTest = false;
    }
  });
  ipcMain.handle('engines:search', async (event, data: MemoryRequest) => {
    if (!trusted(event)) return [];
    const m = store.selected('embedding');
    if (
      !m ||
      data.vault === 'guest' ||
      (!isLocal(m) && (data.vault !== 'owner' || store.view().approved !== identity(m)))
    )
      return [];
    try {
      const key = await store.key(m);
      if (store.selected('embedding') !== m) return [];
      return await index.search(m, key, data);
    } catch {
      return [];
    }
  });
  ipcMain.on('engines:cancel', (e) => {
    if (trusted(e)) realtime?.abort();
  });
  ipcMain.handle('engines:live', async (event, id: string, audio: ArrayBuffer) => {
    const m = store.selected('realtime');
    if (!trusted(event) || !m || !supports(m, 'realtime')) return { active: false };
    const endBy = performance.now() + 20000;
    const previous = liveClosed;
    realtime?.abort();
    const controller = (realtime = new AbortController());
    let release!: () => void;
    const closed = liveClosed = new Promise<void>(resolve => { release = resolve; });
    const cancel = () => controller.abort();
    event.sender.once('destroyed', cancel);
    event.sender.once('render-process-gone', cancel);
    const done = traceEngine('Tempo real', m);
    try {
      if (previous) await previous;
      controller.signal.throwIfAborted();
      const stream = (chunk: string) => {
        if (!controller.signal.aborted && !event.sender.isDestroyed())
          event.sender.send('engines:pcm', id, chunk);
      };
      if (m.provider === 'cheaper') {
        if (!(audio instanceof ArrayBuffer)) throw new EngineError('Áudio inválido.');
        const key = await store.key(m);
        const remaining = endBy - performance.now();
        if (remaining <= 0) throw new EngineError('Tempo da sessão Live esgotado.');
        const turn = await gptLive(m, key, Buffer.from(audio), controller.signal,
          undefined, undefined, stream, remaining);
        controller.signal.throwIfAborted();
        done();
        return { active: true, ...turn };
      }
      const text = await liveSession(
        m,
        await store.key(m),
        Buffer.from(audio),
        stream,
        controller.signal,
      );
      done();
      return { active: true, text };
    } catch (e) {
      done(errorText(e));
      return { active: true, error: errorText(e) };
    } finally {
      event.sender.removeListener('destroyed', cancel);
      event.sender.removeListener('render-process-gone', cancel);
      if (realtime === controller) realtime = undefined;
      if (liveClosed === closed) liveClosed = undefined;
      release();
    }
  });
  return {
    store,
    async stt(bytes: ArrayBuffer) {
      const m = store.selected('stt')!;
      const done = traceEngine('STT', m);
      try {
        const text = await transcribe(m, await store.key(m), Buffer.from(bytes));
        done();
        return text;
      } catch (e) {
        done(errorText(e));
        throw e;
      }
    },
    async tts(text: string) {
      const m = store.selected('tts')!;
      const done = traceEngine('TTS', m);
      try {
        const result = await synthesize(m, await store.key(m), text);
        done();
        return {
          ...result,
          success: true,
          profileId: m.id,
          profileName: m.name,
          model: m.model,
          provider: m.provider,
          providerLabel: m.name,
          voiceUsed: m.voice,
          voiceLabel: m.voice,
          fallbackUsed: false,
        };
      } catch (e) {
        done(errorText(e));
        return { success: false, error: errorText(e), fallbackUsed: false };
      }
    },
  };
}
