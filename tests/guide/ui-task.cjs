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
$f.Height=320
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
$t.Add_TextChanged({[Console]::WriteLine('value='+$t.Text)})
$tabs.Add_SelectionChanged({if($tabs.SelectedIndex -eq 1){[Console]::WriteLine('selected')}})
$f.Add_StateChanged({if ($f.WindowState -eq 'Minimized') {[Console]::WriteLine('minimized')}})
$timer=New-Object Windows.Threading.DispatcherTimer
$timer.Interval=[TimeSpan]::FromSeconds(35)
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
        trace.svg=svg.includes('stroke="#000"') && svg.includes('M0 0 L20') && svg.includes('stroke-linejoin="round"');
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
  const {literalPlan,validatePlan}=require(path.join(out,'uiPlan.js'));
  fixture=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',script],{windowsHide:true,env:{...process.env,TEST_NAME:title}});
  let output='';
  fixture.stdout.on('data',chunk=>output+=chunk);
  fixture.stderr.on('data',chunk=>console.error(String(chunk)));
  for(let i=0; i<60&&!output.includes('ready');i++)await wait(100);
  assert(output.includes('ready'));
  await wait(500);
  const js=code=>main.webContents.executeJavaScript(code);
  const request=async(q)=>{
    const plan=validatePlan(q,literalPlan(q));
    assert(plan && plan.window===title);
    const id=await js('window.electronAPI.beginUiTask('+JSON.stringify(q)+')');
    assert(id);
    const result=await js('window.electronAPI.executeUiTask('+JSON.stringify(id)+','+JSON.stringify(plan)+')');
    console.log(result, output);
    return result;
  };
  const controls='Digite teste no campo Pesquisa na janela '+title+' e selecione a aba Detalhes';
  if(process.argv.includes('--cursor-only')){
    assert.match(await request(controls),/verifiquei as 2/);
    assert.deepEqual(output.trim().split(/\r?\n/),['ready','value=t','value=te','value=tes','value=test','value=teste','selected']);
    assert.deepEqual(arrows.map(a=>a.pulses),[0,1]);
    assert(arrows.every(a=>a.shown && a.svg && new Set(a.positions).size>1));
    console.log('PASS cursor visível em dois alvos, pulso apenas na seleção');
    return;
  }
  const q=controls+' e minimize a janela';
  assert.match(await request(q),/verifiquei as 3/);
  assert.deepEqual(output.trim().split(/\r?\n/),['ready','value=t','value=te','value=tes','value=test','value=teste','selected','minimized']);
}
app.whenReady().then(async()=>{
  let exit=0;
  try{await run();}catch(e){console.error(e);exit=1;}
  finally{
    if(fixture && fixture.exitCode===null){const exited=once(fixture,'exit');fixture.kill();await exited;}
    app.exit(exit);
  }
});
