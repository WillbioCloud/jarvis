// Opt-in Windows desktop smoke test. No live Jarvis, microphone, provider or screen capture.
const {app,BrowserWindow,session}=require('electron');
const {spawn}=require('node:child_process');
const path=require('node:path');
const {once}=require('node:events');
const wait=require('node:timers/promises').setTimeout;
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const out=path.join(root,'native/window-guide/target/ui-test');
app.setPath('userData',path.join(out,'profile'));
app.getAppPath=()=>root;
app.commandLine.appendSwitch('disable-background-networking');
globalThis.fetch=async()=>{throw Error('offline')};
const title='EnsaioJarvis'+process.pid;
let fixture;
const script=`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$f=New-Object Windows.Window
$f.Title=$env:TEST_NAME
$f.Width=560
$f.Height=440
$f.WindowStartupLocation='CenterScreen'
$panel=New-Object Windows.Controls.StackPanel
$f.Content=$panel
$t=New-Object Windows.Controls.TextBox
[Windows.Automation.AutomationProperties]::SetName($t,'Pesquisa')
$t.Margin=24
$panel.Children.Add($t)|Out-Null
$tabs=New-Object Windows.Controls.TabControl
$tabs.Height=150
$tabs.Margin=24
foreach ($name in @('Geral','Detalhes')) {
  $tab=New-Object Windows.Controls.TabItem
  $tab.Header=$name
  $tabs.Items.Add($tab)|Out-Null
}
$panel.Children.Add($tabs)|Out-Null
$status=New-Object Windows.Controls.TextBlock
$status.Text='Pronto'
$panel.Children.Add($status)|Out-Null
$button=New-Object Windows.Controls.Button
$button.Content='Marcar'
$button.Add_Click({$status.Text='Marcado';$f.Title=$env:TEST_NAME+' - marcado';[Console]::WriteLine('button')})
$panel.Children.Add($button)|Out-Null
$link=New-Object Windows.Documents.Hyperlink
$link.Inlines.Add('Detalhar') | Out-Null
[Windows.Automation.AutomationProperties]::SetName($link,'Detalhar')
$link.Add_Click({$status.Text='Detalhado';$f.Title=$env:TEST_NAME+' - detalhado';[Console]::WriteLine('link')})
$hostBlock=New-Object Windows.Controls.TextBlock
$hostBlock.Inlines.Add($link) | Out-Null
$panel.Children.Add($hostBlock)|Out-Null
$t.Add_TextChanged({[Console]::WriteLine('value='+$t.Text)})
$tabs.Add_SelectionChanged({if($tabs.SelectedIndex -eq 1){[Console]::WriteLine('selected')}})
$f.Add_StateChanged({if ($f.WindowState -eq 'Minimized') {[Console]::WriteLine('minimized')}})
$timer=New-Object Windows.Threading.DispatcherTimer
$timer.Interval=[TimeSpan]::FromSeconds(75)
$timer.Add_Tick({$f.Close()})
$timer.Start()
$f.Show()
$f.Hide()
$f.Show()
$f.Activate()|Out-Null
[Console]::WriteLine('ready')
$f.Add_Closed({[Windows.Threading.Dispatcher]::ExitAllFrames()})
[Windows.Threading.Dispatcher]::Run()
`;
async function request(main,q){
  const {literalPlan,validatePlan}=require(path.join(out,'uiPlan.js'));
  const {stepCall}=require(path.join(out,'uiTools.js'));
  const plan=validatePlan(q,literalPlan(q));
  assert(plan && plan.window===title && plan.steps.length===1);
  const js=code=>main.webContents.executeJavaScript(code);
  const id=await js('window.electronAPI.beginUiTask('+JSON.stringify(q)+')');
  assert(id);
  for(const call of [{name:'ui_list_windows',args:{}},{name:'ui_observe',args:{window:title}},stepCall(plan.steps[0],title)]){
    const r=await js('window.electronAPI.executeUiTask('+JSON.stringify(id)+','+JSON.stringify(call)+')');
    assert(r.ok && r.verified,r.message);
  }
}
async function run(){
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,cb)=>cb({cancel:true}));
  const main=new BrowserWindow({show:false,width:460,height:56,x:12,y:20,webPreferences:{preload:path.join(out,'preload.js')}});
  await main.loadURL('data:text/html,<title>Test</title>');
  const arrows=[];
  app.on('browser-window-created',(_,win)=>{
    if(win.getSize().every(n=>n===104)){
      const trace={shown:false,positions:[],pulses:0,svg:false};
      arrows.push(trace);
      const position=win.setPosition.bind(win);
      win.setPosition=(x,y,...args)=>{trace.positions.push(x+','+y);return position(x,y,...args);};
      const show=win.showInactive.bind(win);
      win.showInactive=()=>{show();trace.shown=win.isVisible();};
      const css=win.webContents.insertCSS.bind(win.webContents);
      win.webContents.insertCSS=(s,...args)=>{if(s.includes('@keyframes pulse'))trace.pulses++;return css(s,...args);};
      const load=win.loadURL.bind(win);
      win.loadURL=(url,...args)=>{
        const svg=decodeURIComponent(url);
        trace.svg=svg.includes('fill="#F5F5F5"') && svg.includes('stroke="#000"') && svg.includes('M46 22 C27 14 12 26 24 52') && svg.includes('stroke-linecap="round"') && svg.includes('stroke-linejoin="round"');
        return load(url,...args);
      };
    }
    const send=win.webContents.send.bind(win.webContents);
    win.webContents.send=(channel,view,...rest)=>{
      if(channel==='task:view'){
        console.log(view.title,view.detail?.split('\n')[0]);
        if(view.options.length)setTimeout(()=>main.webContents.executeJavaScript('window.electronAPI.stopUiTask()'),200);
      }
      return send(channel,view,...rest);
    };
  });
  require(path.join(out,'uiTask.js')).registerUiTasks(()=>main);
  if(process.argv.includes('--chrome')||process.argv.includes('--tab')) return chromeSequence(main,arrows);
  fixture=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',script],{windowsHide:true,env:{...process.env,TEST_NAME:title}});
  let output='';
  fixture.stdout.on('data',chunk=>output+=chunk);
  fixture.stderr.on('data',chunk=>console.error(String(chunk)));
  for(let i=0; i<60&&!output.includes('ready');i++)await wait(100);
  assert(output.includes('ready'));
  await wait(500);
  const act=verb=>request(main,verb+' na janela '+title);
  await act('Digite teste no campo Pesquisa');
  await act('Selecione a aba Detalhes');
  const expected=['ready','value=t','value=te','value=tes','value=test','value=teste','selected'];
  assert.deepEqual(output.trim().split(/\r?\n/),expected);
  assert.deepEqual(arrows.map(a=>a.pulses),[0,1]);
  assert(arrows.every(a=>a.shown && a.svg && new Set(a.positions).size>1));
  if(process.argv.includes('--cursor-only'))return;
  // Exercise both actions against one pinned HWND, including a caption change.
  const js=code=>main.webContents.executeJavaScript(code);
  const id=await js('window.electronAPI.beginUiTask('+JSON.stringify('Navegue até Detalhar na janela '+title)+',true)');
  assert(id);
  const step=async(name,args={})=>{
    const result=await js('window.electronAPI.executeUiTask('+JSON.stringify(id)+','+JSON.stringify({name,args})+')');
    assert(result.ok&&result.verified,result.message);
    return result;
  };
  await step('ui_list_windows');
  const observe=()=>step('ui_observe',{window:title});
  const initial=await observe();
  assert(initial.controls.some(c=>c.name==='Marcar'));
  assert(!initial.controls.some(c=>c.role==='Edit'||c.name==='teste'));
  let other;
  if(process.argv.includes('--refocus')){
    other=new BrowserWindow({width:340,height:210,show:false});
    await other.loadURL('data:text/html,<title>Temporary distraction</title>');
    let switched=false;
    other.on('focus',()=>{switched=true;});
    other.show();
    other.focus();
    for(let n=0;n<25 && !switched;n++)await wait(100);
    assert(switched,'teste não provocou a troca de janela');
    // Keep the distraction open. The native guard and UIA must verify foreground before invoking the button.
  }
  await step('ui_click',{label:'Marcar',window:title});
  assert.deepEqual(output.trim().split(/\r?\n/),[...expected,'button']);
  if(other){
    const fg=require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      'Add-Type -Namespace Fixture -Name Native -MemberDefinition \'[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();\'; (Get-Process -Id '+fixture.pid+').MainWindowHandle -eq [Fixture.Native]::GetForegroundWindow()'],{encoding:'utf8',windowsHide:true});
    assert.equal(fg.trim(),'True');
    console.log('PASS recuperação do foco e botão da janela original');
    other.destroy();
  }
  assert((await observe()).controls.some(c=>c.name==='Detalhar'));
  await step('ui_click',{label:'Detalhar',window:title});
  await observe();
  await step('ui_finish');
  assert.deepEqual(output.trim().split(/\r?\n/),[...expected,'button','link']);
  if(process.argv.includes('--close')){
    await request(main,'Feche a janela '+title);
    for(let i=0;i<30&&fixture.exitCode===null;i++)await wait(100);
    assert.notEqual(fixture.exitCode,null);
    console.log('PASS fechamento explícito sem confirmação');
    return;
  }
  await request(main,'Minimize a janela '+title);
  assert.deepEqual(output.trim().split(/\r?\n/),[...expected,'button','link','minimized']);
  console.log('PASS UIA · botão e link alteraram o estado da janela');
}
async function chromeSequence(main,arrows) {
  const fs=require('node:fs');
  const cp=require('node:child_process');
  const {pathToFileURL}=require('node:url');
  const tab=process.argv.includes('--tab');
  const {directDesktop}=tab?{}:require(path.join(root,'node_modules/.cache/jarvis-internal/src/services/localIntent.js'));
  const {literalPlan,validatePlan}=require(path.join(out,'uiPlan.js'));
  const sandbox=tab?require('node:os').tmpdir():root;
  const temp=fs.mkdtempSync(path.join(sandbox,'JarvisTeste-'));
  const profile=path.join(temp,'Chrome');
  const folder=path.join(temp,'Pasta');
  fs.mkdirSync(folder);
  const pages=['Inicio','Detalhes'].map(name=>{
    const page=path.join(temp,name+'.html');
    fs.writeFileSync(page,'<title>'+title+' '+name+'</title><h1>'+name+'</h1>');
    return pathToFileURL(page).href;
  });
  const ps=source=>cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',source],{
    windowsHide:true,timeout:6000,encoding:'utf8',env:{...process.env,TEST_FOLDER:folder}
  }).trim();
  const previous=ps('foreach ($w in (New-Object -ComObject Shell.Application).Windows()) { $w.HWND }');
  let chrome;
  const spawnOriginal=cp.spawn;
  // Only the test harness adds the disposable profile and two local documents.
  cp.spawn=(exe,args,options)=>{
    if(path.basename(exe).toLowerCase()!=='chrome.exe')return spawnOriginal(exe,args,options);
    if(tab && chrome){
      assert.deepEqual(args,['https://instagram.com/']);
      return spawnOriginal(exe,['--user-data-dir='+profile,...args],options);
    }
    assert(!chrome && args.length===0);
    return chrome=spawnOriginal(exe,['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
      '--disable-background-networking','--disable-sync','--disable-component-update','--disable-extensions',
      ...(tab?[]:['--host-resolver-rules=MAP * ~NOTFOUND']),'--new-window',...pages],options);
  };
  try{
    require(path.join(out,'localDesktop.js')).registerLocalDesktop(()=>main);
    const js=code=>main.webContents.executeJavaScript(code);
    const local=async text=>{
      const request=directDesktop(text);
      assert(request);
      const r=await js('window.electronAPI.localAction('+JSON.stringify(request)+')');
      console.log(r.message);
      assert(r.ok);
    };
    if(tab){
      const {openInstalled}=require(path.join(out,'windowsApps.js'));
      const {browserDestination}=require(path.join(out,'uiTools.js'));
      const started=await openInstalled('Chrome');
      console.log('Chrome temporário:',started.message);
      assert(chrome?.pid,started.message);
      await wait(1700);
      const q='Abra uma aba no Chrome com o Instagram.';
      const {url,chrome:requested}=browserDestination(q);
      assert(requested);
      const id=await js('window.electronAPI.beginUiTask('+JSON.stringify(q)+')');
      assert(id);
      const call={name:'open_browser',args:{url,browser:'chrome'}};
      const r=await js('window.electronAPI.executeUiTask('+JSON.stringify(id)+','+JSON.stringify(call)+')');
      assert(r.verified&&r.ok,r.message);
      const count=Number(ps(`Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
        $root=[System.Windows.Automation.AutomationElement]::FromHandle((Get-Process -Id ${chrome.pid}).MainWindowHandle)
        $cond=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::TabItem)
        $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond).Count`));
      assert(count>=3,'Chrome não preservou as duas abas iniciais');
      console.log('PASS Chrome isolado · barra conferida e abas:',count);
      return;
    }
    await local('Abre a pasta '+folder);
    await local('Abre o Chrome');
    assert(chrome?.pid);
    const activeTitle=()=>ps('(Get-Process -Id '+chrome.pid+').MainWindowTitle');
    const before=activeTitle();
    assert(before.includes(title), 'Chrome de teste não está pronto');
    const other=before.includes('Inicio')?'Detalhes':'Inicio';
    const q='Selecione a aba '+other+' na janela '+title;
    const plan=validatePlan(q,literalPlan(q));
    assert(plan?.steps[0].tab && plan.window===title);
    await request(main,q);
    assert(activeTitle().includes(title+' '+other));
    assert.deepEqual(arrows.map(a=>a.pulses),[0,0,1]);
    assert(arrows.every(a=>a.shown && new Set(a.positions).size>1));
    console.log('PASS pasta, Chrome, troca de aba e três movimentos com um pulso');
  } finally {
    cp.spawn=spawnOriginal;
    if(chrome?.pid && chrome.exitCode===null) {
      ps('$p=Get-Process -Id '+chrome.pid+' -ErrorAction SilentlyContinue; if($p){[void]$p.CloseMainWindow()}');
      for(let n=0;n<24 && chrome.exitCode===null;n++)await wait(100);
      if(chrome.exitCode===null)chrome.kill();
    }
    ps('$old=@('+ (previous.split(/\s+/).filter(n=>/^\d+$/.test(n)).join(',')) +'); foreach ($w in (New-Object -ComObject Shell.Application).Windows()) { if ($w.HWND -notin $old -and $w.Document.Folder.Self.Path -eq $env:TEST_FOLDER) { $w.Quit() } }');
    await wait(350);
    if(path.dirname(fs.realpathSync(temp))===fs.realpathSync(sandbox) && path.basename(temp).startsWith('JarvisTeste-'))
      await fs.promises.rm(temp,{recursive:true,maxRetries:12,retryDelay:180});
  }
}

app.whenReady().then(async()=>{
  let exit=0;
  try{await run();}catch(e){console.error(e);exit=1;}
  finally{
    if(fixture && fixture.exitCode===null){const exited=once(fixture,'exit');fixture.kill();await exited;}
    app.exit(exit);
  }
});
