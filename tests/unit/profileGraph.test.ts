import assert from 'node:assert/strict';
import {computeStaticNeuralLayout,CATEGORY_CONFIG} from '../../src/components/neuralGraphLayout';
import {categories,organizeAtom} from '../../src/services/memoryCategories';
import type {MemoryAtom} from '../../src/services/memoryCompressor';

const make=(k:string,v:string,c='sistema'):MemoryAtom=>({k,v,t:1,w:8,c:c as MemoryAtom['c'],vault_id:'owner'});
const records=[
  ...['nome','altura','peso','idade','data_nascimento','calcado','cidade'].map(k=>make('user_'+k,'Exemplo')),
  make('tom_de_voz','Tom de voz suave','Preferências'),
  make('bio_perfil_vocal_senhor','Assinatura vocal','biometria'),
  make('bio_facial','Rosto','biometria'),
  make('atalhos_globais','Atalhos do sistema'),
  {...make('rel_family_ana','Irmã','biometria'),parentKey:'cat_biometria',source:'biometric' as const},
  {...make('cartao','Nota','Projetos'),parentKey:'atalhos_globais'},
  make('desconhecido','Conteúdo','Antiga'),
];
const original=structuredClone(records);
for (const count of [0,1,66,67,300]) {
  const stars=Array.from({length:count},(_,i)=>({...make('proj_'+i,'Exemplo','projetos'),t:i+1}));
  const layout=computeStaticNeuralLayout(stars,890,603);
  const points=layout.nodes.filter(n=>n.type==='atom');
  assert.equal(points.length,count);
  points.sort((a,b)=>a.originalAtom!.t-b.originalAtom!.t);
  assert.deepEqual(points.map(n=>n.orbit?.arm),stars.map((_,i)=>i%3));
  assert.ok(points.every(n=>Number.isFinite(n.x+n.y)));
  assert.deepEqual(layout,computeStaticNeuralLayout([...stars].reverse(),890,603));
}
const graph=computeStaticNeuralLayout(records,860,530,'Teste');
assert.deepEqual(original,records);
assert.equal(graph.nodes.filter(n=>n.type==='atom').length,records.length);
assert.equal(graph.nodes.filter(n=>n.type==='atom'&&n.category==='perfil').length,7);
assert.equal(graph.nodes.find(n=>n.id==='cat_biometria')?.parentId,'cat_perfil');
assert.equal(graph.nodes.find(n=>n.id==='cat_relacoes')?.parentId,'cat_perfil');
assert.equal(graph.nodes.find(n=>n.id==='atom_tom_de_voz')?.category,'preferencias');
assert.equal(graph.nodes.find(n=>n.id==='atom_atalhos_globais')?.category,'sistema');
assert(graph.links.some(l=>l.sourceId==='atom_atalhos_globais'&&l.targetId==='atom_cartao'));
assert.deepEqual(Object.keys(CATEGORY_CONFIG).sort(),[...categories].sort());
for(const a of records){
  const migrated=organizeAtom({...a});
  assert.equal(a.v,migrated.v);
  assert.deepEqual(organizeAtom({...migrated}),migrated);
}
async function identity() {
const db=new Map<string,string>();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
  getItem:(k:string)=>db.get(k)??null, setItem:(k:string,v:string)=>db.set(k,v),
}});
const {recognizedProfile,vaults}=await import('../../src/services/vaults');
const second=vaults.create('Teste','','family_test');
assert.equal(recognizedProfile({vault_id:'owner',role:'owner',verified:true}),vaults.items[0]);
assert.equal(recognizedProfile({vault_id:'owner',role:'owner',verified:false}),undefined);
assert.equal(recognizedProfile({vault_id:'owner',role:'guest',verified:true}),undefined);
assert.equal(recognizedProfile({vault_id:'family_test',role:'family',verified:false}),second);
assert.equal(recognizedProfile({vault_id:'missing',role:'guest',verified:false}),undefined);
assert.equal(recognizedProfile({vault_id:'family_test',role:'unknown',verified:false}),undefined);
console.log('Grafo, classificação, integridade e associação por perfil OK');
}
void identity();
