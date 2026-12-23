// Compare only the central pixel of two throwaway non-focusable windows.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const sample = () => execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',[
  'Add-Type -AssemblyName System.Drawing',
  '$b=[Drawing.Bitmap]::new(1,1)',
  '$g=[Drawing.Graphics]::FromImage($b)',
  '$g.CopyFromScreen(110,130,0,0,$b.Size)',
  '$b.GetPixel(0,0).ToArgb().ToString("X8")',
  '$g.Dispose()',
  '$b.Dispose()'
].join(';')],{encoding:'utf8',windowsHide:true}).trim();
app.setPath('userData',require('node:fs').mkdtempSync(join(app.getPath('temp'),'test-protection-')));
app.whenReady().then(async()=>{
  const make = async color=>{
    const win = new BrowserWindow({x:40,y:60,width:150,height:150,show:false,frame:false,focusable:false,
      alwaysOnTop:true,skipTaskbar:true,backgroundColor:color});
    await win.loadURL('data:text/html,'+encodeURIComponent('<body style="background:'+color+'">'));
    win.showInactive();
    await wait(400);
    return win;
  };
  const base=await make('#123456');
  const a=sample();
  const test=await make('#ff00ff');
  const b=sample();
  test.setContentProtection(true);
  await wait(500);
  const c=sample();
  test.destroy();base.destroy();
  assert.equal(a,'FF123456');
  assert.equal(b,'FFFF00FF');
  assert.equal(c,a);
  console.log('PASS Windows capture excluded protected foreground overlay');
}).then(()=>app.exit(0),err=>{console.error(err);app.exit(1)});
