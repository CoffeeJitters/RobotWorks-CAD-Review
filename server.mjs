import http from 'node:http';import path from 'node:path';import fs from 'node:fs/promises';import {createReadStream} from 'node:fs';import {spawn} from 'node:child_process';import crypto from 'node:crypto';import {fileURLToPath} from 'node:url';
const ROOT=path.dirname(fileURLToPath(import.meta.url)), PORT=Number(process.env.PORT||4387), HOST='127.0.0.1', ORIGIN='http://'+HOST+':'+PORT;
const PY=process.env.ROBOTWORKS_PYTHON||'python', PP=process.env.ROBOTWORKS_PYDEPS||process.env.PYTHONPATH||'';
let BASES=[];const TOKEN=crypto.randomBytes(20).toString('hex'),WORKSPACE_TAG=crypto.createHash('sha256').update(ROOT).digest('hex').slice(0,24);
const now=()=>new Date().toISOString();const read=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));const write=async(p,x)=>{const tmp=p+'.tmp';await fs.writeFile(tmp,JSON.stringify(x,null,2));await fs.rename(tmp,p)};
let state,publishBusy=false,saveChain=Promise.resolve(),currentSelection=null,selectionEpoch=0,selectionOwner=null;const selectionSequences=new Map();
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
function publicState(){return {workspaceTag:WORKSPACE_TAG,bases:BASES,base:state.base,active:state.active,history:Object.values(state.revisions),jobs:Object.values(state.jobs).map(({id,base,parent,component,createdAt,status,revision,region})=>({id,base,parent,component,createdAt,status,revision,region})),publishBusy,token:TOKEN}}
function run(exe,args,cwd,opts={}){return new Promise((resolve,reject)=>{let c=spawn(exe,args,{cwd,env:{...process.env,PYTHONPATH:PP},windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});let out='',error='',timer=setTimeout(()=>{c.kill();reject(Error('Process timed out; draft retained'))},opts.timeout||120000);c.stdout.on('data',x=>out=(out+x).slice(-15000));c.stderr.on('data',x=>error=(error+x).slice(-8000));c.on('error',e=>{clearTimeout(timer);reject(e)});c.on('exit',code=>{clearTimeout(timer);code===0?resolve(out):reject(Error((error||out||'Process failed').slice(-1500)))})})}
async function py(args,cwd=ROOT,timeout=180000){return run(PY,[path.join(ROOT,'cad_tools.py'),...args],cwd,{timeout})}
function boundedView(input){const axis=['X','Y','Z'].includes(input?.sectionAxis)?input.sectionAxis:'Z',p=Number(input?.sectionPositionMm),e=Number(input?.explodePercent),o=input?.displayOffsetMm;return {section:input?.section===true,sectionAxis:axis,sectionPositionMm:Number.isFinite(p)&&Math.abs(p)<1e6?p:0,sectionFlipped:input?.sectionFlipped===true,explodePercent:Number.isFinite(e)?Math.min(100,Math.max(0,e)):0,displayOffsetMm:Array.isArray(o)&&o.length===3&&o.every(x=>Number.isFinite(x)&&Math.abs(x)<1e6)?o:[0,0,0]}}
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
 currentSelection={timestamp:now(),base:r.base,revision:r.id,component:c.id,nativePartSha256:c.sha256,label:c.label,role:c.role,printed:c.printed,stock:c.stock,provisional:c.provisional,boundsMm:c.bbox,dimensionsMm:c.bbox[1].map((x,i)=>x-c.bbox[0][i]),volumeMm3:c.volume_mm3,nativeSolids:c.native_solids,camera:boundedCamera(v.camera),viewMode:boundedView(v.viewMode),region};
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
async function publishLocalRevision(v){
 if(publishBusy)throw err(409,'A local CAD publication is validating. Wait for completion.');
 const parent=state.revisions[v.parentRevision];if(!parent)throw err(400,'Valid parent revision required');
 const id=String(v.stagingId||'');if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id))throw err(400,'Invalid local staging ID');
 const label=String(v.label||'Validated local CAD revision').trim().slice(0,150)||'Validated local CAD revision';
 publishBusy=true;
 try{
  const incoming=path.join(ROOT,'local-incoming');await fs.mkdir(incoming,{recursive:true});const rootStat=await fs.lstat(incoming);if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw err(400,'Local staging root must be a real directory');
  const source=path.join(incoming,id),st=await fs.lstat(source);if(!st.isDirectory()||st.isSymbolicLink()||path.dirname(await fs.realpath(source))!==await fs.realpath(incoming))throw err(400,'Invalid local staging directory');
  const sourceParts=path.join(source,'parts'),pst=await fs.lstat(sourceParts);if(!pst.isDirectory()||pst.isSymbolicLink()||path.dirname(await fs.realpath(sourceParts))!==await fs.realpath(source))throw err(400,'Invalid staged parts directory');
  const manifestPath=path.join(source,'manifest.json'),mst=await fs.lstat(manifestPath);if(!mst.isFile()||mst.isSymbolicLink()||mst.size>262144)throw err(400,'Invalid staged manifest');
  const manifest=await read(manifestPath);if(!manifest||Array.isArray(manifest)||typeof manifest!=='object'||!Object.keys(manifest).length||Object.keys(manifest).length>500)throw err(400,'Manifest must declare 1–500 native parts');
  const workRoot=path.join(ROOT,'local-work');await fs.mkdir(workRoot,{recursive:true});let wr=await fs.lstat(workRoot);if(!wr.isDirectory()||wr.isSymbolicLink())throw err(400,'Local work root must be a real directory');
  const work=await fs.mkdtemp(path.join(workRoot,'revision-'));await fs.mkdir(path.join(work,'parts'));let total=0;
  for(const [name,spec] of Object.entries(manifest)){
   if(!/^[A-Za-z0-9_+.-]{1,160}$/.test(name)||name.includes('..')||!spec||typeof spec!=='object'||typeof spec.printed!=='boolean')throw err(400,'Invalid component ID or explicit printed classification');
   const p=path.join(sourceParts,name+'.step'),pStat=await fs.lstat(p);if(!pStat.isFile()||pStat.isSymbolicLink()||pStat.size<=0||pStat.size>128*1024*1024||path.dirname(await fs.realpath(p))!==await fs.realpath(sourceParts))throw err(400,'Invalid native part file');
   total+=pStat.size;if(total>512*1024*1024)throw err(413,'Staged model too large');await fs.copyFile(p,path.join(work,'parts',name+'.step'));
  }
  await write(path.join(work,'manifest.json'),manifest);
  await py(['export',work,'--parent',revFolder(parent.id),'--rebuild']);const val=await read(path.join(work,'validation.json')),m=await read(path.join(work,'mesh.json'));if(!val.nativeValid||!val.assemblyReopened||!m.components.length)throw err(400,'Native geometry validation failed');
  let original=await seedIntegrity();for(const b of BASES)if(original[b]!==state.seedHashes[b])throw err(409,'Original seed integrity changed; not publishing');
  let next=parent.base+'-r'+Date.now().toString(36)+'-'+crypto.randomBytes(2).toString('hex');await fs.rename(work,path.join(ROOT,'revisions',next));state.revisions[next]={id:next,base:parent.base,parent:parent.id,createdAt:now(),label,validation:val,localPublication:true};
  if(state.active[parent.base]===parent.id){if(state.base===parent.base)clearCurrentSelection();state.active[parent.base]=next}await save();return {revision:next,parent:parent.id,validation:val};
 }catch(e){if(e.status)throw e;throw err(400,'Local publication failed; original and staged source retained. '+String(e.message).slice(0,700))}finally{publishBusy=false}
}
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
  const match=/^\/model\/([A-Za-z0-9_-]+)\/(mesh\.json|mesh\.bin|assembly\.step|validation\.json)$/.exec(p);
  if(match){if(match[2]==='assembly.step')res.setHeader('Content-Disposition','attachment; filename="'+match[1]+'.step"');return file(res,path.join(revFolder(match[1]),match[2]));}
  let names={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};if(names[p])return file(res,path.join(ROOT,'public',names[p]));throw err(404,'Not found');
 }
 if(req.method!=='POST')throw err(405,'Method');let v=await body(req);
 if(p==='/api/selection-context')return json(res,await publishSelection(v));
 if(p==='/api/component-facts')return json(res,{kind:'local',context:await componentContext(v)});
 if(p==='/api/local-revision')return json(res,await publishLocalRevision(v),201);
 if(p==='/api/select-base'){if(!BASES.includes(v.base))throw err(400,'Unknown base');clearCurrentSelection();state.base=v.base;await save();return json(res,publicState())}
 if(p==='/api/revision'){let r=state.revisions[v.id];if(!r)throw err(404,'Unknown revision');clearCurrentSelection();state.active[r.base]=r.id;state.base=r.base;await save();return json(res,publicState())}
 if(p==='/api/undo'){let r=state.revisions[state.active[state.base]];if(!r.parent)throw err(409,'Already original revision');clearCurrentSelection();state.active[state.base]=r.parent;await save();return json(res,publicState())}
 if(['/api/ask','/api/connect-agent','/api/voice','/api/win-voice','/api/feedback','/api/run','/api/cancel-draft'].includes(p))throw err(410,'Legacy execution controls removed. Archived drafts are retained.');
 throw err(404,'Unknown endpoint');
 }catch(e){if(!res.headersSent)json(res,{error:String(e.message).slice(0,1600)},e.status||500);else res.end()}
});
await init();server.listen(PORT,HOST,()=>console.log('RobotWorks CAD Review at '+ORIGIN+' (loopback only).'));for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{server.close(()=>process.exit(0));});



