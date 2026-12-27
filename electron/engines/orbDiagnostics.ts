// Terminal only. Do not pass voice content through the persistent console logger.
const stages = new Set([
  'ws.conectando','ws.aberto','ws.chave','ws.conexao','ws.dns','ws.tls','ws.recusado',
  'ws.trecho','ws.prazo','ws.interrompido','ws.reconectando','stt.sem_sessao',
  'fala.inicio', 'pcm.primeiro', 'ws.primeiro_envio', 'ws.endTurn', 'ws.parcial',
  'ws.parcial_sem_flag', 'ws.formato_desconhecido', 'ws.sem_parcial', 'ws.final',
  'legenda.renderizada', 'fala.fim', 'stt.sem_stream', 'usuario.final', 'jarvis.final',
  'llm.inicio', 'llm.fim', 'llm.agente.inicio', 'llm.agente.fim',
  'tts.primeiro_texto', 'tts.primeiro_chunk', 'interrupcao.parar', 'interrupcao.continuar',
  'audio.primeira_reproducao', 'turno.erro', 'turno.cancelado',
]);

// Fail closed for sensitive phrases, including secrets dictated as several words.
export function safeVoiceText(value: string) {
  const normalized = value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  if (value.length > 3000 ||
      /senha|password|passphrase|passwd|passcode|segredo|secret|credencia|privad|confidencial|restrit|sigilos|biometr|token|bearer|authorization|api[ _-]?key|chave|cookie|login|codigo de (acesso|verificacao)|\b(pin|otp|cpf|rg|cnpj|pix|cvv|cartao|endereco|telefone|dados pessoais|prontuario|diagnostico)\b/i.test(normalized) ||
      /https?:|@|[a-z]:\\|\b(?:sk|ghp|github_pat|nvapi|ci_live|gsk|xox[baprs])[-_]|[\w+/=-]{20,}|(?:\d[ .()/-]*){5,}/i.test(normalized))
    return '[oculto]';
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
}

export class OrbDiagnostics {
  capture(mode:'Live'|'Orb',value?:string) {
    if (!this.enabled || !value || value.length>512) return;
    try {
      const data=JSON.parse(value);
      const reason=['accepted','silence','noise','insufficient','technical','discarded','echo',
        'rejected_stationary_or_transient','rejected_background_low_level','rejected_background_ambient_snr',
        'rejected_background_far_field'].includes(data.reason)?data.reason:'discarded';
      const fields=['audioMs','speechMs','activeMs','trimmedMs','activeDb','snrOverAmbientDb','inputRate'];
      const quality=Object.fromEntries(fields.filter(k=>Number.isFinite(data[k]) && Math.abs(data[k])<=384000)
        .map(k=>[k,Math.round(data[k]*10)/10]));
      this.write('['+mode+'] captura '+reason+' '+JSON.stringify({...quality,limite:data.limitReached===true}));
    } catch { /* Ignore malformed diagnostic events. */ }
  }
  search(provider: import('./schema').SearchProvider | undefined, status: import('./webSearch').SearchResponse['status'],
    count:number, latencyMs:number) {
    if (!this.enabled) return;
    try { this.write(`[Pesquisa] ${provider || 'desligada'} · ${status} · ${count} fontes · ${latencyMs} ms`); }
    catch { this.set(false); }
  }
  enabled = false;
  liveOutput = false;
  live(session:string,turn:number,task:string,ms:number,stage:string,detail?:unknown,summary=false) {
    if(!this.enabled && !summary) return;
    const label='[Live '+session+' turno '+turn+(task?' tarefa '+task:'')+'] +'+Math.round(ms)+'ms ';
    try { this.write(label+stage+(this.enabled && detail!==undefined?' '+JSON.stringify(detail):'')); }
    catch {this.enabled=false}
  }
  private turns = new Map<string,{start:number; seen:Set<string>; restricted:boolean}>();
  constructor(private write: (line:string) => void = line => process.stdout.write(line + '\n')) {}
  set(enabled:boolean) {
    this.turns.clear();
    this.enabled = enabled;
  }
  mark(id:string, stage:string, text?:string) {
    if (!this.enabled || !/^[a-f0-9-]{36}$/.test(id) || (!stages.has(stage) && !/^ws\.(http_\d{3}|fechado_\d{4}|cancel\.(?:http_\d{3}|fechado_\d{4}|parcial|perfil|formato|audio_divergente|pcm|envio|interrompido|conexao_prazo|captura_prazo|final_prazo|modelo|sem_chave|leitura_chave|abertura|recusado|limite_texto|conexao|dns|tls))$/.test(stage))) return;
    const now = performance.now();
    if (stage === 'fala.inicio' && !this.turns.has(id)) {
      if (this.turns.size >= 8) this.turns.delete(this.turns.keys().next().value!);
      this.turns.set(id,{start:now,seen:new Set(),restricted:false});
    }
    const turn = this.turns.get(id);
    if (!turn || (turn.seen.has(stage) && !stage.startsWith('llm.') && !stage.startsWith('interrupcao.')) || now-turn.start > 300000) return;
    turn.seen.add(stage);
    let detail = '';
    if (stage.startsWith('interrupcao.') && typeof text==='string' &&
        /^(ruido|eco|locutor|incerta|ordem|incisiva|repetida|sem_final)$/.test(text)) {
      detail=' · '+text;
    } else if (stage === 'usuario.final' || stage === 'jarvis.final') {
      const clean = turn.restricted ? '[oculto]' : safeVoiceText(typeof text === 'string' ? text : '');
      if (clean === '[oculto]') turn.restricted = true;
      detail = ' · ' + clean;
    } else if (stage === 'fala.inicio' && typeof text === 'string' && /^[\w./:-]{1,130}$/.test(text)) {
      detail = ' · STT ' + (/^(?:sk-|gsk_|ci_live|ghp_|nvapi-|eyJ)|[a-z0-9]{32}/i.test(text) ? '[oculto]' : text);
    }
    // The VAD reports the last voiced frame after waiting for a pause.
    const pause = stage === 'fala.fim' && Number.isFinite(Number(text)) ? Math.max(0,Number(text)) : 0;
    try { this.write('[Orb ' + id + '] +' + Math.round(Math.max(0,now-turn.start-pause)) + 'ms ' + stage + detail); }
    catch { this.set(false); }
    if (stage === 'turno.cancelado' || stage === 'turno.erro') this.turns.delete(id);
  }
}
