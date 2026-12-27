// The HUD is a React portal of the Orb. Reuse its final, public message in
// memory only. No IPC, persistent history, provider errors or profile names.
export type HudResult={message:string;error:boolean};
const listeners=new Set<(result:HudResult)=>void>();
export function onHudResult(listener:(result:HudResult)=>void) {
  listeners.add(listener);
  return ()=>{listeners.delete(listener)};
}
export function hudResult(message:string,error=false) {
  for (const listener of listeners) listener({message,error});
  return message;
}
