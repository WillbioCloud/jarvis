import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import type { Choice } from './windowGuide';

export type WindowRef = { choice: Choice; app: string };
export type Point = [number, number];
export type Control = {
  name: string;
  role: string;
  id: string;
  focus: boolean;
  browserToolbar?: boolean;
  box: [number, number, number, number];
  point: Point;
};
export type Frame = {
  choice: Choice;
  frame: { x: number; y: number; width: number; height: number; dpi: number };
  png: string;
  controls: Control[];
  password: boolean;
};
export type Input =
  | { action: 'click' | 'double' | 'up' | 'down'; point: Point }
  | { action: 'key'; key: string }
  | { action: 'text'; text: string };

// UIA returns physical desktop pixels. Never request the Value pattern or export editable contents.
const uia = String.raw`
$ErrorActionPreference="Stop"
[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Namespace Jarvis -Name Dpi -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr c);'
if([Jarvis.Dpi]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero){throw 'dpi'}
$ae=[System.Windows.Automation.AutomationElement]
$cache=[System.Windows.Automation.CacheRequest]::new()
foreach($prop in @($ae::NameProperty,$ae::IsPasswordProperty,$ae::ControlTypeProperty,$ae::BoundingRectangleProperty,$ae::IsOffscreenProperty,$ae::AutomationIdProperty,$ae::HasKeyboardFocusProperty,$ae::IsEnabledProperty)){ $cache.Add($prop) }
while($null -ne ($line=[Console]::ReadLine())){
 try {
  $win=$ae::FromHandle([IntPtr][long]$line)
  $top=$win.Current.BoundingRectangle.Top
  $scope=$cache.Activate()
  try { $els=$win.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Automation]::ControlViewCondition) } finally { $scope.Dispose() }
  $masks=[Collections.ArrayList]::new()
  $password=$false
  $items=@(foreach($el in $els){
    $c=$el.Cached
    $role=$c.ControlType.ProgrammaticName.Split('.')[-1]
    if($c.IsPassword -and $c.HasKeyboardFocus){$password=$true}
    $r=$c.BoundingRectangle
    if($c.IsOffscreen -or $r.IsEmpty -or $r.Width -lt 1 -or $r.Height -lt 1){continue}
    $box=@([Math]::Floor($r.Left),[Math]::Floor($r.Top),[Math]::Ceiling($r.Right),[Math]::Ceiling($r.Bottom))
    $edit=$role -in 'Edit','ComboBox'
    if($c.IsPassword -or $edit){[void]$masks.Add($box)}
    if($c.IsPassword -or !$c.IsEnabled -or $role -in 'Pane','Group','Document','Window','Image','Separator'){continue}
    $name=if($edit){''}else{[string]$c.Name}
    $toolbar=$false
    if($role -eq 'Button' -and $c.AutomationId -and $name -and $r.Top -lt $top+240){
      try {
        $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
        $parent=$walker.GetParent($el)
        if($parent.Current.ControlType.ProgrammaticName -eq 'ControlType.ToolBar'){
          for($i=0;$parent -and $i -lt 12;$i++){
            if($parent.Current.ControlType.ProgrammaticName -eq 'ControlType.Document'){break}
            if($parent.Equals($win)){$toolbar=$true;break}
            $parent=$walker.GetParent($parent)
          }
        }
      } catch {}
    }
    @{browserToolbar=$toolbar;role=$role;id=$c.AutomationId;name=$name;box=$box;focus=$c.HasKeyboardFocus}
  })
  [Console]::WriteLine((@{items=$items;masks=$masks;password=$password}|ConvertTo-Json -Compress -Depth 6))
 }catch{[Console]::WriteLine('{"error":"uia"}')}
}`;

function channel(file: string, args: string[], controller: AbortController) {
  const { SystemRoot, TEMP, TMP } = process.env;
  const child = spawn(file, args, {
    windowsHide: true,
    env: { SystemRoot, TEMP, TMP, PATH: join(SystemRoot!, 'System32') },
  });
  const lines = createInterface({ input: child.stdout });
  let pending: { resolve: (data: any) => void; reject: (e: Error) => void } | undefined;
  const fail = (reason: string) => controller.abort(new Error(reason));
  const dispose = () => {
    pending?.reject(controller.signal.reason);
    lines.close();
    child.kill();
  };
  controller.signal.addEventListener('abort', dispose, { once: true });
  child.stderr.resume();
  child.on('error', () => fail('worker'));
  child.stdin.on('error', () => fail('worker'));
  child.once('close', () => fail('worker'));
  lines.on('line', (line) => {
    try {
      const value = JSON.parse(line);
      if (value.recovering) return;
      if (value.error) return fail(value.error);
      const call = pending;
      pending = undefined;
      call?.resolve(value);
    } catch {
      fail('protocol');
    }
  });
  return async <T>(data: object | number): Promise<T> => {
    controller.signal.throwIfAborted();
    if (pending) throw Error('busy');
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      child.stdin.write(JSON.stringify(data) + '\n');
    });
  };
}
export function createHands(exe: string, controller: AbortController) {
  controller.signal.throwIfAborted();
  const rust = channel(exe, ['agent'], controller);
  const query = channel(
    join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', uia],
    controller,
  );
  let password = false;
  return {
    list: () => rust<{ active: number; windows: WindowRef[] }>({ op: 'list' }),
    focus: (choice: Choice) => rust({ op: 'focus', choice }),
    async observe(choice: Choice): Promise<Frame> {
      await rust({ op: 'focus', choice });
      const snapshot = () => query<{ items: Control[]; masks: number[][]; password: boolean }>(choice.hwnd);
      let tree = await snapshot();
      if (tree.items.length < 8) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        tree = await snapshot();
      }
      const { items, masks, password: secret } = tree;
      password = secret;
      const result = await rust<Frame | { stale: true }>({ op: 'observe', choice, masks });
      if ('stale' in result) throw Error('stale-frame');
      const { frame, png } = result;
      const controls: Control[] = [];
      for (const item of items) {
        const [l, t, r, b] = item.box;
        const cx = Math.floor((l + r) / 2),
          cy = Math.floor((t + b) / 2);
        if (
          item.role !== 'Edit' &&
          item.role !== 'ComboBox' &&
          masks.some(([x, y, x2, y2]) => cx >= x && cx < x2 && cy >= y && cy < y2)
        )
          continue;
        const x = cx - frame.x,
          y = cy - frame.y;
        if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) continue;
        controls.push({
          ...item,
          name: item.name.slice(0, 120),
          id: item.id.slice(0, 80),
          point: [x, y],
          box: [l - frame.x, t - frame.y, r - frame.x, b - frame.y],
        });
      }
      return { choice, frame, png, controls, password };
    },
    hover: async (point:Point) => {
      const result = await rust<{applied:boolean}>({ op:'act',action:'hover',point });
      return result.applied;
    },
    act: (action: Input) => {
      if (password && (action.action === 'text' || action.action === 'key')) throw Error('password');
      return rust({ op: 'act', ...action });
    },
  };
}
