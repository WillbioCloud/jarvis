import { useEffect, useMemo, useState } from 'react';
import { memoryCompressor as memory } from '../services/memoryCompressor';
import { vaults } from '../services/vaults';

export function useMemoryInventory() {
  const [generation,refresh]=useState(0);
  const snapshot=useMemo(()=>memory.inventory(),[generation,vaults.active,vaults.items.length]);
  useEffect(()=>{
    const update=()=>refresh(n=>n+1);
    const unsubscribe=memory.subscribe(update);
    const expiry=snapshot.version.validUntil;
    const timer=Number.isFinite(expiry) ? setTimeout(update,Math.min(2147483647,Math.max(0,expiry-Date.now()))) : undefined;
    if (memory.isLoaded && !memory.current(snapshot.version)) update();
    return ()=>{unsubscribe();clearTimeout(timer);};
  },[snapshot]);
  return snapshot;
}
