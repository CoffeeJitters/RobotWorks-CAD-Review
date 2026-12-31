/** Local, dedicated Chrome/Edge app window. No remote-debugging ports, no public site. */
import crypto from 'node:crypto';import {spawn} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));process.chdir(root);
const origin='http://127.0.0.1:'+Number(process.env.PORT||4387)+'/';let running=false;const tag=crypto.createHash('sha256').update(root).digest('hex').slice(0,24);
try{const r=await fetch(origin+'api/state');if(r.ok){const v=await r.json();if(v.workspaceTag!==tag){console.error('Port already in use by another workspace. Set PORT to an unused local port.');process.exit(1)}running=true}}catch{}
if(!running){
 let log=fs.openSync(path.join(root,'app-server.log'),'a');
 let serv=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,detached:true,stdio:['ignore',log,log],shell:false});serv.unref();fs.closeSync(log);
 for(let i=0;i<50;i++){try{let r=await fetch(origin+'api/state');if(r.ok&&(await r.json()).workspaceTag===tag){running=true;break}}catch{}await new Promise(r=>setTimeout(r,300));}
}
if(!running){console.error('Local server failed to start. Open app-server.log in this folder.');process.exit(1)}
const browser=[process.env.ROBOTWORKS_BROWSER,process.env.ProgramFiles&&path.join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe'),process.env['ProgramFiles(x86)']&&path.join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe')].find(p=>p&&fs.existsSync(p));
if(!browser){console.log('Open '+origin+' in your browser.');process.exit(0)}
const profile=path.join(root,'desktop-profile');fs.mkdirSync(profile,{recursive:true});
let b=spawn(browser,['--app='+origin,'--no-first-run','--no-default-browser-check','--disable-extensions','--window-size=1500,930','--user-data-dir='+profile],{cwd:root,stdio:'ignore',windowsHide:false,detached:true,shell:false});b.unref();
console.log('RobotWorks CAD Review is running locally at '+origin+'; close window when done. Relaunch shortcut to reopen.');

