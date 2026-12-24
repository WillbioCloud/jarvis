import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRouter, geminiLiveNames, supportedGeminiLive, providerName, type Engine, type Catalog } from './schema';

export type Reading = {
  provider: string;
  detail: string;
  percent?: number;
  blocked?: boolean;
  scope?: string;
};
type Failure = 'rate' | 'down';
function failure(error:unknown):Failure|undefined {
  const text=JSON.stringify(error ?? '').slice(0,8192);
  if (/\b429\b|resource.exhausted|rate[_ -]?limit|too many requests|concurrent|retry.delay/i.test(text)) return 'rate';
  if (/\b5\d\d\b|unavailable|overloaded|internal error/i.test(text)) return 'down';
}

export type LiveUpdate = {tokens:number} | {missing:true} | {failure:Failure} | {ready:true};
// promptTokenCount is the effective input for this generation, including
// retained history and cache. No output, modality totals or previous-turn deltas.
export function observeLive(report:(update:LiveUpdate)=>void) {
  let prompt:number|undefined;
  let completed=false;
  let previous:number|undefined;
  return (event:any) => {
    try {
      if (event.error) {
        const reason=failure(event.error);
        if (reason) report({failure:reason});
        return;
      }
      if (event.setupComplete) {
        prompt=undefined;
        report({ready:true});
      }
      const content=event.serverContent;
      // A replay of a final frame can include generationComplete or modelTurn.
      // Distinguish equal-sized generations by independent activity in between.
      if (!content?.turnComplete && (content?.modelTurn || content?.generationComplete ||
          event.toolCall || content?.interrupted || content?.inputTranscription)) completed=false;
      if (event.usageMetadata) {
        const n=event.usageMetadata.promptTokenCount;
        if (Number.isSafeInteger(n) && n>=0) prompt=n;
      }
      if (!content?.turnComplete) return;
      const input=prompt;
      prompt=undefined;
      if (completed && (input===undefined || input===previous)) return;
      completed=true;
      previous=input;
      report(input===undefined ? {missing:true} : {tokens:input});
    } catch { /* Telemetry must never interrupt an active socket. */ }
  };
}

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
function remaining(n: number) {
  const label = n>0 && n<1 ? '<1' : Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.',',');
  return label+'% restante';
}
const unknown = (provider:string):Reading => ({
  provider, detail:provider==='NVIDIA'?'cota indisponível':'Cota indisponível',
});
const money = (n:number) => n > 0 && n < .01 ? '< US$ 0,01' : 'US$ ' + n.toFixed(2).replace('.',',');

type RouterData = {
  free_model_daily_requests?: {limit:number;remaining:number};
  limit?:number|null;
  limit_remaining?:number|null;
  total_credits?:number;
  total_usage?:number;
};
export class RouterUsage {
  private cache = new Map<string,{until:number; result:Promise<RouterData|undefined>}>();
  constructor(private request = fetch) {}
  private get(key:string, path:string) {
    const id = path + createHash('sha256').update(key).digest('hex');
    const now = Date.now();
    const hit = this.cache.get(id);
    if (hit && hit.until > now) return hit.result;
    for (const [k,v] of this.cache) if (v.until <= now) this.cache.delete(k);
    const result = this.request('https://openrouter.ai/api/v1/'+path, {
      method:'GET', headers:{Authorization:'Bearer '+key}, redirect:'error', signal:AbortSignal.timeout(4000),
    }).then(async res => {
      if (!res.ok) return;
      const {limit,limit_remaining,free_model_daily_requests,total_credits,total_usage} = (await res.json()).data;
      return {limit,limit_remaining,free_model_daily_requests,total_credits,total_usage} as RouterData;
    }).catch(()=>undefined);
    this.cache.set(id,{until:now+60000,result});
    return result;
  }
  async read(model:string,key:string):Promise<Reading> {
    const provider = 'OpenRouter';
    if (!key || !model) return unknown(provider);
    const data = await this.get(key,'key');
    if (!data) return unknown(provider);
    if (model.endsWith(':free') || model === 'openrouter/free') {
      const {limit,remaining:left} = data.free_model_daily_requests ?? {};
      if (!valid(limit) || !valid(left) || !Number.isSafeInteger(limit) || limit<=0 ||
          !Number.isSafeInteger(left) || left<0 || left>limit)
        return unknown(provider);
      const percent = 100*left/limit;
      return {provider,scope:'free',percent,blocked:left===0,
        detail:left===0?'Cota atingida · grátis da conta':remaining(percent)+' · grátis da conta'};
    }
    const left = data.limit_remaining;
    if (valid(data.limit) && data.limit>0 && valid(left) && left<=data.limit) {
      return {provider,scope:'key',percent:100*Math.max(0,left)/data.limit,blocked:left<=0,
        detail:left<=0?'Cota atingida · chave':'Limite restante da chave '+money(left)};
    }
    if (data.limit!=null || left!=null) return unknown(provider);
    const credits = await this.get(key,'credits');
    if (!valid(credits?.total_credits) || !valid(credits?.total_usage)) return unknown(provider);
    return {provider,scope:'balance',detail:'Saldo '+money(credits.total_credits-credits.total_usage)};
  }
}

