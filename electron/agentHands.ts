import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import type { Choice } from './windowGuide';

export type WindowRef = { choice: Choice; app: string; exStyle?: number };
// WS_EX_TOPMOST, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT. Native code enforces this again.
export function eligibleWindow(w:WindowRef) {
  return !!w.choice.title.trim() && ((w.exStyle ?? 0) & (0x8 | 0x80 | 0x20)) === 0;
}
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
  surface?: Choice;
  choice: Choice;
  frame: { x: number; y: number; width: number; height: number; dpi: number };
  png: string;
  controls: Control[];
  password: boolean;
  visualOnly?: boolean;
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

// A broken control/name provider must not disable masking. The independent
// worker only requests password and editable rectangles, never values.
const privacy = uia.slice(0,uia.indexOf('$cache=')) + String.raw`
$filters=[System.Windows.Automation.Condition[]]@(
  [System.Windows.Automation.PropertyCondition]::new($ae::IsPasswordProperty,$true),
  [System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit),
  [System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::ComboBox)
)
$condition=[System.Windows.Automation.OrCondition]::new($filters)
while($null -ne ($line=[Console]::ReadLine())){
 try {
  $win=$ae::FromHandle([IntPtr][long]$line)
  $masks=[Collections.ArrayList]::new()
  foreach($el in $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)){
    $c=$el.Current
    if($c.IsOffscreen){continue}
    $r=$c.BoundingRectangle
    if($r.IsEmpty){throw 'mask'}
    [void]$masks.Add(@([Math]::Floor($r.Left),[Math]::Floor($r.Top),[Math]::Ceiling($r.Right),[Math]::Ceiling($r.Bottom)))
  }
  [Console]::WriteLine((@{items=@();masks=$masks;password=$true;visualOnly=$true}|ConvertTo-Json -Compress -Depth 6))
 }catch{[Console]::WriteLine('{"error":"privacy"}')}
}`;

type Tree={items:Control[]; masks:number[][]; password:boolean; visualOnly?:boolean};
export async function readControls(read:()=>Promise<Tree>, mask:()=>Promise<Tree>, signal:AbortSignal) {
  try {
    return await read();
  } catch {
    signal.throwIfAborted();
    console.info('[Desktop] UIA indisponível · tentando captura visual protegida');
    try {
      const tree=await mask();
      if (!Array.isArray(tree.masks)) throw Error('privacy');
      return {...tree,items:[],password:true,visualOnly:true};
    } catch {
      signal.throwIfAborted();
      throw Error('privacy');
    }
  }
}

function channel(file: string, args: string[], controller: AbortController, active?:()=>void) {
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
      if (value.operatorActive) { active?.(); return; }
      if (value.paused) {
        const call=pending;
        pending=undefined;
        call?.reject(Error('paused'));
        return;
      }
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
  let onActivity:(()=>void)|undefined;
  const rust = channel(exe, ['agent'], controller,()=>onActivity?.());
  function reader(script:string) {
    let worker:AbortController | undefined;
    let query:ReturnType<typeof channel>;
    const stop=()=>worker?.abort();
    controller.signal.addEventListener('abort',stop,{once:true});
    return async (hwnd:number)=>{
      controller.signal.throwIfAborted();
      if (!worker || worker.signal.aborted) {
        worker=new AbortController();
        query=channel(join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'),
          ['-NoProfile','-NonInteractive','-Command',script],worker);
      }
      const current=worker;
      const timeout=setTimeout(()=>current.abort(Error('uia-timeout')),3500);
      try {return await query<Tree>(hwnd)} finally {clearTimeout(timeout)}
    };
  }
  const query=reader(uia), mask=reader(privacy);
  let password = false;
  return {
    onActivity:(fn?:()=>void)=>{onActivity=fn;},
    begin: (card=0) => rust<{idle:boolean;edits:number}>({op:'begin',card}),
    check: () => rust({op:'check'}),
    list: () => rust<{ active: number; windows: WindowRef[] }>({ op: 'list' }),
    focus: (choice: Choice) => rust({ op: 'focus', choice }),
    async observe(choice: Choice, passive=false): Promise<Frame> {
      // Passive descriptions never send a native focus request. Rust checks foreground at capture.
      const {surface}=passive ? {surface:undefined} : await rust<{surface?:Choice}>({ op: 'focus', choice });
      const hwnd=surface?.hwnd ?? choice.hwnd;
      const snapshot=()=>readControls(()=>query(hwnd),()=>mask(hwnd),controller.signal);
      let tree=await snapshot();
      if (!tree.visualOnly && tree.items.length<8) {
        await new Promise(resolve=>setTimeout(resolve,300));
        tree=await snapshot();
      }
      const { items, masks, password: secret } = tree;
      password = secret;
      const result = await rust<Frame | { stale: true }>({ op: 'observe', choice, surface, masks });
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
      return { choice, surface, frame, png, controls, password, visualOnly:tree.visualOnly };
    },
    hover: async (point:Point) => {
      const result = await rust<{applied:boolean}>({ op:'act',action:'hover',point });
      return result.applied;
    },
    act: (action: Input) => {
      if (password && (action.action === 'text' || action.action === 'key')) throw Error('password');
      return rust<{applied:boolean;partial?:boolean}>({ op: 'act', ...action }).then(result=>{
        if (result.partial) throw Error('partial-text');
        if (result.applied!==true) throw Error('stale-frame');
      });
    },
  };
}
