import {ipcRenderer} from 'electron';

window.addEventListener('DOMContentLoaded',()=>{
  const title=document.querySelector('strong')!;
  const detail=document.querySelector('p')!;
  const buttons=document.querySelector('footer')!;
  ipcRenderer.on('task:view',(_,view:{id:number;title:string;detail:string;options:string[];done:boolean})=>{
    title.textContent=view.title;
    detail.textContent=view.detail;
    buttons.replaceChildren();
    [...view.options,view.done?'Dispensar':'Parar'].forEach((name,index)=>{
      const button=document.createElement('button');
      button.textContent=name;
      button.onclick=event=>{
        if(!event.isTrusted || event.detail!==1 || event.button!==0) return;
        ipcRenderer.send('task:pick',view.id,index);
      };
      buttons.append(button);
    });
  });
});
