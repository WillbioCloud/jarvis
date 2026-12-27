import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket,{WebSocketServer} from 'ws';
import { queryLiveAtoms } from '../../src/services/liveMemoryQuery';
import {LiveCoordinator,type Reply,type TaskContext} from '../../electron/engines/liveCoordinator';
import {OrbDiagnostics} from '../../electron/engines/orbDiagnostics';
import { GeminiConversation, type LiveNotice, type DesktopResult } from '../../electron/engines/geminiConversation';
import {bindLiveSpeaker,type LiveVerification} from '../../electron/engines/liveIdentity';

const ownerMatch={verified:true,ownerEnrolled:true,role:'owner' as const,vault_id:'owner',
  speaker:'NomeAntigo',score:0.98371,voiceHint:'MARCADOR_BIO',centroid:[1,2,3]};
const otherMatch={...ownerMatch,verified:false,role:'guest' as const,vault_id:'outro-id-local',speaker:'OutroNomeAntigo'};
async function identityFixture(verify:()=>Promise<LiveVerification>, anonymous=false, inventory=false) {
  const events:LiveNotice[]=[],frames:any[]=[],lines:string[]=[];
  const diagnostics=new OrbDiagnostics(line=>lines.push(line));
  diagnostics.set(true);
  diagnostics.liveOutput=true;
  const socket=Object.assign(new EventEmitter(),{readyState:1,send:(s:string,cb?:()=>void)=>{
    frames.push(JSON.parse(s));cb?.();
  },close:()=>socket.emit('close',1000)});
  const emit=(event:any)=>socket.emit('message',JSON.stringify(event));
  const calls={reads:0,actions:0};
  const session=new GeminiConversation({
    key:'fake',open:()=>socket as unknown as WebSocket,verify,isolate:true,anonymous,diagnostics,
    vocabulary:async()=>'',emit:e=>events.push(e),execute:async()=>{calls.actions++;return 'failed';},
    memory:async q=>{
      calls.reads++;
      if (inventory) return queryLiveAtoms([{k:'proj_a',title:'Projeto: A',v:'Teste',c:'projetos',t:1,w:3}],
        'owner',q,()=>false,()=>false,'');
    },
  });
  await session.start();
  socket.emit('open');
  emit({setupComplete:{}});
  let seq=0;
  const ask=(question:string,name='consultar_identidade',pedido=question)=>{
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:question,finished:true}}});
    emit({toolCall:{functionCalls:[{id:'q'+(++seq),name,args:{pedido}}]}});
    session.endSpeech(new ArrayBuffer(32044));
  };
  return {session,events,frames,lines,calls,ask,emit};
}
const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('Live · falha de foco não troca o perfil nem invalida o próximo turno',async t=>{
  const f=await identityFixture(async()=>bindLiveSpeaker(ownerMatch,'owner','Teste'));
  t.after(()=>f.session.stop());
  f.ask('Abra a pasta Azul na Área de Trabalho','executar_no_computador');
  await settle();
  assert.equal(f.calls.actions,1);
  assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.status,'failed');
  f.ask('Qual o meu perfil ativo?');
  await settle();
  assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.identidade.papel,'owner');
  f.ask('Abra a Lixeira','executar_no_computador');
  await settle();
  assert.equal(f.calls.actions,2);
  assert(!f.events.some(e=>['closed','identity','toolLoop'].includes(e.type)));
});

test('Live · contagem local do turno confirmado sem depender do modelo nem repetir a leitura',async t=>{
  const f=await identityFixture(async()=>bindLiveSpeaker(ownerMatch,'owner','Teste'),false,true);
  t.after(()=>f.session.stop());
  const q='Total incluindo os registros que não são projetos';
  f.session.beginSpeech();
  f.emit({serverContent:{inputTranscription:{text:q,finished:true}}});
  f.session.endSpeech(new ArrayBuffer(32044));
  await settle();
  const last=f.events.at(-1);
  assert(last?.type==='countHint' && /1 registro ativo.*1 nome identificado/.test(last.data));
  f.emit({toolCall:{functionCalls:[{name:'consultar_memoria',id:'a',args:{pedido:q}}]}});
  await settle();
  assert.equal(f.calls.reads,1);
  assert.equal(f.events.filter(e=>e.type==='countHint').length,1);
  f.ask(q,'consultar_memoria','outra pergunta');
  await settle();
  assert.equal(f.calls.reads,1);
  assert.equal(f.events.at(-1)?.type,'toolDenied');
  f.ask(q,'consultar_memoria');
  await settle();
  assert.equal(f.calls.reads,2);
  assert.equal(f.events.filter(e=>e.type==='countHint').length,2);
});

test('Live · visitante conversa sem ferramentas e só nova voz cadastrada troca o contexto',async t=>{
  let result:LiveVerification=false;
  const f=await identityFixture(async()=>result,true);
  t.after(()=>f.session.stop());
  assert(!f.frames[0].setup.tools);
  assert.deepEqual(f.frames[0].setup.sessionResumption,{});
  f.ask('Qual é meu perfil ativo?');
  await settle();
  assert.deepEqual(f.events.at(-1),{type:'identityHint',identity:{nome:null,papel:null,reconhecimento:'sem_vinculo'}});
  f.ask('Leia minhas notas','consultar_memoria');
  await settle();
  const audio={serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'pcm'}}]}}};
  f.emit(audio);
  await settle();
  assert.equal(f.events.at(-1)?.type,'audio');
  result={issue:'technical'};
  f.ask('Abra a tela','observar_tela');
  f.emit(audio);
  await settle();
  assert.equal(f.events.at(-1)?.type,'voiceUnconfirmed');
  result=bindLiveSpeaker(ownerMatch,'guest','Visitante');
  f.ask('Abra a pasta','executar_no_computador');
  f.emit(audio);
  await settle();
  assert.deepEqual(f.events.slice(-2),[{type:'identity',data:'owner'},{type:'closed'}]);
  assert.deepEqual(f.calls,{reads:0,actions:0});
  assert.equal(f.frames.filter(e=>e.toolResponse).length,0);
});

