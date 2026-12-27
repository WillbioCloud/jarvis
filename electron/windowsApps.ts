import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeName, realDirectory } from './localFiles';
import {webUrl} from './uiTools';
import type { LocalResult } from './localTypes';

export type CatalogApp = { name: string; id: string; target: string; args?: string };
const win = process.env.SystemRoot || 'C:\\Windows';
const rejected = (message: string): LocalResult => ({ ok: false, message });

// Only constant scripts are passed to PowerShell. No request, path, or app ID is evaluated as code.
async function windows(script: string, env: Record<string, string> = {}, signal?: AbortSignal) {
  if (process.platform !== 'win32') throw Error();
  const { stdout } = await promisify(execFile)(path.join(win, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command',
      "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);\n" + script],
    { signal, windowsHide: true, timeout: 12000, encoding: 'utf8', env: { ...process.env, ...env } });
  return stdout.trim();
}

// A successful spawn or ShellExecute is not evidence that a window appeared.
const openedWindow = String.raw`
Add-Type -Namespace Jarvis -Name Opened -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
'@
Add-Type -AssemblyName @('UIAutomationClient','UIAutomationTypes','WindowsBase')
[void][Jarvis.Opened]::SetThreadDpiAwarenessContext([IntPtr](-4))
$folder=$env:JARVIS_KIND -eq 'folder'
if ($folder) { $shell=New-Object -ComObject Shell.Application }
$watch=[Diagnostics.Stopwatch]::StartNew()
do {
  Start-Sleep -Milliseconds 90
  $h=[Jarvis.Opened]::GetForegroundWindow()
  if (!$h.ToInt64()) { continue }
  try {
    $ui=[System.Windows.Automation.AutomationElement]::FromHandle($h)
    if ($folder) {
      if ($ui.Current.ClassName -ne 'CabinetWClass') {continue}
      $paths=@(foreach ($view in $shell.Windows()) {
        if ($view.HWND -eq $h.ToInt64()) { $view.Document.Folder.Self.Path }
      })
      if ($paths.Count -ne 1 -or $paths[0] -ine $env:JARVIS_EXPECTED) {continue}

    } elseif ($env:JARVIS_KIND -eq 'package') {
      # ActivateApplication returns the PID of the activated package, even on reuse.
      [uint32]$ownerId=0
      [void][Jarvis.Opened]::GetWindowThreadProcessId($h,[ref]$ownerId)
      if ($ownerId -ne [uint32]$env:JARVIS_EXPECTED) {
        if ($ui.Current.ClassName -ne 'ApplicationFrameWindow' -or
            (Get-Process -Id $ownerId).ProcessName -ne 'ApplicationFrameHost') {continue}
        $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$env:JARVIS_EXPECTED)
        $content=$ui.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
        if (!$content -or $content.Current.IsOffscreen) {continue}
      }
    } elseif ($env:JARVIS_KIND -eq 'app') {
      if ((Get-Process -Id $ui.Current.ProcessId).Path -ine $env:JARVIS_EXPECTED) {continue}
    } else {
      if ($ui.Current.ClassName -ne 'Chrome_WidgetWin_1') {continue}
      [uint32]$ownerId=0
      [void][Jarvis.Opened]::GetWindowThreadProcessId($h,[ref]$ownerId)
      if ((Get-Process -Id $ownerId).Path -ine $env:JARVIS_EXPECTED) {continue}
      # A profile chooser is also a verified Chrome window (before profile selection).
      $type=[System.Windows.Automation.AutomationElement]::ControlTypeProperty
      $tab=New-Object System.Windows.Automation.PropertyCondition($type,[System.Windows.Automation.ControlType]::TabItem)
      $item=$ui.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$tab)
      if (!$item -or $item.Current.IsOffscreen) {
        if ($ui.Current.Name -notmatch 'Quem está usando|Who.s using|Escolh(er|a) (um |o )?perfil|Choose a profile') {continue}
      }
    }
    $r=$ui.Current.BoundingRectangle
    if ($ui.Current.IsOffscreen -or $r.Width -lt 100 -or $r.Height -lt 100 -or $h -ne [Jarvis.Opened]::GetForegroundWindow()) {continue}
    @{x=[int]($r.Left+$r.Width/2);y=[int]($r.Top+45)} | ConvertTo-Json -Compress
    break
  } catch { continue }
} while ($watch.ElapsedMilliseconds -lt 5500)
`;