const minute=60_000;
type Sample={at:number;tokens:number|null};
export class LiveBudget {
  private samples:Sample[]=[];
  private measured=false;
  private issue?:Failure;
  private timer?:ReturnType<typeof setTimeout>;
  private saving=Promise.resolve();
  private file:string;

  constructor(dir:string, private provider:string, scope:string, private changed:()=>void,
    private limit=Number(process.env.JARVIS_GEMINI_LIVE_TPM ?? 65_000)) {
    this.file=join(dir,'gemini-tpm-'+createHash('sha256').update(scope).digest('hex')+'.json');
    // Never migrate the historical total. Only timestamped samples from
    // the current window are eligible after a process restart.
    try {
      const rows=JSON.parse(readFileSync(this.file,'utf8'));
      if (Array.isArray(rows)) this.samples=rows.filter(row=>Number.isSafeInteger(row?.at) &&
        (row.tokens===null || (Number.isSafeInteger(row.tokens) && row.tokens>=0)));
    } catch { /* No measurement yet. */ }
    this.prune();
    this.measured=this.samples.some(s=>s.tokens!==null);
    this.schedule();
  }
  private prune() {
    const now=Date.now();
    this.samples=this.samples.filter(s=>s.at>now-minute && s.at<=now);
  }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.samples.length) return;
    this.timer=setTimeout(()=>{
      this.prune();
      // A 429 describes the failed request. Resume showing the local estimate
      // when its window changes, without claiming the provider has reset.
      if (this.issue==='rate') this.issue=undefined;
      this.schedule();
      this.changed();
    },Math.max(1,this.samples[0].at+minute-Date.now()));
    this.timer.unref();
  }
  update(event:LiveUpdate) {
    if ('failure' in event) { this.issue=event.failure; return; }
    this.issue=undefined;
    if ('ready' in event) return;
    this.prune();
    const tokens='tokens' in event ? event.tokens : null;
    if (tokens!==null) this.measured=true;
    this.samples.push({at:Date.now(),tokens});
    this.schedule();
    const data=JSON.stringify(this.samples);
    this.saving=this.saving.then(async()=>{
      await writeFile(this.file+'.tmp',data);
      await rename(this.file+'.tmp',this.file);
    }).catch(()=>{ /* The in-memory window remains valid. */ });
    return this.saving;
  }
  read():Reading {
    const provider=this.provider;
    this.prune();
    if (this.issue) return {provider,detail:this.issue==='rate'?'Limite temporário':'Provedor indisponível'};
    if (!this.measured || this.samples.some(s=>s.tokens===null) ||
        !Number.isSafeInteger(this.limit) || this.limit<=0) return unknown(provider);
    const used=this.samples.reduce((sum,s)=>sum+(s.tokens??0),0);
    const percent=100*Math.max(0,this.limit-used)/this.limit;
    return {provider,percent,blocked:percent===0,
      detail:(percent===0?'Cota atingida/min':remaining(percent)+'/min')+' · estimado'};
  }
}

export class OrbUsage {
  private budgets=new Map<string,LiveBudget>();
  private sequence=0;
  constructor(private dir:string, private catalog:()=>Catalog, private live:()=>Engine|undefined,
    private publish:(value:Reading|null)=>void, private router=new RouterUsage(),
    private project:(m:Engine)=>string=()=> 'local') {}
  private budget(m:Engine) {
    if (m.provider!=='gemini' || !supportedGeminiLive(m.model)) return;
    const scope=this.project(m)+'/'+m.model;
    let meter=this.budgets.get(scope);
    if (!meter) {
      meter=new LiveBudget(this.dir,geminiLiveNames[m.model],scope,()=>{
        const active=this.live();
        if (active && this.budget(active)===meter) this.reset();
      });
      this.budgets.set(scope,meter);
    }
    return meter;
  }
  selection() {
    const model=this.live();
    return model ? this.label(model,true) : null;
  }
  private label(m:Engine, realtime=false) {
    if (realtime && m.provider==='gemini') return this.budget(m)?.read() ?? unknown('Gemini Live');
    const name = m.base==='https://integrate.api.nvidia.com/v1' ? 'NVIDIA'
      : isRouter(m) ? 'OpenRouter'
      : providerName(this.catalog(),m);
    return unknown(name+(realtime?' Live':''));
  }
  reset() {
    this.sequence++;
    this.publish(this.selection());
  }
  observe(m:Engine) {
    const meter=this.budget(m);
    return observeLive(update=>{
      if (!meter) return;
      void meter.update(update);
      const active=this.live();
      if (active && this.budget(active)===meter) this.reset();
    });
  }
  engine = (m:Engine,key?:string) => {
    if (this.live()) return;
    this.use(this.label(m).provider,m.model,isRouter(m)?key:undefined);
  };
  use = (provider:string,model='',key?:string) => {
    if (this.live()) return;
    const id=++this.sequence;
    if (provider==='OpenRouter' && key) {
      // Retire the previous engine while a slow metadata request is pending.
      this.publish({provider,detail:'Consultando cota…',scope:'pending'});
      void this.router.read(model,key).then(value=>{
        if (this.sequence===id && !this.live()) this.publish(value);
      }).catch(()=>{if (this.sequence===id) this.publish(unknown(provider));});
    } else this.publish(unknown(provider));
  }
}