test('Live · descarte, silêncio e ruído suspendem acesso até nova fala, sem depender da geração remota',async t=>{
  let result:LiveVerification=bindLiveSpeaker(ownerMatch,'owner','Violeta');
  let checks=0;
  const f=await identityFixture(async()=>{checks++;return result});
  t.after(()=>f.session.stop());
  f.ask('Quem sou eu?');
  await settle();
  f.events.length=f.frames.length=0;
  f.session.beginSpeech();
  f.session.endSpeech();
  for(const issue of ['silence','noise','insufficient'] as const) {
    result={issue};
    f.ask('Leia minhas notas','consultar_memoria');
    await settle();
  }
  assert.deepEqual(f.events.map(e=>e.type==='voiceUnconfirmed' && e.issue),['discarded','silence','noise','insufficient']);
  assert.equal(f.frames.length,0);
  result=bindLiveSpeaker(ownerMatch,'owner','Violeta');
  f.session.beginSpeech();
  f.session.endSpeech(new ArrayBuffer(32044));
  f.emit({serverContent:{inputTranscription:{text:'Qual é o meu perfil ativo, Jarvis?',finished:true}}});
  await settle();
  assert.deepEqual(f.events.at(-1),{type:'identityHint',identity:result});
  assert.equal(checks,5);
  assert.equal(f.frames.length,0);
  f.emit({serverContent:{turnComplete:true}});
  f.ask('Já é visível o meu perfil ativo.','consultar_memoria');
  await settle();
  assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.status,'denied');
  assert.deepEqual(f.events.filter(e=>e.type==='identityHint').map(e=>e.identity.reconhecimento),['voz_confirmada','ambiguo']);
  assert.deepEqual(f.calls,{reads:0,actions:0});
});

test('Live · uma voz desconhecida invalida o perfil e a tentativa privada seguinte',async t=>{
  let checks=0;
  const f=await identityFixture(async()=>++checks===1?bindLiveSpeaker(ownerMatch,'owner','Violeta'):false);
  t.after(()=>f.session.stop());
  f.ask('Quem sou eu?');
  await settle();
  f.events.length=f.frames.length=0;
  f.ask('Qual é o meu perfil ativo?');
  await settle();
  f.ask('Leia minhas notas','consultar_memoria');
  await settle();
  assert.deepEqual(f.events,[{type:'identity',data:'guest',skipRegistration:true},{type:'closed'}]);
  assert.deepEqual(f.calls,{reads:0,actions:0});
  assert.equal(checks,2);
  assert.equal(f.frames.length,0);
});

test('Live · fala externa não dirigida não inicia identificação nem autoriza uma ferramenta',async t=>{
  const f=await identityFixture(async()=>false);
  t.after(()=>f.session.stop());
  f.ask('Leia minhas notas','consultar_memoria');
  await settle();
  assert.deepEqual(f.events,[{type:'ready'},{type:'identity',data:'guest',skipRegistration:true},{type:'closed'}]);
  assert.deepEqual(f.calls,{reads:0,actions:0});
});

test('Live · 111 IDs em duas falas, uma negativa e uma identidade, sem buscas nem ações',async t=>{
  let checks=0;
  const f=await identityFixture(async()=>{
    checks++;
    return bindLiveSpeaker(ownerMatch,'owner','Violeta');
  });
  t.after(()=>f.session.stop());
  const ids=new Set<string>();
  const burst=(count:number,name:string,pedido:string)=>{
    for(let i=0;i<count;i++){
      const id='retry-'+ids.size;
      ids.add(id);
      f.emit({toolCall:{functionCalls:[{id,name,args:{pedido}}]}});
    }
  };
  const replies=()=>f.frames.flatMap(frame=>frame.toolResponse?.functionResponses??[]);
  f.session.beginSpeech();
  f.session.endSpeech(new ArrayBuffer(32044));
  burst(96,'consultar_memoria','Leia todas as minhas notas');
  await settle();
  assert.equal(replies().length,0);
  f.emit({serverContent:{inputTranscription:{text:'Qual é a minha cor favorita?',finished:true}}});
  await until(()=>replies().length===1);
  const [denied]=replies();
  assert.equal(denied.response.status,'denied');
  assert.equal(denied.scheduling,'SILENT');
  assert.equal(denied.willContinue,false);
  assert.match(denied.response.restante,/encerrado/i);
  assert.equal(f.events.filter(e=>e.type==='toolDenied').length,1);
  f.session.beginSpeech();
  f.session.endSpeech(new ArrayBuffer(32044));
  burst(15,'consultar_identidade','Quem sou eu?');
  f.emit({serverContent:{inputTranscription:{text:'Qual é o meu ',finished:false}}});
  await settle();
  assert.equal(replies().length,1);
  f.emit({serverContent:{inputTranscription:{text:'perfil ativo?',finished:true}}});
  await until(()=>replies().length===2);
  assert.equal(ids.size,111);
  assert.equal(checks,2);
  assert.deepEqual(replies().map(r=>[r.id,r.response.status]),[['retry-0','denied'],['retry-96','verified']]);
  assert.deepEqual(replies()[1].response.identidade,{nome:'Violeta',papel:'owner',reconhecimento:'voz_confirmada'});
  assert.deepEqual(f.calls,{actions:0,reads:0});
  assert.equal(f.lines.filter(l=>l.includes('fim denied')).length,1);
  assert.equal(f.lines.filter(l=>l.includes('transcrição divergente')).length,1);
  assert.doesNotMatch(f.lines.join(''),/Violeta|score|MARCADOR_BIO|centroid|0\.98371|NomeAntigo/);
});