// ssfBITBUCKET is a virtual shell folder. Opening it never accepts a path or
// performs an operation on any item. Confirm its canonical Explorer location.
export async function openRecycleBin(verify=confirmOpened, open=()=>windows(
  '(New-Object -ComObject Shell.Application).Open(10)',{})):Promise<LocalResult> {
  try {
    await open();
    if (await verify('folder','::{645FF040-5081-101B-9F08-00AA002F954E}'))
      return {ok:true,verified:true,message:'Abri a Lixeira, senhor.'};
  } catch {}
  return rejected('Não consegui confirmar a Lixeira em primeiro plano, senhor.');
}

export async function confirmOpened(kind:'folder'|'chrome'|'app'|'package', expected:string) {
  const controller = new AbortController();
  try {
    const raw = await windows(openedWindow, {JARVIS_KIND:kind, JARVIS_EXPECTED:expected});
    if (!raw) return false;
    const point = JSON.parse(raw);
    const {prepareArrow} = await import('./windowGuide');
    const cursor = await prepareArrow(point, controller.signal);
    await cursor.approach();
    await new Promise(resolve => setTimeout(resolve, 550));
    return true;
  } catch { return false; }
  finally { controller.abort(); }
}

const enumerate = String.raw`
$folder = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder')
$apps = @(foreach ($i in $folder.Items()) {
  if ($i.Name -and $i.Path) {
    @{name=$i.Name; id=$i.Path; target=[string]$i.ExtendedProperty('System.Link.TargetParsingPath');
      args=[string]$i.ExtendedProperty('System.Link.Arguments')}
  }
})
ConvertTo-Json -InputObject $apps -Compress
`;
export async function catalog(): Promise<CatalogApp[]> {
  return JSON.parse(await windows(enumerate));
}

const forbidden = /(?:^|[^a-z0-9])(admin(?:istrador|istrator)?|terminal|cmd|powershell(?:_ise)?|pwsh|bash|wsl|ubuntu|debian|kali|shell|git-bash|regedit|regsvr32|rundll32|mshta|wscript|cscript|python\d*|node|ruby|perl|msiexec|uninstall|desinstalar|prompt de comando|command prompt)(?:[^a-z0-9]|$)/i;
const key = (s: string) => normalizeName(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function matchesFor(name: string, apps: CatalogApp[]) {
  const full = key(name);
  const short = full.replace(/\s+(?:d[oa]|de)\s+(?:windows|microsoft)$/,'');
  for (const q of new Set([full,short])) {
    if (!q) continue;
    const exact = apps.filter(app => key(app.name) === q);
    if (exact.length) return exact;
    const prefix = apps.filter(app => q.split(' ').every(word => key(app.name).split(' ').some(w => w.startsWith(word))));
    if (prefix.length) return prefix;
  }
  return [];
}

const standardUser = String.raw`
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Elevated' }
`;
const validateSignature = standardUser + String.raw`
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1"
$s = Get-AuthenticodeSignature -LiteralPath $env:JARVIS_EXE
if ($s.Status -ne 'Valid') { throw 'Invalid signature' }
$s.SignerCertificate.Subject
`;

// Activate a packaged app by registered identity, without launching Explorer with a user-supplied path.
const activate = standardUser + String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivate { void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id,
  [MarshalAs(UnmanagedType.LPWStr)] string args, uint options, out uint pid); }
