import http from 'node:http';import path from 'node:path';import fs from 'node:fs/promises';import {createReadStream} from 'node:fs';import {spawn} from 'node:child_process';import crypto from 'node:crypto';import {fileURLToPath} from 'node:url';
const ROOT=path.dirname(fileURLToPath(import.meta.url)), PORT=Number(process.env.PORT||4387), HOST='127.0.0.1', ORIGIN='http://'+HOST+':'+PORT;
const PY=process.env.ROBOTWORKS_PYTHON||'python', PP=process.env.ROBOTWORKS_PYDEPS||process.env.PYTHONPATH||'';
let BASES=[];const VALID=/^[A-Za-z0-9_+.\-]{1,160}$/;const TOKEN=crypto.randomBytes(20).toString('hex'),WORKSPACE_TAG=crypto.createHash('sha256').update(ROOT).digest('hex').slice(0,24);
const now=()=>new Date().toISOString();const read=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));const write=async(p,x)=>{const tmp=p+'.tmp';await fs.writeFile(tmp,JSON.stringify(x,null,2));await fs.rename(tmp,p)};
let state,publishBusy=false,stretchBusy=false,saveChain=Promise.resolve(),currentSelection=null,selectionEpoch=0,selectionOwner=null;const selectionSequences=new Map();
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
 await initSpecs();
}
async function save(){let snapshot=JSON.parse(JSON.stringify(state));saveChain=saveChain.catch(()=>{}).then(()=>write(path.join(ROOT,'state.json'),snapshot));await saveChain}
function publicState(){return {workspaceTag:WORKSPACE_TAG,bases:BASES,base:state.base,active:state.active,history:Object.values(state.revisions),jobs:Object.values(state.jobs).map(({id,base,parent,component,createdAt,status,revision,region})=>({id,base,parent,component,createdAt,status,revision,region})),publishBusy:publishBusy||stretchBusy,token:TOKEN,specSignature:specSignature(state.active[state.base])}}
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
async function publishLocalRevision(v,strictStretch=false,strictContour=null,strictDelete=null,strictFree=null){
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
  const profile=path.join(source,'mechanical_profile.json');let profileStat;try{profileStat=await fs.lstat(profile)}catch(e){if(e.code!=='ENOENT')throw e}
  if(profileStat){if(!profileStat.isFile()||profileStat.isSymbolicLink()||profileStat.size>262144)throw err(400,'Invalid mechanical profile file');await fs.copyFile(profile,path.join(work,'mechanical_profile.json'))}
  if(strictStretch)for(const name of ['stretch_recipe.json','stretch_report.json']){const f=path.join(source,name),st=await fs.lstat(f);if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw err(400,'Invalid stretch artifact');await fs.copyFile(f,path.join(work,name))}
  let shapeArtifact=false;try{let f=path.join(source,'shape_recipe.json'),st=await fs.lstat(f);if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw err(400,'Invalid parametric recipe');await fs.copyFile(f,path.join(work,'shape_recipe.json'));shapeArtifact=true}catch(e){if(e.code!=='ENOENT')throw e}
  if(strictFree){const f=path.join(source,'free_pull_report.json'),st=await fs.lstat(f);if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw err(400,'Invalid free-pull report');await fs.copyFile(f,path.join(work,'free_pull_report.json'))}
  if(strictContour){const f=path.join(source,'contour_report.json'),st=await fs.lstat(f);if(!st.isFile()||st.isSymbolicLink()||st.size>65536)throw err(400,'Invalid contour report');await fs.copyFile(f,path.join(work,'contour_report.json'))}
  await py(['export',work,'--parent',revFolder(parent.id),'--rebuild']);const val=await read(path.join(work,'validation.json')),m=await read(path.join(work,'mesh.json'));if(!val.nativeValid||!val.assemblyReopened||!m.components.length)throw err(400,'Native geometry validation failed');
  if(shapeArtifact){const q=await read(path.join(work,'shape_recipe.json'));if(q.version!==1||Object.keys(q.hashes||{}).length!==m.components.length||m.components.some(c=>q.hashes[c.id]!==c.sha256))throw err(400,'Parametric native hash mismatch');if(!val.changedPairs||(!strictFree&&val.changedPairs.overlap_count)||val.changedPairs.unresolved.length)throw err(400,'Parametric candidate collision or unresolved intersection; previous revision retained');}
  if(strictFree){if(!val.changedPairs||val.changedPairs.unresolved.length||val.changed.length!==1||val.changed[0]!==strictFree||val.removed.length)throw err(400,'Free pull affected unexpected CAD components');}
  if(strictDelete){if(val.changed.length||val.removed.length!==1||val.removed[0]!==strictDelete)throw err(400,'Delete affected unexpected CAD components');}
  if(strictContour){if(!val.changedPairs||val.changedPairs.overlap_count||val.changedPairs.unresolved.length||val.changed.length!==1||val.changed[0]!==strictContour||val.removed.length)throw err(400,'Contour edit touched other parts or introduced a clash');}
  if(strictStretch&&(!val.changedPairs||val.changedPairs.overlap_count||val.changedPairs.unresolved.length||val.changed.length!==1||val.removed.length))throw err(400,'Stretch changed other parts or introduced a clash');
  let original=await seedIntegrity();for(const b of BASES)if(original[b]!==state.seedHashes[b])throw err(409,'Original seed integrity changed; not publishing');
  let next=parent.base+'-r'+Date.now().toString(36)+'-'+crypto.randomBytes(2).toString('hex');await fs.rename(work,path.join(ROOT,'revisions',next));state.revisions[next]={id:next,base:parent.base,parent:parent.id,createdAt:now(),label,validation:val,localPublication:true};
  if(state.active[parent.base]===parent.id){if(state.base===parent.base)clearCurrentSelection();state.active[parent.base]=next}await save();return {revision:next,parent:parent.id,validation:val};
 }catch(e){if(e.status)throw e;throw err(400,'Local publication failed; original and staged source retained. '+String(e.message).slice(0,700))}finally{publishBusy=false}
}
// Engineering inputs are separate from immutable geometry revisions.
const ARCHIVED_SPEC_FIELDS=[
 ['Torque','servoModel','Servo model','text','Not specified',null,null,'Supply the actual actuator model'],
 ['Torque','servoVoltageV','Servo supply (V)','number',6,0.1,100,'Nominal rating voltage; update stall rating if changed'],
 ['Torque','stallNm','Stall torque (N m)','nullable',null,0.00001,100000,'Nominal stall rating, not continuous torque'],
 ['Torque','stallLimitPct','Maximum stall use (%)','number',30,0.1,100,'User design limit'],
 ['Torque','continuousNm','Verified continuous torque (N m)','nullable',null,0.00001,100000,'Blank until measured or supported by a rating'],
 ['Torque','payloadG','Test payload (g)','number',50,0,100000,'Applied at defined payload point'],
 ['Torque','loadFactor','Load multiplier','number',1,1,100,'1 = static gravity screen; higher is an assumed demand factor'],
 ['Materials & strength','materialName','Printed material','text','PLA',null,null,'Actual print material'],
 ['Materials & strength','printedDensity','Printed density (g/cm3)','number',1.24,0.01,30,'Nominal solid PLA density, not measured infill mass'],
 ['Materials & strength','steelDensity','Steel density (g/cm3)','number',7.85,0.01,30,'Nominal'],
 ['Materials & strength','brassDensity','Brass density (g/cm3)','number',8.5,0.01,30,'Nominal'],
 ['Materials & strength','materialStrengthMpa','Material strength (MPa)','nullable',null,0.00001,10000,'Use tested directional printed-part strength, not generic bulk strength'],
 ['Materials & strength','elasticModulusMpa','Elastic modulus (MPa)','nullable',null,0.00001,1000000,'Use measured/relevant print orientation value'],
 ['Materials & strength','strengthSafetyFactor','Strength safety factor','number',2,1,100,'Strength divided by this factor'],
 ['Materials & strength','maxDeflectionMm','Max allowable deflection (mm)','nullable',null,0.00001,1000,'Blank until specified'],
 ['Materials & strength','printOrientation','Print / layer orientation','text','Not specified',null,null,'Recorded for future FEA and slicing; not automatically modeled'],
 ['Printability','printerName','Printer','text','Not specified',null,null,'Optional printer model'],
 ['Printability','bedXmm','Build X (mm)','number',256,1,10000,'Build envelope'],
 ['Printability','bedYmm','Build Y (mm)','number',256,1,10000,'Build envelope'],
 ['Printability','bedZmm','Build Z (mm)','number',256,1,10000,'Build envelope'],
 ['Printability','nozzleMm','Nozzle (mm)','number',0.4,0.05,5,'Nominal installed nozzle'],
 ['Printability','minWallMm','Minimum wall screen (mm)','number',0.8,0.05,100,'User design threshold'],
 ['Printability','overhangDeg','Support overhang angle (degrees)','number',45,0,89.9,'Measured from horizontal support-facing normal screen'],
 ['Printability','holeClearanceMm','Min diametral clearance (mm)','number',0.2,0,20,'Illustrative printing tolerance; not measured fit'],
 ['Printability','layerHeightMm','Layer height (mm)','number',0.2,0.02,2,'Stored slicer setting; no slicing yet'],
 ['Printability','infillPct','Infill (%)','number',20,0,100,'Stored assumed slicer setting; not included in strength'],
 ['Printability','slicerProfile','Slicer profile','text','Not specified',null,null,'Profile name; actual slicer verification pending']
].map(([group,key,label,type,defaultValue,min,max,note])=>({group,key,label,type,defaultValue,min,max,note}));
// V12: only torque and mass estimation are exposed; archived values are retained.
const MASS_KEYS=['printedDensity','steelDensity','brassDensity'];
const SPEC_FIELDS=ARCHIVED_SPEC_FIELDS.filter(f=>f.group==='Torque'||MASS_KEYS.includes(f.key)).map(f=>{
 if(!MASS_KEYS.includes(f.key))return f;
 return {...f,group:'Torque mass assumptions',label:({printedDensity:'Printed-part density (g/cm3)',steelDensity:'Steel-part density (g/cm3)',brassDensity:'Brass-part density (g/cm3)'})[f.key],note:'Used solely to estimate part mass from CAD volume. Replace with measured mass assumptions when available.'}
});

