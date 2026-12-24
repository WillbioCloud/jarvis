import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Reading } from '../../electron/engines/orbUsage';
import css from './orbUsage.css?inline';

function band(value:Reading) {
  if (value.blocked) return 'blocked';
  const p=value.percent;
  if (value.scope==='balance') return 'balance';
  return p===undefined ? value.detail : p<=10 ? 'critical' : p<=20 ? 'low' : 'normal';
}

export function OrbUsageCapsule() {
  const [host,setHost]=useState<HTMLElement>();
  const [value,setValue]=useState<Reading>();
  const [leaving,setLeaving]=useState(false);
  useEffect(()=>{
    const api=window.electronAPI;
    if (!api?.orbUsage || !api.onOrbUsage) return;
    const seen=new Map<string,string>();
    let popup:Window|null=null;
    let revision=0;
    let hide:number, close:number, settle:number;
    const dispose=()=>{
      clearTimeout(hide);
      clearTimeout(close);
      setHost(undefined);
      popup?.close();
      popup=null;
    };
    const apply=(next:Reading|null)=>{
      if (!next) {
        seen.clear();
        dispose();
        return;
      }
      const key=next.provider+'/'+(next.scope??'');
      const level=band(next);
      const alert=seen.get(key)!==level || !!next.blocked;
      if (!popup || popup.closed) {
        if (!alert || next.scope==='pending') return;
        popup=window.open('about:blank','jarvis-usage');
        if (!popup) return;
        const doc=popup.document;
        const style=doc.createElement('style');
        style.textContent=css;
        doc.head.append(style);
        setHost(doc.body);
      }
      seen.set(key,level);
      setValue(next);
      if (!alert && hide) return;
      clearTimeout(hide);
      clearTimeout(close);
      setLeaving(false);
      if (next.blocked) {
        hide=0;
        return;
      }
      hide=window.setTimeout(()=>{
        setLeaving(true);
        close=window.setTimeout(dispose,window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:660);
      },4200);
    };
    const refresh=()=>{
      clearTimeout(settle);
      seen.clear();
      const id=++revision;
      void api.orbUsage!().then(v=>{if (revision===id) apply(v);}).catch(()=>{});
    };
    const off=api.onOrbUsage(next=>{
      revision++;
      clearTimeout(settle);
      // Collapse rapid STT → LLM → TTS changes into one stable surface.
      if (!next || next.blocked) apply(next);
      else settle=window.setTimeout(()=>apply(next),150);
    });
    const reopen=api.onOrbReopened?.(refresh);
    refresh();
    return ()=>{
      revision++;
      off();
      reopen?.();
      clearTimeout(settle);
      dispose();
    };
  },[]);
  if (!host || !value) return null;
  const p=value.percent;
  const color=value.blocked?'#ff7377':p===undefined?'#b6bac4':p<10?'#ff7377':p<=20?'#ffd166':'#53df9b';
  return createPortal(
    <div className="usage" data-leaving={leaving} role="status">
      <div className="line">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="#ffffff38" strokeWidth="2"/>
          {p!==undefined && !value.blocked ?
            <circle cx="8" cy="8" r="6" pathLength="100" stroke={color} strokeWidth="2"
              strokeLinecap="round" strokeDasharray={p+' 100'} transform="rotate(-90 8 8)"/> :
            <path d={value.blocked?'M5 8h6':'M6 8h.1M10 8h.1'} stroke={color} strokeWidth="2" strokeLinecap="round"/>}
        </svg>
        <strong>{value.provider}</strong><span>·</span>{value.detail}
      </div>
    </div>,host);
}
