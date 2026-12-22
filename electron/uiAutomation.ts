import path from 'node:path';

// Constant worker; all task data travels as JSON on stdin. The element lives
// only for the prepare/dispatch pair. No clipboard, SendKeys or global input.
export const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
export const automation = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Namespace Jarvis -Name Ui -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
'@
if ([Jarvis.Ui]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) { throw 'dpi' }
function Emit($data) { [Console]::WriteLine(($data | ConvertTo-Json -Compress -Depth 4)) }
function Pattern($e,$pattern) {
  $v=$null
  if ($e.TryGetCurrentPattern($pattern,[ref]$v)) { return $v }
}
function Usable($e) {
  return $e -and $e.Current.ProcessId -eq $request.pid -and !$e.Current.IsPassword -and
    $e.Current.IsEnabled -and !$e.Current.IsOffscreen -and !$e.Current.BoundingRectangle.IsEmpty
}
function Identity($e) {
  $i=$e.Current
  return "$($e.GetRuntimeId() -join '.')|$($i.AutomationId)|$($i.Name)|$($i.BoundingRectangle)"
}
function AssertWindow {
  if ([Jarvis.Ui]::GetForegroundWindow() -ne $hw -or $win.Current.ProcessId -ne $request.pid -or
      $win.Current.NativeWindowHandle -ne $request.hwnd) { throw 'changed' }
}
function Hit($e) {
  $walk=[System.Windows.Automation.TreeWalker]::RawViewWalker
  $current=[System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
  for ($n=0;$n -lt 48 -and $current;$n++) {
    if ([System.Windows.Automation.Automation]::Compare($e,$current)) { return $true }
    if ($current.Current.NativeWindowHandle -eq $request.hwnd) { break }
    $current=$walk.GetParent($current)
  }
  return $false
}
function AssertTarget {
  AssertWindow
  if (!(Usable $target) -or (Identity $target) -cne $identity -or !(Hit $target)) { throw 'changed' }
}
function Candidates {
  $scope=[System.Windows.Automation.TreeScope]::Descendants
  $condition=[System.Windows.Automation.Condition]::TrueCondition
  if ($op -eq 'scroll') {
    $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty,$true)
  } elseif ($op -ne 'minimize' -and !$request.point) {
    $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,
      [string]$request.label,[System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  }
  if ($request.point) {
    $walk=[System.Windows.Automation.TreeWalker]::RawViewWalker
    $node=[System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
    $path=@()
    while ($node -and $path.Count -lt 48) {
      $path+=$node
      if ([System.Windows.Automation.Automation]::Compare($node,$win)) { return $path }
      $node=$walk.GetParent($node)
    }
    throw 'changed'
  }
  return $win.FindAll($scope,$condition)
}
try {
  $request=[Console]::ReadLine() | ConvertFrom-Json
  $op=$request.op
  $hw=[IntPtr]([long]$request.hwnd)
  $win=[System.Windows.Automation.AutomationElement]::FromHandle($hw)
  AssertWindow
  if ($request.point) { $x=$request.point.x; $y=$request.point.y }
  $found=@(foreach ($e in (Candidates)) {
    if (!(Usable $e)) { continue }
    $i=$e.Current
    if ($op -eq 'scroll') {
      $scroll=Pattern $e ([System.Windows.Automation.ScrollPattern]::Pattern)
      if (!$scroll -or !$scroll.Current.VerticallyScrollable) { continue }
    } elseif ($op -eq 'minimize') {
      if ($i.ControlType -ne [System.Windows.Automation.ControlType]::Button -or
          $i.Name -notmatch '^(Minimize|Minimizar)$' -or $i.AutomationId -notmatch '^(Minimize|MinimizeButton|MinButton|2)$') {continue}
    } elseif ($i.Name -ine $request.label) {continue}
    if ($op -eq 'type' -and $i.ControlType -ne [System.Windows.Automation.ControlType]::Edit) {continue}
    # A tab and its nested text can share a name. Count only actionable controls.
    if ($op -eq 'click' -and $i.ControlType.ProgrammaticName -notmatch '\.(Button|TreeItem|ComboBox|MenuItem|TabItem)$') {continue}
    $e
  })
  if ($found.Count -ne 1) { Emit @{missing=$true}; exit }
  $target=$found[0]
  $identity=Identity $target
  $i=$target.Current
  $r=$i.BoundingRectangle
  if (!$request.point) {
    $x=[int]($r.X+$r.Width/2)
    $y=[int]($r.Y+$r.Height/2)
  }
  AssertTarget
  $method=$op
  if ($op -eq 'type') {
    if ($i.Name -notmatch '^(Search|Find|Busca|Buscar|Pesquisa|Pesquisar|Localizar|Texto|Text|Editor|Mensagem|Message|Rascunho|Draft)( |$)' -or
        ($i.Name+' '+$i.AutomationId) -match 'password|senha|pin\b|token|secret|address|url|command|terminal|console|payment|card|cartão') {throw 'unsafe'}
    $value=Pattern $target ([System.Windows.Automation.ValuePattern]::Pattern)
    if (!$value -or $value.Current.IsReadOnly -or $value.Current.Value -cne '') {throw 'occupied'}
  } elseif ($op -eq 'scroll') {
    $scroller=Pattern $target ([System.Windows.Automation.ScrollPattern]::Pattern)
    $before=$scroller.Current.VerticalScrollPercent
    $down=$request.direction -eq 'down'
    if ($before -lt 0 -or ($down -and $before -ge 100) -or (!$down -and $before -le 0)) {throw 'edge'}
  } elseif ($op -eq 'click' -or $op -eq 'minimize') {
    $select=Pattern $target ([System.Windows.Automation.SelectionItemPattern]::Pattern)
    $expand=Pattern $target ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    $invoke=Pattern $target ([System.Windows.Automation.InvokePattern]::Pattern)
    if ($select -and $i.ControlType -eq [System.Windows.Automation.ControlType]::TabItem) {
      $method='select'
    } elseif ($expand -and $i.ControlType.ProgrammaticName -match '\.(TreeItem|ComboBox|MenuItem)$') {
      $method='expand'
    } elseif ($invoke -and $i.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
        ($op -eq 'minimize' -or $i.Name -match '^(Voltar|Back|Pesquisar|Search|Ajuda|Help|Exibir|View|Menu|Zoom in|Zoom out|Ampliar|Reduzir|Localizar|Find|Página inicial|Home)$')) {
      $method='invoke'
    } else { throw 'unsafe' }
  } elseif ($op -ne 'locate') {throw 'unsafe'}
  Emit @{point=@($x,$y)}
  if ([Console]::ReadLine() -cne 'dispatch') {exit}
  AssertTarget
  if ($op -eq 'locate') {Emit @{verified=$true};exit}
  if ($method -eq 'select' -and $select.Current.IsSelected -or
      $method -eq 'expand' -and $expand.Current.ExpandCollapseState -eq 'Expanded') {Emit @{verified=$true};exit}
  $applied=$false
  $verified=$false
  switch ($method) {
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
    'expand' {$verified=$expand.Current.ExpandCollapseState -eq 'Expanded'}
    'scroll' {
      $after=$scroller.Current.VerticalScrollPercent
      $verified=$after -ge 0 -and (($down -and $after -gt $before) -or (!$down -and $after -lt $before))
    }
    'type' {
      AssertTarget
      $verified=[string]::Equals($value.Current.Value,$request.text,[StringComparison]::Ordinal)
    }
    'invoke' {if ($op -eq 'minimize') {
      $wp=Pattern $win ([System.Windows.Automation.WindowPattern]::Pattern)
      $verified=$wp.Current.WindowVisualState -eq 'Minimized'
    }}
  }
  Emit @{verified=[bool]$verified}
} catch {
  $code=$_.Exception.Message
  if ($code -notin @('unsafe','occupied','changed','edge')) {$code='unavailable'}
  Emit @{error=$code}
}
`;
