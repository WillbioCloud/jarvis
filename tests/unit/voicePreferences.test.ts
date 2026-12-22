import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { voicePreferences, speakerChecks } from '../../electron/voicePreferences';
import { executeModeAwareStt } from '../../electron/ambientSttTracker';
import { JarvisStreamService } from '../../src/services/geminiStream';
import { GUEST_ALLOWED_TOOLS } from '../../electron/speakerPermissions';

async function run() {
  assert.equal(process.permission?.has('net'),false);
  const dir = fs.mkdtempSync(path.resolve('node_modules/.cache/voice-test-'));
  const env = {GROQ_API_KEY:'mock'};
  try {
    const prefs = voicePreferences(dir,env);
    assert.equal(prefs.read().requireBiometrics,true);
    prefs.save({stt:'groq',tts:'pocket'});
    prefs.save({requireBiometrics:false});
    assert.deepEqual(voicePreferences(dir,env).read(),prefs.read());
    assert.equal(prefs.read().tts,'pocket');
    assert.equal(prefs.read().stt,'groq');
    assert.throws(()=>prefs.save({stt:'cloudflare'}));
    assert.deepEqual(fs.readdirSync(dir),['voice-preferences.json']);
    fs.unlinkSync(path.join(dir,'voice-preferences.json'));
  } finally { fs.rmdirSync(dir); }

  const calls:string[] = [];
  for (const selected of ['groq','cloudflare','local'] as const) {
    const result = await executeModeAwareStt(new ArrayBuffer(32), {
      mode:'active', selected, allowCloudSttFallback:true, hasGroqKey:true,
      tryGroq:async()=>{ calls.push('groq'); return {ok:false,text:'',reason:'sem_chave'}; },
      tryCloudflare:async()=>{ calls.push('cloudflare'); return {ok:false,text:'',reason:'sem_chave'}; },
      tryWhisperLocal:async()=>{ calls.push('local'); return {success:false}; },
    });
    assert.equal(result.sttRes.ok,false);
  }
  assert.deepEqual(calls,['groq','cloudflare','local']);
  assert.deepEqual(speakerChecks(false,{passiveSpeakerCheck:true}),{skipSpeakerAuth:true,passiveSpeakerCheck:false});
  assert.deepEqual(speakerChecks(true,{skipSpeakerAuth:true,passiveSpeakerCheck:true}),{skipSpeakerAuth:true,passiveSpeakerCheck:true});
  assert.equal(speakerChecks(true).skipSpeakerAuth,false);

  const service = new JarvisStreamService();
  const internal = service as any;
  internal.speakTextFallback = async () => true;
  let required = true, approved = false, checks = 0, models = 0, dialogs = 0;
  const launches:string[] = [];
  let receipt = {ok:false,verified:false,message:'Janela não encontrada.'};
  Object.assign(globalThis,{window:{electronAPI:{
    voicePreferences: async()=>({requireBiometrics:required,stt:'local'}),
    voiceVerify: async()=>{checks++;return {verified:true};},
    voiceStatus: async()=>{checks++;return {ownerEnrolled:true};},
    approveVoiceLocal: async()=>{dialogs++; return approved;},
    localAction: async(action:any)=>{launches.push(action.appName);return receipt;},
    completeModel: async({messages}:any)=>{models++;assert.equal(messages.length,2);return {text:'Olá, senhor.'};},
  }}});
  const replies:string[]=[];
  const cb = {onComplete:(text:string)=>replies.push(text), onError:(msg:string|Error)=>{throw Error(String(msg));}};
  const ask = async(text:string,manualSession=required) => {
    const count = replies.length;
    await service.streamAudioQuery(null,cb,{manualSession,text,auth:{verified:true,role:'owner',speaker:'owner'}});
    assert.equal(replies.length,count+1);
    return replies.at(-1)!;
  };
  const query='abre o Chrome, abre o Instagram e vai no meu perfil';
  for (const text of [query,'Inicie o Editor e abra o Calendário e depois mostre o painel']) {
    launches.length=0;
    await service.streamQuery(text,cb,undefined,'hud');
    assert.equal(launches.length,1);
    assert.match(replies.at(-1)!,/Parei na etapa 1\/3.*Janela não encontrada.*\nPendentes/);
    assert.doesNotMatch(replies.at(-1)!,/concluí|sucesso|abri /i);
  }
  launches.length=0;
  receipt = {ok:true,verified:false,message:'Abri tudo.'};
  assert.match(await ask(query),/Parei na etapa 1\/3/);
  assert.deepEqual(launches,['Chrome']);
  assert.doesNotMatch(replies.at(-1)!,/Abri tudo/);
  const baseline=checks;
  required=false;
  assert.match(await ask('Que horas são?'),/^(São|É) /);
  assert.match(await ask('Olá, tudo bem?'),/Olá/);
  assert.match(await ask('Leia minhas notas'),/HUD/);
  assert.match(await ask('Abre o Editor'),/HUD/);
  await ask('Confirmo');
  assert.equal(dialogs,1);
  assert.deepEqual(launches,['Chrome']);
  assert.equal(models,1);
  assert.equal(checks,baseline);
  assert.equal(internal.lastSpeakerVerification.verified,false);
  assert.equal(GUEST_ALLOWED_TOOLS.has('read_file'),false);
  approved=true;
  await ask('Abre o Editor');
  assert.equal(dialogs,2);
  assert.deepEqual(launches,['Chrome','Editor']);
  assert.equal(internal.lastSpeakerVerification.verified,false);
  await ask('Abre o Editor',true);
  assert.equal(dialogs,2);
  assert.equal(internal.lastSpeakerVerification.role,'owner');
  assert.equal(checks,baseline);
  assert.deepEqual(launches,['Chrome','Editor','Editor']);
  required=true;
  await ask('Abre o Editor');
  assert.equal(dialogs,2);
  assert.equal(launches.length,4);
  console.log('OK · preferências persistentes, STT sem troca, voz sem privilégios e sequências verificadas');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