let specOverrides={},specSaving=false;
const SPEC_FILE=path.join(ROOT,'engineering-specs.json');
function normalizeSpecPatch(patch,allowArchived=false){
 if(!patch||Array.isArray(patch)||typeof patch!=='object')throw err(400,'Specs must be a field/value object');
 let out={};for(const [key,v] of Object.entries(patch)){
  const f=(allowArchived?ARCHIVED_SPEC_FIELDS:SPEC_FIELDS).find(x=>x.key===key);if(!f)throw err(400,'Unknown spec field: '+key);
  if(f.type==='text'){if(typeof v!=='string'||v.length>120)throw err(400,'Invalid spec text: '+key);out[key]=v.trim();continue}
  if(v===null&&f.type==='nullable'){out[key]=null;continue}
  if(typeof v!=='number'||!Number.isFinite(v)||v<f.min||v>f.max)throw err(400,'Invalid spec value: '+key);
  out[key]=v
 }return out
}
async function initSpecs(){try{const raw=await read(SPEC_FILE);for(const [id,p] of Object.entries(raw))if(state.revisions[id])specOverrides[id]=normalizeSpecPatch(p,true)}catch(e){if(e.code!=='ENOENT')throw e}}
function effectiveSpecs(revision){
 const values=Object.fromEntries(SPEC_FIELDS.map(f=>[f.key,f.defaultValue]));
 return {...values,...Object.fromEntries(Object.entries(specOverrides[revision]||{}).filter(([k])=>SPEC_FIELDS.some(f=>f.key===k)))}
}
function specSignature(revision){return crypto.createHash('sha256').update(JSON.stringify(effectiveSpecs(revision))).digest('hex')}
function specsPayload(revision){if(!state.revisions[revision])throw err(404,'Unknown revision');return {revision,values:effectiveSpecs(revision),fields:SPEC_FIELDS,signature:specSignature(revision)}}
async function saveSpecs(v){
 if(!currentMatch(v.revision))throw err(409,'Active revision changed');if(specSaving||publishBusy||stretchBusy||validationJob?.status==='running')throw err(409,'Validation or publishing running; try again in a moment');
 if(v.expectedSignature!==specSignature(v.revision))throw err(409,'Specs changed; load latest values before saving');
 const patch=normalizeSpecPatch(v.values),revision=v.revision;
 const next={...specOverrides,[revision]:{...(specOverrides[revision]||{}),...patch}};
 // Reject cross-field inconsistencies that cannot describe a usable screen.
 const values={...effectiveSpecs(revision),...patch};
 if(values.stallNm!==null&&values.continuousNm!==null&&values.continuousNm>values.stallNm)throw err(400,'Continuous torque cannot exceed configured stall torque');
 specSaving=true;try{await write(SPEC_FILE,next);specOverrides=next;validationJob=null;return specsPayload(revision)}finally{specSaving=false}
}
let validationJob=null;
async function validateRevision(v){
 if(!currentMatch(v.revision))throw err(409,'Active revision changed');
 if(publishBusy||stretchBusy||specSaving)throw err(409,'CAD revision or engineering specs are being saved. Try after completion.');
 const signature=specSignature(v.revision),specs=effectiveSpecs(v.revision);
 if(validationJob?.revision===v.revision&&validationJob?.specSignature===signature)return validationJob;
 if(validationJob?.status==='running')throw err(409,'Another validation is running.');
 let job={revision:v.revision,specSignature:signature,status:'running'};validationJob=job;
 py(['audit',revFolder(v.revision),'--specs-json',JSON.stringify(specs)],ROOT,300000).then(s=>{try{job.result=JSON.parse(s.trim().split(/\r?\n/).at(-1));job.status='complete'}catch(e){job.status='failed';job.message='Invalid audit result'}}).catch(e=>{job.status='failed';job.message=String(e.message).slice(0,250)});
 return job;
}
async function stretchRecipe(revision){
 if(!state.revisions[revision])throw err(404,'Unknown revision');
 return null;
}
async function shapeRecipe(revision){
 if(!state.revisions[revision])throw err(404,'Unknown revision');
 return null;
}
async function applyStretch(v){throw err(400,'A model-specific stretch generator and validated local recipe are not included in the public source. Use Free pull or a separate authorized local native candidate.')}
async function applyShape(v){throw err(400,'A model-specific parametric generator and validated local recipe are not included in the public source.')}
async function applyContour(v){throw err(400,'A model-specific contour generator and validated local recipe are not included in the public source.')}async function deleteComponent(v){
 if(!currentMatch(v.revision))throw err(409,'Active revision changed');
 if(stretchBusy||publishBusy||specSaving||validationJob?.status==='running')throw err(409,'Another operation is running; wait for it to finish');
 const source=revFolder(v.revision),m=await read(path.join(source,'manifest.json')),component=v.component;
 if(typeof component!=='string'||!Object.hasOwn(m,component))throw err(400,'Select a valid CAD part first');
 if(Object.keys(m).length<=1)throw err(400,'At least one component must remain in the CAD document');
 if(!currentMatch(v.revision)||stretchBusy||publishBusy||specSaving||validationJob?.status==='running')throw err(409,'Revision or operation changed');
 stretchBusy=true;const stagingId='delete-'+Date.now().toString(36)+'-'+crypto.randomBytes(3).toString('hex'),stage=path.join(ROOT,'local-incoming',stagingId);
 try{
  const parentMesh=await read(path.join(source,'mesh.json'));const remaining=Object.fromEntries(Object.entries(m).filter(([k])=>k!==component));
  await fs.mkdir(path.join(stage,'parts'),{recursive:true});
  for(const n of Object.keys(remaining))await fs.copyFile(path.join(source,'parts',n+'.step'),path.join(stage,'parts',n+'.step'));
  await write(path.join(stage,'manifest.json'),remaining);
  const q=await shapeRecipe(v.revision);
  if(q){delete q.revision;delete q.hashes[component];q.incomplete=true;q.edits=q.edits.filter(e=>!e.components.includes(component)).map(e=>({...e,distal:e.distal.filter(n=>n!==component)}));await write(path.join(stage,'shape_recipe.json'),q)}
  if(!currentMatch(v.revision))throw err(409,'Revision changed');
  const previous={...effectiveSpecs(v.revision)},out=await publishLocalRevision({parentRevision:v.revision,stagingId,label:'Deleted '+(parentMesh.components.find(c=>c.id===component)?.label||component)},false,null,component);
  const next={...specOverrides,[out.revision]:previous};await write(SPEC_FILE,next);specOverrides=next;validationJob=null;return {...out,deleted:component};
 }catch(e){if(e.status)throw e;throw err(400,'Delete not committed; parent preserved. '+String(e.message).slice(-500))}finally{stretchBusy=false}
}
async function applyFreePull(v){
 if(!currentMatch(v.revision))throw err(409,'Active revision changed');
 if(stretchBusy||publishBusy||specSaving||validationJob?.status==='running')throw err(409,'Another operation is running; wait for it to finish');
 const source=revFolder(v.revision),m=await read(path.join(source,'mesh.json')),c=m.components.find(x=>x.id===v.component),ops=v.ops;
 const vec=a=>Array.isArray(a)&&a.length===3&&a.every(x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<100000);
 if(!c||!c.printed||c.native_solids!==1||!Array.isArray(ops)||!ops.length||ops.length>12||ops.some(o=>!o||!vec(o.axis)||Math.hypot(...o.axis)<.5||!vec(o.grab)||!vec(o.delta)||Math.hypot(...o.delta)<.05||Math.hypot(...o.delta)>1000||typeof o.influence!=='number'||o.influence<.05||o.influence>1))throw err(400,'Invalid free pull operation; select one printed native component');
 if(!currentMatch(v.revision)||stretchBusy||publishBusy||specSaving||validationJob?.status==='running')throw err(409,'Revision or operation changed');
 stretchBusy=true;const stagingId='freepull-'+Date.now().toString(36)+'-'+crypto.randomBytes(3).toString('hex'),stage=path.join(ROOT,'local-incoming',stagingId);
 try{
  await run(PY,[path.join(ROOT,'free_pull_candidate.py'),'--source',source,'--stage',stage,'--component',c.id,'--ops',JSON.stringify(ops)],ROOT,{timeout:360000});
  if(!currentMatch(v.revision))throw err(409,'Revision changed; candidate retained');
  const report=await read(path.join(stage,'free_pull_report.json')),previous={...effectiveSpecs(v.revision)};
  const out=await publishLocalRevision({parentRevision:v.revision,stagingId,label:'Free pull | '+c.label},false,null,null,c.id);
  const next={...specOverrides,[out.revision]:previous};await write(SPEC_FILE,next);specOverrides=next;validationJob=null;return {...out,report};
 }catch(e){if(e.status)throw e;throw err(400,'Free pull not applied. '+String(e.message).slice(-600))}finally{stretchBusy=false}
}
// Local sketch snapshots are annotations, never CAD geometry or uploaded externally.
const SKETCH_ROOT=path.join(ROOT,'sketches');
let sketchChain=Promise.resolve();
function sketchKey(revision){if(!state.revisions[revision])throw err(404,'Unknown sketch revision');return revision}
async function getSketch(revision){
 const id=sketchKey(revision);try{return await read(path.join(SKETCH_ROOT,id+'.json'))}catch(e){if(e.code==='ENOENT')return null;throw e}
}
async function saveSketch(v){
 const revision=sketchKey(v.revision),strokes=v.strokes;
 if(!Array.isArray(strokes)||strokes.length>100)throw err(400,'Sketch has too many strokes');
 let pointCount=0;const clean=strokes.map(stroke=>{
  if(!stroke||typeof stroke.color!=='string'||!/^#[0-9a-f]{6}$/i.test(stroke.color)||!Number.isFinite(stroke.width)||stroke.width<1||stroke.width>20||!Array.isArray(stroke.points)||stroke.points.length<1||stroke.points.length>2000)throw err(400,'Invalid sketch stroke');
  pointCount+=stroke.points.length;
  const points=stroke.points.map(q=>{if(!Array.isArray(q)||q.length!==2||q.some(n=>!Number.isFinite(n)||n<0||n>1))throw err(400,'Invalid sketch point');return q});
  return {color:stroke.color,width:stroke.width,points}
 });if(pointCount>25000)throw err(400,'Sketch point budget exceeded');
 const camera=boundedCamera(v.camera);if(!Number.isFinite(camera.azimuth)||!Number.isFinite(camera.elevation)||!Number.isFinite(camera.distance)||!camera.target)throw err(400,'Sketch view missing');
 const aspect=Number(v.aspect);if(!Number.isFinite(aspect)||aspect<.2||aspect>8)throw err(400,'Invalid sketch aspect');
 const image=String(v.image||'');if(!image.startsWith('data:image/png;base64,')||image.length>3000000)throw err(400,'Invalid or oversized sketch snapshot');
 const png=Buffer.from(image.slice(22),'base64');if(png.length<24||png.length>2100000||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw err(400,'Invalid PNG snapshot');
 const width=png.readUInt32BE(16),height=png.readUInt32BE(20);if(width<16||height<16||width>1800||height>1800)throw err(400,'Sketch image dimensions invalid');
 const visibility=Array.isArray(v.hiddenIds)?v.hiddenIds.filter(x=>typeof x==='string'&&VALID.test(x)).slice(0,500):[];
 const info={revision,camera,aspect,strokes:clean,hiddenIds:visibility,printedOnly:v.printedOnly===true,viewMode:boundedView(v.viewMode),savedAt:now(),pointCount,strokeCount:clean.length,width,height,imageUrl:'/api/sketch-image?revision='+encodeURIComponent(revision)};
 // Serialize writes so a completed snapshot and its vector data remain aligned.
 await (sketchChain=sketchChain.catch(()=>{}).then(async()=>{await fs.mkdir(SKETCH_ROOT,{recursive:true});const rootStat=await fs.lstat(SKETCH_ROOT);if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw err(400,'Invalid sketch storage');let img=path.join(SKETCH_ROOT,revision+'.png'),tmp=img+'.tmp';await fs.writeFile(tmp,png);await fs.rename(tmp,img);await write(path.join(SKETCH_ROOT,revision+'.json'),info)}));
 return {savedAt:info.savedAt,revision,strokeCount:info.strokeCount,pointCount,imageUrl:info.imageUrl}
}
const types={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json','.bin':'application/octet-stream','.step':'application/step','.png':'image/png'};
async function file(res,p){let stat=await fs.stat(p);if(!stat.isFile())throw err(404,'Not found');res.setHeader('Content-Type',types[path.extname(p)]||'application/octet-stream');res.setHeader('Content-Length',stat.size);res.setHeader('Cache-Control','no-store');createReadStream(p).pipe(res)}
function json(res,x,status=200){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(x))}
async function body(req,limit=50000){if(req.headers.origin!==ORIGIN||req.headers['x-review-token']!==TOKEN)throw err(403,'Local request origin/token required');if(!String(req.headers['content-type']).startsWith('application/json'))throw err(415,'JSON required');let s='';for await(const c of req){s+=c;if(s.length>limit)throw err(413,'Body too large')}try{return JSON.parse(s||'{}')}catch{throw err(400,'Invalid JSON')}}
const server=http.createServer(async(req,res)=>{try{
 if(req.headers.host!==HOST+':'+PORT)throw err(403,'Loopback Host required');const u=new URL(req.url,ORIGIN),p=u.pathname;
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'");
 if(req.method==='GET'){
  if(p==='/api/state')return json(res,publicState());
  if(p==='/api/specs')return json(res,specsPayload(u.searchParams.get('revision')||state.active[state.base]));
  if(p==='/api/shape')return json(res,{recipe:await shapeRecipe(u.searchParams.get('revision')||state.active[state.base])});
  if(p==='/api/stretch'){const r=await stretchRecipe(u.searchParams.get('revision')||state.active[state.base]);return json(res,{recipe:r?.payload||null})}
  if(p==='/api/sketch')return json(res,{sketch:await getSketch(u.searchParams.get('revision')||state.active[state.base])});
  if(p==='/api/sketch-image'){const id=sketchKey(u.searchParams.get('revision')||state.active[state.base]);return file(res,path.join(SKETCH_ROOT,id+'.png'))}
  if(p==='/api/current-selection'){if(req.headers['x-review-token']!==TOKEN||(req.headers.origin&&req.headers.origin!==ORIGIN))throw err(403,'Local review token required');return json(res,await readCurrentSelection())}
  
  const match=/^\/model\/([A-Za-z0-9_-]+)\/(mesh\.json|mesh\.bin|assembly\.step|validation\.json)$/.exec(p);
  if(match){if(match[2]==='assembly.step')res.setHeader('Content-Disposition','attachment; filename="'+match[1]+'.step"');return file(res,path.join(revFolder(match[1]),match[2]));}
  let names={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};if(names[p])return file(res,path.join(ROOT,'public',names[p]));throw err(404,'Not found');
 }
 if(req.method!=='POST')throw err(405,'Method');let v=await body(req,p==='/api/sketch'?4000000:50000);
 if(p==='/api/selection-context')return json(res,await publishSelection(v));
 if(p==='/api/component-facts')return json(res,{kind:'local',context:await componentContext(v)});
 if(p==='/api/validate')return json(res,await validateRevision(v));
 if(p==='/api/specs')return json(res,await saveSpecs(v));
 if(p==='/api/local-revision'){if(stretchBusy)throw err(409,'Stretch is publishing');return json(res,await publishLocalRevision(v),201)}
 if(p==='/api/free-pull')return json(res,await applyFreePull(v),201);
 if(p==='/api/delete-component')return json(res,await deleteComponent(v),201);
 if(p==='/api/shape/contour')return json(res,await applyContour(v),201);
 if(p==='/api/shape/apply')return json(res,await applyShape(v),201);
 if(p==='/api/stretch/apply')return json(res,await applyStretch(v),201);
 if(p==='/api/sketch')return json(res,await saveSketch(v));
 if(p==='/api/select-base'){if(stretchBusy||publishBusy)throw err(409,'CAD publication in progress');if(!BASES.includes(v.base))throw err(400,'Unknown base');clearCurrentSelection();state.base=v.base;await save();return json(res,publicState())}
 if(p==='/api/revision'){if(stretchBusy||publishBusy)throw err(409,'CAD publication in progress');let r=state.revisions[v.id];if(!r)throw err(404,'Unknown revision');clearCurrentSelection();state.active[r.base]=r.id;state.base=r.base;await save();return json(res,publicState())}
 if(p==='/api/undo'){if(stretchBusy||publishBusy)throw err(409,'CAD publication in progress');let r=state.revisions[state.active[state.base]];if(!r.parent)throw err(409,'Already original revision');clearCurrentSelection();state.active[state.base]=r.parent;await save();return json(res,publicState())}
 if(['/api/ask','/api/connect-agent','/api/voice','/api/win-voice','/api/feedback','/api/run','/api/cancel-draft'].includes(p))throw err(410,'Legacy execution controls removed. Archived drafts are retained.');
 throw err(404,'Unknown endpoint');
 }catch(e){if(!res.headersSent)json(res,{error:String(e.message).slice(0,1600)},e.status||500);else res.end()}
});
await init();server.listen(PORT,HOST,()=>console.log('RobotWorks CAD Review at '+ORIGIN+' (loopback only).'));for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{server.close(()=>process.exit(0));});



