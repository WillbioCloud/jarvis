import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getMemoryFilePath, loadMemoryFromDisk, saveMemoryToDisk } from '../../electron/memory';
import type { CompressedMemoryStore } from '../../src/services/memoryCompressor';

async function run(dir: string) {
  const db = new Map<string,string>();
  const legacy = 'jarvis_compressed_memory_v2';
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{
    getItem:(k:string) => db.get(k) ?? null,
    setItem:(k:string,v:string) => db.set(k,v),
    removeItem:(k:string) => db.delete(k),
  }});
  const read = () => loadMemoryFromDisk(dir);
  const save = (data:CompressedMemoryStore) => saveMemoryToDisk(data,dir);
  const api = {memoryLoad:async () => read(), memorySave:async (data:CompressedMemoryStore) => save(data)};
  Object.assign(globalThis,{window:{electronAPI:api}});
  assert(save({atoms:[],episodicDigest:[]}).success);
  const {MemoryCompressorService, memoryCompressor: memory} = await import('../../src/services/memoryCompressor');
  const {vaults,rank} = await import('../../src/services/vaults');
  const {liveMemory,applyAction,context} = await import('../../src/services/memoryFirst');
  const restart = async () => {
    const next = new MemoryCompressorService();
    await next.ready;
    return next;
  };
  await memory.ready;
  const future = Date.now()+86400000;
  for (let i=0; i<200; i++) {
    const pinned = i<120;
    assert(await memory.upsertAtom('reg_'+i,'Registro sintético item'+i,1+i%10,'projetos',
      'Título '+i,['grupo','tag'+i],{pinned,source:pinned?'explicit':'heuristic',categorySelected:true,
        hierarchyPath:['Equipe','Grupo '+i],parentKey:i?'reg_0':'cat_projetos',expiresAt:pinned?undefined:future}));
  }
  const rows = memory.store.atoms;
  assert.equal(rows.filter(a=>a.pinned).length,120);
  assert.equal(rows.filter(a=>!a.pinned).length,80);
  assert.equal(new Set(rows.map(a=>a.id)).size,200);
  for (let i=0; i<200; i++) {
    const a = rows.find(a=>a.k==='reg_'+i)!;
    assert.equal(a.id,a.k);
    assert.equal(a.vault_id,'owner');
    assert.equal(a.v,'Registro sintético item'+i);
    assert.equal(a.w,1+i%10);
    assert.equal(a.title,'Título '+i);
    assert.equal(a.source,i<120?'explicit':'heuristic');
    assert.equal(a.expiresAt,i<120?undefined:future);
    assert.deepEqual(a.hierarchyPath,['Equipe','Grupo '+i]);
    assert.equal(a.parentKey,i?'reg_0':'cat_projetos');
    assert.equal(a.c,'projetos');
    assert.equal(a.created_at,a.t);
  }
  // Um arquivo antigo pode ter id distinto da chave e timestamps independentes.
  Object.assign(rows[0], {id:'id-estavel',created_at:11,updated_at:22,last_accessed_at:33,confidence:.65});
  const expected = JSON.parse(JSON.stringify({atoms:rows,episodicDigest:[]}));
  assert(save(expected).success);
  await memory.loadFromDiskOrMigrate();
  assert(await memory.commit());
  assert(await memory.commit());
  assert.deepEqual(read().data,expected);
  assert.deepEqual((await restart()).store,expected);
  console.log('RETENTION 120 fixados + 80 voláteis = 200 antes e 200 após reinício');

  assert(await memory.rememberConfirmed('Registro confirmado','confirmado','decisoes'));
  const confirmed = read().data;
  assert(await memory.rememberConfirmed('Registro confirmado','confirmado','decisoes'));
  assert.deepEqual(read().data,confirmed);
  assert.equal(confirmed.atoms.length,201);
  assert.deepEqual(confirmed.atoms.slice(0,200),expected.atoms);
  assert(await memory.upsertAtom('regra_comportamento','HistóricoTurquesa',10,'preferencias',
    'Antiga',[],{pinned:true,source:'explicit',expiresAt:0}));
  assert(await memory.upsertAtom('antigo','HistóricoTurquesa',6,'projetos',
    'Antigo',[],{source:'heuristic',expiresAt:1}));
  const history = read().data;
  assert.equal(history.atoms.length,203);
  assert.equal(memory.getAllAtoms().length,201);
  assert.equal(memory.getBehaviorRule(),'');
  assert.equal(memory.searchAtoms('HistóricoTurquesa').length,0);
  assert.equal(rank(history.atoms,'HistóricoTurquesa').length,0);
  assert.doesNotMatch(memory.buildCompressedContextBlock('HistóricoTurquesa'),/HistóricoTurquesa/);
  assert.doesNotMatch(context('HistóricoTurquesa',{ranked:history.atoms}),/HistóricoTurquesa/);
  assert.equal((await liveMemory('owner','Inventário por categoria'))?.page.total,201);
  assert.equal((await liveMemory('owner','Título Antigo'))?.page.total,0);
  assert(!await memory.rememberConfirmed('Não reativar','antigo'));
  assert(!await memory.upsertAtom('antigo','Não renovar',7,'projetos',undefined,[],{expiresAt:future}));
  assert(!await applyAction({action:'UPDATE',id:'antigo',content:'Não renovar',type:'factual'},rows));
  assert.deepEqual(read().data,history);
  assert.deepEqual((await restart()).store,history);
  console.log('RETENTION 203 em disco, 201 ativos no Live, 2 históricos');

  const file = getMemoryFilePath(dir);
  const previous = fs.readFileSync(file);
  assert(!saveMemoryToDisk({atoms:null},dir).success);
  assert(!saveMemoryToDisk({atoms:[null]},dir).success);
  assert(!saveMemoryToDisk({atoms:[]},dir,true).success);
  const write = fs.writeFileSync;
  try {
    fs.writeFileSync = () => {throw Object.assign(Error(),{code:'ENOSPC'});};
    assert.match(save(expected).error!,/Espaço insuficiente/);
    assert(!await memory.rememberConfirmed('Sem espaço','falha'));
    assert(!await memory.commit());
    fs.writeFileSync = path => write(path,'{"atoms":[');
    assert(!save(expected).success);
  } finally {
    fs.writeFileSync = write;
  }
  assert.deepEqual(fs.readFileSync(file),previous);
  assert(!fs.readdirSync(dir).some(f=>f.endsWith('.tmp')));
  assert.deepEqual((await restart()).store,history);

  const owner = vaults.active, other = vaults.create('Outro');
  memory.switchStore(other,'Manual');
  assert.equal(memory.getAllAtoms().length,0);
  assert(await memory.upsertAtom('reg_0','Outro perfil'));
  assert(!await memory.rememberConfirmed('Bloqueado'));
  const beforeGuest = [...db];
  memory.switchStore(vaults.guest,'Manual');
  assert.equal(memory.getAllAtoms().length,0);
  assert(!await memory.upsertAtom('reg_0','Efêmero'));
  assert(!await memory.rememberConfirmed('Bloqueado'));
  assert.deepEqual([...db],beforeGuest);
  memory.switchStore(other,'Manual');
  assert.equal(memory.store.atoms[0].vault_id,other.vault_id);
  assert.equal(memory.store.atoms[0].v,'Outro perfil');
  memory.switchStore(owner,'Manual');
  assert.deepEqual(fs.readFileSync(file),previous);
  assert.equal(memory.store.atoms[0].id,'id-estavel');
  db.set(legacy,JSON.stringify(history));
  assert(await memory.deleteAtom('reg_0'));
  assert(await memory.deleteAtom('antigo'));
  const afterDelete = await restart();
  assert.equal(afterDelete.store.atoms.length,201);
  assert(!afterDelete.store.atoms.some(a=>a.k==='reg_0'||a.k==='antigo'));
  assert.equal(vaults.read(other.vault_id).atoms[0].v,'Outro perfil');
  assert(await afterDelete.clearAll());
  assert.equal((await restart()).store.atoms.length,0);
  console.log('RETENTION exclusão 203 → 201 → 0, sem restauração do cache antigo');

  const valid = fs.readFileSync(file);
  api.memoryLoad = async () => ({success:false,needMigration:true,data:null});
  const blocked = await restart();
  assert(!blocked.isLoaded);
  assert(!await blocked.upsertAtom('x','Leitura falhou'));
  assert.deepEqual(fs.readFileSync(file),valid);
  api.memoryLoad = async () => ({success:true,needMigration:true,data:null});
  api.memorySave = async () => ({success:false,error:'Falha simulada'});
  assert(!(await restart()).isLoaded);
  assert.equal(db.get(legacy),JSON.stringify(history));
  api.memorySave = async () => ({success:true});
  assert(!(await restart()).isLoaded);
  assert.equal(db.get(legacy),JSON.stringify(history));
  assert.deepEqual(fs.readFileSync(file),valid);
}

const dir = fs.mkdtempSync(join(tmpdir(),'jarvis-retention-'));
run(dir).catch(e=>{ console.error(e); process.exitCode=1; })
  .finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
