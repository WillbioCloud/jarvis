import fs from 'node:fs';
import path from 'node:path';

export const sttLabels = { local: 'Whisper local', groq: 'Groq', cloudflare: 'Cloudflare' };
export type VoicePreferences = {
  rnnoise: boolean;
  requireBiometrics: boolean;
  stt: keyof typeof sttLabels;
  tts: 'profiles' | 'pocket';
};
export type VoiceSettings = VoicePreferences & { available: Record<VoicePreferences['stt'], boolean> };

export function voicePreferences(directory: string, env = process.env) {
  const file = path.join(directory, 'voice-preferences.json');
  const available = () => ({
    local: env.LOCAL_STT_PRIORITY !== 'false',
    groq: Boolean(env.GROQ_API_KEY?.trim()),
    cloudflare: Boolean(env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()),
  });
  let current: VoicePreferences = { rnnoise:false, requireBiometrics: true, stt: 'local', tts: 'profiles' };
  function validate(value: VoicePreferences): VoicePreferences {
    if (typeof value?.requireBiometrics !== 'boolean' || typeof value.stt !== 'string' ||
        !Object.prototype.hasOwnProperty.call(sttLabels, value.stt) ||
        !['profiles','pocket'].includes(value.tts)) throw Error('Preferências de voz inválidas.');
    if (value.rnnoise!==undefined && typeof value.rnnoise!=='boolean') throw Error('Opção de áudio inválida.');
    return { rnnoise:value.rnnoise===true, requireBiometrics: value.requireBiometrics, stt: value.stt, tts: value.tts };
  }
  if (fs.existsSync(file)) {
    try { current = validate(JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch { console.warn('[Voz] Preferências ilegíveis. Verificação ativa e STT local.'); }
  }
  const read = (): VoiceSettings => ({ ...current, available: available() });
  return { read, save(patch: Partial<VoicePreferences>) {
    const next = validate({ ...current, ...patch });
    if (next.stt !== current.stt && !available()[next.stt]) throw Error('Provedor indisponível.');
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    current = next;
    return read();
  }};
}

export function speakerChecks(required: boolean, hints?: { skipSpeakerAuth?: boolean; passiveSpeakerCheck?: boolean }) {
  return {
    skipSpeakerAuth: !required || Boolean(hints?.skipSpeakerAuth),
    passiveSpeakerCheck: required && Boolean(hints?.passiveSpeakerCheck),
  };
}
