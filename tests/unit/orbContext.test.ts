import assert from 'node:assert/strict';

async function run() {
  const db = new Map<string,string>();
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    getItem:(k:string) => db.get(k) ?? null, setItem:(k:string,v:string) => db.set(k,v)
  }});
  const { JarvisStreamService } = await import('../../src/services/geminiStream.js');
  const { vaults } = await import('../../src/services/vaults.js');
  const { chatHistoryService: hud } = await import('../../src/services/chatHistoryService.js');
  const { OrbMemory, parseOrbNote } = await import('../../src/services/orbMemory.js');
  const service = new JarvisStreamService();
  const internal = service as any;
  internal.hasNvidia = true;
  internal.loadKeys = async () => {};
  internal.speakTextFallback = async () => true;
  const prompts: string[] = [];
  internal.getStreamResponse = async function* (_:unknown, contents:any[], fallback:string) {
    prompts.push(fallback);
    yield {text:prompts.length === 1 ? 'Tudo bem, boa noite.' : 'Entendido.'};
  };
  const replies:string[] = [];
  const ask = (text:string) => service.streamAudioQuery(null, {
    onComplete: s=>replies.push(s), onError: e=>{throw Error(String(e))}
  }, {manualSession:true, text});
  const filler = async () => {
    for (let n=0;n<7;n++) await ask('Conversa sobre música ' + n);
  };
  hud.saveMessages([{id:'1',text:'Histórico exclusivo HUD',sender:'user',createdAt:Date.now(),timestamp:''}]);
  await ask('Jarvis, tudo bem?');
  await ask('Que horas são?');
  assert.match(replies.at(-1)!, /^(São|É) /);
  await ask('Sem canvas 3D nesta rodada.');
  assert.match(prompts.at(-1)!,/Tudo bem, boa noite/);
  assert.match(prompts.at(-1)!,/Conversa em andamento/);
  await ask('Talvez sem animações nesta rodada.');
  await filler();
  await ask('O que ficou fora?');
  const prompt = prompts.at(-1)!;
  assert.match(prompt,/Sem canvas 3D/);
  assert.doesNotMatch(prompt,/Histórico exclusivo HUD|Talvez sem animações|música 0|Tudo bem, boa noite/);
  assert.equal(service.getProgressiveHistory('Tudo bem.').length, 8);
  const expandedLen = service.getProgressiveHistory('E aquele item anterior?').length;
  assert.ok(expandedLen >= 16 && expandedLen <= 20, `Esperado 8-10 pares (16-20 msgs), obteve ${expandedLen}`);
  await ask('Corrigindo, inclua o canvas 3D nesta rodada.');
  await filler();
  await ask('O que decidimos sobre o canvas?');
  assert.match(prompts.at(-1)!,/inclua o canvas/i);
  assert.doesNotMatch(prompts.at(-1)!,/sem canvas/i);
  assert.deepEqual(hud.loadMessages().map(m=>m.text), ['Histórico exclusivo HUD']);
  assert.doesNotMatch(JSON.stringify([...db]), /canvas 3D/i);
  await ask('Fala menos formal comigo');
  assert.equal(vaults.active.persona,undefined);
  await service.streamQuery('Fala menos formal comigo', {}, undefined, 'orb');
  assert.match(JSON.parse(db.get('jarvis.vaults.v1')!)[0].persona,/menos formal/);
  await ask('Jarvis, como estamos?');
  assert.match(prompts.at(-1)!,/menos formal/);
  service.resetSessionConversationBoundary();
  await service.streamQuery('Que tal?', {}, undefined, 'hud');
  assert.match(prompts.at(-1)!,/menos formal/);
  assert.doesNotMatch(prompts.at(-1)!,/inclua o canvas/i);
  assert(!parseOrbNote('Se decidirmos sem canvas, qual seria o efeito?'));
  const memo = new OrbMemory();
  memo.remember('Fica pendente revisar o áudio.');
  memo.remember('Decidi usar o servidor local.');
  assert.doesNotMatch(memo.relevant('Qual o servidor?'),/áudio/);
  memo.remember('Guarde que decidimos usar PostgreSQL.',true);
  memo.reset();
  assert.match(memo.relevant('Qual a decisão sobre PostgreSQL?'),/PostgreSQL/);
  service.activateVault(vaults.guest);
  assert.doesNotMatch(memo.relevant('E o PostgreSQL?'),/PostgreSQL/);
  assert.equal(service.getProgressiveHistory().length,0);
  const secondary=vaults.create('Perfil de teste','Contexto secundário','family_test');
  db.set('jarvis.atoms.family_test',JSON.stringify({atoms:[{k:'user_cidade',v:'Cidade de teste',t:1,w:10,c:'sistema',vault_id:'family_test'}],episodicDigest:[]}));
  const byVoice=async (auth:{verified:boolean;vault_id:string;role:'owner'|'family'})=>{
    let reply='';
    await service.streamAudioQuery(null,{onComplete:s=>{reply=s},onError:e=>{throw Error(String(e))}},
      {manualSession:true,text:'Leia meu perfil de usuário',auth:{...auth,ownerEnrolled:true}});
    return reply;
  };
  assert.match(await byVoice({role:'family',verified:false,vault_id:secondary.vault_id}),/Cidade de teste/);
  assert.equal(vaults.active,secondary);
  const primaryReply=await byVoice({role:'owner',verified:true,vault_id:'owner'});
  assert.equal(vaults.active,vaults.items[0]);
  assert.match(primaryReply,/Perfil de/);
  assert.doesNotMatch(primaryReply,/Cidade de teste|Contexto secundário/);
  console.log('Orb: continuidade, perfil, isolamento, decisões e correções OK');
}
run().catch(error=>{console.error(error);process.exitCode=1});
