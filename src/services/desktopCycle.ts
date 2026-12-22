import { isUiRequest, literalPlan, norm, safeRequest, stopRequest, validatePlan } from '../../electron/uiPlan';
import { callPlan, desktopRequest, directUrl, parseCall, requestedChromeProfile, requestedSite, stepCall, uiTools, webUrl, type UiCall, type UiResult } from '../../electron/uiTools';
import type { ElectronAPI } from '../types/electron';
import { memoryCompressor } from './memoryCompressor';
import { toolRegistry } from './toolRegistry';
import { vaults } from './vaults';

export type DesktopContext = {chrome?:boolean;profile?:string; next?:string};
const failed=(message='Não consegui verificar a ação, senhor.'):UiResult=>({ok:false,verified:false,message});
const accountKey=(site:string)=>'pref_user_site_'+site;
const username=/^@?([\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,62})$/u;
function profileUrl(host:string,value:string){
  const url=webUrl(value);
  if(url?.protocol==='https:' && url.hostname.replace(/^www\./,'')===host && url.pathname!=='/')return url.href;
  const handle=value.match(username)?.[1];
  if(handle)return 'https://'+host+'/'+encodeURIComponent(handle);
}

async function proposal(query:string,api:ElectronAPI):Promise<UiCall|null>{
  const plan=validatePlan(query,literalPlan(query));
  if(plan?.steps.length===1)return stepCall(plan.steps[0],plan.window);
  if(!api.completeModel)return null;
  // Only the user's request enters the router. Window names, page content and
  // observations remain local, outside model history and ACTION tag parsing.
  try {
    const schema=uiTools.map(t=>t.name+'('+Object.keys(t.argsSchema.properties).join(',')+')').join(', ');
    const res=await api.completeModel({route:'chat',role:'router',desktopTools:true,maxTokens:210,messages:[
      {role:'system',content:'Chame uma única ferramenta solicitada. Se não houver suporte, retorne JSON {"name":"...","args":{...}} ou null. Use apenas trechos literais do pedido. Não invente texto, alvos ou janelas. Ferramentas: '+schema},
      {role:'user',content:query},
    ]});
    if(res.error||res.truncated||res.interrupted)return null;
    const call=parseCall(res.toolCall??JSON.parse(res.text||'null'));
    if(call && callPlan(query,call))return call;
  } catch { /* A rejected proposal never triggers an alternative write. */ }
  return null;
}

export class DesktopCycle {
  private pending?:{site:string;query:string;profile?:string;expires:number;vault:typeof vaults.active};
  reset(){this.pending=undefined;}

  async run(raw:string,api:ElectronAPI,owner:boolean,current:()=>boolean,
      notify:((name:string,args:Record<string,string>)=>void)|undefined,ctx:DesktopContext={}):Promise<UiResult|null>{
    let query=raw.trim();
    if(stopRequest.test(query)){
      this.reset();
      api.stopUiTask?.();
      return failed('Parei, senhor.');
    }
    const pending=this.pending;
    this.reset();
    if(owner && pending && pending.vault===vaults.active && pending.expires>Date.now() && current()){
      const answer=query.replace(/^(?:meu usu[aá]rio (?:é|e)|meu perfil (?:é|e))\s+/i,'');
      const target=requestedSite(pending.query);
      if(target && !isUiRequest(query) && !/^(sim|nao|ok|obrigad[oa]|confirmo|cancelar?)$/i.test(norm(answer)) && profileUrl(target.host,answer)){
        memoryCompressor.upsertAtom(accountKey(pending.site),answer,9,'preferencias','Perfil em '+pending.site,[],{source:'explicit'});
        query=pending.query;
        ctx.profile=pending.profile;
      }
    }
    const site=requestedSite(query);
    let url=directUrl(query);
    const profile=requestedChromeProfile(query,ctx.chrome===true);
    if(!desktopRequest(query) && !profile)return null;
    if(!owner)return failed('Essa ação exige o perfil do proprietário, senhor.');
    if(!safeRequest(query))return failed('Preciso de uma instrução inequívoca sem dados protegidos, senhor.');
    if(!api.beginUiTask || !api.executeUiTask)return failed('O executor de janelas do Windows está indisponível, senhor.');
    if(site){
      await memoryCompressor.ready;
      if(!current())return failed();
      const atoms=memoryCompressor.getAllAtoms();
      const value=atoms.find(a=>a.k===accountKey(site.site))?.v ||
        atoms.filter(a=>a.source==='explicit' && norm(a.v).split(/\s+/).includes(site.site))
          .map(a=>a.v.match(/(?:^|\s)@([\w.-]+)/)?.[1]).find(Boolean);
      url=value && profileUrl(site.host,value);
      if(!url){
        this.pending={site:site.site,query,profile:ctx.profile,expires:Date.now()+90000,vault:vaults.active};
        return failed('Qual é seu @usuário ou URL do perfil em '+site.site+', senhor? Vou guardar para os próximos pedidos.');
      }
    }
    const defer=ctx.next && (requestedSite(ctx.next)||directUrl(ctx.next));
    const list=/\bjanelas\b/.test(norm(query)) && /^(?:jarvis[, ]+)?(?:liste|mostre|quais)/.test(norm(query));
    const observe=/^(?:observe|inspecione)\b/.test(norm(query));
    let call:UiCall|null=url?{name:'open_browser',args:ctx.profile?{url,profile:ctx.profile}:ctx.chrome?{url,browser:'chrome'}:{url}}:
      profile?{name:'chrome_profile',args:{label:profile,mode:defer?'lookup':'activate'}}:
      list?{name:'ui_list_windows',args:{}}:
      observe?{name:'ui_observe',args:{}}:await proposal(query,api);
    if(!call)return failed('Qual controle devo usar e em qual janela, senhor?');
    if(!current())return failed();
    try {
      const id=await api.beginUiTask(query);
      if(!id)return failed('Não consegui iniciar a tarefa do Windows, senhor.');
      const execute=async({name,args}:UiCall):Promise<UiResult>=>{
        if(!current())return failed();
        notify?.(name,args);
        if(!current())return failed();
        const result=await toolRegistry.execute(name,args,{uiTaskId:id,origin:'user',electronAPI:api,currentQuery:query});
        if(!current())return failed();
        return result.ok && result.data?.verified ? result.data :
          {...failed(result.message),missing:result.data?.missing===true};
      };
      if(call.name==='open_browser')return await execute(call);
      if(call.name==='chrome_profile'){
        const found=await execute(call);
        if(!found.missing){
          if(found.ok && !found.profile)return failed();
          if(found.ok)ctx.profile=found.profile;
          return found;
        }
        // Only a missing entry permits the visual selector. No retry after a dispatch.
        call={name:'ui_click',args:{label:call.args.label}};
      }
      const inventory=await execute({name:'ui_list_windows',args:{}});
      if(!inventory.ok||call.name==='ui_list_windows')return inventory;
      const before=await execute({name:'ui_observe',args:call.args.window?{window:call.args.window}:{}});
      if(!before.ok||call.name==='ui_observe')return before;
      // The bound worker re-reads UIA after dispatch and returns a single verified receipt.
      return await execute(call);
    } catch {
      return failed('Não consegui confirmar a ação. Não vou repeti-la, senhor.');
    } finally {
      if(current())api.stopUiTask?.();
    }
  }
}
