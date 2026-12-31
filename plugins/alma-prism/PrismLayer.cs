using System;
using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Threading;
using System.Runtime.InteropServices;
using System.Threading;
sealed class PanelTrim : FrameworkElement {
 internal static int[] Parse(string[] parts){
  if(parts.Length!=7 || parts[0]!="layout")return null;
  int[] values=new int[6], maxima={1,24,24,32,800,800};
  for(int i=0;i<6;i++){
   int n;if(!int.TryParse(parts[i+1],out n))return null;
   values[i]=Math.Max(0,Math.Min(maxima[i],n));
  }
  return values;
 }
 int[] spec;
 internal void Apply(int[] next){
  if(next==null||spec==next)return;
  spec=next; InvalidateVisual();
 }
 protected override void OnRender(DrawingContext dc){
  if(spec==null||spec[0]==0)return;
  double w=ActualWidth,h=ActualHeight,g=spec[1],m=spec[2],r=spec[3],l=spec[4],right=spec[5];
  if(w<2*m+12||h<2*m+12)return;
  double usable=w-2*m;
  int count=(l>0?1:0)+(right>0?1:0);
  double budget=Math.Max(0,usable-Math.Min(220,usable*.45)-count*g);
  double scale=Math.Min(1,budget/Math.Max(1,l+right));
  l*=scale; right*=scale;
  if(l<2)l=0;if(right<2)right=0;
  var mask=new GeometryGroup{FillRule=FillRule.EvenOdd};
  mask.Children.Add(new RectangleGeometry(new Rect(0,0,w,h),8,8));
  Action<double,double> panel=(x,width)=>{
   double rr=Math.Min(r,Math.Min(width,h-2*m)/2);
   mask.Children.Add(new RectangleGeometry(new Rect(x,m,width,h-2*m),rr,rr));
  };
  if(l>0)panel(m,l);
  double start=m+(l>0?l+g:0),end=w-m-(right>0?right+g:0);
  panel(start,end-start);
  if(right>0)panel(w-m-right,right);
  mask.Freeze();
  var tint=new SolidColorBrush(Color.FromArgb(36,216,227,247));tint.Freeze();
  var line=new Pen(new SolidColorBrush(Color.FromArgb(59,232,240,255)),0.9);line.Freeze();
  dc.PushClip(new RectangleGeometry(new Rect(0,0,w,h),8,8));
  dc.DrawGeometry(tint,null,mask);
  for(int i=1;i<mask.Children.Count;i++)dc.DrawGeometry(null,line,mask.Children[i]);
  dc.Pop();
 }
}
class PrismLayer {
 static volatile int[] layout;
 static volatile bool reading;
 static volatile int[] zones=new int[]{100,100,100};
 internal static Brush ZoneMask(double w,int[] spec,int[] z){
  if(w<=0||spec==null||(z[0]==100&&z[1]==100&&z[2]==100))return null;
  double l=Math.Max(0,spec[4]-3),r=Math.Max(0,spec[5]-3);
  double scale=Math.Min(1,Math.Max(0,w-Math.Max(220,w*.4))/Math.Max(1,l+r));
  var mask=new LinearGradientBrush{StartPoint=new Point(0,0),EndPoint=new Point(1,0)};
  double[] edge={0,l*scale/w,1-r*scale/w,1};
  for(int i=0;i<3;i++){
   if(edge[i+1]<=edge[i])continue;
   Color c=Color.FromArgb((byte)Math.Round(255*z[i]/100.0),255,255,255);
   mask.GradientStops.Add(new GradientStop(c,edge[i]));
   mask.GradientStops.Add(new GradientStop(c,edge[i+1]));
  }
  mask.Freeze();return mask;
 }
 internal static Geometry SideClip(double width,double height,int[] spec){
  if(spec==null||width<1||height<1)return Geometry.Empty;
  double left=Math.Max(0,spec[4]-3),right=Math.Max(0,spec[5]-3);
  double ratio=Math.Min(1,Math.Max(0,width-Math.Max(220,width*.4))/Math.Max(1,left+right));
  var g=new GeometryGroup();
  if(left>0)g.Children.Add(new RectangleGeometry(new Rect(0,0,left*ratio,height)));
  if(right>0)g.Children.Add(new RectangleGeometry(new Rect(width-right*ratio,0,right*ratio,height)));
  g.Freeze();return g;
 }
 delegate void WindowEvent(IntPtr hook,uint ev,IntPtr hwnd,int obj,int child,uint thread,uint time);
 [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first,uint last,IntPtr mod,WindowEvent cb,uint pid,uint tid,uint flags);
 [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
 [StructLayout(LayoutKind.Sequential)] struct RectI {public int L,T,R,B;}
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,int cmd);
 [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int key);
 [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h,int key,int val);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,int flags);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attr,out RectI rect,int len);
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("dwmapi.dll",EntryPoint="DwmGetWindowAttribute")] static extern int ReadCloak(IntPtr h,int attr,out int cloak,int len);
 static volatile bool done,background;
 static volatile int alpha,blur;
 static void Report(string s){try{Console.WriteLine(s);Console.Out.Flush();}catch{done=true;}}
 [STAThread] static void Main(string[] a){
 try{
 if(a.Length!=5 || !File.Exists(a[1]))return;
 SetProcessDpiAwarenessContext(new IntPtr(-4));
 Process host=null;
 for(int n=0;n<30&&host==null;n++){
 foreach(var p in Process.GetProcessesByName("Alma"))if(p.MainWindowHandle!=IntPtr.Zero&&String.Equals(p.MainModule.FileName,a[0],StringComparison.OrdinalIgnoreCase)){host=p;break;}
 if(host==null)Thread.Sleep(400);
 }
 if(host==null)return;
 if(!host.ProcessName.Equals("Alma",StringComparison.OrdinalIgnoreCase))return;
 var target=host.MainWindowHandle;if(target==IntPtr.Zero)return;
 alpha=int.Parse(a[2]);blur=int.Parse(a[3]);background=a[4]=="1";
 var app=new Application();
 var win=new Window{WindowStyle=WindowStyle.None,AllowsTransparency=true,Background=Brushes.Transparent,ShowActivated=false,ShowInTaskbar=false,ResizeMode=ResizeMode.NoResize,Width=1,Height=1,Title="Alma Prism Layer",IsHitTestVisible=false};
 var video=new MediaElement{LoadedBehavior=MediaState.Manual,UnloadedBehavior=MediaState.Manual,IsMuted=true,Volume=0,Stretch=Stretch.UniformToFill,ScrubbingEnabled=true};
 var border=new Border{Child=video,ClipToBounds=true,Margin=new Thickness(2)};
 var trim=new PanelTrim{IsHitTestVisible=false};
 var stack=new Grid{ClipToBounds=true};stack.Children.Add(border);stack.Children.Add(trim);win.Content=stack;
 var helper=new WindowInteropHelper(win);helper.Owner=target;var h=helper.EnsureHandle();
 SetWindowLong(h,-20,GetWindowLong(h,-20)|0x08000000|0x80|0x20|0x80000);
 if((GetWindowLong(h,-20)&0x08080020)!=0x08080020)return;
 var input=new Thread(()=>{try{string line;while((line=Console.ReadLine())!=null && line!="stop"){
 string[] p=line.Split(new[]{' '},StringSplitOptions.RemoveEmptyEntries);
 if(p.Length==4&&p[0]=="zones"){
  var z=new int[3];bool ok=true;
  for(int i=0;i<3;i++)if(!int.TryParse(p[i+1],out z[i])||z[i]<0||z[i]>100)ok=false;
  if(ok)zones=z;
  continue;
 }
 if(p.Length==2&&p[0]=="reading"){reading=p[1]=="1";continue;}if(p.Length>0&&p[0]=="layout"){var next=PanelTrim.Parse(p);if(next!=null)layout=next;continue;}if(p.Length==3){background=p[2]=="1";alpha=int.Parse(p[0]);blur=int.Parse(p[1]);}
 }}catch{}finally{done=true;}});input.IsBackground=true;input.Start();
 bool moving=false,paused=false,opened=false,active=false,reported=false;
 video.MediaOpened+=(o,e)=>{opened=true;Report("opened "+video.NaturalVideoWidth+"x"+video.NaturalVideoHeight);};
 video.MediaFailed+=(o,e)=>{Report("decode-error");done=true;};
 video.MediaEnded+=(o,e)=>{video.Position=TimeSpan.Zero;if(active&&!paused&&!moving)video.Play();};
 video.Source=new Uri(a[1]);video.Play();
 var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(90)};
 int prevBlur=-1,ticks=0;RectI last=new RectI();
 bool queued=false;
 var motion=new Stopwatch();
 int[] applied=null;
 bool? readMode=null;
 int[] strength=null;
 Action clip=()=>{if(strength!=null)border.OpacityMask=ZoneMask(border.ActualWidth,applied,strength);border.Clip=readMode==true?SideClip(border.ActualWidth,border.ActualHeight,applied):null;};
 border.SizeChanged+=(o,e)=>clip();
 Action follow=()=>{
  queued=false;
  if(done||!active||IsIconic(target))return;
  RectI pos;
  if(DwmGetWindowAttribute(target,9,out pos,16)!=0||pos.R<=pos.L||pos.B<=pos.T||pos.Equals(last))return;
  bool same=pos.R-pos.L==last.R-last.L&&pos.B-pos.T==last.B-last.T;
  // Preserve z-order and skip resize work on translation.
  if(SetWindowPos(h,IntPtr.Zero,pos.L,pos.T,pos.R-pos.L,pos.B-pos.T,0x214|(same?1:0))){
   last=pos;motion.Restart();
   if(!moving&&opened&&!paused&&video.CanPause){moving=true;video.Pause();}
  }
 };
 WindowEvent track=(hook,ev,hwnd,obj,child,tid,stamp)=>{
  if(hwnd!=target||obj!=0||child!=0||queued||done)return;
  queued=true;win.Dispatcher.BeginInvoke(DispatcherPriority.Render,follow);
 };
 var locationHook=SetWinEventHook(0x800B,0x800B,IntPtr.Zero,track,(uint)host.Id,0,0);
 Report(locationHook==IntPtr.Zero?"tracking fallback":"tracking event");
 if(locationHook==IntPtr.Zero)timer.Interval=TimeSpan.FromMilliseconds(16);
 timer.Tick+=(o,e)=>{
 if(done||host.HasExited||(!opened&&++ticks>(locationHook==IntPtr.Zero?900:160))){video.Close();win.Close();app.Shutdown();return;}
 RectI r;
 int cloak;
 bool show=IsWindowVisible(target)&&!IsIconic(target)&&(ReadCloak(target,14,out cloak,4)!=0||cloak==0);
 if(!show){moving=false;if(active){win.Hide();active=false;Report("hidden");}if(opened&&!paused&&video.CanPause){video.Pause();paused=true;}return;}
 if(DwmGetWindowAttribute(target,9,out r,16)!=0||r.R<=r.L||r.B<=r.T){done=true;return;}
 if(!active){border.Opacity=0;win.Show();paused=false;active=true;video.Play();Report("visible");}
 var prev=GetWindow(target,3);
 if(prev==h&&!last.Equals(r)){follow();}
 else if(prev!=h){
 if(prev==h)prev=GetWindow(h,3);
 if(prev!=IntPtr.Zero&&(GetWindowLong(prev,-20)&8)!=0)prev=IntPtr.Zero;
 if(!SetWindowPos(h,prev,r.L,r.T,r.R-r.L,r.B-r.T,0x10|0x200)){done=true;return;}
 last=r;
 }
 var incoming=layout;
 var levels=zones;
 if(incoming!=applied||readMode!=reading||levels!=strength){
  bool changed=levels!=strength;
  strength=levels;
  bool modeChanged=readMode!=reading;
  readMode=reading;
  applied=incoming;trim.Apply(incoming);clip();
  if(changed)Report("zones "+String.Join(" ",strength));
  if(modeChanged)Report(readMode==true?"reading 1":"reading 0");
  if(incoming!=null)Report("layout "+String.Join(" ",incoming));
 }
 if(moving&&motion.ElapsedMilliseconds>=140){moving=false;if(!paused)video.Play();}
 border.Opacity=Math.Min(24,Math.Max(1,alpha))/100.0;
 if(prevBlur!=blur){prevBlur=blur;video.Effect=prevBlur>0?new BlurEffect{Radius=Math.Min(14,prevBlur)}:null;}
 bool focus=background||GetForegroundWindow()==target;
 if(opened&&!focus&&!paused&&video.CanPause&&video.Position.TotalMilliseconds>150){
 video.Pause();paused=true;Report("frozen");
 }
 if(focus&&paused&&!moving){video.Play();paused=false;reported=false;Report("resumed");}
 if(!paused&&opened&&!reported&&video.Position.TotalMilliseconds>400){
 reported=true;Report("playing "+(r.R-r.L)+"x"+(r.B-r.T)+" "+(int)video.Position.TotalMilliseconds);
 }
 };
 timer.Start();try{app.Run();}finally{if(locationHook!=IntPtr.Zero)UnhookWinEvent(locationHook);GC.KeepAlive(track);}
 }catch(Exception ex){Report("failed "+ex.GetType().Name);}
 }
}
