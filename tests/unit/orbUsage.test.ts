import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import { GeminiConversation } from '../../electron/engines/geminiConversation';
import { LiveBudget, observeLive, OrbUsage, RouterUsage, type LiveUpdate, type Reading } from '../../electron/engines/orbUsage';
import { initial } from '../../electron/engines/schema';

const dir=()=>mkdtempSync(join(tmpdir(),'orb-usage-'));

test('socket simulado · um total por geração, sem somar snapshots, cache e modalidades',async()=>{
  const updates:LiveUpdate[]=[];
  const socket=Object.assign(new EventEmitter(),{readyState:1,send(){},close(){},terminate(){}});
  const session=new GeminiConversation({key:'test',open:()=>socket as unknown as WebSocket,
    emit(){},observe:observeLive(v=>updates.push(v)),verify:async()=>false,vocabulary:async()=>'',
    execute:async()=>'denied'});
  await session.start();
  const send=(event:object)=>socket.emit('message',JSON.stringify(event));
  send({setupComplete:{}});
  send({usageMetadata:{promptTokenCount:8}});
  send({usageMetadata:{promptTokenCount:8}});
  const end={serverContent:{turnComplete:true,generationComplete:true},usageMetadata:{
    totalTokenCount:60,promptTokenCount:50,responseTokenCount:10,cachedContentTokenCount:20}};
  send(end);
  send(end);
  send({serverContent:{modelTurn:{parts:[]}}});
  send(end);
  send({serverContent:{generationComplete:true},usageMetadata:{totalTokenCount:15}});
  send({serverContent:{turnComplete:true}});
  send({error:{code:429}});
  assert.deepEqual(updates,[{ready:true},{tokens:50},{tokens:50},{missing:true},{failure:'rate'}]);
});

test('TPM · expiração individual aos 60 s, reinício e histórico sem janela',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const path=dir();
  writeFileSync(join(path,'gemini-3.8-live-usage.json'),'{"tokens":9999999,"blocked":"daily"}');
  const changed:number[]=[];
  const meter=new LiveBudget(path,'Gemini 3.8 Live','project/38',()=>changed.push(meter.read().percent!),65000);
  assert.equal(meter.read().detail,'Cota indisponível');
  await meter.update({tokens:32500});
  assert.equal(meter.read().detail,'50% restante/min · estimado');
  t.mock.timers.tick(10000);
  await meter.update({tokens:32500});
  assert.ok(meter.read().blocked);
  const restart=()=>new LiveBudget(path,'Gemini 3.8 Live','project/38',()=>{},65000);
  assert.equal(restart().read().percent,0);
  meter.update({failure:'rate'});
  assert.equal(meter.read().detail,'Limite temporário');
  t.mock.timers.tick(49999);
  assert.equal(restart().read().percent,0);
  t.mock.timers.tick(1);
  assert.equal(restart().read().percent,50);
  t.mock.timers.tick(10000);
  assert.deepEqual(changed,[50,100]);
  assert.equal(restart().read().detail,'Cota indisponível');
  await meter.update({missing:true});
  assert.equal(meter.read().percent,undefined);
  t.mock.timers.tick(60000);
  assert.equal(meter.read().percent,100);
});

test('TPM · troca manual, projetos isolados, 429 temporário, falha e recuperação',async()=>{
  const gemini=initial.find(m=>m.id==='gemini-live')!;
  let selected=gemini;
  let project='A';
  const usage=new OrbUsage(dir(),()=>({models:initial,choices:{},revision:1}),()=>selected,()=>{},undefined,()=>project);
  const event=(n:number)=>({serverContent:{turnComplete:true},usageMetadata:{promptTokenCount:n}});
  const first=usage.observe(selected);
  first(event(13000));
  assert.equal(usage.selection()?.percent,80);
  first({error:{code:429}});
  assert.equal(usage.selection()?.detail,'Limite temporário');
  assert.ok(!usage.selection()?.blocked);
  first({error:{code:503}});
  assert.equal(usage.selection()?.detail,'Provedor indisponível');
  first({setupComplete:{}});
  assert.equal(usage.selection()?.percent,80);
  selected={...gemini,model:'gemini-4-live'};
  assert.equal(usage.selection()?.percent,undefined);
  usage.observe(selected)(event(32500));
  assert.equal(usage.selection()?.provider,'Gemini 4 Live');
  assert.equal(usage.selection()?.percent,50);
  project='B';
  assert.equal(usage.selection()?.percent,undefined);
  project='A';
  selected=gemini;
  assert.equal(usage.selection()?.percent,80);
});

test('OpenRouter · franquia da conta compartilhada, cache por chave e valor monetário separado',async()=>{
  const calls:string[]=[];
  const router=new RouterUsage(async(url,init)=>{
    assert.equal(init?.method,'GET');
    calls.push(String(url));
    return Response.json({data:{limit:50,limit_remaining:10,free_model_daily_requests:{remaining:32,limit:50}}});
  });
  const [a,b]=await Promise.all([router.read('a:free','first'),router.read('openrouter/free','first')]);
  assert.deepEqual(a,b);
  assert.equal(a.detail,'64% restante · grátis da conta');
  const paid=await router.read('paid','first');
  assert.equal(paid.percent,20);
  assert.match(paid.detail,/chave US\$ 10,00/);
  assert.deepEqual(calls,['https://openrouter.ai/api/v1/key']);
  await router.read('b:free','second');
  assert.equal(calls.length,2);
  const credit=new RouterUsage(async url=>Response.json({data:String(url).endsWith('/credits')?
    {total_credits:60,total_usage:55.25}:{limit:null,limit_remaining:null}}));
  assert.equal((await credit.read('paid','key')).detail,'Saldo US$ 4,75');
  assert.equal((await credit.read('a:free','key')).detail,'Cota indisponível');
  const denied=new RouterUsage(async()=>new Response(null,{status:429}));
  assert.equal((await denied.read('a:free','key')).percent,undefined);
});

test('modelo Live tem prioridade e resposta antiga não substitui o motor atual',async()=>{
  const history:(Reading|null)[]=[];
  let resolve!:(response:Response)=>void;
  const router=new RouterUsage(()=>new Promise<Response>(r=>{resolve=r}));
  let selected=initial.find(m=>m.id==='gemini-live');
  const usage=new OrbUsage(dir(),()=>({models:initial,choices:{},revision:1}),()=>selected,r=>history.push(r),router);
  assert.equal(usage.selection()?.provider,'Gemini 3.8 Live');
  usage.use('NVIDIA');
  assert.equal(history.length,0);
  selected=undefined;
  usage.reset();
  usage.use('OpenRouter','a:free','mock');
  usage.use('NVIDIA');
  resolve(Response.json({data:{free_model_daily_requests:{limit:50,remaining:0}}}));
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(history.at(-1),{provider:'NVIDIA',detail:'cota indisponível'});
});
