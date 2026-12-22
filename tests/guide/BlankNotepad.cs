// Fixture for an opt-in interactive Windows test. No input injection, no screenshots.
// Only consider a newly opened Notepad window. Never inspect existing documents.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

class BlankNotepad {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    delegate bool Visit(IntPtr h,IntPtr arg);
    [DllImport("user32")] static extern bool EnumWindows(Visit callback,IntPtr arg);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32")] static extern bool ShowWindow(IntPtr h,int mode);
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder title,int n);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int n);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    static List<IntPtr> Windows() {
        var list=new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr _) {
            var name=new StringBuilder(128);
            GetClassName(h,name,128);
            if(name.ToString()=="Notepad") list.Add(h);
            return true;
        },IntPtr.Zero);
        return list;
    }
    static void Require(bool ok,string code) {
        if(!ok) { Console.WriteLine("FAIL "+code); Environment.Exit(1); }
    }
    static bool BlankTitle(IntPtr h) {
        var title=new StringBuilder(256);
        GetWindowText(h,title,256);
        return System.Text.RegularExpressions.Regex.IsMatch(title.ToString().Trim(),
            @"^(Sem título|Untitled)\s+[-–]\s+(Bloco de [Nn]otas|Notepad)$");
    }
    static AutomationElementCollection Find(AutomationElement root,ControlType type) {
        return root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,type));
    }
    static void Main(string[] args) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        if(args[0]=="open") {
            var existing=Windows();
            Process.Start(Path.Combine(Environment.SystemDirectory,"notepad.exe"));
            for(int i=0;i<80;i++) {
                Thread.Sleep(125);
                foreach(var h in Windows()) if(!existing.Contains(h) && IsWindowVisible(h) && BlankTitle(h)) {
                    Console.WriteLine(h.ToInt64()); return;
                }
            }
            Require(false,"no-new-blank-window");
        }
        IntPtr target=new IntPtr(long.Parse(args[1]));
        int pid;
        GetWindowThreadProcessId(target,out pid);
        if(args[0]=="return" || args[0]=="panel") {
            var title=new StringBuilder(256);
            GetWindowText(target,title,256);
            Require(title.ToString()=="JARVIS · Guia visual" && Process.GetProcessById(pid).ProcessName.ToLowerInvariant()=="electron","panel");
            if(args[0]=="panel") {Console.WriteLine(GetForegroundWindow()==target?"front":"behind");return;}
            SetForegroundWindow(target);
            if(GetForegroundWindow()!=target) {
                try {AutomationElement.FromHandle(target).SetFocus();}
                catch(InvalidOperationException) {Require(false,"panel-focus");}
            }
            Thread.Sleep(100);
            Require(GetForegroundWindow()==target,"switch");
            return;
        }
        Require(Windows().Contains(target) && IsWindowVisible(target) && BlankTitle(target)
          && Process.GetProcessById(pid).ProcessName.ToLowerInvariant()=="notepad","identity");
        if(args[0]=="focus") {
            SetForegroundWindow(target);
            if(GetForegroundWindow()!=target) {
                var editors=Find(AutomationElement.FromHandle(target),ControlType.Document);
                Require(editors.Count==1,"editor");
                editors[0].SetFocus();
            }
            Thread.Sleep(70);
            Require(GetForegroundWindow()==target,"focus");
            return;
        }
        if(args[0]=="verify") {
            Require(GetForegroundWindow()==target,"lost-focus");
            return;
        }
        var root=AutomationElement.FromHandle(target);
        var docs=Find(root,ControlType.Document);
        var tabs=Find(root,ControlType.TabItem);
        Require(docs.Count==1 && tabs.Count<=1,"not-single-document-"+docs.Count+"-"+tabs.Count);
        var doc=(TextPattern)docs[0].GetCurrentPattern(TextPattern.Pattern);
        Require(doc.DocumentRange.GetText(4).TrimEnd('\r','\n').Length==0,"nonempty");
        if(IsIconic(target) && args[0]=="restore") {
            ShowWindow(target,9);
            Thread.Sleep(500);
        }
        Require(!IsIconic(target),"minimized");
        if(args[0]=="minimize" || args[0]=="close") {
            Require(GetForegroundWindow()==target && tabs.Count==1,"unsafe-window-state");
            var window=(WindowPattern)root.GetCurrentPattern(WindowPattern.Pattern);
            if(args[0]=="minimize") window.SetWindowVisualState(WindowVisualState.Minimized);
            else window.Close();
            for(int i=0;i<30;i++) {
                if(args[0]=="minimize" ? IsIconic(target) : !Windows().Contains(target))return;
                Thread.Sleep(50);
            }
            Require(false,"state-change-failed");
        }
        if(args[0]=="file") {
            var items=root.FindAll(TreeScope.Descendants,new OrCondition(
                new PropertyCondition(AutomationElement.NameProperty,"Arquivo"),
                new PropertyCondition(AutomationElement.NameProperty,"File")));
            Rect frame;
            Require(GetWindowRect(target,out frame),"geometry");
            foreach(AutomationElement item in items) {
                var box=item.Current.BoundingRectangle;
                if(box.IsEmpty || box.Width<10 || box.Height<10 || item.Current.IsOffscreen)continue;
                if(item.Current.ControlType!=ControlType.MenuItem && item.Current.ControlType!=ControlType.Button)continue;
                Console.WriteLine("{0} {1} {2} {3} {4} {5}",box.Left,box.Top,box.Width,box.Height,frame.left,frame.top);
                return;
            }
            Require(false,"file-menu");
        }
        var bounds=root.Current.BoundingRectangle;
        foreach(AutomationElement button in Find(root,ControlType.Button)) {
            var r=button.Current.BoundingRectangle;
            if(r.IsEmpty || r.Right<bounds.Right-25 || r.Top>bounds.Top+25 || r.Width<20)continue;
            if(button.Current.Name!="Fechar" && button.Current.Name!="Close")continue;
            Rect area;
            Require(GetWindowRect(target,out area),"geometry");
            Console.WriteLine("{0} {1} {2} {3} {4} {5}",r.Left,r.Top,r.Width,r.Height,area.left,area.top);
            return;
        }
        Require(false,"close-button");
    }
}