public static class JarvisActivation {
  public static uint Open(string id) {
    var t = Type.GetTypeFromCLSID(new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c"));
    var app = (IActivate)Activator.CreateInstance(t);
    uint pid;
    app.ActivateApplication(id, null, 0, out pid);
    return pid;
  }
}
'@
[JarvisActivation]::Open($env:JARVIS_APPID)
`;

export async function startCatalogApp(app: CatalogApp, prompt = false, navigation?:{profile?:string;url?:string;signal:AbortSignal}) {
  // Descarte argumentos do atalho. Somente a navegação validada fornece parâmetros.
  const chrome = /^chrome\.exe$/i.test(path.basename(app.target));
  const shortcutMarker = chrome && app.id === 'Chrome' && app.args === '--source-shortcut-location=start-menu';
  if ((app.args && !shortcutMarker) || [app.name, app.id, path.basename(app.target)].some(x => forbidden.test(normalizeName(x)))) throw Error();
  if (!app.target && !prompt && /^[\w.-]+_[a-z0-9]{13}![\w.-]+$/i.test(app.id)) {
    const pid = Number(await windows(activate, { JARVIS_APPID: app.id }));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error();
    return pid;
  }
  const target = app.target;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA,
    path.join(win, 'System32')];
  if (!/^[A-Za-z]:\\[^:*?"<>|]+\.exe$/i.test(target) || /\\(?:temp|downloads|packages)\\/i.test(target) ||
      !roots.some(r => r && target.toLowerCase().startsWith(r.toLowerCase() + '\\')) ||
      !realDirectory(path.dirname(target)) || !fs.lstatSync(target).isFile() ||
      path.relative(target, fs.realpathSync.native(target))) throw Error();
  const publisher = await windows(validateSignature, { JARVIS_EXE: target });
  if (!publisher || (chrome && !/^CN=Google LLC,/i.test(publisher)) || (prompt && (!/^CN=Google LLC,/i.test(publisher) ||
      app.id !== 'electron.app.Antigravity' || !/^antigravity\.exe$/i.test(path.basename(target))))) throw Error();
  const args:string[]=[];
  if(navigation){
    if(!chrome || (navigation.url ? !webUrl(navigation.url) : !navigation.profile))throw Error();
    if(navigation.profile){
      if(!/^(?:Default|Profile [0-9]+)$/.test(navigation.profile))throw Error();
      args.push('--profile-directory='+navigation.profile);
    }
    if(navigation.url)args.push(navigation.url);
    navigation.signal.throwIfAborted();
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(target, args, { shell: false, stdio: 'ignore', detached: true,
      cwd: path.dirname(target), windowsHide: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export async function openInstalled(name: string, prompt = false, list = catalog, start: (app:CatalogApp,prompt:boolean)=>Promise<number|void> = startCatalogApp, verify = confirmOpened):
    Promise<LocalResult & { target?: string }> {
  if (typeof name !== 'string' || !/^[\p{L}\p{N} .+()_-]{1,100}$/u.test(name) ||
      !key(name) || /\.(exe|bat|lnk|cmd|ps1|com|msi)$/i.test(name) || forbidden.test(normalizeName(name)))
    return rejected('Preciso do nome de um aplicativo, senhor. Não executo arquivos ou comandos.');
  let matches;
  try { matches = matchesFor(name, await list()); }
  catch { return rejected('Não consegui consultar o catálogo de aplicativos do Windows, senhor.'); }
  if (!matches.length) return {ok:false,notFound:true,message:'Não encontrei esse aplicativo no catálogo do Windows, senhor.'};
  if (matches.length > 1) return { ok: false, choices: matches.map(x => x.name),
    message: 'Qual desses aplicativos, senhor?' };
  try {
    const app = matches[0];
    const pid = await start(app, prompt);
    if (prompt) return {ok:true, message:'O Windows iniciou o aplicativo, senhor.',target:app.target};
    const kind = !app.target ? 'package' : /^chrome\.exe$/i.test(path.basename(app.target)) ? 'chrome' : 'app';
    if ((!app.target && (!pid || !Number.isSafeInteger(pid) || pid<1)) ||
        !await verify(kind,app.target || String(pid)))
      return rejected('Não consegui confirmar o aplicativo em primeiro plano, senhor.');
    return {ok:true,verified:true,message:kind==='chrome'?'O Chrome está aberto em primeiro plano, senhor.':'O aplicativo está em primeiro plano, senhor.'};
  } catch { return rejected('O Windows não confirmou uma inicialização segura desse aplicativo, senhor.'); }
}

// Fail closed on an inaccessible Electron webview, an arbitrary editor, or more
// than one top-level window. Never focus, select, paste, press keys or Invoke.
const compose = String.raw`
Add-Type -AssemblyName UIAutomationClient
Add-Type -Namespace Jarvis -Name Desktop -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();'
$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = [System.Windows.Automation.Condition]::TrueCondition
$children = [System.Windows.Automation.TreeScope]::Children
$desc = [System.Windows.Automation.TreeScope]::Descendants
$wins = @(foreach ($w in $root.FindAll($children,$all)) {
  if ($w.Current.IsOffscreen -or $w.Current.ClassName -ne 'Chrome_WidgetWin_1') { continue }
  $p = Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
  if ($p.Path -eq $env:JARVIS_EXE) { $w }
})
if ($wins.Count -ne 1) { return }
$win = $wins[0]
$hwnd = $win.Current.NativeWindowHandle
if (!$hwnd -or [Jarvis.Desktop]::GetForegroundWindow().ToInt64() -ne $hwnd) { return }
$edits = @($win.FindAll($desc,$all) | Where-Object {
  $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and
  $_.Current.AutomationId -match '^(chat-input|prompt-input|message-input|chat-composer)$' -and
  $_.Current.Name -match '^(Prompt|Message|Mensagem|Ask anything|Digite sua mensagem)$' -and
  !$_.Current.IsOffscreen -and $_.Current.IsEnabled -and !$_.Current.IsPassword
})
$parent = $win
if ($edits.Count -eq 1) {
  $edit = $edits[0]
  $parent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($edit)
}
$buttons = @($parent.FindAll($desc,$all) | Where-Object {
  ($edits.Count -eq 1 -or $_.Current.AutomationId -match '^(chat-send|send-message|send-prompt)$') -and
  $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
  $_.Current.Name -match '^(Send|Enviar)( message| mensagem| prompt)?$' -and !$_.Current.IsOffscreen
})
$result = @{inserted=$false}
if ($buttons.Count -eq 1) {
  $r = $buttons[0].Current.BoundingRectangle
  if ($r.Width -gt 0 -and $r.Height -gt 0) {
    $result.button = @{ x=$r.X; y=$r.Y; width=$r.Width; height=$r.Height }
  }
}
$value = $null
if ($edits.Count -eq 1 -and
    $edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$value) -and
    !$value.Current.IsReadOnly -and $value.Current.Value -ceq '' -and
    !$edit.Current.IsOffscreen -and $edit.Current.IsEnabled -and
    [Jarvis.Desktop]::GetForegroundWindow().ToInt64() -eq $hwnd -and $value.Current.Value -ceq '') {
  $value.SetValue($env:JARVIS_DRAFT)
  $result.inserted = $value.Current.Value -ceq $env:JARVIS_DRAFT
}
if ([Jarvis.Desktop]::GetForegroundWindow().ToInt64() -ne $hwnd) { $result.Remove('button') }
$result | ConvertTo-Json -Compress
`;

export async function populateComposer(target: string, draft: string, signal: AbortSignal):
  Promise<{ inserted: boolean; button?: Electron.Rectangle }> {
  try {
    const raw = await windows(compose, { JARVIS_EXE: target, JARVIS_DRAFT: draft }, signal);
    if (raw && !signal.aborted) return JSON.parse(raw);
  } catch { /* No retry: a timeout may have occurred after SetValue. */ }
  return { inserted: false };
}

// Only the main process reads Local State. Never send account metadata or
// command line arguments from this file to a provider.
export function chromeProfiles(data:unknown){
  const cache=(data as {profile?:{info_cache?:Record<string,{name?:unknown;gaia_name?:unknown}>}})?.profile?.info_cache;
  return Object.entries(cache??{}).flatMap(([directory,entry])=>
    /^(?:Default|Profile [0-9]+)$/.test(directory) && typeof entry?.name==='string' && entry.name.trim()
      ? [{directory,name:entry.name.trim(),...(typeof entry.gaia_name==="string"?{alias:entry.gaia_name}:{} )}]:[]);
}
export async function lastChromeDirectory(): Promise<string | undefined> {
  if (!process.env.LOCALAPPDATA) return;
  try {
    const file = path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data', 'Local State');
    const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return chromeProfiles(data).find(p => p.directory === data.profile?.last_used)?.directory;
  } catch { return; }
}
export async function readChromeProfiles(){
  if(!process.env.LOCALAPPDATA)return [];
  try {
    const file=path.join(process.env.LOCALAPPDATA,'Google','Chrome','User Data','Local State');
    return chromeProfiles(JSON.parse(await fs.promises.readFile(file,'utf8')));
  }catch{return [];}
}

// Read only browser chrome, never a web page's own "address" edit control.
const addressBar=String.raw`
Add-Type -AssemblyName @('UIAutomationClient','UIAutomationTypes','WindowsBase')
Add-Type -Namespace Jarvis -Name Browser -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
'@
$clock=[Diagnostics.Stopwatch]::StartNew()
do {
  Start-Sleep -Milliseconds 160
  $h=[Jarvis.Browser]::GetForegroundWindow()
  try {
    $win=[System.Windows.Automation.AutomationElement]::FromHandle($h)
    $process=Get-Process -Id $win.Current.ProcessId
    if ($process.ProcessName -notin 'chrome','msedge','firefox' -or
      ($env:JARVIS_EXE -and $process.Path -ine $env:JARVIS_EXE)) {continue}
    $type=[System.Windows.Automation.AutomationElement]::ControlTypeProperty
    if ($env:JARVIS_PROFILE) {
      $button=[System.Windows.Automation.PropertyCondition]::new($type,[System.Windows.Automation.ControlType]::Button)
      $pattern='(?i)(?:^|[ (])'+[regex]::Escape($env:JARVIS_PROFILE)+'(?:$|[ )])'
      $profile=@($win.FindAll([System.Windows.Automation.TreeScope]::Descendants,$button) | Where-Object {
        !$_.Current.IsOffscreen -and $_.Current.Name -match $pattern -and
        $_.Current.BoundingRectangle.Top -lt $win.Current.BoundingRectangle.Top+170 -and
        ($_.Current.AutomationId -match 'profile|avatar' -or $_.Current.Name -match 'perfil|profile')
      })
      if ($profile.Count -ne 1) {continue}
      if (!$env:JARVIS_URL -and $h -eq [Jarvis.Browser]::GetForegroundWindow()) {'verified';exit}
    }
    $condition=[System.Windows.Automation.PropertyCondition]::new($type,[System.Windows.Automation.ControlType]::Edit)
    $edits=$win.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
    foreach ($e in $edits) {
      if ($e.Current.IsPassword -or $e.Current.IsOffscreen -or
          ($e.Current.AutomationId -notmatch '^(addressEditBox|urlbar-input|OmniboxViewViews)$' -and
           $e.Current.Name -notmatch '^(Barra de endereços?(?: e (?:de )?pesquisa)?|Address and search bar|Search or enter address)')) {continue}
      $walk=[System.Windows.Automation.TreeWalker]::ControlViewWalker
      $node=$walk.GetParent($e)
      while ($node -and $node.Current.ControlType -ne [System.Windows.Automation.ControlType]::Document -and
             ![System.Windows.Automation.Automation]::Compare($node,$win)) {$node=$walk.GetParent($node)}
      if (!$node -or ![System.Windows.Automation.Automation]::Compare($node,$win)) {continue}
      $value=$e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
      if (!$value -or $e.Current.HasKeyboardFocus) {continue}
      if ($value -notmatch '^https?://') {$value='https://'+$value}
      $actual=[Uri]$value
      $expected=[Uri]$env:JARVIS_URL
      if ($actual.Scheme -eq $expected.Scheme -and $actual.Port -eq $expected.Port -and
          ($actual.Host -replace '^www\.','') -eq ($expected.Host -replace '^www\.','') -and
          $actual.AbsolutePath.TrimEnd('/') -ceq $expected.AbsolutePath.TrimEnd('/') -and
          $actual.Query -ceq $expected.Query -and $actual.Fragment -ceq $expected.Fragment -and
          $h -eq [Jarvis.Browser]::GetForegroundWindow()) { 'verified';exit }
    }
  } catch {continue}
} while ($clock.ElapsedMilliseconds -lt 6500)
`;

export async function navigateBrowser(url:string|undefined,profile:string|undefined,signal:AbortSignal,chrome=false){
  let target='';
  const selected=profile?(await readChromeProfiles()).find(p=>p.directory===profile):undefined;
  if(profile && !selected)return false;
  if(profile || chrome){
    const apps=(await catalog()).filter(a=>/^chrome\.exe$/i.test(path.basename(a.target)));
    const app=apps.find(a=>a.id==='Chrome')??(apps.length===1?apps[0]:undefined);
    if(!app)return false;
    target=app.target;
    await startCatalogApp(app,false,{profile,url,signal});
  }else{
    if(!url)return false;
    const {open_browser}=await import('./tools');
    signal.throwIfAborted();
    if(!(await open_browser(url)).success)return false;
  }
  return (await windows(addressBar,{JARVIS_EXE:target,JARVIS_URL:url??'',JARVIS_PROFILE:selected?.name??''},signal))==='verified';
}