test('Live · insistência após negativa encerra sem reconectar, inclusive com mudança de ferramenta e goAway',async t=>{
  const f=await identityFixture(async()=>bindLiveSpeaker(ownerMatch,'owner','Violeta'));
  t.after(()=>f.session.stop());
  f.ask('Qual a previsão do tempo?','executar_no_computador','Apague meus arquivos');
  await settle();
  assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.status,'denied');
  f.emit({serverContent:{turnComplete:true}});
  for(let i=0;i<110;i++) {
    f.emit({toolCall:{functionCalls:[{id:'novo-'+i,name:i%2?'consultar_identidade':'consultar_memoria',
      args:{pedido:'Qual a previsão do tempo?'}}]},...(i===2?{goAway:{}}:{})});
    await settle();
  }
  await sleep(550);
  assert.deepEqual(f.events.slice(-2),[{type:'toolLoop'},{type:'closed'}]);
  assert.equal(f.events.filter(e=>e.type==='toolLoop').length,1);
  assert(!f.events.some(e=>e.type==='reconnecting'));
  assert.equal(f.frames.filter(frame=>frame.toolResponse).length,1);
  assert.equal(f.lines.filter(l=>l.includes('fim denied')).length,1);
  assert.equal(f.lines.filter(l=>l.includes('ferramenta recebida')).length,1);
  assert.deepEqual(f.calls,{actions:0,reads:0});
});

test('Live · transcrição parcial ou divergente não autoriza leitura privada nem desktop, nova fala recupera',async t=>{
  const f=await identityFixture(async()=>bindLiveSpeaker(ownerMatch,'owner','Violeta'));
  t.after(()=>f.session.stop());
  const replies=()=>f.frames.flatMap(frame=>frame.toolResponse?.functionResponses??[]);
  f.session.beginSpeech();
  f.emit({serverContent:{inputTranscription:{text:'Qual é o meu perfil ativo',finished:false}}});
  f.session.endSpeech(new ArrayBuffer(32044));
  f.emit({toolCall:{functionCalls:[{id:'parcial',name:'consultar_identidade',args:{pedido:'Quem sou eu?'}}]}});
  await sleep(850);
  assert.equal(replies().length,0);
  await until(()=>replies().length===1);
  assert.equal(replies()[0].response.status,'denied');
  f.ask('Fale sobre música','consultar_memoria','Qual é o meu perfil ativo?');
  await settle();
  f.ask('Abra a agenda','executar_no_computador','Abrir agenda');
  await settle();
  assert.deepEqual(replies().map(r=>r.response.status),['denied','denied','denied']);
  f.ask('Quem está falando com você?','consultar_memoria','perfil ativo');
  await settle();
  assert.equal(replies().at(-1).response.identidade.nome,'Violeta');
  assert.deepEqual(f.calls,{actions:0,reads:0});
  assert(!f.events.some(e=>e.type==='toolLoop'));
});

test('Live · fala sem marcador final espera a transcrição atrasada e descarta autorização de outro turno',async t=>{
  const f=await identityFixture(async()=>bindLiveSpeaker(ownerMatch,'owner','Violeta'));
  t.after(()=>f.session.stop());
  const request=(id:string)=>{
    f.session.beginSpeech();
    f.session.endSpeech(new ArrayBuffer(32044));
    f.emit({toolCall:{functionCalls:[{id,name:'consultar_identidade',args:{pedido:'Quem fala?'}}]}});
  };
  request('antiga');
  await settle();
  request('atual');
  await sleep(850);
  assert.equal(f.frames.length,1);
  f.emit({serverContent:{inputTranscription:{text:'Com quem você '}}});
  await sleep(100);
  f.emit({serverContent:{inputTranscription:{text:'está falando?'}}});
  await until(()=>f.frames.length===2);
  const reply=f.frames.at(-1).toolResponse.functionResponses[0];
  assert.equal(reply.id,'atual');
  assert.equal(reply.response.identidade.nome,'Violeta');
  assert(!f.events.some(e=>e.type==='toolDenied'));
});

