// Research-only protocol model. Native WebCrypto; no actual channel or persistent store.
import test from 'node:test';
import assert from 'node:assert/strict';
const enc=new TextEncoder(),alg={name:'ECDSA',hash:'SHA-256'},curve={name:'ECDSA',namedCurve:'P-256'};
const b64=x=>Buffer.from(x).toString('base64url');
const bytes=x=>enc.encode(x).length;
const hash=async x=>b64(await crypto.subtle.digest('SHA-256',x));
const fields=['v','network','root','seq','issued','expires','alias','bio','withdrawn'];
const signed=b=>enc.encode(JSON.stringify(['synapse/p2/profile/v1',...fields.map(k=>b[k])]));
const network=b64(new Uint8Array(32)),now=1700000000000;
const check=(v,m)=>{if(!v)throw Error(m)};
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const raw=(v,n)=>{check(typeof v==='string'&&/^[A-Za-z0-9_-]+$/.test(v),'encoding');const r=Buffer.from(v,'base64url');check(r.length===n&&b64(r)===v,'encoding');return r};
async function identity(){const k=await crypto.subtle.generateKey(curve,false,['sign','verify']);const spki=b64(await crypto.subtle.exportKey('spki',k.publicKey));return {k,spki,root:await hash(raw(spki,91))}}
const A=await identity(),B=await identity(),C=await identity();
async function issue(i,seq,extra={}){
 const body={v:1,network,root:i.root,seq,issued:now,expires:now+3600000,alias:'genesis',bio:'synthetic',withdrawn:false,...extra};
 return JSON.stringify({body,rootSpki:i.spki,signature:b64(await crypto.subtle.sign(alg,i.k.privateKey,signed(body)))});
}
async function verify(wire,root,clock){
 check(typeof wire==='string'&&bytes(wire)<=1024,'wire size');const e=JSON.parse(wire),b=e.body;
 check(exact(e,['body','rootSpki','signature'])&&exact(b,fields),'fields');
 check(JSON.stringify({body:Object.fromEntries(fields.map(k=>[k,b[k]])),rootSpki:e.rootSpki,signature:e.signature})===wire,'canonical');
 check(b.v===1&&b.network===network&&b.root===root,'pin');
 check(Number.isSafeInteger(b.seq)&&b.seq>0&&Number.isSafeInteger(b.issued)&&b.issued>=0&&b.issued-clock()<=5000,'sequence/time');
 check(b.withdrawn===true?b.alias===''&&b.bio===''&&b.expires===0:b.withdrawn===false&&typeof b.alias==='string'&&b.alias.length>=3&&b.alias.length<=24&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(b.alias)&&typeof b.bio==='string'&&/^[\x20-\x7e]{0,256}$/.test(b.bio)&&Number.isSafeInteger(b.expires)&&b.expires>b.issued&&b.expires-b.issued<=3600000&&b.expires>clock(),'profile');
 const spki=raw(e.rootSpki,91);check(await hash(spki)===root,'key pin');
 const k=await crypto.subtle.importKey('spki',spki,curve,false,['verify']);
 check(await crypto.subtle.verify(alg,k,raw(e.signature,64),signed(b)),'signature');
 return {b,digest:await hash(signed(b))};
}
function fixture(){
 const state={open:true,admitted:true,approved:true,disclose:true,receive:true,time:now,rows:new Map(),seen:new Set(),queued:[]};
 const binding={local:A.root,peer:B.root}; // Simulated independently authenticated link provenance.
 const allowed=()=>state.open&&state.admitted&&binding.local===A.root&&binding.peer===B.root;
 const permitSend=()=>allowed()&&state.approved===true&&state.disclose===true;
 const permitReceive=()=>allowed()&&state.receive===true;
 const clock=()=>state.time;
 async function publish(wire){check(permitSend(),'send denied');const r=await verify(wire,A.root,clock);check(permitSend(),'send denied');check(r.b.withdrawn||r.b.expires>clock(),'expired');state.queued.push(wire);return {status:'queued'}}
 async function receive(wire,id,{beforeCommit=()=>{}}={}){
  check(permitReceive(),'receive denied');check(!state.seen.has(id),'request replay');state.seen.add(id);
  const r=await verify(wire,A.root,clock);beforeCommit();check(permitReceive(),'receive denied');check(r.b.withdrawn||r.b.expires>clock(),'expired');
  const old=state.rows.get(A.root);check(!old||r.b.seq>=old.b.seq,'stale');check(!old||r.b.seq!==old.b.seq||r.digest===old.digest,'conflict');
  if(!old||r.b.seq>old.b.seq)state.rows.set(A.root,r);return {status:'observed'};
 }
 return {state,binding,publish,receive};
}
const first=await issue(A,1),withdrawal=await issue(A,2,{alias:'',bio:'',expires:0,withdrawn:true});
test('publication is enqueue only; receiver independently verifies',async()=>{const f=fixture();assert.deepEqual(await f.publish(first),{status:'queued'});assert.equal(f.state.rows.size,0);assert.deepEqual(await f.receive(f.state.queued[0],'r1'),{status:'observed'});assert.equal(f.state.rows.size,1)});
test('deny send, disclosure or nonliteral consent before enqueue',async()=>{for(const key of ['approved','disclose','admitted']){const f=fixture();f.state[key]=false;await assert.rejects(f.publish(first),/send denied/);assert.equal(f.state.queued.length,0)}const f=fixture();f.state.approved=1;await assert.rejects(f.publish(first),/send denied/)});
test('mismatched peer binding and closed link deny',async()=>{const f=fixture();f.binding.peer=C.root;await assert.rejects(f.publish(first),/send denied/);await assert.rejects(f.receive(first,'r1'),/receive denied/);f.binding.peer=B.root;f.state.open=false;await assert.rejects(f.receive(first,'r2'),/receive denied/)});
test('deny third-party publication and reception',async()=>{const f=fixture(),foreign=await issue(C,1);await assert.rejects(f.publish(foreign),/pin/);await assert.rejects(f.receive(foreign,'r1'),/pin/);assert.equal(f.state.rows.size,0)});
test('reject wrong network and tampered signature',async()=>{const f=fixture();await assert.rejects(f.receive(await issue(A,1,{network:C.root}),'r1'),/pin/);const e=JSON.parse(first);e.body.bio='tampered';await assert.rejects(f.receive(JSON.stringify(e),'r2'),/signature/);assert.equal(f.state.rows.size,0)});
test('receive consent or admission loss at commit prevents mutation',async()=>{for(const key of ['receive','admitted','open']){const f=fixture();await assert.rejects(f.receive(first,'r1',{beforeCommit:()=>{f.state[key]=false}}),/receive denied/);assert.equal(f.state.rows.size,0)}});
test('expiry during asynchronous work prevents commit',async()=>{const f=fixture();await assert.rejects(f.receive(first,'r1',{beforeCommit:()=>{f.state.time=now+3600000}}),/expired/);assert.equal(f.state.rows.size,0)});
test('same request nonce rejected, same signed record via fresh nonce idempotent',async()=>{const f=fixture();await f.receive(first,'r1');await assert.rejects(f.receive(first,'r1'),/request replay/);await f.receive(first,'r2');assert.equal(f.state.rows.size,1)});
test('equal sequence conflict does not change stored record',async()=>{const f=fixture();await f.receive(first,'r1');await assert.rejects(f.receive(await issue(A,1,{bio:'different'}),'r2'),/conflict/);assert.equal(f.state.rows.get(A.root).b.bio,'synthetic')});
test('withdrawal supersedes active record, stale replay rejected',async()=>{const f=fixture();await f.receive(first,'r1');await f.receive(withdrawal,'r2');await assert.rejects(f.receive(first,'r3'),/stale/);assert.equal(f.state.rows.get(A.root).b.withdrawn,true)});
test('canonical and size constraints deny before commit',async()=>{const f=fixture();await assert.rejects(f.receive(' '+first,'r1'),/canonical/);await assert.rejects(f.receive('x'.repeat(1025),'r2'),/wire size/);assert.equal(f.state.rows.size,0)});
test('real signed maximum-size profile fits modeled nested envelopes',async()=>{const f=fixture();const max=await issue(A,Number.MAX_SAFE_INTEGER,{issued:Number.MAX_SAFE_INTEGER-3600000,expires:Number.MAX_SAFE_INTEGER,alias:'a'.repeat(24),bio:'\\'.repeat(256)});f.state.time=Number.MAX_SAFE_INTEGER-3600000;await f.publish(max);const nonce=b64(new Uint8Array(16)),payload=JSON.stringify({v:0,type:'PROFILE_ADVERTISE',id:nonce,body:{record:max}}),frame=JSON.stringify({v:1,type:'DISCOVERY',session:nonce,seq:Number.MAX_SAFE_INTEGER,nonce,payload});const sizes=[max,payload,frame].map(bytes);assert.ok(sizes[0]<=1024&&sizes[1]<=3000&&sizes[2]<=4096);console.log(JSON.stringify({case:'P2-02-signed-wire-reference',profile:sizes[0],discovery:sizes[1],frame:sizes[2]}))});
