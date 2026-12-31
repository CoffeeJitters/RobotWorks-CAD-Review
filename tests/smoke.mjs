
import assert from 'node:assert/strict';
// Run only against a disposable server copy with locally generated synthetic fixtures.
const origin=process.env.ROBOTWORKS_SMOKE_ORIGIN;
assert(origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'Set ROBOTWORKS_SMOKE_ORIGIN to an isolated loopback test server.');
async function state(){const r=await fetch(origin+'/api/state');assert(r.ok);return r.json()}
async function post(route,body){const s=await state(),r=await fetch(origin+route,{method:'POST',headers:{origin,'Content-Type':'application/json','X-Review-Token':s.token},body:JSON.stringify(body)});return {status:r.status,value:await r.json()}}
async function mesh(revision){const r=await fetch(origin+'/model/'+revision+'/mesh.json');assert(r.ok);return r.json()}
const start=await state();
assert(start.bases.includes('DemoFixture'));
assert(!start.jobs.length,'Use a fresh disposable smoke-test instance (no local jobs).');
assert(!start.agent.canRun,'Smoke test must not connect an authenticated agent.');
const seed='DemoFixture-r0000',component='P01_demo_plate';
assert.equal(start.active.DemoFixture,seed);
const m=await mesh(seed),p=m.components.find(c=>c.id===component);assert.equal(m.components.length,4);assert.equal(p.printed,true);
const facts=await post('/api/component-facts',{revision:seed,component});assert.equal(facts.status,200);assert.equal(facts.value.context.selected.volume_mm3,p.volume_mm3);
const ask=await post('/api/ask',{revision:seed,component,question:'What is this component?',confirm:true});assert.equal(ask.status,409);
assert.deepEqual((await state()).jobs,start.jobs);
await post('/api/revision',{id:seed});
const draft=await post('/api/feedback',{revision:seed,component,transcript:'Synthetic smoke test of the fixed demo only.',constraints:'Do not edit other components.'});assert.equal(draft.status,201);
const second=await post('/api/feedback',{revision:seed,component,transcript:'Unused synthetic draft.'});assert.equal(second.status,201);
const cancelled=await post('/api/cancel-draft',{job:second.value.id});assert.equal(cancelled.status,200);
assert.equal((await post('/api/run',{job:second.value.id,mode:'demo'})).status,409);
assert.equal((await post('/api/run',{job:draft.value.id,mode:'demo'})).status,202);
let final;for(let i=0;i<180;i++){final=(await state()).jobs.find(j=>j.id===draft.value.id);if(['completed','error'].includes(final.status))break;await new Promise(r=>setTimeout(r,500))}
assert.equal(final.status,'completed',final.detail);
const edited=await mesh(final.revision);let after=edited.components.find(c=>c.id===component);
assert(Math.abs(p.volume_mm3-after.volume_mm3-Math.PI*3*3*8)<0.01);
assert.deepEqual(m.components.filter(c=>c.id!==component).map(c=>c.sha256),edited.components.filter(c=>c.id!==component).map(c=>c.sha256));
const checked=await(await fetch(origin+'/model/'+final.revision+'/validation.json')).json();assert(checked.assemblyReopened);assert.equal(checked.changedPairs.overlap_count,0);
assert.equal((await post('/api/undo',{})).status,200);assert.equal((await state()).active.DemoFixture,seed);
console.log(JSON.stringify({syntheticModel:true,models:start.bases.length,componentCount:m.components.length,nativeRevision:true,removedVolumeMm3:p.volume_mm3-after.volume_mm3,changedPairOverlaps:0,undoRestored:true,cancellationBlocked:true,offlineQuestionBlocked:true,liveInference:false}));