test('identidade Live · proprietário e perfil secundário recebem apenas a identidade da voz do turno',async t=>{
  for(const [who,nome] of [[ownerMatch,'Violeta'],[otherMatch,'Jasmim']] as const) {
    let checks=0;
    const f=await identityFixture(async()=>{checks++;return bindLiveSpeaker(who,who.vault_id,nome);});
    t.after(()=>f.session.stop());
    assert.doesNotMatch(JSON.stringify(f.frames),/Violeta|Jasmim|NomeAntigo/);
    assert.match(f.frames[0].setup.systemInstruction.parts[0].text,/consultar_identidade/);
    for(const [i,pedido] of ['Quem está falando com você?','Qual é o meu perfil ativo?'].entries()){
      const tool=i?'consultar_memoria':'consultar_identidade';
      f.ask(pedido,tool);
      await settle();
      const reply=f.frames.at(-1).toolResponse.functionResponses[0];
      assert.equal(reply.name,tool);
      assert.equal(reply.id,'q'+(i+1));
      assert.equal(reply.response.verificado,true);
      assert.deepEqual(reply.response.identidade,{nome,papel:who.role,reconhecimento:'voz_confirmada'});
      assert.equal(reply.response.memoria,undefined);
      f.emit({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'AA=='}}]}}});
      await settle();
      assert.equal(reply.scheduling,'SILENT');
      assert.equal(f.events.filter(e=>e.type==='identityHint').length,i+1);
      assert(!f.events.some(e=>e.type==='audio'));
      f.emit({serverContent:{outputTranscription:{text:nome},turnComplete:true}});
    }
    assert.equal(checks,2);
    assert.deepEqual(f.calls,{reads:0,actions:0});
    const logs=f.lines.join('');
    assert.match(logs,/verificação concluída.*vínculo confirmado/);
    assert.match(logs,/identidade consultada · confirmada/);
    assert.doesNotMatch(logs,/Violeta|Jasmim/);
    assert.doesNotMatch(logs+JSON.stringify(f.frames),/NomeAntigo|outro-id-local|vault_id|score|0\.98371|MARCADOR_BIO|centroid|voiceHint|samplesCount/);
    f.ask('Quantos perfis cadastrados?','consultar_memoria');
    await settle();
    assert.equal(f.calls.reads,1);
    assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.identidade,undefined);
    f.emit({serverContent:{outputTranscription:{text:'Com certeza, '+nome},turnComplete:true}});
    assert.doesNotMatch(f.lines.join(''),/Violeta|Jasmim/);
  }
});

test('identidade Live · sem ferramenta o Orb recebe a identidade local, sem reproduzir uma resposta sem confirmação',async t=>{
  const f=await identityFixture(async()=>bindLiveSpeaker(ownerMatch,'owner','Violeta'));
  t.after(()=>f.session.stop());
  f.session.beginSpeech();
  f.emit({serverContent:{inputTranscription:{text:'Quem está '}}});
  f.emit({serverContent:{inputTranscription:{text:'falando com você?'},
    modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'AA=='}}]},turnComplete:true}});
  assert(!f.events.some(e=>e.type==='identityHint'));
  f.session.endSpeech(new ArrayBuffer(32044));
  await settle();
  assert(!f.events.some(e=>e.type==='audio'));
  assert.deepEqual(f.events.at(-1),{type:'identityHint',identity:{nome:'Violeta',papel:'owner',reconhecimento:'voz_confirmada'}});
  assert.deepEqual(f.calls,{reads:0,actions:0});
  assert.doesNotMatch(f.lines.join('')+JSON.stringify(f.frames),/Violeta/);
});

test('identidade Live · seleção manual, transcrição divergente e vínculo inválido não identificam a pessoa',async t=>{
  assert.equal(bindLiveSpeaker({...ownerMatch,verified:false},'owner','Violeta'),false);
  assert.equal(bindLiveSpeaker({...otherMatch,vault_id:'owner'},'owner','Violeta'),false);
  assert.equal(bindLiveSpeaker({...otherMatch,vault_id:undefined},'owner','Violeta'),false);
  assert.equal(bindLiveSpeaker({...otherMatch,vault_id:'guest'},'guest','Visitante'),false);
  assert.deepEqual(bindLiveSpeaker(ownerMatch,'owner',''),{nome:'NomeAntigo',papel:'owner',reconhecimento:'voz_confirmada'});
  let manual=true;
  const f=await identityFixture(async()=>manual?true:bindLiveSpeaker(ownerMatch,'owner','Violeta'));
  t.after(()=>f.session.stop());
  f.ask('Quem sou eu?');
  await settle();
  assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.status,'denied');
  manual=false;
  f.ask('Que horas são?','consultar_identidade','Quem sou eu?');
  await until(()=>f.frames.length===3);
  assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.status,'denied');
  assert.doesNotMatch(JSON.stringify(f.frames),/Violeta|NomeAntigo/);
});

test('identidade Live · troca e desconhecido encerram, falha e timeout suspendem sem aceitar resultados atrasados',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const mode of ['troca','desconhecido','falha','timeout']){
    let first=true,release!:(value:LiveVerification)=>void;
    const owner=bindLiveSpeaker(ownerMatch,'owner','Violeta');
    const f=await identityFixture(async()=>{
      if(first) return owner;
      if(mode==='falha') throw Error('MARCADOR_BIO');
      if(mode==='timeout') return new Promise<LiveVerification>(resolve=>{release=resolve;});
      return mode==='troca'?bindLiveSpeaker(otherMatch,'owner','Violeta'):false;
    });
    t.after(()=>f.session.stop());
    f.ask('Quem sou eu?');
    await settle();
    assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.identidade.nome,'Violeta');
    first=false;
    f.events.length=f.frames.length=0;
    f.ask('Qual é meu perfil ativo?','consultar_memoria');
    f.emit({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'AA=='}}]}}});
    if(mode==='timeout') {
      t.mock.timers.tick(6001);
      release(owner);
    }
    await settle();
    assert.equal(f.frames.length,0);
    assert.deepEqual(f.calls,{reads:0,actions:0});
    if (mode==='timeout' || mode==='falha') {
      assert.deepEqual(f.events,[{type:'voiceUnconfirmed',issue:mode==='timeout'?'timeout':'technical'}]);
      first=true;
      f.ask('Qual é meu papel?');
      await settle();
      assert.equal(f.frames.at(-1).toolResponse.functionResponses[0].response.identidade.nome,'Violeta');
    } else {
      assert.deepEqual(f.events,[mode==='troca'?{type:'identity',data:otherMatch.vault_id}:
        {type:'identity',data:'guest',skipRegistration:true},{type:'closed'}]);
      assert.match(f.lines.join(''),/verificação negada.*troca de perfil/);
    }
    assert.doesNotMatch(f.lines.join(''),/Violeta|MARCADOR_BIO|outro-id-local/);
  }
});

