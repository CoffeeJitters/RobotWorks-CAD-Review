
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {spawnSync} from 'node:child_process';
const origin=process.env.ROBOTWORKS_SMOKE_ORIGIN;assert(origin&&/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'Set isolated loopback test origin.');
async function state(){const r=await fetch(origin+'/api/state');assert(r.ok);return r.json()}
async function post(route,body){const s=await state(),r=await fetch(origin+route,{method:'POST',headers:{origin,'Content-Type':'application/json','X-Review-Token':s.token},body:JSON.stringify(body)});return {status:r.status,value:await r.json()}}
async function mesh(revision){let r=await fetch(origin+'/model/'+revision+'/mesh.json');assert(r.ok);return r.json()}
const s=await state(),seed='DemoFixture-r0000',component='P01_demo_plate';assert(s.bases.includes('DemoFixture'));assert.equal(s.active.DemoFixture,seed);assert.equal(s.history.length,s.bases.length,'Use a fresh disposable fixture instance');assert(!s.jobs.length);
const m=await mesh(seed),plate=m.components.find(c=>c.id===component);assert.equal(m.components.length,4);
assert.equal((await fetch(origin+'/api/current-selection')).status,403);
assert.equal((await post('/api/revision',{id:seed})).status,200);
const ctx=await post('/api/selection-context',{client:'synthetic-smoke',sequence:1,enabled:true,revision:seed,component,camera:{azimuth:0}});assert.equal(ctx.status,200);
const st=await state(),r=await fetch(origin+'/api/current-selection',{headers:{'X-Review-Token':st.token}}),selected=(await r.json()).selection;assert.equal(selected.component,component);assert.equal(selected.nativePartSha256,plate.sha256);
const stage='synthetic-smoke',work=path.join('local-incoming',stage);await fs.mkdir(work,{recursive:true});await fs.cp(path.join('seeds','DemoFixture','parts'),path.join(work,'parts'),{recursive:true});await fs.copyFile(path.join('seeds','DemoFixture','manifest.json'),path.join(work,'manifest.json'));
let py=process.env.ROBOTWORKS_PYTHON||'python',rr=spawnSync(py,['cad_tools.py','demo',work,'--component',component],{encoding:'utf8',env:{...process.env,PYTHONPATH:process.env.ROBOTWORKS_PYDEPS||process.env.PYTHONPATH||''}});assert.equal(rr.status,0,rr.stderr);
const published=await post('/api/local-revision',{parentRevision:seed,stagingId:stage,label:'Synthetic smoke revision'});assert.equal(published.status,201,JSON.stringify(published.value));
const rev=published.value.revision,edited=await mesh(rev),p=edited.components.find(c=>c.id===component);assert(Math.abs(plate.volume_mm3-p.volume_mm3-Math.PI*3*3*8)<.01);
assert.deepEqual(m.components.filter(c=>c.id!==component).map(c=>c.sha256),edited.components.filter(c=>c.id!==component).map(c=>c.sha256));assert(published.value.validation.assemblyReopened);assert.equal(published.value.validation.changedPairs.overlap_count,0);
assert.equal((await post('/api/undo',{})).status,200);assert.equal((await state()).active.DemoFixture,seed);assert.equal((await post('/api/run',{job:'not-a-job',mode:'agent'})).status,410);assert.deepEqual((await state()).jobs,s.jobs);
console.log(JSON.stringify({syntheticModel:true,nativeRevision:true,removedVolumeMm3:plate.volume_mm3-p.volume_mm3,changedPairOverlaps:0,undoRestored:true,protectedSelection:true,legacyExecutionBlocked:true}));

