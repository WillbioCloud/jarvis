import path from 'node:path';
import type {UiStep} from './uiPlan';
import {risky,type Control} from './uiTools';
export {risky};

// Evaluate the actual accessible target, including icon identifiers, not just
// the words used to request it. Never let the model provide the approval.
export async function authorizeTarget(step:UiStep,target:Control,approve:(description:string)=>Promise<void>,visual=false){
  if(step.op!=='click'&&step.op!=='key')return;
  const name=target.name.trim();
  const label='label' in step?step.label:step.key;
  const sensitive=step.op==='key' && ['Enter','Space','Delete','Backspace'].includes(step.key);
  if(sensitive || risky([label,name,target.id].join(' ')) ||
      step.op==='click' && (visual || !/[\p{L}\p{N}]/u.test(name))){
    await approve('Autorizar uma vez? '+label+' · '+target.role+' · '+(name||target.id||'ícone sem nome')+
      '\nPode enviar, excluir, publicar ou iniciar trabalho.');
  }
}


// Constant worker; all task data travels as JSON on stdin. The element lives
// only for the prepare/dispatch pair. No clipboard, SendKeys or global input.
export const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
export const automation = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName @('UIAutomationClient','UIAutomationTypes','WindowsBase')
Add-Type -Namespace Jarvis -Name Ui -ReferencedAssemblies System.Drawing -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetDpiForWindow(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsChild(System.IntPtr parent,System.IntPtr child);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h,out uint pid);
'@
if ([Jarvis.Ui]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) { throw 'dpi' }
function Emit($data) { [Console]::WriteLine(($data | ConvertTo-Json -Compress -Depth 4)) }
function Pattern($e,$pattern) {
  $v=$null
  if ($e.TryGetCurrentPattern($pattern,[ref]$v)) { return $v }
}
function Usable($e) {
  return $e -and ($e.Current.ProcessId -eq $request.pid -or
    ($corePid -and $e.Current.ProcessId -eq $corePid -and [Jarvis.Ui]::IsChild($hw,$core))) -and !$e.Current.IsPassword -and
    $e.Current.IsEnabled -and !$e.Current.IsOffscreen -and !$e.Current.BoundingRectangle.IsEmpty
}
function Identity($e) {
  $i=$e.Current
  return "$($e.GetRuntimeId() -join '.')|$($i.AutomationId)|$($i.Name)|$($i.BoundingRectangle)"
}
function AssertWindow {
  # The native monitor owns focus recovery. Never dispatch from a hidden window.
  $wait=[Diagnostics.Stopwatch]::StartNew()
  while ([Jarvis.Ui]::GetForegroundWindow() -ne $hw -and $wait.ElapsedMilliseconds -lt 8000) {
    Start-Sleep -Milliseconds 35
  }
  if ([Jarvis.Ui]::GetForegroundWindow() -ne $hw -or $win.Current.ProcessId -ne $request.pid -or
      $win.Current.NativeWindowHandle -ne $request.hwnd) { throw 'changed' }
}
function Hit($e) {
  $walk=[System.Windows.Automation.TreeWalker]::RawViewWalker
  $current=[System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
  for ($n=0;$n -lt 48 -and $current;$n++) {
    if ($current.Current.IsPassword) {throw 'unsafe'}
    if ([System.Windows.Automation.Automation]::Compare($e,$current)) { return $true }
    if ($current.Current.NativeWindowHandle -eq $request.hwnd) { break }
    $current=$walk.GetParent($current)
  }
  return $false
}
function AssertTarget {
  AssertWindow
  if ($op -eq 'key' -and !$target.Current.HasKeyboardFocus) {throw 'changed'}
  if ($win.Current.Name -cne $caption) {throw 'changed'}
  if (!(Usable $target) -or (Identity $target) -cne $identity -or !(Hit $target)) { throw 'changed' }
}
function Describe($e) {
  $i=$e.Current
  return @{name=$i.Name;role=$i.ControlType.ProgrammaticName.Split('.')[-1];id=$i.AutomationId}
}
function Snapshot {
  AssertWindow
  $all=$win.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Automation]::ControlViewCondition)
  $nodes=@(foreach($node in $all) {
    if (!(Usable $node)) {continue}
    $d=Describe $node
    if ($d.role -in 'Edit','Document','ComboBox') {$d.name=''}
    if ($request.op -eq 'observe') {
      if ($d.role -in 'Edit','Document','ComboBox' -or $node.Current.IsPassword) {continue}
      if ($d.role -eq 'Button') {
        $expansion=Pattern $node ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
        if ($expansion -and $expansion.Current.ExpandCollapseState -ne 'LeafNode') {
          $d.expanded=$expansion.Current.ExpandCollapseState -eq 'Expanded'
        }
      }
      $ancestor=([System.Windows.Automation.TreeWalker]::ControlViewWalker).GetParent($node)
      $private=$false
      while ($ancestor -and $ancestor.Current.NativeWindowHandle -ne $request.hwnd) {
        if ($ancestor.Current.IsPassword -or $ancestor.Current.ControlType.ProgrammaticName -match '\.(Edit|ComboBox)$') {$private=$true; break}
        $ancestor=([System.Windows.Automation.TreeWalker]::ControlViewWalker).GetParent($ancestor)
      }
      if ($private) {continue}
    }
    $parent=([System.Windows.Automation.TreeWalker]::ControlViewWalker).GetParent($node)
    if ($parent) {$d.parent=$parent.GetRuntimeId() -join '.'}
    $d.y=$node.Current.BoundingRectangle.Top
    $d.runtime=$node.GetRuntimeId() -join '.'
    $d.focus=$node.Current.HasKeyboardFocus
    [pscustomobject]$d
  })
  return $nodes
}
function Changed($before,$after) {
  # A move of focus alone is not evidence of an invocation.
  if ($request.tab) {
    return $browser -and $caption -cne $win.Current.Name -and $win.Current.Name.IndexOf($request.label,[StringComparison]::OrdinalIgnoreCase) -ge 0
  }
  $prior=@{}
  foreach ($b in $before) {$prior[$b.runtime]=$b}
  if ($op -eq 'scroll') {
    foreach($a in $after) {
      $b=$prior[$a.runtime]
      if (!$a.name -or $b.name -cne $a.name) {continue}
      if ($b -and (($down -and $a.y -lt $b.y) -or (!$down -and $a.y -gt $b.y))) {return $true}
    }
    return $false
  }
  if ($op -eq 'key' -and $request.key -eq 'Ctrl+L') {
    $focus=[System.Windows.Automation.AutomationElement]::FocusedElement
    return (Usable $focus) -and $focus.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit' -and
      ($focus.Current.AutomationId -match 'address|urlbar|omnibox' -or $focus.Current.Name -match 'endereços?|address')
  }
  if ($op -eq 'key' -and $request.key -in 'Ctrl+T','Ctrl+Shift+T') {
    return @($after | Where-Object {$_.role -eq 'TabItem'}).Count -gt @($before | Where-Object {$_.role -eq 'TabItem'}).Count
  }
  if ($op -eq 'key' -and $request.key -eq 'Tab') {
    return [bool]($after | Where-Object {$_.focus -and $_.runtime -ne $runtime})
  }
  if ($win.Current.Name -cne $caption -and $op -ne 'scroll') {return $true}
  if (!$after.Count) {return $false}
  $same=$after | Where-Object {$_.runtime -eq $runtime}
  if ($same -and $same.name -cne $targetName -and $same.role -notin 'Edit','Document') {return $true}
  $origin=$before | Where-Object {$_.runtime -eq $runtime} | Select-Object -First 1
  # A changed status or a newly displayed document is an observable effect.
  foreach ($a in $after) {
    if ($a.role -notin 'StatusBar','Document','Text') {continue}
    if ($a.role -eq 'Text' -and (!$origin.parent -or $a.parent -ne $origin.parent)) {continue}
    $b=$prior[$a.runtime]
    if ((!$b -and $a.role -eq 'Document') -or ($b -and $a.name -and $a.name -cne $b.name)) {return $true}
  }
  return $false
}
function Candidates {
  if ($op -eq 'key') { return [System.Windows.Automation.AutomationElement]::FocusedElement }
  if ($request.point) {
    $walk=[System.Windows.Automation.TreeWalker]::RawViewWalker
    $node=[System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
    $path=@()
    while ($node -and $path.Count -lt 48) {
      if ($node.Current.IsPassword) {throw 'unsafe'}
      $path+=$node
      if ([System.Windows.Automation.Automation]::Compare($node,$win)) { return $path }
      $node=$walk.GetParent($node)
    }
    throw 'changed'
  }
  return $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Automation]::ControlViewCondition)
}
try {
  $request=[Console]::ReadLine() | ConvertFrom-Json
  $op=$request.op
  $hw=[IntPtr]([long]$request.hwnd)
  $win=[System.Windows.Automation.AutomationElement]::FromHandle($hw)
  AssertWindow
  # ApplicationFrameHost owns the title bar. Bind only its visible CoreWindow child.
  $corePid=0
  if ($win.Current.ClassName -eq 'ApplicationFrameWindow' -and (Get-Process -Id $request.pid).ProcessName -eq 'ApplicationFrameHost') {
    $class=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty,'Windows.UI.Core.CoreWindow')
    $children=@($win.FindAll([System.Windows.Automation.TreeScope]::Children,$class) | Where-Object {!$_.Current.IsOffscreen})
    if ($children.Count -eq 1) {
      $core=[IntPtr]$children[0].Current.NativeWindowHandle
      [uint32]$owner=0
      [void][Jarvis.Ui]::GetWindowThreadProcessId($core,[ref]$owner)
      if ($owner -eq $children[0].Current.ProcessId -and [Jarvis.Ui]::IsChild($hw,$core)) {$corePid=$owner}
    }
  }
  $caption = $win.Current.Name
  $browser = $win.Current.ClassName -eq 'Chrome_WidgetWin_1' -and (Get-Process -Id $request.pid).ProcessName -eq 'chrome'
  if ($request.chrome -and !$browser) {throw 'changed'}
  if ($op -eq 'observe') {
    $tree=@(Snapshot | Select-Object -First 200 -Property @('name','role','id','runtime','parent','focus','expanded'))
    Emit @{controls=$tree;verified=$true}
    exit
  }
  if ($request.point) { $x=$request.point.x; $y=$request.point.y }
  $fallback=@()
  $found=@(foreach ($e in (Candidates)) {
    if (!(Usable $e)) {continue}
    $i=$e.Current
    $role=$i.ControlType.ProgrammaticName.Split('.')[-1]
    if ($request.tab) {
      if ($role -ne 'TabItem') {continue}
      if ($browser -and $i.BoundingRectangle.Top -gt $win.Current.BoundingRectangle.Top+65*[Jarvis.Ui]::GetDpiForWindow($hw)/96) {continue}
    } elseif ($op -eq 'scroll') {
      $scroll=Pattern $e ([System.Windows.Automation.ScrollPattern]::Pattern)
      if (!$scroll -or !$scroll.Current.VerticallyScrollable) {
        if ($role -in 'Document','List','DataGrid','Tree') {$fallback+=$e}
        continue
      }
    } elseif ($op -eq 'minimize') {
      if ($role -ne 'Button' -or $i.Name -notmatch '^(Minimize|Minimizar)$' -or $i.AutomationId -notmatch '^(Minimize|MinimizeButton|MinButton|2)$') {continue}
    } elseif ($op -eq 'type' -and $role -ne 'Edit') {continue}
    elseif ($op -eq 'click' -and $role -notin 'Button','Hyperlink','ListItem','TreeItem','ComboBox','MenuItem','TabItem','CheckBox','RadioButton','DataItem','SplitButton','Custom') {continue}
    $e
  })
  if (!$found.Count -and $op -eq 'scroll') {$found=$fallback}
  if (!$found.Count -and $request.point -and $op -eq 'click') {
    $hit=[System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
    if (!(Usable $hit) -or $hit.Current.ControlType.ProgrammaticName -notmatch '\.(Pane|Text|Tab|Group|Image|Document|Window)$') {throw 'unsafe'}
    if ($request.tab) {
      $bounds=$win.Current.BoundingRectangle
      $scale=[Jarvis.Ui]::GetDpiForWindow($hw)/96
      if (!$browser -or $x -lt $bounds.Left+40*$scale -or $x -gt $bounds.Right-160*$scale -or
        $y -lt $bounds.Top+6*$scale -or $y -gt $bounds.Top+38*$scale) {throw 'unsafe'}
    }
    $found=@($hit)
  }
  if (!$found.Count) {Emit @{missing=$true};exit}
  $names=@(foreach ($item in $found) {Describe $item})
  Emit @{candidates=$names}
  $index=[int][Console]::ReadLine()
  if ($index -lt 0 -or $index -ge $found.Count) {throw 'changed'}
  $target=$found[$index]
  $identity=Identity $target
  $runtime=$target.GetRuntimeId() -join '.'
  $i=$target.Current
  $targetName=$i.Name
  if ($targetName -cne $names[$index].name -or $i.AutomationId -cne $names[$index].id -or
      $i.ControlType.ProgrammaticName.Split('.')[-1] -cne $names[$index].role) {throw 'changed'}
  $r=$i.BoundingRectangle
  if (!$request.point) {
    $x=[int]($r.X+$r.Width/2)
    $y=[int]($r.Y+$r.Height/2)
  }
  AssertTarget
  $method=$op
  if ($op -eq 'type') {
    if (($i.Name+' '+$i.AutomationId) -match 'password|senha|pin\b|token|secret|address|url|command|terminal|console|payment|card|cartão') {throw 'unsafe'}
    $value=Pattern $target ([System.Windows.Automation.ValuePattern]::Pattern)
    if (!$value -or $value.Current.IsReadOnly -or $value.Current.Value -cne '') {throw 'occupied'}
  } elseif ($op -eq 'scroll') {
    $down=$request.direction -eq 'down'
    $scroller=Pattern $target ([System.Windows.Automation.ScrollPattern]::Pattern)
    if (!$scroller -or !$scroller.Current.VerticallyScrollable) {$method='input'}
    else {
      $before=$scroller.Current.VerticalScrollPercent
      if ($before -lt 0 -or ($down -and $before -ge 100) -or (!$down -and $before -le 0)) {throw 'edge'}
    }
  } elseif ($op -eq 'key') {
    if (!$i.HasKeyboardFocus) {throw 'changed'}
    $method='input'
    if ($request.key -eq 'Enter' -and $i.ControlType.ProgrammaticName -match '\.(Button|Hyperlink|MenuItem)$') {
      $invoke=Pattern $target ([System.Windows.Automation.InvokePattern]::Pattern)
      if ($invoke) {$method='invoke'}
    } elseif ($request.key -eq 'Space') {
      $toggle=Pattern $target ([System.Windows.Automation.TogglePattern]::Pattern)
      if ($toggle) {$method='toggle';$initial=$toggle.Current.ToggleState}
    }
  } elseif ($op -eq 'click' -or $op -eq 'minimize') {
    $select=Pattern $target ([System.Windows.Automation.SelectionItemPattern]::Pattern)
    $expand=Pattern $target ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    $invoke=Pattern $target ([System.Windows.Automation.InvokePattern]::Pattern)
    $toggle=Pattern $target ([System.Windows.Automation.TogglePattern]::Pattern)
    if ($select) {$method='select'}
    elseif ($toggle) {$method='toggle';$initial=$toggle.Current.ToggleState}
    elseif ($expand -and $expand.Current.ExpandCollapseState -ne 'LeafNode') {$method='expand'}
    elseif ($invoke) {$method='invoke'}
    elseif ($op -eq 'click') {$method='input'}
    else {throw 'unsafe'}
  } elseif ($op -ne 'locate') {throw 'unsafe'}
  Emit @{point=@($x,$y)}
  if ([Console]::ReadLine() -cne 'dispatch') {exit}
  if ($method -in 'input','invoke') {$baseline=@(Snapshot)}
  AssertTarget
  if ($op -eq 'locate') {Emit @{verified=$true};exit}
  if ($method -eq 'select' -and $select.Current.IsSelected -or
      $method -eq 'expand' -and $expand.Current.ExpandCollapseState -eq 'Expanded') {Emit @{verified=$true};exit}
  $applied=$false
  $verified=$false
  switch ($method) {
    'input' {
      Emit @{input=$true}
      if ([Console]::ReadLine() -cne 'verify') {exit}
      $applied=$true
    }
    'toggle' {
      if ($toggle.Current.ToggleState -ne $initial) {throw 'changed'}
      $toggle.Toggle()
    }
    'type' {
      $iter=[Globalization.StringInfo]::GetTextElementEnumerator([string]$request.text)
      $prefix=''
      while ($iter.MoveNext()) {
        AssertTarget
        $current=$value.Current
        if ($current.IsReadOnly -or ![string]::Equals($current.Value,$prefix,[StringComparison]::Ordinal)) { throw 'changed' }
        $next=$prefix+$iter.GetTextElement()
        $value.SetValue($next)
        if (!$applied) { $applied=$true; Emit @{applied=$true} }
        # Some providers expose the old value briefly. Poll only the read side.
        $clock=[Diagnostics.Stopwatch]::StartNew()
        do {
          Start-Sleep -Milliseconds 35
          $actual=$value.Current.Value
          if ([string]::Equals($actual,$next,[StringComparison]::Ordinal)) { break }
          if (![string]::Equals($actual,$prefix,[StringComparison]::Ordinal) -or $clock.ElapsedMilliseconds -gt 400) { throw 'changed' }
        } while ($true)
        $prefix=$next
      }
    }
    'scroll' {
      if ($before -ne $scroller.Current.VerticalScrollPercent) { throw 'changed' }
      $amount=if ($down) {'LargeIncrement'} else {'LargeDecrement'}
      $scroller.Scroll('NoAmount',$amount)
    }
    'select' { $select.Select() }
    'expand' { $expand.Expand() }
    'invoke' { $invoke.Invoke() }
  }
  if (!$applied) {Emit @{applied=$true}}
  Start-Sleep -Milliseconds 130
  switch ($method) {
    'select' {$verified=$select.Current.IsSelected}
    'toggle' {$verified=$toggle.Current.ToggleState -ne $initial}
    {$_ -in 'invoke','input'} {
      $clock=[Diagnostics.Stopwatch]::StartNew()
      do {
        if ($op -eq 'minimize') {
          $wp=Pattern $win ([System.Windows.Automation.WindowPattern]::Pattern)
          $verified=$wp.Current.WindowVisualState -eq 'Minimized'
        } else {
          $after=@(Snapshot)
          $verified=Changed $baseline $after
        }
        if (!$verified) {Start-Sleep -Milliseconds 80}
      } while (!$verified -and $clock.ElapsedMilliseconds -lt 1800)
    }
    'expand' {$verified=$expand.Current.ExpandCollapseState -eq 'Expanded'}
    'scroll' {
      $after=$scroller.Current.VerticalScrollPercent
      $verified=$after -ge 0 -and (($down -and $after -gt $before) -or (!$down -and $after -lt $before))
    }
    'type' {
      AssertTarget
      $verified=[string]::Equals($value.Current.Value,$request.text,[StringComparison]::Ordinal)
    }
  }
  Emit @{verified=[bool]$verified}
} catch {
  $code=$_.Exception.Message
  if ($code -notin @('unsafe','occupied','changed','edge','ambiguous','dispatch')) {$code='unavailable'}
  Emit @{error=$code}
}
`;
