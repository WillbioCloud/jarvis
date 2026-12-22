const {app,BrowserWindow}=require('electron');
const path=require('node:path'),fs=require('node:fs');
const dir=path.resolve('node_modules/.cache/bubble-preview');
const {html,bubblePosition}=require(path.join(dir,'localDesktop.js'));
app.setPath('userData',dir);
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
for(const target of [true,false]){
 const width=550,height=330;
 const a=target?{x:441,y:145,width:42,height:42}:{x:85,y:258,width:380,height:50};
 const pos=bubblePosition(a,{x:0,y:0,width,height},target);
 const win=new BrowserWindow({width,height,useContentSize:true,show:false,frame:false,webPreferences:{preload:path.join(dir,'localPanelPreload.js')}});
 const page=html.replace('</html>',`<style>html{background:#d9e5ef}body{margin:${pos.y}px 0 0 ${pos.x}px!important}aside{position:fixed;left:${a.x}px;top:${a.y}px;width:${a.width}px;height:${a.height}px;background:#102640;border-radius:30px;color:white;display:flex;align-items:center;justify-content:center;font:14px Segoe UI}b{color:#64e8ff;font-size:23px}i{width:23px;height:23px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#68dbff,#1d4ed8 55%,#09216c);margin-right:14px}</style><aside>${target?'<b>↑</b>':'<i></i>Fale ou digite aqui…'}</aside></html>`);
 await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(page));
 const ready=new Promise(r=>win.webContents.ipc.once('local:ready',r));
 win.webContents.send('local:show',{generation:1,pos,draft:'Revise a interface e priorize melhorias de contraste, navegação e legibilidade.'});
 await ready;
 await new Promise(r=>setTimeout(r,250));
 fs.writeFileSync(path.join(dir,target?'alvo.png':'orb.png'),(await win.webContents.capturePage()).toPNG());
 win.destroy();
}
app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
