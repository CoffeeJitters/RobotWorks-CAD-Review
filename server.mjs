import http from 'node:http';import path from 'node:path';import fs from 'node:fs/promises';import {createReadStream} from 'node:fs';import {spawn} from 'node:child_process';import crypto from 'node:crypto';import {fileURLToPath} from 'node:url';import {Agent} from './agent.mjs';
const ROOT=path.dirname(fileURLToPath(import.meta.url)), PORT=Number(process.env.PORT||4387), HOST='127.0.0.1', ORIGIN='http://'+HOST+':'+PORT;
const PY=process.env.ROBOTWORKS_PYTHON||'python', PP=process.env.ROBOTWORKS_PYDEPS||process.env.PYTHONPATH||'';
let BASES=[];const agent=new Agent(ROOT);const TOKEN=crypto.randomBytes(20).toString('hex'),WORKSPACE_TAG=crypto.createHash('sha256').update(ROOT).digest('hex').slice(0,24);
const now=()=>new Date().toISOString();const read=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));const write=async(p,x)=>{const tmp=p+'.tmp';await fs.writeFile(tmp,JSON.stringify(x,null,2));await fs.rename(tmp,p)};
let state,worker=false,voiceActive=false,askBusy=false,saveChain=Promise.resolve(),currentSelection=null,selectionEpoch=0,selectionOwner=null;const selectionSequences=new Map();
function err(status,m){let e=Error(m);e.status=status;return e}
async function seedIntegrity(){
 let out={};for(const base of BASES){let p=path.join(ROOT,'seeds',base),meta=await read(path.join(p,'mesh.json'));for(const c of meta.components){const hash=crypto.createHash('sha256').update(await fs.readFile(path.join(p,'parts',c.id+'.step'))).digest('hex');if(hash!==c.sha256)throw Error('Immutable seed integrity check failed: '+base+' / '+c.id)}out[base]=crypto.createHash('sha256').update(await fs.readFile(path.join(p,'assembly.step'))).digest('hex');}return out;
}
function revFolder(id){let r=state.revisions[id];if(!r)throw err(404,'Unknown revision');return r.seed?path.join(ROOT,'seeds',r.base):path.join(ROOT,'revisions',id)}
async function init(){
 const seedRoot=path.join(ROOT,'seeds');await fs.mkdir(seedRoot,{recursive:true});await fs.mkdir(path.join(ROOT,'jobs'),{recursive:true});await fs.mkdir(path.join(ROOT,'revisions'),{recursive:true});
 BASES=(await fs.readdir(seedRoot,{withFileTypes:true})).filter(e=>e.isDirectory()&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(e.name)).map(e=>e.name).sort();
 if(!BASES.length)throw Error('No local model imported. Run make_demo.py or import_model.py first.');
 const stateFile=path.join(ROOT,'state.json');try{state=await read(stateFile)}catch(e){if(e.code!=='ENOENT')throw Error('Cannot read local state; preserve and inspect it before restarting.');state={active:{},revisions:{},jobs:{},base:BASES[0],seedHashes:{}}}
 const integrity=await seedIntegrity();for(const b of Object.keys(state.seedHashes||{}))if(!BASES.includes(b)||integrity[b]!==state.seedHashes[b])throw Error('Previously registered seed missing or changed: '+b);
 for(const b of BASES){if(state.seedHashes[b])continue;let id=b+'-r0000';state.active[b]=id;state.revisions[id]={id,base:b,seed:true,parent:null,createdAt:now(),label:'Original immutable CAD',validation:await read(path.join(seedRoot,b,'validation.json'))};state.seedHashes[b]=integrity[b]}
 if(!BASES.includes(state.base))state.base=BASES[0];
 // Interrupted work is never retried or inferred. Preserve its draft and metadata.
 for(const j of Object.values(state.jobs))if(['running','queued-run'].includes(j.status)){j.status='interrupted';j.detail='Previous app session ended. Draft retained; inspect before retrying.'}
 await save();
}
async function save(){let snapshot=JSON.parse(JSON.stringify(state));saveChain=saveChain.catch(()=>{}).then(()=>write(path.join(ROOT,'state.json'),snapshot));await saveChain}
function publicState(){return {workspaceTag:WORKSPACE_TAG,bases:BASES,base:state.base,active:state.active,history:Object.values(state.revisions),jobs:Object.values(state.jobs).map(({id,base,parent,component,transcript,constraints,createdAt,status,detail,mode,revision,region})=>({id,base,parent,component,transcript,constraints,createdAt,status,detail,mode,revision,region})),agent:agent.status,voiceActive,askBusy,token:TOKEN}}
function run(exe,args,cwd,opts={}){return new Promise((resolve,reject)=>{let c=spawn(exe,args,{cwd,env:{...process.env,PYTHONPATH:PP},windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});let out='',error='',timer=setTimeout(()=>{c.kill();reject(Error('Process timed out; draft retained'))},opts.timeout||120000);c.stdout.on('data',x=>out=(out+x).slice(-15000));c.stderr.on('data',x=>error=(error+x).slice(-8000));c.on('error',e=>{clearTimeout(timer);reject(e)});c.on('exit',code=>{clearTimeout(timer);code===0?resolve(out):reject(Error((error||out||'Process failed').slice(-1500)))})})}
async function py(args,cwd=ROOT,timeout=180000){return run(PY,[path.join(ROOT,'cad_tools.py'),...args],cwd,{timeout})}
async function createJob(v){
 let parent=v.revision;if(!state.revisions[parent])throw err(400,'Select a current revision');let r=state.revisions[parent];let m=await read(path.join(revFolder(parent),'mesh.json'));let comp=m.components.find(x=>x.id===v.component);
 if(!comp)throw err(400,'Select an actual component first.');
 let transcript=String(v.transcript||'').trim().slice(0,10000);if(!transcript)throw err(400,'Enter or dictate engineering feedback first.');
 let constraints=String(v.constraints||'').trim().slice(0,5000);let camera=v.camera&&typeof v.camera==='object'?v.camera:null;
 // Limit camera values to numeric scalars/vectors; never permit executable values.
 if(camera){let safe={};for(const k of ['azimuth','elevation','distance','target']){let x=camera[k];if(Number.isFinite(x))safe[k]=x;else if(Array.isArray(x)&&x.length<=4&&x.every(Number.isFinite))safe[k]=x;}camera=safe}

 let region=null;if(v.region!=null){
  const z=v.region;if(!z||z.component!==comp.id||z.revision!==r.id||z.representation!=='native-display-triangle-indices-v1'||!Array.isArray(z.triangleIds)||!Array.isArray(z.hitPointsMm)||z.triangleIds.length<1||z.triangleIds.length>600||z.triangleIds.length!==z.hitPointsMm.length)throw err(400,'Invalid selected mesh region; select it again.');
  if(new Set(z.triangleIds).size!==z.triangleIds.length||z.triangleIds.some(i=>!Number.isInteger(i)||i<0||i>=comp.count/3)||z.hitPointsMm.some(p=>!Array.isArray(p)||p.length!==3||p.some((x,i)=>!Number.isFinite(x)||x<comp.bbox[0][i]-.1||x>comp.bbox[1][i]+.1)))throw err(400,'Invalid triangle index or coordinate outside selected component.');
  region={component:comp.id,revision:r.id,representation:z.representation,triangleIds:z.triangleIds,hitPointsMm:z.hitPointsMm,nativePartSha256:comp.sha256,limitations:'Display tessellation triangle indices and sampled native-space hit positions; no original B-rep face mapping or continuous area guarantee.'};
 }
 const id='job-'+crypto.randomBytes(7).toString('hex'),dir=path.join(ROOT,'jobs',id);await fs.mkdir(dir);let draft=path.join(dir,'draft');await fs.mkdir(draft);
 let source=revFolder(parent);await fs.cp(path.join(source,'parts'),path.join(draft,'parts'),{recursive:true});await fs.copyFile(path.join(source,'manifest.json'),path.join(draft,'manifest.json'));await fs.copyFile(path.join(source,'assembly.step'),path.join(draft,'assembly.step'));await fs.copyFile(path.join(ROOT,'cad_tools.py'),path.join(draft,'cad_tools.py'));await fs.copyFile(path.join(ROOT,'geom.py'),path.join(draft,'geom.py'));
 const req={id,base:r.base,startingRevision:parent,selected:{id:comp.id,role:comp.role,bbox:comp.bbox,volume_mm3:comp.volume_mm3,printed:comp.printed,stock:comp.stock,sha256:comp.sha256},camera,region,transcript,constraints,createdAt:now(),scope:'Propose actual native STEP revision, preserve original; no purchases, printing, network, fabrication claims or outside workspace edits.',tool:{python:PY,pythonPath:PP}};
 await write(path.join(draft,'feedback.json'),req);
 await fs.writeFile(path.join(draft,'AGENTS.md'),['# CAD review draft, isolated from original','Only operate in this draft (parts/, manifest.json, local scripts, edit-report.json); no network, purchases, printing, credential access, other project changes or user files. Do not inspect other projects.','Read feedback.json for selected component ID and user request, constraints and current camera. If region is present, use sampled native-space points and display triangle IDs as approximate intent only; they are not original CAD face IDs. Validate the actual modified B-rep. Arbitrary safe engineering modifications permitted, selected and related components if necessary; name every affected part. No dimension parser. Keep STEP IDs stable for changed existing parts. Add/remove only after reason and update manifest.json (color, role, printed, stock, provisional).','Use supplied local Python executable and PYTHONPATH (from feedback.json) with geom.py/OCP; native STEP inputs copied here. Reusable CAD utilities in cad_tools.py. Do not render via external services. Work must produce actual B-rep STEP parts, not only images or meshes. The app validates/export/reopens assembly after completion.','Write edit-report.json explaining assumptions, changed IDs and any engineering checks/safety limitations. Fabrication and physical performance remain unverified.'].join('\n'));
 state.jobs[id]={id,base:r.base,parent,component:comp.id,transcript,constraints,camera,region:region?{triangleCount:region.triangleIds.length,component:region.component,revision:region.revision}:null,createdAt:req.createdAt,status:'pending',detail:'Separate work draft created; original immutable. Select approved runner to execute.'};await save();return state.jobs[id]
}

