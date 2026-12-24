export type Vocabulary = (google: boolean) => Promise<string>;

// Only short lexical hints. No paths, command lines, UIA values or free-form instructions.
export function vocabularySource(
  allowed: () => boolean,
  apps: () => Promise<{name:string}[]>,
  titles: () => Promise<string[]>,
): Vocabulary {
  async function bounded<T>(read:()=>Promise<T[]>):Promise<T[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([read(),new Promise<T[]>(resolve=>{
        timer=setTimeout(()=>resolve([]),1600);
      })]);
    } catch { return []; }
    finally { clearTimeout(timer); }
  }
  return async google=>{
    const share=allowed();
    if (google && !share) return '';
    const [installed,open]=await Promise.all([bounded(apps),share ? bounded(titles) : []]);
    const consent=share && allowed();
    if (google && !consent) return '';
    const terms=new Set<string>();
    function collect(values:string[],limit:number) {
      for (const value of values) {
        if (typeof value!=='string' || /[@\\\/=<>]|(?:senha|password|token|secret|bearer|api.key)|\d{5}|[\w-]{25}/i.test(value)) continue;
        for (const fragment of value.split(/\s+[-|–—]\s+/)) {
          const name=fragment.normalize('NFC').replace(/[^\p{L}\p{N} .+#-]/gu,' ').replace(/\s+/g,' ').trim();
          if (name.length<2 || name.length>44 || name.split(' ').length>4) continue;
          if (JSON.stringify([...terms,name]).length>limit) return;
          terms.add(name);
        }
      }
    }
    if(consent) collect(open,190);
    collect(installed.map(a=>a.name),360);
    return terms.size ? JSON.stringify([...terms]) : '';
  };
}
