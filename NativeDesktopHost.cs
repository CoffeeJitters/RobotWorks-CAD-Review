using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
[assembly: AssemblyTitle("RobotWorks CAD Review")]
[assembly: AssemblyProduct("RobotWorks CAD Review")]
[assembly: AssemblyDescription("Native Windows desktop host for RobotWorks CAD Review")]
class DesktopHost : Form {
    const string TitleText="RobotWorks CAD Review";
    static readonly string Origin = "http://127.0.0.1:"+Port()+"/";
    const string HealthPath="api/state";
    static int Port(){int p; return int.TryParse(Environment.GetEnvironmentVariable("PORT"),out p)&&p>=1&&p<=65535?p:4387;}
    static string WorkspaceTag(){
      using(var hash=SHA256.Create()){
        var root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar);
        return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(root))).Replace("-","").ToLowerInvariant().Substring(0,24);
      }
    }
    static readonly string HealthMarker="\"workspaceTag\":\""+WorkspaceTag()+"\"";
    readonly string root=AppDomain.CurrentDomain.BaseDirectory;
    readonly Label loading=new Label();
    readonly WebView2 view=new WebView2();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int command);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [STAThread] static void Main() {
        bool first;
        using (Mutex m=new Mutex(true,"Local\\RobotWorksNative_"+WorkspaceTag()+"_"+Port(),out first)) {
            if(!first) {
                IntPtr w=FindWindow(null,TitleText);
                if(w!=IntPtr.Zero){if(IsIconic(w)) ShowWindow(w,9);SetForegroundWindow(w);}
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new DesktopHost());
        }
    }
    DesktopHost(){
        Text=TitleText;
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor=Color.FromArgb(17,24,33);
        ForeColor=Color.WhiteSmoke;
        Width=1500; Height=930;
        MinimumSize=new Size(900,600);
        StartPosition=FormStartPosition.CenterScreen;
        loading.Dock=DockStyle.Fill; loading.TextAlign=ContentAlignment.MiddleCenter;
        loading.Font=new Font("Segoe UI",14); loading.Text="Opening "+TitleText+"...";
        Controls.Add(loading);
        view.Dock=DockStyle.Fill; view.Visible=false; Controls.Add(view);
        Shown+=async (s,e)=>await StartAsync();
    }
    async Task<bool> Healthy(){
        return await Task.Run(()=> {
            try{
                HttpWebRequest r=(HttpWebRequest)WebRequest.Create(Origin+HealthPath);
                r.Proxy=null; r.Timeout=1800; r.ReadWriteTimeout=1800;
                using(var response=(HttpWebResponse)r.GetResponse())
                using(var reader=new StreamReader(response.GetResponseStream()))
                    return response.StatusCode==HttpStatusCode.OK && reader.ReadToEnd().IndexOf(HealthMarker,StringComparison.OrdinalIgnoreCase)>=0;
            }catch{return false;}
        });
    }
    async Task StartAsync(){
        try{
            if(!await Healthy()){
                loading.Text="Starting local engine...";
                var node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
                if(!File.Exists(node)) node="node.exe";
                var p=new ProcessStartInfo(node,"\"" + Path.Combine(root,"desktop-server.mjs") + "\""){
                    WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden
                };
                using (Process proc=Process.Start(p)) {}
                bool ready=false;
                for(int i=0;i<100;i++){if(await Healthy()){ready=true;break;}await Task.Delay(300);}
                if(!ready) throw new Exception("Local engine did not start. See desktop-server.log in the application folder.");
            }
            loading.Text="Opening window...";
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(root,"desktop-webview-data"));
            await view.EnsureCoreWebView2Async(env);
            view.CoreWebView2.Settings.AreDevToolsEnabled=false;
            view.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled=true;
            view.CoreWebView2.NavigationStarting+=(s,e)=>{
                if(!e.Uri.StartsWith(Origin,StringComparison.OrdinalIgnoreCase)){
                    e.Cancel=true;
                    if(e.IsUserInitiated) OpenExternal(e.Uri);
                }
            };
            view.CoreWebView2.NewWindowRequested+=(s,e)=>{
                e.Handled=true;
                if(e.IsUserInitiated) OpenExternal(e.Uri);
            };
            view.CoreWebView2.NavigationCompleted+=(s,e)=>{
                if(e.IsSuccess){loading.Visible=false;view.Visible=true;view.BringToFront();}
                else{loading.Text="Unable to load "+TitleText+". Restart the app to retry.";}
            };
            view.Source=new Uri(Origin);
        } catch(Exception e){
            loading.Text=TitleText+" could not start.\n"+e.Message;
        }
    }
    static void OpenExternal(string text){
        Uri u;
        if(Uri.TryCreate(text,UriKind.Absolute,out u)&&(u.Scheme=="https"||u.Scheme=="http"))
            try{Process.Start(new ProcessStartInfo(u.AbsoluteUri){UseShellExecute=true});}catch{}
    }
}

