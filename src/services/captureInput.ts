// Inspect the actual track after permission is granted. Never log device IDs
// or labels (Bluetooth devices can include a person's name).
export function isPlaybackInput(label:string) {
  const s=label.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[-_ ]+/g,' ');
  return /stereo ?mix|mixagem (?:de )?estereo|mezcla estereo|what (?:u|you) hear|wave ?out mix|loop ?back|monitor of|monitor de |cable output|vb audio|voicemeeter|virtual (?:audio|cable)|soundflower|blackhole/.test(s);
}

export async function openMicrophone(ambient=false,current=()=>true) {
  const stream=await navigator.mediaDevices.getUserMedia({
    audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:ambient},video:false,
  });
  try {
    // Permission can resolve after cancellation and even after another open.
    // Stop that stale track before returning control to the recorder.
    if (!current()) throw Error('Captura cancelada.');
    const tracks=stream.getTracks();
    const track=tracks[0];
    const settings=track?.getSettings?.();
    if (tracks.length!==1 || track.kind && track.kind!=='audio' || settings?.displaySurface ||
        isPlaybackInput(track.label||'')) {
      throw Error('Entrada de reprodução bloqueada. Selecione um microfone no Windows.');
    }
    console.info('[Áudio] Entrada', {modo:ambient?'ambiente':'microfone',
      rota:/microphone|microfone|headset/i.test(track.label||'')?'microfone declarado':'não identificada',
      padrao:settings?.deviceId==='default',hz:settings?.sampleRate,canais:settings?.channelCount,
      eco:settings?.echoCancellation,nativa:settings?.noiseSuppression,agc:settings?.autoGainControl});
    return stream;
  } catch(error) {
    stream.getTracks().forEach(t=>t.stop());
    throw error;
  }
}

// Same 400 ms minimum as the Live WAV check, excluding pre-roll and trailing
// silence. This is a capture guard, never a positive biometric decision.
export const MIN_VOICE_MS=400;
export function enoughSpeech(ms:number) {
  return Number.isFinite(ms) && ms>=MIN_VOICE_MS;
}

// The public blob always contains the original WAV. Only speech recognition
// may request the paired signal, never enrollment, approval or verification.
export const transcriptionAudio=new WeakMap<Blob,ArrayBuffer>();
