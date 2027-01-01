import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
const origin=process.env.ROBOTWORKS_SMOKE_ORIGIN;
assert(origin&&/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'Use a disposable synthetic server');
const chrome=process.env.ROBOTWORKS_BROWSER||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile=await fs.mkdtemp(path.join(process.cwd(),'headless-public-test-profile-'));
const child=spawn(chrome,['--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--use-angle=swiftshader','--enable-unsafe-swiftshader','--window-size=1400,1000','--user-data-dir='+profile,origin+'/'],{stdio:'ignore',windowsHide:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=25000){const start=Date.now();while(Date.now()-start<timeout){try{const x=await fn();if(x)return x}catch{}await sleep(200)}throw new Error('Application did not reach expected state')}
let ws;
try{
 const port=await until(async()=>Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]));
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.url===origin+'/'&&x.type==='page'));
 ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
 let seq=0;const pending=new Map(),errors=[];ws.onmessage=e=>{const x=JSON.parse(e.data);if(x.id&&pending.has(x.id)){const p=pending.get(x.id);pending.delete(x.id);x.error?p.reject(Error(x.error.message)):p.resolve(x.result)}else if(x.method==='Runtime.exceptionThrown')errors.push(x.params.exceptionDetails.exception?.description||x.params.exceptionDetails.text)};
 const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
 const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 await call('Runtime.enable');await call('Page.enable');await call('Page.reload');
 await until(()=>ev('window.__reviewTest?.snapshot()?.active === "DemoFixture-r0000"'));
 await until(()=>ev('document.querySelector("#notice")?.textContent.includes("geometry display mesh loaded") || document.querySelector("#assemblyBrowser")?.textContent.includes("P01 demo plate")'));
 const ui=await ev('({base:document.querySelector("#base").value,notice:document.querySelector("#notice").textContent,controls:["freeToggle","drawToggle","measureToggle","specToggle","deleteComponent","validateModel"].every(id=>!!document.getElementById(id))})');
 assert.equal(ui.base,'DemoFixture');assert(ui.controls);assert.equal(errors.length,0,errors.join('\n'));
 await fs.mkdir('evidence',{recursive:true});const shot=await call('Page.captureScreenshot',{format:'png'});await fs.writeFile('evidence/public-sync-ui.png',Buffer.from(shot.data,'base64'));
 console.log(JSON.stringify({syntheticViewerLoaded:true,controls:ui.controls,notice:ui.notice,jsErrors:errors.length}));
 await call('Browser.close').catch(()=>{});
}finally{if(ws)ws.close();if(!child.killed)child.kill()}
