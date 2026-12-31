// RobotWorks local Windows dictation helper. No mic access in capability/test modes.
using System;
using System.IO;
using System.Linq;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Web.Script.Serialization;
using System.Globalization;
using System.Threading;
using System.Runtime.InteropServices;
class VoiceHelper {
 [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
 static string Json(object x){return new JavaScriptSerializer().Serialize(x);}
 static int Main(string[] args) {
  string mode=args.Length>0?args[0]:"capability";try{
   if(mode=="winh"){keybd_event(0x5B,0,0,UIntPtr.Zero);keybd_event(0x48,0,0,UIntPtr.Zero);keybd_event(0x48,0,2,UIntPtr.Zero);keybd_event(0x5B,0,2,UIntPtr.Zero);Console.WriteLine(Json(new {openedShortcut=true,detail="Windows voice typing shortcut sent to focused field; OS speech settings/permission apply."}));return 0;}
   var list=SpeechRecognitionEngine.InstalledRecognizers();
   var rec=list.FirstOrDefault(x=>x.Culture.Name=="en-US")??list.FirstOrDefault();
   if(rec==null){Console.WriteLine(Json(new {available=false,error="No Windows desktop recognizer"}));return 2;}
   if(mode=="capability"){bool usable=false;string reason=null;try{using(var test=new SpeechRecognitionEngine(rec.Culture)){usable=true;}}catch(Exception ex){reason=ex.Message;}Console.WriteLine(Json(new {available=usable,installed=true,recognizer=rec.Description,culture=rec.Culture.Name,micNotOpened=true,reason=reason,fallback="Windows Voice Typing Win+H"}));return 0;}
   if(mode!="test"&&mode!="listen"){return 2;}
   using(var e=new SpeechRecognitionEngine(rec.Culture)){
    e.LoadGrammar(new DictationGrammar());e.InitialSilenceTimeout=TimeSpan.FromSeconds(5);e.EndSilenceTimeout=TimeSpan.FromSeconds(1.4);e.EndSilenceTimeoutAmbiguous=TimeSpan.FromSeconds(2);
    if(mode=="test"){
     string file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"evidence","synthetic-speech.wav");
     Directory.CreateDirectory(Path.GetDirectoryName(file));using(var synth=new SpeechSynthesizer()){synth.Rate=-1;synth.SetOutputToWaveFile(file);synth.Speak("Add a small inspection opening to the selected part.");}
     e.SetInputToWaveFile(file);
    }else{e.SetInputToDefaultAudioDevice();} // Only explicit Listen request invokes microphone.
    var res=e.Recognize(TimeSpan.FromSeconds(18));
    Console.WriteLine(Json(new {text=res==null?"":res.Text, confidence=res==null?0:res.Confidence,engine=rec.Description,synthetic=mode=="test",error=res==null?"No speech captured; use Win+H or type.":""}));
   }return 0;
  }catch(Exception err){Console.WriteLine(Json(new {available=false,text="",error=err.Message}));return 1;}
 }
}




