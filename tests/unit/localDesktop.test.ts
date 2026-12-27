import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { directDesktop, planDesktop } from '../../src/services/localIntent';
import { localFiles } from '../../electron/localFiles';
import { matchesFor, openInstalled, openRecycleBin, startCatalogApp } from '../../electron/windowsApps';
import { explorerDestination } from '../../electron/uiPlan';

async function run() {
  const epic = {name:'Epic Games Launcher', id:'Epic',target:'Epic.exe'};
  const apps = [epic,{name:'Relógio', id:'Clock',target:''}];
  const launched: string[] = [];
  for (const command of ['Abre o Epic pra mim','Jarvis, abra o Epic Games, por favor','Pode abrir o Relógio?']) {
    const plan = await planDesktop(command, async () => {throw Error('unexpected provider');});
    assert(plan?.kind === 'launch_app');
    const result = await openInstalled(plan.appName,false,async () => apps,async app => {launched.push(app.id);return 123;},async()=>true);
    assert(result.ok);
  }
  assert.deepEqual(launched,['Epic','Epic','Clock']);
  const similar = [...apps,{name:'Epic Editor',id:'Editor',target:''}];
  const ambiguous = await openInstalled('Epic',false,async () => similar,async () => {launched.push('invalid');});
  assert.deepEqual(ambiguous.choices,['Epic Games Launcher','Epic Editor']);
  assert.equal(launched.length,3);
  assert.equal(matchesFor('Epic Editor',similar).length,1);
  for (const name of ['cmd','PowerShell','C:\\temp\\foo.exe','foo.lnk','foo && whoami']) {
    assert.equal((await openInstalled(name,false,async () => { throw Error(); })).ok,false);
  }
  await assert.rejects(startCatalogApp({...epic,target:'C:\\Windows\\System32\\cmd.exe'}));
  await assert.rejects(startCatalogApp({...epic,args:'--run=something'}));
  assert.equal(directDesktop('Encontra a pasta do projeto')?.kind,'search_files');
  assert.equal(directDesktop('Crie uma pasta Teste')?.kind,'reply');
  assert.deepEqual(directDesktop('Crie a pasta Rascunhos dentro da pasta Teste'),
    {kind:'create_folder',name:'Rascunhos',parent:'Teste'});
  assert.equal(directDesktop('Não abra o Epic'),null);
  assert.equal(directDesktop('Feche a janela do navegador')?.kind,'reply');
  assert.equal(directDesktop('Faça um commit')?.kind,'reply');
  assert.equal(directDesktop('Calma, muda isso')?.kind,'review');
  assert.equal(directDesktop('Pode enviar')?.kind,'send');
  assert.equal(directDesktop('Cancela')?.kind,'cancel');
  assert.deepEqual(directDesktop('Gostaria de abrir o Epic'),{kind:'launch_app',appName:'Epic'});
  assert.equal(directDesktop('Cria um arquivo dentro da pasta Teste'),null);
  const plan = await planDesktop('Preciso saber onde ficou o arquivo relatório',async () =>
    '{"kind":"search_files","query":"relatório","command":"ignored"}');
  assert.deepEqual(plan,{kind:'search_files',query:'relatório',foldersOnly:false});
  assert.equal((await planDesktop('Preciso de ajuda para abrir um aplicativo',async () =>
    '{"kind":"launch_app","appName":"Chrome"}'))?.kind,'reply');

  fs.mkdirSync(path.resolve('scratch'),{recursive:true});
  const base = fs.mkdtempSync(path.resolve('scratch','local-spec-'));
  const root = path.join(base,'root');
  const desktop=path.join(base,'desktop');
  const label='Pasta Azul '+path.basename(base);
  const target=path.join(desktop,label);
  fs.mkdirSync(target,{recursive:true});
  let foreground=false;
  const launches:string[]=[];
  const explorer=localFiles({desktop},()=>true,async dir=>{
    launches.push(dir);
    return foreground?'':'Janela fora de foco';
  });
  const spoken='Jarvis, abra a pasta '+label+' na Área de Trabalho';
  const folder=explorerDestination(spoken);
  assert.equal(folder,'desktop/'+label);
  assert.deepEqual(directDesktop(spoken),{kind:'open_folder',folder});
  assert(!(await explorer({kind:'open_folder',folder:folder!})).ok);
  foreground=true;
  assert(!(await explorer({kind:'open_folder',folder:'desktop/Inexistente'})).ok);
  assert(!(await explorer({kind:'open_folder',folder:'desktop/../outra'})).ok);
  assert((await explorer({kind:'open_folder',folder:target})).verified);
  assert.deepEqual(launches,[target,target]);
  assert.equal(explorerDestination('Abra a Lixeira'),'@lixeira');
  assert.deepEqual(directDesktop('Abra a Lixeira'),{kind:'open_folder',folder:'@lixeira'});
  assert(!explorerDestination('Esvazie a Lixeira'));
  assert(!explorerDestination('Abra a Lixeira e depois apague tudo'));
  assert(!(await openRecycleBin(async()=>false,async()=>'')).ok);
  assert((await openRecycleBin(async(kind,id)=>kind==='folder' && id.startsWith('::{645FF040-'),async()=>'')).verified);
  const outside = path.join(base,'outside');
  const link = path.join(root,'junction');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  const opened: string[] = [];
  const perform = localFiles({projeto:root}, () => true, async dir => { opened.push(dir);return ''; });
  const query = (name: string) => perform({kind:'search_files',query:name});
  try {
    fs.symlinkSync(outside,link,'junction');
    fs.mkdirSync(path.join(outside,'privado'));
    fs.writeFileSync(path.join(root,'teste.lnk'),'');
    fs.writeFileSync(path.join(root,'arquivo.txt'),'conteúdo confidencial');
    assert(!(await query('privado')).ok);
    assert(!(await query('teste')).ok);
    const search = await query('arquivo');
    assert.equal(search.items?.[0].path,path.join(root,'arquivo.txt'));
    assert(!JSON.stringify(search).includes('confidencial'));
    for (const folder of [link,outside,'projeto/../outside','projeto/teste.lnk','projeto/arquivo.txt']) {
      assert(!(await perform({kind:'open_folder',folder})).ok);
      assert(!(await perform({kind:'create_folder',name:'Rascunhos',parent:folder})).ok);
    }
    assert(!opened.length);
    for (const name of ['..','CON','a/b','teste.lnk','arquivo.txt','a:b','x.']) {
      assert(!(await perform({kind:'create_folder',parent:'projeto',name})).ok);
    }
    const make = {kind:'create_folder' as const,parent:'projeto',name:'Rascunhos'};
    assert((await perform(make)).ok);
    assert(!(await perform(make)).ok);
    assert((await perform({kind:'open_folder',folder:'Rascunhos'})).ok);
    assert.deepEqual(opened,[path.join(root,'Rascunhos')]);
    console.log('OK · roteamento, catálogo, privacidade, junções e criação sem sobrescrita');
  } finally {
    if (fs.lstatSync(link,{throwIfNoEntry:false})?.isSymbolicLink()) fs.unlinkSync(link);
    if (path.dirname(base) === path.resolve('scratch') && path.basename(base).startsWith('local-spec-'))
      fs.rmSync(base,{recursive:true,force:true});
  }
}
run().catch(error => { console.error(error); process.exitCode=1; });