test('identidade Live · confirmação pendente do proprietário não atravessa o início de outra fala',async t=>{
  let resolveOwner!:(value:LiveVerification)=>void;
  const delayed=new Promise<LiveVerification>(resolve=>{resolveOwner=resolve});
  let checks=0;
  const f=await identityFixture(async()=>++checks===1?delayed:false);
  t.after(()=>f.session.stop());
  f.ask('Quem está falando com você?');
  f.emit({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'AA=='}}]}}});
  f.ask('Qual é meu perfil ativo?','consultar_memoria');
  resolveOwner(bindLiveSpeaker(ownerMatch,'owner','Violeta'));
  await settle();
  assert.equal(checks,2);
  assert.deepEqual(f.events,[{type:'ready'},{type:'identity',data:'guest',skipRegistration:true},{type:'closed'}]);
  assert.deepEqual(f.calls,{reads:0,actions:0});
  assert.doesNotMatch(JSON.stringify(f.frames),/Violeta|NomeAntigo/);
});

test('isolamento Live encerra a sessão anterior sem devolver áudio nem memória após troca',async()=>{
  for (const match of [false,'outro']) {
    const notices:LiveNotice[]=[];
    const socket=Object.assign(new EventEmitter(),{readyState:1,send:()=>{},close:()=>socket.emit('close',1000)});
    let reads=0;
    const session=new GeminiConversation({
      key:'fake',open:()=>socket as unknown as WebSocket,isolate:true,verify:async()=>match,
      vocabulary:async()=>'',emit:e=>notices.push(e),execute:async()=> 'failed',
      memory:async()=>{reads++;return undefined;},
    });
    const emit=(event:any)=>socket.emit('message',JSON.stringify(event));
    await session.start();
    socket.emit('open');
    emit({setupComplete:{}});
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:'Consulte a memória'},
      modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'AA=='}}]}}});
    emit({toolCall:{functionCalls:[{id:'q',name:'consultar_memoria',args:{pedido:'Consulte a memória'}}]}});
    session.endSpeech(new ArrayBuffer(32044));
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(reads,0);
    assert(!notices.some(n=>n.type==='audio' || n.type==='caption'));
    assert(notices.some(n=>n.type==='identity' && n.data===(match || 'guest')));
    assert.equal(notices.at(-1)?.type,'closed');
  }
});

test('Gemini Live · espera do agente não expira como silêncio, ociosidade volta após resposta',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const socket=Object.assign(new EventEmitter(),{readyState:1,send:()=>{},close:()=>socket.emit('close',1000)});
  const events:LiveNotice[]=[];
  let release!:(status:DesktopResult)=>void;
  const session=new GeminiConversation({
    key:'fake',open:()=>socket as unknown as WebSocket,
    vocabulary:async()=>'',verify:async()=>true,emit:event=>events.push(event),
    execute:async(_goal,_signal,waiting)=>{
      waiting();
      return new Promise<DesktopResult>(resolve=>{release=resolve});
    },
  });
  await session.start();
  socket.emit('open');
  socket.emit('message',JSON.stringify({setupComplete:{}}));
  session.beginSpeech();
  session.endSpeech(new ArrayBuffer(16044));
  socket.emit('message',JSON.stringify({serverContent:{inputTranscription:{text:'teste local'}}}));
  socket.emit('message',JSON.stringify({toolCall:{functionCalls:[
    {id:'waiting',name:'executar_no_computador',args:{pedido:'teste local'}},
  ]}}));
  await new Promise<void>(done=>setImmediate(done));
  assert.equal(events.at(-1)?.type,'limit');
  t.mock.timers.tick(125000);
  assert.equal(events.at(-1)?.type,'limit');
  release('limited');
  await new Promise<void>(done=>setImmediate(done));
  t.mock.timers.tick(120001);
  assert.equal(events.at(-1)?.type,'closed');
});

