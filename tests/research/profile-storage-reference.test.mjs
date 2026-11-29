// Research-only executable contract model; not production code or IndexedDB evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const fixtures=JSON.parse(readFileSync(new URL('../fixtures/p2-profile-v1-vectors.json',import.meta.url),'utf8'));
const bytes=s=>Buffer.byteLength(s,'utf8');
const digest=async b=>Buffer.from(await crypto.subtle.digest('SHA-256',b)).toString('base64url');
const enc=new TextEncoder();
for(const v of fixtures.vectors)test(`reference ${v.label} signature, digest and wire length`,async()=>{
 const e=JSON.parse(v.wire),b=e.body,spki=Buffer.from(e.rootSpki,'base64url');
 const data=enc.encode(JSON.stringify(['synapse/p2/profile/v1',b.v,b.network,b.root,b.seq,b.issued,b.expires,b.alias,b.bio,b.withdrawn]));
 assert.equal(b.network,fixtures.networkId);assert.equal(b.root,fixtures.rootPeerId);
 assert.equal(await digest(spki),b.root);assert.equal(await digest(data),v.sha256);
 assert.equal(new TextDecoder().decode(data),v.canonicalUtf8);assert.equal(bytes(v.wire),v.wireBytes);
 const key=await crypto.subtle.importKey('spki',spki,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const sig=Buffer.from(e.signature,'base64url');
 assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,data),true);
 const modified=data.slice();modified[0]^=1;
 assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,modified),false);
});
test('modeled maximum profile, nested discovery and transport bytes',()=>{
 const e=JSON.parse(fixtures.vectors[0].wire),b=e.body;
 Object.assign(b,{seq:Number.MAX_SAFE_INTEGER,issued:Number.MAX_SAFE_INTEGER-3600000,expires:Number.MAX_SAFE_INTEGER,alias:'a'.repeat(24),bio:'\\'.repeat(256)});
 const wire=JSON.stringify(e),token='A'.repeat(22);
 const payload=JSON.stringify({v:0,type:'PROFILE_ADVERTISE',id:token,body:{record:wire}});
 const frame=JSON.stringify({v:1,type:'DISCOVERY',session:token,seq:Number.MAX_SAFE_INTEGER,nonce:token,payload});
 assert.ok(bytes(wire)<=1024);assert.ok(bytes(payload)<=3000);assert.ok(bytes(frame)<=4096);
 console.log(JSON.stringify({case:'P2-profile-wire-model',profile:bytes(wire),discovery:bytes(payload),frame:bytes(frame)}));
});
// Pure model accepts already verified records. No crypto, consent callback or DB substitute.
const empty=()=>({revision:0,high:0,rows:{}});
const record=(seq=1,extra={})=>({root:'root-a',seq,hash:`digest-${seq}`,wire:`wire-${seq}`,expires:100,withdrawn:false,...extra});
function transition(state,expectedRevision,at,op){
 assert.equal(state.revision,expectedRevision,'Snapshot conflict');
 assert.ok(Number.isSafeInteger(at)&&at>=state.high,'Clock rollback');
 assert.equal(op.allow,true,'Consent required');
 const rows=structuredClone(state.rows),old=rows[op.root];
 if(op.kind==='remove'){
  assert.ok(old,'Unknown root');rows[op.root]={seq:old.seq,hash:old.hash,kind:'removed'};
 }else{
  const r=op.record;assert.equal(r.root,op.root,'Pin mismatch');
  assert.ok(r.withdrawn||r.expires>at,'Expired');assert.ok(bytes(r.wire)<=1024,'Wire limit');
  if(old){
   assert.ok(r.seq>=old.seq,'Stale sequence');
   if(r.seq===old.seq){assert.equal(r.hash,old.hash,'Sequence conflict');assert.notEqual(old.kind,'removed','Removed replay');return {...state,revision:state.revision+1,high:at};}
   if(old.kind==='removed')assert.equal(op.readmit,true,'Explicit re-admission required');
  }else assert.ok(Object.keys(rows).length<32,'Root quota');
  rows[op.root]={seq:r.seq,hash:r.hash,kind:r.withdrawn?'withdrawn':'active',wire:r.wire,expires:r.expires};
 }
 assert.ok(Object.values(rows).reduce((n,r)=>n+bytes(r.wire??''),0)<=32768,'Wire quota');
 return {revision:state.revision+1,high:at,rows};
}
const observe=(s,r=record(),extra={})=>transition(s,s.revision,10,{kind:'observe',root:r.root,record:r,allow:true,...extra});
const remove=s=>transition(s,s.revision,10,{kind:'remove',root:'root-a',allow:true});
const visible=(s,at)=>Object.values(s.rows).filter(r=>r.kind==='active'&&r.expires>at).length;
test('first observation and exact replay preserve one row',()=>{const s=observe(empty());const n=observe(s);assert.deepEqual(n.rows,s.rows);assert.equal(visible(n,10),1)});
test('same sequence conflict and lower sequence fail without mutation',()=>{const s=observe(empty(),record(2)),copy=structuredClone(s);assert.throws(()=>observe(s,record(2,{hash:'different'})),/Sequence conflict/);assert.throws(()=>observe(s,record(1)),/Stale/);assert.deepEqual(s,copy)});
test('withdrawal stays hidden and prevents old replay',()=>{const s=observe(observe(empty()),record(2,{withdrawn:true,expires:0}));assert.equal(visible(s,10),0);assert.throws(()=>observe(s),/Stale/)});
test('expiry hides data but preserves sequence high-water',()=>{const s=observe(empty(),record(2));assert.equal(visible(s,100),0);assert.throws(()=>observe(s,record(1)),/Stale/)});
test('removal deletes wire and equal replay cannot resurrect it',()=>{const s=remove(observe(empty()));assert.deepEqual(s.rows['root-a'],{seq:1,hash:'digest-1',kind:'removed'});assert.throws(()=>observe(s),/Removed replay/)});
test('removed root needs newer sequence and explicit re-admission',()=>{const s=remove(observe(empty()));assert.throws(()=>observe(s,record(2)),/re-admission/);assert.equal(visible(observe(s,record(2),{readmit:true}),10),1)});
test('removed row still counts toward bounded capacity',()=>{let s=remove(observe(empty()));for(let i=1;i<32;i++)s=observe(s,record(1,{root:`root-${i}`}));assert.throws(()=>observe(s,record(1,{root:'extra'})),/Root quota/);assert.equal(Object.keys(s.rows).length,32)});
test('conflicting snapshot, consent loss and clock rollback deny',()=>{const s=observe(empty());const op={kind:'observe',root:'root-a',record:record(2),allow:true};assert.throws(()=>transition(s,0,10,op),/Snapshot conflict/);assert.throws(()=>transition(s,1,10,{...op,allow:false}),/Consent/);assert.throws(()=>transition(s,1,9,op),/Clock rollback/)});
test('oversize and expired incoming record do not change state',()=>{const s=empty();assert.throws(()=>observe(s,record(1,{wire:'x'.repeat(1025)})),/Wire limit/);assert.throws(()=>observe(s,record(1,{expires:10})),/Expired/);assert.deepEqual(s,empty())});