function boundedCamera(input){let out={};for(const k of ['azimuth','elevation','distance','target']){let x=input?.[k];if(k==='target'&&Array.isArray(x)&&x.length===3&&x.every(Number.isFinite))out[k]=x;else if(k!=='target'&&Number.isFinite(x))out[k]=x}return out}
function currentMatch(revision){return state.active[state.base]===revision&&state.revisions[revision]?.base===state.base}
function clearCurrentSelection(){currentSelection=null;selectionOwner=null;selectionEpoch++}
async function publishSelection(v){
 if(!v||typeof v.client!=='string'||!/^[A-Za-z0-9-]{1,80}$/.test(v.client)||!Number.isSafeInteger(v.sequence)||v.sequence<1)throw err(400,'Invalid local selection sequence');
 const last=selectionSequences.get(v.client)||0;if(v.sequence<=last)return {accepted:false,staleSequence:true};
 selectionSequences.set(v.client,v.sequence);while(selectionSequences.size>32)selectionSequences.delete(selectionSequences.keys().next().value);
 if(v.retire===true){if(selectionOwner===v.client)clearCurrentSelection();return {accepted:true,selection:null}}
 if(v.enabled===false||v.component===null){clearCurrentSelection();return {accepted:true,selection:null}}
 if(v.enabled!==true||!currentMatch(v.revision))throw err(409,'Active revision changed. Reselect the part.');
 currentSelection=null;selectionOwner=v.client;const epoch=++selectionEpoch;let r=state.revisions[v.revision],m=await read(path.join(revFolder(r.id),'mesh.json')),c=m.components.find(x=>x.id===v.component);if(!c)throw err(400,'Component not in active revision');
 let region=null;if(v.region!=null){
  let z=v.region;if(z.component!==c.id||z.revision!==r.id||z.representation!=='native-display-triangle-indices-v1'||!Array.isArray(z.triangleIds)||!Array.isArray(z.hitPointsMm)||z.triangleIds.length<1||z.triangleIds.length>600||z.triangleIds.length!==z.hitPointsMm.length||new Set(z.triangleIds).size!==z.triangleIds.length||z.triangleIds.some(i=>!Number.isInteger(i)||i<0||i>=c.count/3)||z.hitPointsMm.some(p=>!Array.isArray(p)||p.length!==3||p.some((x,i)=>!Number.isFinite(x)||x<c.bbox[0][i]-.1||x>c.bbox[1][i]+.1)))throw err(400,'Invalid selected region');
  region={component:c.id,revision:r.id,representation:z.representation,triangleIds:z.triangleIds,hitPointsMm:z.hitPointsMm,nativePartSha256:c.sha256,limitations:'Display mesh triangle indices and native-space sampled hit coordinates, not original B-rep face IDs.'}
 }
 // The latest browser sequence and active revision still must match after asynchronous metadata read.
 if(selectionEpoch!==epoch||selectionSequences.get(v.client)!==v.sequence||!currentMatch(v.revision))return {accepted:false,staleSequence:true};
 currentSelection={timestamp:now(),base:r.base,revision:r.id,component:c.id,nativePartSha256:c.sha256,label:c.label,role:c.role,printed:c.printed,stock:c.stock,provisional:c.provisional,boundsMm:c.bbox,dimensionsMm:c.bbox[1].map((x,i)=>x-c.bbox[0][i]),volumeMm3:c.volume_mm3,nativeSolids:c.native_solids,camera:boundedCamera(v.camera),region};
 return {accepted:true,timestamp:currentSelection.timestamp,component:c.id,hasRegion:!!region};
}
async function readCurrentSelection(){
 const checkedAt=now(),s=currentSelection;if(!s)return {selection:null,checkedAt,reason:'No currently shared selection'};
 if(!currentMatch(s.revision)){clearCurrentSelection();return {selection:null,checkedAt,reason:'Active revision changed'}}
 const m=await read(path.join(revFolder(s.revision),'mesh.json')),c=m.components.find(x=>x.id===s.component);
 if(currentSelection!==s||!currentMatch(s.revision)||!c||c.sha256!==s.nativePartSha256){if(currentSelection===s)clearCurrentSelection();return {selection:null,checkedAt,reason:'Selection changed or native hash no longer matches'}}
 let ageMs=Date.now()-Date.parse(s.timestamp);return {selection:s,checkedAt,ageMs,stale:ageMs>10*60*1000,scope:'Local volatile selection context only; no draft, transcript, or model execution.'};
}
async function componentContext(v){
 const r=state.revisions[v.revision];if(!r)throw err(400,'Select a valid revision');let m=await read(path.join(revFolder(r.id),'mesh.json'));let c=m.components.find(x=>x.id===v.component);if(!c)throw err(400,'Select an actual component first.');
 const info=x=>({id:x.id,role:x.role,printed:x.printed,stock:x.stock,provisional:x.provisional,bbox_mm:x.bbox,dimensions_mm:x.bbox[1].map((hi,i)=>hi-x.bbox[0][i]),volume_mm3:x.volume_mm3,native_solids:x.native_solids});
 const camera={};for(const k of ['azimuth','elevation','distance','target']){let x=v.camera?.[k];if(Number.isFinite(x))camera[k]=x;else if(Array.isArray(x)&&x.length<=4&&x.every(Number.isFinite))camera[k]=x;}
 return {assembly:r.base,revision:r.id,selected:info(c),camera,constraints:String(v.constraints||'').slice(0,2500),assembly_components:m.components.map(info),geometryValidation:r.validation,limits:'Measured CAD bounds and volumes are nominal. Exact interface fit, loading, operation, fabrication and physical performance are not established unless specifically verified. Material is not inferred from UI color.'};
}
async function askQuestion(v){
 const question=String(v.question||'').trim().slice(0,5000);if(!question)throw err(400,'Enter a question.');
 if(v.confirm!==true)throw err(400,'Explicit plan usage confirmation required.');
 if(!agent.status.connected||!agent.status.canRun)throw err(409,'Agent not connected to an eligible ChatGPT account. Your question stays in the draft.');
 if(askBusy||worker||Object.values(state.jobs).some(j=>['running','queued-run'].includes(j.status)))throw err(409,'A model operation is already in progress. Wait; no question was queued.');
 // Reserve synchronously, before a filesystem await. No job/revision/state writes.
 askBusy=true;try{let ctx=await componentContext(v);let history=Array.isArray(v.history)?v.history.slice(-6).map(x=>({question:String(x?.question||'').slice(0,2500),answer:String(x?.answer||'').slice(0,5000)})):[];const cwd=path.join(ROOT,'ask-readonly');await fs.mkdir(cwd,{recursive:true});const answer=await agent.answerQuestion(cwd,{...ctx,history,question});return {kind:'agent',revision:ctx.revision,component:ctx.selected.id,question,answer};}finally{askBusy=false}
}
async function cancelPending(id){
 let j=state.jobs[id];if(!j||j.status!=='pending')throw err(409,'Only pending revision drafts can be cancelled. Running or completed work is not affected.');
 // No await before state transition: enqueue and cancel cannot both win.
 j.status='cancelled';j.detail='Cancelled before execution. Draft and audit history retained. This job cannot run.';await save();return {id:j.id,status:j.status};
}
async function enqueue(id,mode,confirm){
 if(askBusy)throw err(409,'A read-only question is active. Wait until it finishes.');
 let j=state.jobs[id];if(!j||j.status!=='pending')throw err(409,'Job not pending');
 if(!['demo','agent'].includes(mode))throw err(400,'Unknown runner');
 if(mode==='agent'&&(confirm!==true||!agent.status.canRun))throw err(409,'Confirmed ChatGPT app-server account and explicit approval required. No API billing accepted.');
 if(mode==='demo'&&(j.base!=='DemoFixture'||j.component!=='P01_demo_plate'))throw err(400,'Demo only supports the synthetic DemoFixture plate; not a language parser.');
 j.mode=mode;j.status='queued-run';j.detail=mode==='demo'?'Queued explicit deterministic Ø9 mm demo; transcript retained but not interpreted.':'Queued user-confirmed local Codex run.';await save();pump();return j
}
async function pump(){if(worker)return;worker=true;try{for(;;){
 let j=Object.values(state.jobs).find(x=>x.status==='queued-run');if(!j)break;let draft=path.join(ROOT,'jobs',j.id,'draft');j.status='running';j.detail='Working on isolated draft';await save();
 try{
  if(j.mode==='demo')await py(['demo',draft,'--component',j.component]);
  else await agent.runFeedback(draft,j,async msg=>{j.detail=msg;await save()});
  j.detail='Validating actual native STEP and comparing changed component pairs';await save();
  await py(['export',draft,'--parent',revFolder(j.parent),'--rebuild']);let val=await read(path.join(draft,'validation.json'));let rmesh=await read(path.join(draft,'mesh.json'));if(!val.nativeValid||!val.assemblyReopened||!rmesh.components.length)throw Error('Native revision not accepted');
  let hash=await seedIntegrity();for(const b of BASES)if(hash[b]!==state.seedHashes[b])throw Error('Original seed hash changed; no revision accepted.');
  let id=j.base+'-r'+Date.now().toString(36)+'-'+crypto.randomBytes(2).toString('hex');let target=path.join(ROOT,'revisions',id);await fs.rename(draft,target);state.revisions[id]={id,base:j.base,parent:j.parent,createdAt:now(),label:j.mode==='demo'?'DEMO: inspection opening':'Agent CAD revision',validation:val,job:j.id};if(state.active[j.base]===j.parent){if(state.base===j.base)clearCurrentSelection();state.active[j.base]=id}j.revision=id;j.status='completed';j.detail='New native CAD revision opened; '+val.changed.length+' component file(s) changed. '+(val.changedPairs?.overlap_count?'Geometry clashes detected: '+val.changedPairs.overlap_count+'; review only.':'No positive-volume clashes among retested changed pairs.');await save()
 }catch(e){j.status='error';j.detail=String(e.message).slice(0,1200)+' Draft preserved. No automatic retry.';await save()}
}}finally{worker=false}}
const types={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json','.bin':'application/octet-stream','.step':'application/step'};
async function file(res,p){let stat=await fs.stat(p);if(!stat.isFile())throw err(404,'Not found');res.setHeader('Content-Type',types[path.extname(p)]||'application/octet-stream');res.setHeader('Content-Length',stat.size);res.setHeader('Cache-Control','no-store');createReadStream(p).pipe(res)}
function json(res,x,status=200){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(x))}
async function body(req){if(req.headers.origin!==ORIGIN||req.headers['x-review-token']!==TOKEN)throw err(403,'Local request origin/token required');if(!String(req.headers['content-type']).startsWith('application/json'))throw err(415,'JSON required');let s='';for await(const c of req){s+=c;if(s.length>50000)throw err(413,'Body too large')}try{return JSON.parse(s||'{}')}catch{throw err(400,'Invalid JSON')}}
const server=http.createServer(async(req,res)=>{try{
 if(req.headers.host!==HOST+':'+PORT)throw err(403,'Loopback Host required');const u=new URL(req.url,ORIGIN),p=u.pathname;
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'");
 if(req.method==='GET'){
  if(p==='/api/state')return json(res,publicState());
  if(p==='/api/current-selection'){if(req.headers['x-review-token']!==TOKEN||(req.headers.origin&&req.headers.origin!==ORIGIN))throw err(403,'Local review token required');return json(res,await readCurrentSelection())}
  if(p==='/api/voice-capability'){try{let a=await run(path.join(ROOT,'VoiceHelper.exe'),['capability'],ROOT);return json(res,JSON.parse(a))}catch{return json(res,{available:false,detail:'Optional Windows helper absent or unavailable. Focus input and press Win+H manually.'})}}
  const match=/^\/model\/([A-Za-z0-9_-]+)\/(mesh\.json|mesh\.bin|assembly\.step|validation\.json)$/.exec(p);
  if(match){if(match[2]==='assembly.step')res.setHeader('Content-Disposition','attachment; filename="'+match[1]+'.step"');return file(res,path.join(revFolder(match[1]),match[2]));}
  let names={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};if(names[p])return file(res,path.join(ROOT,'public',names[p]));throw err(404,'Not found');
 }
 if(req.method!=='POST')throw err(405,'Method');let v=await body(req);
 if(p==='/api/selection-context')return json(res,await publishSelection(v));
 if(p==='/api/component-facts')return json(res,{kind:'local',context:await componentContext(v)});
 if(p==='/api/ask')return json(res,await askQuestion(v));
 if(p==='/api/cancel-draft')return json(res,await cancelPending(v.job));
 if(p==='/api/feedback')return json(res,await createJob(v),201);
 if(p==='/api/run')return json(res,await enqueue(v.job,v.mode,v.confirm),202);
 if(p==='/api/connect-agent'){if(askBusy||worker)throw err(409,'Model operation active. Cannot reconnect now.');return json(res,await agent.connect());}
 if(p==='/api/select-base'){if(!BASES.includes(v.base))throw err(400,'Unknown base');clearCurrentSelection();state.base=v.base;await save();return json(res,publicState())}
 if(p==='/api/revision'){let r=state.revisions[v.id];if(!r)throw err(404,'Unknown revision');clearCurrentSelection();state.active[r.base]=r.id;state.base=r.base;await save();return json(res,publicState())}
 if(p==='/api/undo'){let r=state.revisions[state.active[state.base]];if(!r.parent)throw err(409,'Already original revision');clearCurrentSelection();state.active[state.base]=r.parent;await save();return json(res,publicState())}
 if(p==='/api/win-voice'){if(v.confirm!==true)throw err(400,'Explicit Windows voice typing request required');try{let r=await run(path.join(ROOT,'VoiceHelper.exe'),['winh'],ROOT,{timeout:3000});return json(res,JSON.parse(r))}catch{return json(res,{openedShortcut:false,detail:'Optional helper absent. Press Win+H manually.'})}}
 if(p==='/api/voice'){if(v.confirm!==true)throw err(400,'Explicit listen required');if(voiceActive)throw err(409,'Already listening');voiceActive=true;try{let r=await run(path.join(ROOT,'VoiceHelper.exe'),['listen'],ROOT,{timeout:26000});return json(res,JSON.parse(r))}finally{voiceActive=false}}
 throw err(404,'Unknown endpoint');
 }catch(e){if(!res.headersSent)json(res,{error:String(e.message).slice(0,1600)},e.status||500);else res.end()}
});
await init();server.listen(PORT,HOST,()=>console.log('RobotWorks CAD Review at '+ORIGIN+' (loopback only).'));for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{agent.close();server.close(()=>process.exit(0));});