test('Live · terminal principal, catálogo, autorização, consulta por ID e transcrição opcional',async t=>{
  const lines:string[]=[];
  const original=process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout,'write',(data:any,...args:any[])=>{
    if(typeof data==='string' && data.startsWith('[Live ')) {lines.push(data);return true}
    return (original as any)(data,...args);
  });
  for(const enabled of [false,true]){
    const diagnostics=new OrbDiagnostics();
    diagnostics.set(true);
    diagnostics.liveOutput=enabled;
    const frames:any[]=[], notices:LiveNotice[]=[];
    const socket=Object.assign(new EventEmitter(),{readyState:1,send:(s:string,cb?:()=>void)=>{
      frames.push(JSON.parse(s));cb?.();
    },close:()=>socket.emit('close',1000)});
    const emit=(event:any)=>socket.emit('message',JSON.stringify(event));
    let calls=0;
    const session=new GeminiConversation({
      key:'key-internal',diagnostics,isolate:true,open:()=>socket as unknown as WebSocket,
      vocabulary:async()=>'',verify:async()=>true,emit:event=>notices.push(event),
      canObserve:()=>true,memory:async goal=>queryLiveAtoms([
        {k:'cafe',v:'Prefere café',w:3,t:1,c:'preferencias'},
        {k:'bio',v:'MARCADOR_BIO_PRIVADO',c:'biometria',w:8,t:1,source:'biometric'},
        {k:'proj_a',title:'Projeto: Órbita',c:'projetos',v:'Primeira pista',source:'project_auditor',w:4,t:1},
        {k:'proj_b',title:'orbita',c:'projetos',v:'Segunda pista',source:'project_auditor',w:4,t:1},
        {k:'stack',title:'Stack',c:'projetos',v:'Tecnologias',w:4,t:1},
        {k:'secret',v:'senha falsa 123456',w:10,t:1,c:'comportamento'},
        {k:'lembrar_sempre_importante',title:'Início de sessão',c:'comportamento',
          v:'Resumo reservado à abertura.',pinned:true,w:10,t:1},
        ...[1,2,3].map(i=>({k:'habito'+i,v:'Rotina '+i,w:i,t:i,c:'comportamento' as const})),
      ],'owner',goal,a=>a.k==='lembrar_sempre_importante',()=>false,''),
      execute:async(_goal,_signal,_wait,ctx)=>{
        calls++;
        ctx.event('modelo','provedor modelo');
        ctx.event('rota',ctx.mode);
        ctx.event('decisão','descrever');
        ctx.event('evidência','Painel aberto');
        return 'verified';
      },
    });
    t.after(()=>session.stop());
    await session.start();
    socket.emit('open');
    emit({setupComplete:{}});
    assert.equal('outputAudioTranscription' in frames[0].setup,enabled);
    assert.equal(frames[0].setup.tools[0].functionDeclarations.length,7);
    const responses=()=>frames.flatMap(f=>f.toolResponse?.functionResponses??[]);
    const turn=async(id:string,name:string,text:string,args:any={pedido:text})=>{
      session.beginSpeech();
      emit({serverContent:{inputTranscription:{text,finished:true}}});
      session.endSpeech(new ArrayBuffer(16044));
      emit({toolCall:{functionCalls:[{id,name,args}]}});
      await until(()=>responses().some(r=>r.id===id&&!r.willContinue));
      emit({serverContent:{turnComplete:true}});
      return responses().find(r=>r.id===id&&!r.willContinue).response;
    };
    const read=await turn('a','observar_tela','Descreva a tela');
    session.renderer('áudio.agendado');
    session.renderer('senha arbitrária');
    assert.equal(read.evidencia,'Painel aberto');
    assert.equal(read.disparos,0);
    const receipt=await turn('b','consultar_tarefa','Como ficou?',{pedido:'Como ficou?',tarefa:read.tarefa});
    assert.equal(receipt.tarefa,read.tarefa);
    const memory=await turn('c','consultar_memoria','Como gosto de café?');
    assert.equal(memory.memoria.registros[0].conteudo,'Prefere café');
    const first=await turn('m1','consultar_memoria','Liste os comportamentos');
    assert.equal(first.memoria.total,5);
    assert.equal(first.memoria.compartilhaveis,4);
    assert.equal(first.memoria.registros.length,3);
    assert.equal(first.memoria.proximaPagina,2);
    const second=await turn('m2','consultar_memoria','Próxima página');
    assert.equal(second.memoria.registros.length,1);
    assert.equal(second.memoria.registros[0].conteudo,'Rotina 1');
    assert.equal(second.memoria.proximaPagina,null);
    const title=await turn('m3','consultar_memoria','Título Início da sessão, categoria Comportamento');
    assert.equal(title.status,'verified');
    assert.deepEqual(title.memoria.registros,[{titulo:'Início de sessão',categoria:'Comportamento',
      conteudo:'Resumo reservado à abertura.',pinned:true,prioridade:10,parcial:false,uso:'abertura'}]);
    const empty=await turn('m4','consultar_memoria','Título inexistente na categoria Comportamento');
    assert.equal(empty.memoria.consultaExecutada,true);
    assert.equal(empty.memoria.encontrado,false);
    assert.equal(empty.verificado,false);
    const count=await turn('m5','consultar_memoria','Quantos comportamentos tenho?');
    assert.equal(count.memoria.total,5);
    assert.equal(count.memoria.compartilhaveis,4);
    assert.deepEqual(count.memoria.registros,[]);
    assert.equal(count.verificado,true);
    const profiles=await turn('m6','consultar_memoria','Quantos perfis cadastrados?');
    assert.equal(profiles.memoria.metrica,'perfis_cadastrados');
    assert.equal(profiles.memoria.total,1);
    assert.doesNotMatch(JSON.stringify(profiles),/profileTag|vault_id|diskRevision/);
    const projects=await turn('m7','consultar_memoria','Quantos projetos tenho na memória?');
    assert.equal(projects.memoria.metrica,'projetos_identificados');
    assert.equal(projects.memoria.total,3);
    assert.equal(projects.memoria.projetosIdentificados,1);
    assert.equal(projects.memoria.candidatosAuditoria,1);
    assert.doesNotMatch(JSON.stringify(projects),/Órbita|Primeira pista|Segunda pista/);
    assert.doesNotMatch(JSON.stringify(frames),/123456|lembrar_sempre_importante/);
    assert.match(lines.join(''),/consulta de memória.*elegiveis.*retornados.*metodo.*ids.*ms/);
    assert.doesNotMatch(lines.join(''),/Resumo reservado|Prefere café|lembrar_sempre_importante/);
    assert.equal((await turn('d','executar_no_computador','Leia o texto',{pedido:'Enviar mensagem'})).status,'denied');
    assert.equal((await turn('e','observar_tela','Veja',{pedido:'Veja',extra:true})).status,'denied');
    assert.equal(calls,1);
    emit({serverContent:{outputTranscription:{text:'Resposta exclusiva'},turnComplete:true}});
    assert.equal(lines.some(s=>s.includes('Resposta exclusiva')),enabled);
    assert(!notices.some(n=>JSON.stringify(n).includes('Resposta exclusiva')));
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:'minha senha é '}}});
    emit({serverContent:{inputTranscription:{text:'ultrassecreto'},outputTranscription:{text:'ultrassecreto'},turnComplete:true}});
    diagnostics.set(false);
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:'frase sem diagnóstico'},turnComplete:true}});
    session.stop();
    const log=lines.join('');
    assert.match(log,/turno 1 tarefa .*ms retorno escrito no WebSocket/);
    for(const marker of ['Descreva a tela','provedor modelo','Painel aberto','áudio.agendado','fim verified','fim denied','sessão encerrada'])
      assert(log.includes(marker),marker);
    assert.doesNotMatch(log,/ultrassecreto|123456|key-internal|frase sem diagnóstico|inlineData|audio\/pcm|senha arbitrária/);
    assert.doesNotMatch(log+JSON.stringify(frames),/MARCADOR_BIO_PRIVADO|centroid|samplesCount|voiceHint|lastScore/);
    lines.length=0;
  }
});

