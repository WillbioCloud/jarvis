import path from 'node:path';

// Constant worker; all task data travels as JSON on stdin. The element lives
// only for the prepare/dispatch pair. No clipboard, SendKeys or global input.
export const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
export const automation = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Namespace Jarvis -Name Ui -ReferencedAssemblies System.Drawing -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetDpiForWindow(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ScreenToClient(System.IntPtr h,ref System.Drawing.Point p);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h,uint msg,System.IntPtr w,System.IntPtr l,uint flags,uint ms,out System.IntPtr result);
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
  if ($request.tab -and $win.Current.Name -cne $caption) {throw 'changed'}
  if (!(Usable $target) -or (Identity $target) -cne $identity -or !(Hit $target)) { throw 'changed' }
}
function Candidates {
  $scope=[System.Windows.Automation.TreeScope]::Descendants
  $condition=[System.Windows.Automation.Condition]::TrueCondition
  if ($request.tab -and !$request.point) {
    $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::TabItem)
  } elseif ($op -eq 'scroll') {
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
  $caption = $win.Current.Name
  $browser = $win.Current.ClassName -eq 'Chrome_WidgetWin_1' -and (Get-Process -Id $request.pid).ProcessName -eq 'chrome'
  if ($request.chrome -and !$browser) {throw 'changed'}
  $visualTab = $request.tab -and $request.point
  if ($request.point) { $x=$request.point.x; $y=$request.point.y }
  $found=@(foreach ($e in (Candidates)) {
    if (!(Usable $e)) { continue }
    $i=$e.Current
    if ($request.tab) {
      if ($i.ControlType -ne [System.Windows.Automation.ControlType]::TabItem) {continue}
      if (!$visualTab -and $i.Name.IndexOf($request.label,[StringComparison]::OrdinalIgnoreCase) -lt 0) {continue}
      if ($browser -and $i.BoundingRectangle.Top -gt $win.Current.BoundingRectangle.Top+65*[Jarvis.Ui]::GetDpiForWindow($hw)/96) {continue}
    } elseif ($op -eq 'scroll') {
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
  if ($request.tab -and $found.Count -gt 1) {throw 'ambiguous'}
  # Without an accessible tab object, restrict visual dispatch to the browser's
  # top strip, away from window buttons, page content and editable controls.
  $strip = $false
  if (!$found.Count -and $visualTab -and $browser) {
    $bounds=$win.Current.BoundingRectangle
    $scale=[Jarvis.Ui]::GetDpiForWindow($hw)/96
    $hit=[System.Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($x,$y))
    if ($x -lt $bounds.Left+40*$scale -or $x -gt $bounds.Right-160*$scale -or
        $y -lt $bounds.Top+6*$scale -or $y -gt $bounds.Top+38*$scale -or
        !(Usable $hit) -or $hit.Current.ControlType.ProgrammaticName -notmatch '\.(Pane|Text|Tab|Group|Custom|Window)$') {throw 'unsafe'}
    $found=@($hit)
    $strip=$true
  }
  if ($found.Count -ne 1) { Emit @{missing=$true}; exit }
  $target=$found[0]
  if ($visualTab -and !$strip -and $target.Current.Name -and
      $target.Current.Name.IndexOf($request.label,[StringComparison]::OrdinalIgnoreCase) -lt 0) {throw 'changed'}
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
    } elseif ($request.tab -and $invoke -and !$strip) {
      $method='invokeTab'
    } elseif ($request.tab) {
      if (!$visualTab) {Emit @{missing=$true};exit}
      $method='visualTab'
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
    'invokeTab' { $invoke.Invoke() }
    'visualTab' {
      $pt=[Drawing.Point]::new([int]$x,[int]$y)
      if (![Jarvis.Ui]::ScreenToClient($hw,[ref]$pt) -or $pt.X -lt 0 -or $pt.Y -lt 0) {throw 'changed'}
      $packed=[IntPtr](($pt.Y -shl 16) -bor $pt.X)
      $result=[IntPtr]::Zero
      # One client-area click on the bound HWND. Never move the physical cursor.
      if (![Jarvis.Ui]::SendMessageTimeout($hw,513,[IntPtr]1,$packed,2,500,[ref]$result)) {throw 'dispatch'}
      if (![Jarvis.Ui]::SendMessageTimeout($hw,514,[IntPtr]0,$packed,2,500,[ref]$result)) {throw 'dispatch'}
    }
    'expand' { $expand.Expand() }
    'invoke' { $invoke.Invoke() }
  }
  if (!$applied) {Emit @{applied=$true}}
  Start-Sleep -Milliseconds 130
  switch ($method) {
    {$_ -in 'select','invokeTab','visualTab'} {
      $clock=[Diagnostics.Stopwatch]::StartNew()
      do {
        AssertWindow
        if ($select) { $verified=$select.Current.IsSelected }
        elseif ($browser) {
          $verified=$win.Current.Name -cne $caption -and $win.Current.Name.IndexOf($request.label,[StringComparison]::OrdinalIgnoreCase) -ge 0
        } else {
          $selected=Pattern $target ([System.Windows.Automation.SelectionItemPattern]::Pattern)
          $verified=$selected -and $selected.Current.IsSelected
        }
        if (!$verified) {Start-Sleep -Milliseconds 60}
      } while (!$verified -and $clock.ElapsedMilliseconds -lt 1200)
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
    'invoke' {if ($op -eq 'minimize') {
      $wp=Pattern $win ([System.Windows.Automation.WindowPattern]::Pattern)
      $verified=$wp.Current.WindowVisualState -eq 'Minimized'
    }}
  }
  Emit @{verified=[bool]$verified}
} catch {
  $code=$_.Exception.Message
  if ($code -notin @('unsafe','occupied','changed','edge','ambiguous','dispatch')) {$code='unavailable'}
  Emit @{error=$code}
}
`;
