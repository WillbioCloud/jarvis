import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMemoryFromDisk, saveMemoryToDisk } from '../../electron/memory';
import { asksLocalCount, countHint, validLookup } from '../../electron/engines/liveMemory';
import type { MemoryAtom, MemoryEdit, CompressedMemoryStore } from '../../src/services/memoryCompressor';

async function run(dir:string) {
  const db=new Map<string,string>();
  let quota=false;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(k:string)=>db.get(k)??null,
    setItem:(k:string,v:string)=>{ if(quota)throw Error('QuotaExceededError'); db.set(k,v); },
    removeItem:(k:string)=>db.delete(k),
  }});
  const atom=(k:string,title:string,c:MemoryAtom['c'],extra:Partial<MemoryAtom>={}):MemoryAtom=>
    ({id:'id-'+k,k,title,v:'Descrição '+title,c,t:1,w:7,vault_id:'owner',categorySelected:true,...extra});
  const rows=[
    atom('azul','Céu Azul','perfil',{tags:['céu'],hierarchyPath:['grupo','cor']}),
    atom('cidade','Cidade','perfil'),
    atom('proj_1','Projeto: Órbita','projetos'),
    atom('proj_2','orbita','projetos',{source:'project_auditor'}),
    atom('stack_core','Stack','projetos'),
    ...[1,2,3,4].map(i=>atom('tema'+i,'Caderno '+i,'conhecimentos')),
    atom('oculta','Restrita','conhecimentos',{v:'senha fictícia'}),
    atom('voz','Biometria vocal','biometria',{source:'biometric',v:'Amostra protegida'}),
    atom('hist','Histórico','perfil',{expiresAt:1}),
    atom('outro','Pessoa externa','perfil',{vault_id:'outro'}),
  ];
  const read=()=>loadMemoryFromDisk(dir);
  assert(saveMemoryToDisk({atoms:rows,episodicDigest:[]},dir).success);
  let writes=0;
  const write=async (data:CompressedMemoryStore,revision?:string)=>{
    writes++;
    return saveMemoryToDisk(data,dir,false,revision);
  };
  const api={memoryLoad:async()=>read(),memorySave:write};
  Object.assign(globalThis,{window:{electronAPI:api}});
  const {memoryCompressor:memory,MemoryCompressorService}=await import('../../src/services/memoryCompressor');
  const {vaults}=await import('../../src/services/vaults');
  const {filterRecords,selectInventory}=await import('../../src/services/memoryQuery');
  const {parseHudChatIntent}=await import('../../src/services/hudChatBridge');
  const {readHud}=await import('../../src/services/hudControl');
  const {liveMemory,context}=await import('../../src/services/memoryFirst');
  const {toolRegistry}=await import('../../src/services/toolRegistry');
  const {computeStaticNeuralLayout}=await import('../../src/components/neuralGraphLayout');
  await memory.ready;
  const hud=async(q:string)=>{
    const intent=parseHudChatIntent(q,'Teste');
    if(intent?.kind!=='inspect' || intent.query.kind!=='memory') throw Error('HUD: '+q);
    return readHud(intent.query,vaults.active.vault_id);
  };
  const live=async(q:string)=>{
    const result=await liveMemory('owner',q);
    assert(validLookup(result),q);
    assert.equal(result.revision,memory.inventory().version.revision);
    assert.equal(result.profileTag,memory.inventory().version.auditId);
    assert.doesNotMatch(JSON.stringify(result.page),/senha|Restrita|externa|Amostra|id-azul|vault_id|Histórico/);
    return result.page;
  };
  const owner=vaults.active;
  {
    const {memoryInventory}=await import('../../src/services/memoryCategories');
    const {queryLiveAtoms}=await import('../../src/services/liveMemoryQuery');
    const {inventoryReport}=await import('../../src/services/hudControl');
    const sample=memoryInventory([
      ...Array.from({length:63},(_,i)=>atom('proj_'+i,'Projeto: Item '+(i%9),'projetos')),
      atom('notas','Anotações','projetos'),atom('outra','Exemplo','decisoes'),
      atom('antigo','Expirado','projetos',{expiresAt:1}),
      atom('proj_fora','Projeto: Fora','projetos',{vault_id:'outra'}),
    ],'owner');
    for (const [q,n] of [
      ['Qual o total de registros ativos do perfil ativo?',65],
      ['Total de registros ativos do perfil',65],
      ['Total bruto da categoria Projetos incluindo os registros que não são projetos',64],
      ['Quantos projetos distintos identificados?',64],
      ['Total bruto de registros na categoria Projetos',64],
      ['Total incluindo os registros que não são projetos',64],
      ['Quantos registros inativos?',1],
      ['Quantos registros ativos e históricos?',65],
    ] as const) {
      assert(asksLocalCount(q),q);
      const intent=parseHudChatIntent(q,'Teste');
      assert(intent?.kind==='inspect' && intent.query.kind==='memory' && intent.query.inventory,q);
      const reply=inventoryReport(intent.query.inventory,sample);
      const lookup=await queryLiveAtoms(sample,'owner',q,()=>false,()=>false,'');
      assert(validLookup(lookup));
      assert.equal(lookup.page.total,n,q);
      assert.equal(lookup.page.registros.length,0);
      assert(reply.includes(n+' registro'),q);
      if(n===64) {
        assert.match(reply,/64 registros.*9 projetos/);
        assert.match(countHint(lookup.page),/64 registros ativos.*9 nomes distintos/);
      }
    }
    assert(!asksLocalCount('Abra a pasta e conte os registros'));
    console.log('PASS inventário isolado >40, contagem local, nomes, histórico e núcleo');
  }
  const before=memory.inventory();
  assert.deepEqual([before.profiles,before.profileRecords,before.historical,before.total],[1,2,1,11]);
  const profileQ='Quantos perfis pessoais cadastrados?';
  const recordQ='Quantos registros na categoria Perfil do usuário?';
  assert.match(await hud(profileQ),/1 perfil pessoal cadastrado.*Visitante/);
  assert.match(await hud(recordQ),/2 registros/);
  assert.equal((await live(profileQ)).total,1);
  assert.equal((await live(recordQ)).total,2);
  assert.equal((await live('Quantos registros arquivados?')).total,1);
  assert.equal((await live('Inventário por categoria')).total,before.total);
  const combined='Quantos registros ativos e históricos?';
  const amounts=await live(combined);
  assert.deepEqual([amounts.total,amounts.historicos],[11,1]);
  assert.match(await hud(combined),/11 registros ativos e 1 histórico/);
  assert.match(await hud('Inventário por categoria'),/11 registros/);
  assert.match(await hud('Quantos registros ativos na memória?'),/11 registros/);
  assert.equal(await liveMemory('owner','  '),undefined);
  assert.deepEqual(memory.searchAtoms(' '),[]);
  assert.doesNotMatch(context('Caderno',{ranked:rows}),/senha|Restrita|externa|Amostra|Histórico/);
  const p='Quantos projetos tenho na memória?';
  const summary=await live(p);
  assert.deepEqual([summary.total,summary.projetosIdentificados],[3,1]);
  assert.equal(summary.metrica,'projetos_identificados');
  assert.equal((await live('Quantos registros na categoria Projetos?')).metrica,'registros');
  assert.match(await hud(p),/3 registros.*1 projeto pelo nome.*não confirmam/);
  assert.equal(selectInventory(before,{category:'projetos',projects:true,list:false}).projects.names.length,1);
  const tool=await toolRegistry.execute('search_memory',{query:p});
  assert.equal(tool.data.total,3);
  assert.equal(tool.data.projetosIdentificados,1);
  assert.equal((await live('Título Ceu azul')).total,1);
  assert.match(await hud('Consulte a memória pelo título Ceu azul'),/Céu Azul/);
  assert.equal((await live('ID id-azul')).total,1);
  assert.match(await hud('Consulte a memória por ID id-azul'),/Céu Azul/);
  const first=await live('Liste a categoria Conhecimentos');
  assert.deepEqual([first.total,first.compartilhaveis,first.registros.length,first.proximaPagina],[5,4,3,2]);
  const second=await live('Liste a categoria Conhecimentos página 2');
  assert.deepEqual([second.total,second.compartilhaveis,second.registros.length,second.proximaPagina],[5,4,1,null]);
  assert.equal((await live('Título Restrita')).registros.length,0);
  assert.equal((await live('ID id-hist')).total,0);
  assert.equal(writes,0);
  before.atoms[0].tags![0]='alterado';
  before.atoms[0].hierarchyPath!.pop();
  memory.getStore().atoms.length=0;
  assert.equal(memory.inventory().atoms[0].tags![0],'céu');
  assert.equal(memory.inventory().atoms[0].hierarchyPath!.length,2);
  console.log('PASS cadastro 1, perfil 2, projetos 3 registros / 1 nome, 5 locais / 4 compartilháveis');

  const other=vaults.create('Segundo');
  assert(memory.inventory().version.revision>before.version.revision);
  assert.equal((await live(profileQ)).total,2);
  assert.match(await hud(profileQ),/2 perfis pessoais/);
  assert(!memory.current(before.version));
  const mutate=(edit:MemoryEdit)=>memory.mutate(memory.inventory().version,edit);
  const create:MemoryEdit={action:'create',key:'caderno',value:'Lago violeta',title:'Lago',category:'decisoes'};
  for(const bad of [{...create,category:'x'},{...create,value:''},{...create,value:'senha proibida'},
      {...create,weight:11},{...create,key:''},{...create,vault_id:other.vault_id},{...create,source:'agent'},
      {...create,key:'azul'},{...create,key:'id-azul'},{...create,key:'outro'}]) {
    assert(!await mutate(bad as MemoryEdit));
  }
  assert(!await mutate({action:'delete',id:'id-outro'}));
  assert(!await mutate({action:'edit',id:'id-hist',category:'perfil',value:'Renovar'}));
  assert(!(await toolRegistry.execute('save_memory',{key:'fora',value:'Recusar',vault_id:other.vault_id})).ok);
  assert(!(await toolRegistry.execute('save_memory',{key:'fora',value:'Recusar',weight:0})).ok);
  assert.equal(writes,0);
  const check=async(expected?:string)=>{
    const snapshot=memory.inventory();
    const matches=filterRecords(snapshot.atoms,'ID caderno');
    const graph=computeStaticNeuralLayout(snapshot.atoms,890,603);
    assert.equal(graph.nodes.filter(n=>n.type==='atom').length,snapshot.total);
    assert.equal(graph.nodes.find(n=>n.id==='atom_caderno')?.originalAtom?.v,expected);
    assert.equal(matches[0]?.v,expected);
    assert.equal((await live('ID caderno')).registros[0]?.conteudo,expected);
    const report=await hud('Consulte a memória por ID caderno');
    assert(expected ? report.includes(expected) : report.includes('0 registros'));
    const restarted=new MemoryCompressorService();
    await restarted.ready;
    assert.equal(restarted.inventory().atoms.find(a=>a.k==='caderno')?.v,expected);
  };
  const stamp=memory.inventory().version;
  const both=await Promise.all([memory.mutate(stamp,create),memory.mutate(stamp,create)]);
  assert.deepEqual(both,[true,false]);
  assert.equal(writes,1);
  await check('Lago violeta');
  const edit:MemoryEdit={action:'edit',id:'caderno',value:'Lago dourado',category:'decisoes'};
  const remove:MemoryEdit={action:'delete',id:'caderno'};
  const stable=memory.inventory().version;
  api.memorySave=async()=>({success:false,error:'Falha simulada'});
  assert(!await mutate(edit));
  assert(!await mutate(remove));
  assert(memory.current(stable));
  await check('Lago violeta');
  api.memorySave=async()=>({success:true});
  assert(!await mutate(edit));
  assert(memory.current(stable));
  api.memorySave=write;
  assert(await mutate(edit));
  await check('Lago dourado');
  const stale=new MemoryCompressorService();
  await stale.ready;
  assert(!await memory.mutate(stable,remove));
  assert(await mutate(remove));
  assert(!await stale.rememberConfirmed('Estado antigo','antigo'));
  assert(!read().data.atoms.some((a:MemoryAtom)=>a.k==='antigo' || a.k==='caderno'));
  await check();
  assert(!await mutate(remove));
  for(const path of ['explicit','tool','upsert']) {
    const save=(value:string)=>path==='explicit'?memory.rememberConfirmed(value,'caderno','decisoes'):
      path==='tool'?toolRegistry.execute('save_memory',{key:'caderno',value,category:'decisoes'}).then(r=>r.ok):
      memory.upsertAtom('caderno',value,9,'decisoes',undefined,undefined,{source:'explicit'});
    assert(await save('Primeira versão'));
    await check('Primeira versão');
    assert(await save('Segunda versão'));
    await check('Segunda versão');
    assert(!await memory.upsertAtom('caderno','Substituição',7,'decisoes',undefined,undefined,{source:'heuristic'}));
    assert(await memory.deleteAtom('caderno'));
    await check();
  }
  const repeated=writes;
  assert.deepEqual(await Promise.all([memory.rememberConfirmed('Cópia única'),memory.rememberConfirmed('Cópia única')]),[true,true]);
  assert.equal(writes,repeated+1);
  assert.equal(memory.inventory().atoms.filter(a=>a.v==='Cópia única').length,1);
  const parallel=await Promise.all([memory.rememberConfirmed('Pista azul','par_a'),memory.upsertAtom('par_b','Pista verde')]);
  assert.deepEqual(parallel,[true,true]);
  assert.equal(read().data.atoms.filter((a:MemoryAtom)=>a.k.startsWith('par_')).length,2);
  assert(await mutate({action:'delete',id:'id-hist'}));
  assert.equal(memory.inventory().historical,0);
  assert.equal(read().data.atoms.find((a:MemoryAtom)=>a.k==='outro').vault_id,'outro');

  let release!:()=>void;
  const pause=new Promise<void>(resolve=>{release=resolve;});
  api.memorySave=async (data,rev)=>{await pause;return write(data,rev);};
  const delayed=memory.rememberConfirmed('Apenas titular','atrasa');
  const cancelled=memory.rememberConfirmed('Não reaplicar','cancelada');
  assert.equal(memory.inventory().atoms.some(a=>a.k==='atrasa'),false);
  memory.switchStore(other,'Manual');
  release();
  assert(!await delayed);
  assert(!await cancelled);
  assert.equal(memory.inventory().total,0);
  assert(await mutate(create));
  assert(await mutate(edit));
  quota=true;
  assert(!await mutate(remove));
  quota=false;
  assert.equal(memory.inventory().atoms[0].v,'Lago dourado');
  assert.equal(vaults.read(other.vault_id).atoms[0].vault_id,other.vault_id);
  assert.equal(await liveMemory(other.vault_id,'Título Lago'),undefined);
  assert(!await memory.rememberConfirmed('Sem autorização'));
  const stateBeforeGuest=JSON.stringify([...db]);
  memory.switchStore(vaults.guest,'Voz');
  assert(!await mutate(create));
  assert(!await memory.rememberConfirmed('Visitante'));
  assert.equal(memory.inventory().total,0);
  assert.equal(JSON.stringify([...db]),stateBeforeGuest);
  memory.switchStore(other,'Manual');
  assert(await mutate(remove));
  assert.equal(vaults.read(other.vault_id).atoms.length,0);
  memory.switchStore(owner,'Manual');
  assert.equal(memory.inventory().atoms.filter(a=>a.k==='atrasa').length,1);
  assert.equal(memory.inventory().atoms.filter(a=>a.k==='cancelada').length,0);
  assert.equal(read().data.atoms.filter((a:MemoryAtom)=>a.k==='atrasa').length,1);
  const old=memory.inventory().version;
  const pending=liveMemory('owner','Título Céu Azul');
  memory.endSession();
  assert.equal(await pending,undefined);
  assert(!await memory.mutate(old,create));
  assert(await memory.upsertAtom('proj_teste','Projeto em avaliação',7,'projetos','Aurora',[],{source:'project_auditor'}));
  assert(await mutate({action:'edit',id:'proj_teste',value:'Anotação revisada',category:'projetos'}));
  const revised=read().data.atoms.find((a:MemoryAtom)=>a.k==='proj_teste');
  assert.deepEqual([revised.source,revised.title,revised.pinned],['project_auditor','Aurora',false]);
  const candidates=await live(p);
  assert.deepEqual([candidates.total,candidates.projetosIdentificados,candidates.candidatosAuditoria],[4,2,1]);
  assert.match(await hud(p),/4 registros.*2 projetos.*1 .*candidat.*não confirmam/);
  const load=api.memoryLoad;
  api.memoryLoad=async()=>({success:false,data:null,needMigration:false});
  assert(!await memory.rememberConfirmed('Confirmação indisponível','incerta'));
  api.memoryLoad=load;
  assert(!await memory.rememberConfirmed('Não sobrescrever','posterior'));
  const recovered=new MemoryCompressorService();
  await recovered.ready;
  assert(recovered.inventory().atoms.some(a=>a.k==='incerta'));
  assert(!recovered.inventory().atoms.some(a=>a.k==='posterior'));
  console.log('PASS CRUD, revisão, confirmação, falha, duplicidade, reinício, troca de perfil e sessão');
}

const dir=mkdtempSync(join(tmpdir(),'jarvis-inventory-'));
run(dir).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>rmSync(dir,{recursive:true,force:true}));