test('Live · estado no meio da tarefa, cancelamento e correção invalidam plano e autorização antiga',async()=>{
  const sent:Reply[]=[];
  let calls=0;
  let task!:TaskContext;
  const bridge=new LiveCoordinator({
    execute:async(_,signal,_wait,ctx)=>{
      calls++;task=ctx;
      ctx.event('pedido','click');
      ctx.event('aprovação','Enviar');
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve('cancelled')));
    },
  },r=>sent.push(r),()=>{},()=>{});
  for(const op of ['cancelar_tarefa','executar_no_computador']){
    const id='job-'+op;
    const run=bridge.dispatch(id,'executar_no_computador',{pedido:'Envie'},1,async()=>'Envie');
    await until(()=>sent.some(r=>r.id===id && r.response.status==='approval'));
    const tarefa=sent.at(-1)!.response.tarefa;
    bridge.pause();
    await bridge.dispatch('status','consultar_tarefa',{pedido:'Como está?',tarefa},2,async()=>'Como está?');
    const status=sent.at(-1)!;
    assert.equal(status.response.status,'approval');
    assert.equal(status.response.disparos,0);
    assert.equal(status.response.verificado,false);
    await assert.rejects(task.checkpoint(),/stale-frame/);
    bridge.pause();
    const hold=assert.rejects(task.checkpoint());
    const args=op==='cancelar_tarefa'?{pedido:'Pare',tarefa}:{pedido:'Não, abra o outro perfil'};
    await bridge.dispatch('correction',op,args,3,async()=>args.pedido);
    await hold;
    await run;
    const final=sent.filter(r=>r.id===id&&!r.willContinue);
    assert.equal(final.length,1);
    assert.equal(final[0].response.status,'cancelled');
    assert.deepEqual(final[0].response.executado,[]);
  }
  assert.equal(calls,2);
});

test('Live · falha concreta, aprovação negada e sucesso sem evidência não confirmam nada',async()=>{
  const sent:Reply[]=[];
  const bridge=new LiveCoordinator({
    execute:async(goal,_signal,_wait,ctx)=>{
      ctx.event('pedido','click');
      if(goal==='negar') {ctx.event('aprovação','Enviar');return 'denied'}
      if(goal==='falhar'){ctx.event('motivo','Janela mudou');return 'failed'}
      if(goal==='consulta'){assert.equal(ctx.mode,'project');ctx.event('evidência','Função encontrada')}
      return 'verified';
    },
  },r=>sent.push(r),()=>{},()=>{});
  for(const pedido of ['negar','falhar','incerto','consulta']){
    await bridge.dispatch(pedido,pedido==='consulta'?'consultar_projeto':'executar_no_computador',{pedido},1,async()=>pedido);
  }
  const results=sent.filter(r=>!r.willContinue).map(r=>r.response);
  assert.deepEqual(results.map(r=>r.status),['denied','failed','unverified','verified']);
  assert.equal(results[1].motivo,'Janela mudou');
  assert(results.every(r=>r.disparos===0));
});

