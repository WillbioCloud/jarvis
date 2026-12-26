import assert from 'node:assert/strict';

async function run() {
  const db = new Map<string,string>();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>db.get(key) ?? null,
    setItem:(key:string,val:string)=>db.set(key,val),
    removeItem:(key:string)=>db.delete(key)
  }});
  const { vaults, rank } = await import('../../src/services/vaults.js');
  const { memoryCompressor: memory } = await import('../../src/services/memoryCompressor.js');
  const { chatHistoryService: history } = await import('../../src/services/chatHistoryService.js');
  const { prepare, afterDelivery, applyAction, context } = await import('../../src/services/memoryFirst.js');
  const owner = vaults.active;
  const other = vaults.create('Teste');
  const save = (text:string)=>history.saveMessages([{id:'x',sender:'user',text,timestamp:'',createdAt:1}]);
  memory.upsertAtom('cafe','Café privado');
  save('principal');
  memory.switchStore(other,'Manual');
  assert(!context('cafe').includes('privado'));
  assert.equal(history.loadMessages().length,0);
  save('secundário');
  for(let i=0;i<7;i++) assert(await applyAction({action:'ADD',type:'factual',content:'Café '+i},[]));
  let hits = rank(memory.store.atoms,'cafe');
  assert.equal(hits.length,5);
  assert(hits.every(a=>a.vault_id===other.vault_id && a.created_at && a.id && a.content));
  assert(await applyAction({action:'MERGE',id:hits[0].k,merge_id:hits[1].k,type:'behavioral',content:'Prefere café curto'},hits));
  assert.equal(memory.getAllAtoms().length,6);
  assert.equal(memory.store.atoms.length,7);
  assert.equal(memory.store.atoms.find(a=>a.k===hits[1].k)?.v,hits[1].v);
  assert(!memory.getAllAtoms().some(a=>a.k===hits[1].k));
  assert(context('cafe').includes('Prefere café curto'));
  assert(!await applyAction({action:'UPDATE',id:'inexistente',type:'factual',content:'x'},hits));
  let answer='{"route":"FAST_MEMORY","reason":"fato"}';
  let calls = 0;
  Object.assign(globalThis,{window:{electronAPI:{completeModel:async()=>{ calls++; return {text:answer}; }}}});
  for (const answerRole of ['fast', 'heavy', 'planner'] as const) {
    const routed = await prepare('Explique a teoria das cores', undefined, () => true, {answerRole});
    assert.equal(routed.answerRole, answerRole);
    assert.equal(routed.route, {fast: 'FAST_MEMORY', heavy: 'HEAVY_REASONING', planner: 'PLANNER'}[answerRole]);
  }
  assert.equal(calls, 0);
  assert.equal((await prepare('Qual meu endereço?', undefined, () => true, {answerRole:'heavy'})).answerRole, undefined);
  assert.equal((await prepare('Pesquise este assunto', 'search_web', () => true, {answerRole:'fast'})).route, 'WEB_SEARCH_HEAVY');
  for(const route of ['FAST_MEMORY','HEAVY_REASONING','WEB_SEARCH_HEAVY']) {
    answer=JSON.stringify({route,reason:'ok'});
    assert.equal((await prepare('teste',undefined,()=>true)).route,route);
  }
  assert.notEqual((await prepare('Qual meu endereço?',undefined,()=>true)).route,'WEB_SEARCH_HEAVY');
  answer='inválido';
  assert.equal((await prepare('analise o código',undefined,()=>true)).route,'HEAVY_REASONING');
  const turn = await prepare('cafe',undefined,()=>true);
  answer=JSON.stringify({action:'UPDATE',id:turn.hits[0].k,type:'behavioral',content:'Café gelado'});
  afterDelivery(turn,'ok');
  await new Promise(resolve=>setTimeout(resolve,30));
  assert(!other.core_profile.includes('gelado'));
  afterDelivery({...turn,query:'Guarde que prefiro café gelado'},'ok');
  await new Promise(resolve=>setTimeout(resolve,30));
  assert(other.core_profile.includes('gelado'));
  afterDelivery(turn,'outra');
  memory.switchStore(owner,'Manual');
  await new Promise(resolve=>setTimeout(resolve,30));
  assert(!context('café').includes('gelado'));
  assert.equal(history.loadMessages()[0].text,'principal');
  memory.switchStore(vaults.guest,'Voz');
  const before=JSON.stringify([...db]);
  memory.upsertAtom('temp','visitante temporário');
  save('guest');
  assert.equal(JSON.stringify([...db]),before);
  memory.switchStore(other,'Voz');
  assert(context('cafe').includes('gelado'));
  assert.equal(history.loadMessages()[0].text,'secundário');
  console.log('Vaults, histórico, ações, recuperação, roteamento e isolamento OK');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
