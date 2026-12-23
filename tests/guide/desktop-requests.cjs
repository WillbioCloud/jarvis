// Opt-in Windows exercise. Real UIA/native executor, no model or remote images.
const {app,BrowserWindow,session}=require('electron');
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process');
const wait=require('node:timers/promises').setTimeout;
const root=path.resolve(__dirname,'../..');
const out=path.join(root,'native/window-guide/target/ui-test');
const data=path.join(out,'request-tests');
fs.mkdirSync(data,{recursive:true});
app.setPath('userData',data);
app.getAppPath=()=>root;
app.commandLine.appendSwitch('disable-background-networking');
globalThis.fetch=async()=>{throw Error('offline')};
app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,cb)=>cb({cancel:true}));
  const main=new BrowserWindow({show:false,webPreferences:{preload:path.join(out,'preload.js')}});
  await main.loadURL('data:text/html,<title>Test</title>');
  app.on('browser-window-created',(_,win)=>{
    const send=win.webContents.send.bind(win.webContents);
    win.webContents.send=(event,...args)=>{
      if(event==='task:view'&&args[0].options.length){
        console.log('question',args[0].detail.slice(0,70));
        setTimeout(()=>api.stopUiTask(),250);
      }
      return send(event,...args);
    };
  });
  const api=new Proxy({completeModel:undefined},{get:(_,key)=>['completeModel','memoryLoad'].includes(key)?undefined:
    (...args)=>main.webContents.executeJavaScript('window.electronAPI.'+key+'(...'+JSON.stringify(args)+')')});
  globalThis.window={electronAPI:api};
  const {DesktopCycle}=require(path.join(root,'node_modules/.cache/jarvis-ui/src/services/desktopCycle.js'));
  const {openInstalled}=require(path.join(out,'windowsApps.js'));
  require(path.join(out,'uiTask.js')).registerUiTasks(()=>main);
  await api.desktopCaptureSetting(false);
  if(await api.desktopCaptureSetting()!==false)throw Error('Consent setting failed');
  try{
    await api.desktopCaptureSetting(true);
    if(await api.desktopCaptureSetting()!==true)throw Error('Consent not persisted');
  }finally{await api.desktopCaptureSetting(false);}
  // Pin the test fixture by title before running requests without a window name.
  const focus=async title=>{
    const id=await api.beginUiTask('Ative a janela '+title,false);
    if(!id)throw Error('Could not bind test window');
    const observed=await api.executeUiTask(id,{name:'ui_observe',args:{window:title}});
    if(!observed.verified)throw Error(observed.message);
    const receipt=await api.executeUiTask(id,{name:'ui_window',args:{window:title,action:'activate'}});
    if(!receipt.verified)throw Error(receipt.message);
  };
  let failures=0;
  const test=async q=>{
    const r=await new DesktopCycle().run(q,api,true,()=>true);
    const ok=!!(r?.ok&&r.verified);
    console.log(ok?'PASS':'FAIL',q,r?.message);
    if(!ok)failures++;
    await wait(350);
  };
  if(!process.argv.includes('--browser')){
    const r=await openInstalled('Configurações do Windows');
    if(!r.verified)await focus('Configurações');
    await wait(900);
    await test('Clique em Sistema');
    await test('Ir para o sistema');
  }
  if(process.argv.includes('--browser')){
    const chromePath=path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe');
    const profile=fs.mkdtempSync(path.join(data,'browser-'));
    const title='JarvisFixture'+process.pid;
    const pages=['First','Last'].map(name=>{
      const file=path.join(profile,name+'.html');
      fs.writeFileSync(file,'<title>'+title+name+'</title><h1>'+name+'</h1>');
      return require('node:url').pathToFileURL(file).href;
    });
    const chrome=cp.spawn(chromePath,['--user-data-dir='+profile,'--no-first-run','--disable-sync',
      '--disable-background-networking','--disable-component-update','--no-default-browser-check',
      '--force-renderer-accessibility','--host-resolver-rules=MAP * ~NOTFOUND','--new-window',...pages],{stdio:'ignore'});
    const ps=code=>cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$ErrorActionPreference="Stop"; Add-Type -AssemblyName UIAutomationClient; $p=Get-Process -Id '+chrome.pid+'; '+code],{windowsHide:true,encoding:'utf8',timeout:9000}).trim();
    try{
      await wait(4200);
      if(!ps('$p.MainWindowTitle').includes(title))throw Error('No isolated test window');
      const requireFixtureFocus=async()=>{
        const active=ps(`Add-Type -Namespace Test -Name Active -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();'
          $p.MainWindowHandle -eq [Test.Active]::GetForegroundWindow()`);
        if(active!=='True')await focus(title);
      };
      await requireFixtureFocus();
      await test('Abra as configurações do Chrome');
      const actualTitle=ps('$p.MainWindowTitle');
      if(!/Configura|Settings/i.test(actualTitle)) {console.log('FAIL settings title');failures++;}
      const closeFixtureTab=`
        $w=[Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
        $items=$w.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Automation]::ControlViewCondition)
        $tab=$items | Where-Object {$_.Current.ControlType.ProgrammaticName -eq 'ControlType.TabItem' -and $_.Current.Name -like '*${title}First*'} | Select-Object -First 1
        if(!$tab){throw 'test tab unavailable'}
        $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
        Start-Sleep -Milliseconds 450
        $close=$tab.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Automation]::ControlViewCondition) | Where-Object {$_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and $_.Current.Name -match 'Fechar|Close'} | Select-Object -First 1
        if(!$close){throw 'no close button'}
        $close.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
      `;
      ps(closeFixtureTab);
      await wait(800);
      if(ps('$p.MainWindowTitle').includes(title+'First'))throw Error('Fixture tab still open');
      await requireFixtureFocus();
      await test('Restaure as abas fechadas');
      if(!ps('$p.MainWindowTitle').includes(title+'First'))throw Error('Fixture tab not restored');
    }finally{
      if(chrome.exitCode===null){
        ps('[void]$p.CloseMainWindow()');
        await wait(900);
        if(chrome.exitCode===null)chrome.kill();
      }
    }
  }
  app.exit(failures?1:0);
}).catch(e=>{console.error(e);app.exit(1)});