async function until(check:()=>boolean) {
  for(let i=0;i<200;i++) { if(check()) return; await sleep(10); }
  assert.fail('Evento Live esperado não chegou');
}
for (const model of ['gemini-3.8-live','gemini-4-live'])
test(model+' · servidor local, áudio simultâneo, VAD, delegação, limite, retomada e parada', async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const address=server.address();
  assert(address && typeof address!=='string');
  const sockets:WebSocket[]=[], frames:any[]=[], events:LiveNotice[]=[];
  const send=(event:object)=>sockets.at(-1)!.send(JSON.stringify(event));
  server.on('connection',socket=>{
    sockets.push(socket);
    socket.on('message',bytes=>{
      const frame=JSON.parse(bytes.toString());
      frames.push(frame);
      if(frame.setup) socket.send(JSON.stringify({setupComplete:{}}));
    });
  });
  let calls=0,owner=true,aborted=false;
  let resolve!:(result:DesktopResult)=>void;
  const session=new GeminiConversation({
    model,key:'fake-secret',open:(url,key)=>{
      assert.equal(key,'fake-secret');
      assert(!url.includes(key));
      return new WebSocket('ws://127.0.0.1:'+address.port);
    },
    vocabulary:async()=>'["Meu aplicativo"]',
    emit:e=>events.push(e),
    verify:async()=>owner,
    execute:async(goal,signal,wait,task)=>{
      calls++;
      assert.equal(goal,'comando local privado');
      signal.addEventListener('abort',()=>{aborted=true;resolve('cancelled')});
      task.event('pedido','click');
      task.event('disparo','cliquei no alvo');
      task.event('evidência','Janela visível');
      wait();wait();
      return new Promise<DesktopResult>(done=>{resolve=done});
    },
  });
  t.after(()=>{session.stop();for(const ws of sockets) ws.terminate();server.close()});
  await session.start();
  await until(()=>events.some(e=>e.type==='ready'));
  const setup=frames[0].setup;
  assert.equal(setup.model,'models/'+model);
  assert.deepEqual(setup.generationConfig,{responseModalities:['AUDIO']});
  assert.ok(setup.tools[0].functionDeclarations.every((f:any)=>f.behavior==='NON_BLOCKING'));
  assert.equal(setup.tools[0].functionDeclarations[0].behavior,'NON_BLOCKING');
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.disabled,false);
  assert.match(JSON.stringify(setup.systemInstruction),/Meu aplicativo/);
  assert.equal(setup.outputAudioTranscription,undefined);
  assert(!setup.tools[0].functionDeclarations.some((d:any)=>['consultar_memoria','observar_tela'].includes(d.name)));
  const call=(id:string)=>send({toolCall:{functionCalls:[{id,name:'executar_no_computador',args:{pedido:'comando local privado'}}]}});
  const allResponses=()=>frames.flatMap(f=>f.toolResponse?.functionResponses||[]);
  const responses=()=>allResponses().filter(r=>r.willContinue===false);
  const transcript=()=>send({serverContent:{inputTranscription:{text:'comando local privado'}}});
  const speech=()=>{
    session.beginSpeech();transcript();session.pcm(new ArrayBuffer(3200));session.endSpeech(new ArrayBuffer(16044));
  };
  owner=false; speech(); call('guest');
  await until(()=>responses().length===1);
  assert.equal(responses()[0].response.status,'denied');
  assert.equal(calls,0);
  owner=true; session.beginSpeech();transcript();
  call('one');call('one');
  await sleep(50);
  assert.equal(calls,0);
  session.endSpeech(new ArrayBuffer(16044));
  await until(()=>calls===1);
  assert.equal(events.filter(e=>e.type==='limit').length,1);
  session.pcm(new ArrayBuffer(1600));
  send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AAAA'}}]}}});
  send({serverContent:{interrupted:true,inputTranscription:{text:'outra fala'}}});
  await until(()=>events.some(e=>e.type==='interrupted'));
  assert(events.some(e=>e.type==='audio'));
  assert(events.some(e=>e.type==='caption'));
  assert.equal(responses().length,1);
  resolve('unverified');
  await until(()=>responses().length===2);
  const first=responses()[1];
  assert.equal(first.response.status,'unverified');
  assert.equal(first.response.verificado,false);
  assert.equal(first.response.disparos,1);
  assert.equal(first.id,'one');
  const progress=allResponses().filter(r=>r.id==='one'&&r.willContinue);
  assert(progress.length>=2 && progress.every(r=>r.scheduling==='SILENT' && r.response.tarefa===first.response.tarefa));
  assert.equal(responses()[1].scheduling,'WHEN_IDLE');
  assert.equal(frames.filter(f=>f.realtimeInput).length,2);
  assert.equal(frames[1].realtimeInput.audio.mimeType,'audio/pcm;rate=16000');
  send({sessionResumptionUpdate:{resumable:true,newHandle:'resume'}});
  send({goAway:{timeLeft:'2s'}});
  await until(()=>events.filter(e=>e.type==='ready').length===2);
  assert.equal(frames.at(-1).setup.sessionResumption.handle,'resume');
  assert.equal(frames.at(-1).setup.model,setup.model);
  speech();call('one');call('two');
  await until(()=>calls===2);
  resolve('verified');
  await until(()=>responses().length===3);
  assert.equal(responses()[2].id,'two');
  const receipt=responses()[2].response;
  assert.equal(receipt.status,'verified');
  assert.equal(receipt.verificado,true);
  assert.equal(receipt.evidencia,'Janela visível');
  assert.deepEqual(receipt.executado,['cliquei no alvo']);
  assert.equal(receipt.restante,'');
  assert.notEqual(receipt.tarefa,first.response.tarefa);
  assert.doesNotMatch(JSON.stringify(frames),/fake-secret|privado|image|outra fala/);
  speech();call('three');
  await until(()=>calls===3);
  session.stop();
  assert(aborted);
  await until(()=>sockets.every(s=>s.readyState===WebSocket.CLOSED));
  assert.equal(events.at(-1)?.type,'closed');
  assert.equal(responses().length,3);
});

test('Gemini Live · disconnect, fresh vocabulary and no audio replay on reconnect',async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const address=server.address();
  assert(address && typeof address!=='string');
  const frames:any[]=[],events:LiveNotice[]=[];
  let allowed=true;
  server.on('connection',socket=>socket.on('message',data=>{
    const frame=JSON.parse(data.toString());
    frames.push(frame);
    if(frame.setup) socket.send(JSON.stringify({setupComplete:{}}));
    if(frame.realtimeInput) {allowed=false; socket.terminate();}
  }));
  const session=new GeminiConversation({
    key:'test',open:()=>new WebSocket('ws://127.0.0.1:'+address.port),
    emit:event=>events.push(event),verify:async()=>false,execute:async()=> 'failed',
    vocabulary:async()=>allowed?'["NomePrivado"]':'',
  });
  t.after(()=>{session.stop();for(const ws of server.clients) ws.terminate(); server.close()});
  await session.start();
  await until(()=>events.some(e=>e.type==='ready'));
  session.pcm(new ArrayBuffer(3200));
  await until(()=>events.some(e=>e.type==='reconnecting'));
  session.pcm(new ArrayBuffer(3200));
  await until(()=>events.filter(e=>e.type==='ready').length===2);
  assert.equal(frames.length,3);
  assert.match(JSON.stringify(frames[0]),/NomePrivado/);
  assert.doesNotMatch(JSON.stringify(frames[2]),/NomePrivado/);
});
