import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dialog, type BrowserWindow } from 'electron';

// UI Automation calls the accessible button directly. Never move or synthesize mouse input.
// Target strings are passed only through the environment, never interpolated into the script.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = [System.Windows.Automation.AutomationElement]::RootElement
$windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
$matchesFound = @()
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$env:JARVIS_BUTTON)
$digits = @('zero','um','dois','três','quatro','cinco','seis','sete','oito','nove')
$digit = [array]::IndexOf($digits,$env:JARVIS_BUTTON.ToLowerInvariant())
if ($env:JARVIS_BUTTON -match '^[0-9]$') { $digit = [int]::Parse($env:JARVIS_BUTTON) }
if ($env:JARVIS_TITLE -eq 'Calculadora' -and $digit -ge 0) {
  $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, ("num{0}Button" -f $digit))
}
foreach ($window in $windows) {
  if ($window.Current.ProcessId -eq [int]$env:JARVIS_PID -or $window.Current.IsOffscreen -or !$window.Current.Name) { continue }
  if ($window.Current.Name.IndexOf($env:JARVIS_TITLE,[StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  foreach ($control in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
    if ($control.Current.IsEnabled -and !$control.Current.IsOffscreen -and $control.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
      $matchesFound += $control
      $title = $window.Current.Name
    }
  }
}
if ($matchesFound.Count -ne 1) { throw 'Ambiguous or missing button' }
$target = $matchesFound[0]
$pattern = $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
$id = "$($target.Current.ProcessId)|$($target.GetRuntimeId() -join '.')|$title"
if ($env:JARVIS_APPROVED) {
  if ($id -cne $env:JARVIS_APPROVED) { throw 'Target changed' }
  $pattern.Invoke()
}
@{id=$id;title=$title} | ConvertTo-Json -Compress
`;

export async function invokeButton(win: BrowserWindow, label:string, title:string) {
  if (process.platform !== 'win32' || ![label,title].every(s=>typeof s==='string' && s.trim() && s.length<=100 && !/[\x00-\x1f]/.test(s)))
    return 'Informe o botão e a janela, senhor.';
  async function locate(approved='') {
    const {stdout} = await promisify(execFile)('powershell.exe',
      ['-NoProfile','-NonInteractive','-Command',script], {
        windowsHide:true,timeout:6000,encoding:'utf8',
        env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,
          JARVIS_PID:String(process.pid),JARVIS_BUTTON:label,JARVIS_TITLE:title,JARVIS_APPROVED:approved}
      });
    return JSON.parse(stdout) as {id:string;title:string};
  }
  try {
    const target = await locate();
    const confirmation = await dialog.showMessageBox(win,{
      type:'question',message:'Acionar o botão “'+label+'”?',detail:target.title,
      buttons:['Cancelar','Acionar'],defaultId:0,cancelId:0
    });
    if (confirmation.response !== 1) return 'Ação cancelada, senhor.';
    await locate(target.id);
    return 'Botão acionado, senhor.';
  } catch {return 'Não consegui acionar um único botão compatível nessa janela, senhor.';}
}
