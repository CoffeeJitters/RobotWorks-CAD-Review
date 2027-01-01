import assert from 'node:assert/strict';
import zlib from 'node:zlib';
const origin=process.env.ROBOTWORKS_SMOKE_ORIGIN;
assert(origin&&/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'Use a disposable synthetic fixture server');
async function get(route){const r=await fetch(origin+route);assert(r.ok,route+': '+r.status);return r.json()}
async function post(route,body){const s=await get('/api/state'),r=await fetch(origin+route,{method:'POST',headers:{origin,'Content-Type':'application/json','X-Review-Token':s.token},body:JSON.stringify(body)});const value=await r.json();return {status:r.status,value}}
const s=await get('/api/state'),seed='DemoFixture-r0000';
assert.equal(s.base,'DemoFixture');assert.equal(s.active.DemoFixture,seed);
const original=await get('/model/'+seed+'/mesh.json');
assert.equal(original.components.length,4);
assert.equal((await get('/api/shape?revision='+seed)).recipe,null);
assert.equal((await get('/api/stretch?revision='+seed)).recipe,null);
const p=await get('/api/specs?revision='+seed);
assert.equal(p.values.stallNm,null);
const change=await post('/api/specs',{revision:seed,expectedSignature:p.signature,values:{payloadG:25}});
assert.equal(change.status,200,JSON.stringify(change.value));assert.equal(change.value.values.payloadG,25);
assert.notEqual(change.value.signature,p.signature);
assert.equal((await post('/api/specs',{revision:seed,expectedSignature:p.signature,values:{payloadG:50}})).status,409);
let validation=await post('/api/validate',{revision:seed});
for(let i=0;i<100&&validation.value.status==='running';i++){await new Promise(r=>setTimeout(r,150));validation=await post('/api/validate',{revision:seed})}
assert.equal(validation.value.status,'complete',JSON.stringify(validation.value));
assert.equal(validation.value.result.mechanicalVerdict.status,'UNKNOWN');
assert.equal(validation.value.result.overlapCount,0);
const pulled=await post('/api/free-pull',{revision:seed,component:'P01_demo_plate',ops:[{axis:[1,0,0],delta:[4,0,0],grab:[60,20,4],influence:.25}]});
assert.equal(pulled.status,201,JSON.stringify(pulled.value));
const next=await get('/model/'+pulled.value.revision+'/mesh.json');
assert.deepEqual(pulled.value.validation.changed,['P01_demo_plate']);
const other=rows=>rows.filter(c=>c.id!=='P01_demo_plate').map(c=>[c.id,c.sha256]);
assert.deepEqual(other(original.components),other(next.components));
assert.equal((await post('/api/undo',{})).status,200);
const del=await post('/api/delete-component',{revision:seed,component:'H02_demo_spacer'});
assert.equal(del.status,201,JSON.stringify(del.value));
assert.equal((await get('/model/'+del.value.revision+'/mesh.json')).components.length,3);
assert.equal((await post('/api/undo',{})).status,200);assert.equal((await get('/api/state')).active.DemoFixture,seed);
function crc32(b){let c=~0;for(const x of b){c^=x;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (~c)>>>0}
function chunk(t,b){const payload=Buffer.concat([Buffer.from(t),b]),h=Buffer.alloc(4),crc=Buffer.alloc(4);h.writeUInt32BE(b.length);crc.writeUInt32BE(crc32(payload));return Buffer.concat([h,payload,crc])}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(16,0);ihdr.writeUInt32BE(16,4);ihdr[8]=8;ihdr[9]=2;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(Buffer.alloc(16*(1+16*3)))),chunk('IEND',Buffer.alloc(0))]);
const sketch=await post('/api/sketch',{revision:seed,strokes:[{color:'#33aaff',width:3,points:[[.1,.1],[.8,.8]]}],camera:{azimuth:1,elevation:0,distance:100,target:[0,0,0]},aspect:1,image:'data:image/png;base64,'+png.toString('base64')});
assert.equal(sketch.status,200,JSON.stringify(sketch.value));assert.equal((await get('/api/sketch?revision='+seed)).sketch.pointCount,2);
assert.equal((await fetch(origin+'/api/sketch-image?revision='+seed)).status,200);
assert.equal((await post('/api/run',{job:'test'})).status,410);
console.log(JSON.stringify({freePullOnlySelected:true,deleteUndo:true,revisionBoundSpecs:true,unknownMechanicalWithoutProfile:true,sketchRoundtrip:true,privateGeneratorsNotBundled:true}));
