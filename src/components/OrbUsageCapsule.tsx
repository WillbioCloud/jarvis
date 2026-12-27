import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Reading } from '../../electron/engines/orbUsage';
import css from './orbUsage.css?inline';
import {onHudResult,type HudResult} from '../services/hudResult';

function band(value:Reading) {
  if (value.blocked) return 'blocked';
  const p=value.percent;
  if (value.scope==='balance') return 'balance';
  return p===undefined ? value.detail : p<=10 ? 'critical' : p<=20 ? 'low' : 'normal';
}

export function OrbUsageCapsule() {
  const [host,setHost]=useState<HTMLElement>();
  const [value,setValue]=useState<Reading>();
  const [notice,setNotice]=useState<HudResult>();
  const [leaving,setLeaving]=useState(false);
  useEffect(()=>{
    const api=window.electronAPI;
    const seen=new Map<string,string>();
    let popup:Window|null=null;
    let revision=0;
    let hide:number, close:number, settle:number;
    let group:number,showing=false,latest:Reading|null=null;
    const dispose=()=>{
      clearTimeout(hide);
      clearTimeout(close);
      setHost(undefined);
      setNotice(undefined);
      popup?.close();
      popup=null;
    };
    const open=()=>{
      if (!popup || popup.closed) {
        popup=window.open('about:blank','jarvis-usage');
        if (!popup) return false;
        const doc=popup.document;
        const style=doc.createElement('style');
        style.textContent=css;
        doc.head.append(style);
        setHost(doc.body);
      }
      return true;
    };
    const retract=()=>{
      setLeaving(true);
      close=window.setTimeout(dispose,window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:660);
    };
    const apply=(next:Reading|null)=>{
      latest=next;
      if (showing) return;
      if (!next) {
        seen.clear();
        dispose();
        return;
      }
      const key=next.provider+'/'+(next.scope??'');
      const level=band(next);
      const alert=seen.get(key)!==level || !!next.blocked;
      if ((!popup || popup.closed) && (!alert || next.scope==='pending' || !open())) return;
      setNotice(undefined);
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
      hide=window.setTimeout(retract,4200);
    };
    // One non-focusable window. Coalesce rapid saves and restore the quota
    // if it was visible or changed during the temporary HUD message.
    let restore=false;
    const unsubscribe=onHudResult(result=>{
      clearTimeout(group);
      group=window.setTimeout(()=>{
        if (!showing) restore=!!popup && !popup.closed;
        if (!open()) return;
        showing=true;
        clearTimeout(hide);
        clearTimeout(close);
        setLeaving(false);
        setNotice(result);
        hide=window.setTimeout(()=>{
          showing=false;
          hide=0;
          if (latest && (restore || latest.blocked || seen.get(latest.provider+'/'+(latest.scope??''))!==band(latest))) {
            setNotice(undefined);
            apply(latest);
          } else {
            retract();
          }
        },3400);
      },180);
    });
    const refresh=()=>{
      clearTimeout(settle);
      seen.clear();
      const id=++revision;
      void api?.orbUsage?.().then(v=>{if (revision===id) apply(v);}).catch(()=>{});
    };
    const off=api?.onOrbUsage?.(next=>{
      revision++;
      clearTimeout(settle);
      // Collapse rapid STT → LLM → TTS changes into one stable surface.
      if (!next || next.blocked) apply(next);
      else settle=window.setTimeout(()=>apply(next),150);
    });
    const reopen=api?.onOrbReopened?.(refresh);
    refresh();
    return ()=>{
      revision++;
      off?.();
      unsubscribe();
      clearTimeout(group);
      reopen?.();
      clearTimeout(settle);
      dispose();
    };
  },[]);
  if (!host) return null;
  if (notice) return createPortal(
    <div key="settings" className="usage" data-leaving={leaving} role="status">
      <div className="line">
        <span aria-hidden="true" style={{color:notice.error?'#ff7377':'#53df9b'}}>{notice.error?'!':'✓'}</span>
        <span className="message">{notice.message}</span>
      </div>
    </div>,host);
  if (!value) return null;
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
