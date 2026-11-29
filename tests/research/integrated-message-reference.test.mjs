// Research only: combined single-shot HPKE and signed envelope; no persistence or transport.
import test from 'node:test';
import assert from 'node:assert/strict';
const s=crypto.subtle, enc=new TextEncoder(), alg={name:'ECDSA',hash:'SHA-256'};
const signCurve={name:'ECDSA',namedCurve:'P-256'}, dhCurve={name:'ECDH',namedCurve:'P-256'};
const b64=x=>Buffer.from(x).toString('base64url'), utf=x=>enc.encode(JSON.stringify(x));
const hash=async x=>b64(await s.digest('SHA-256',x));
const check=(v,m)=>{if(!v)throw Error(m)};
const bytes=x=>Buffer.byteLength(x,'utf8');
const raw=(x,n)=>{check(typeof x==='string'&&/^[A-Za-z0-9_-]+$/.test(x),'encoding');const b=Buffer.from(x,'base64url');check(b.length===n&&b64(b)===x,'encoding');return b};
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const fields=['v','suite','network','root','seq','issued','expires','keyId','key','withdrawn'];
const msgFields=['v','suite','network','sender','recipient','cert','id','issued','expires'];
const suite='HPKE-0010-0001-0001', network=b64(new Uint8Array(32)), now=1700000000000;
const canonical=(domain,b,ks)=>utf([domain,...ks.map(k=>b[k])]);
const canonicalObject=(b,ks)=>Object.fromEntries(ks.map(k=>[k,b[k]]));
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const signing=async()=>{const k=await s.generateKey(signCurve,false,['sign','verify']);const spki=b64(await s.exportKey('spki',k.publicKey));return {k,spki,root:await hash(raw(spki,91))}};
const encryption=()=>s.generateKey(dhCurve,false,['deriveBits']);
const A=await signing(),B=await signing(),C=await signing(),K=await encryption(),L=await encryption();
async function cert(root,key,seq,extra={}){
 const point=key?b64(await s.exportKey('raw',key.publicKey)):'';
 const body={v:1,suite,network,root:root.root,seq,issued:now,expires:key?now+86400000:0,keyId:key?await hash(raw(point,65)):'',key:point,withdrawn:!key,...extra};
 return JSON.stringify({body,rootSpki:root.spki,signature:b64(await s.sign(alg,root.k.privateKey,canonical('synapse/p2/encryption-key/v1',body,fields)))});
}
async function verifyCert(w,root,at=now){
 check(typeof w==='string'&&bytes(w)<=1024,'cert size');const e=JSON.parse(w),b=e.body;
 check(exact(e,['body','rootSpki','signature'])&&exact(b,fields),'cert fields');
 check(JSON.stringify({body:canonicalObject(b,fields),rootSpki:e.rootSpki,signature:e.signature})===w,'canonical');
 check(b.v===1&&b.suite===suite&&b.network===network&&b.root===root,'cert pin');
 check(safe(b.seq)&&b.seq>0&&safe(b.issued)&&b.issued-at<=5000,'cert time/sequence');
 const spki=raw(e.rootSpki,91);check(await hash(spki)===root,'root key pin');
 const pub=await s.importKey('spki',spki,signCurve,true,['verify']);
 if(b.withdrawn===true)check(b.key===''&&b.keyId===''&&b.expires===0,'withdrawal');
 else{
  check(b.withdrawn===false&&safe(b.expires)&&b.expires>b.issued&&b.expires-b.issued<=86400000&&b.expires>at,'cert lifetime');
  const point=raw(b.key,65);check(point[0]===4&&await hash(point)===b.keyId,'key fingerprint');
  await s.importKey('raw',point,dhCurve,false,[]);
  check(!point.equals(Buffer.from(await s.exportKey('raw',pub))),'signing key reuse');
 }
 const data=canonical('synapse/p2/encryption-key/v1',b,fields);
 check(await s.verify(alg,pub,raw(e.signature,64),data),'cert signature');
 return {b,digest:await hash(data)};
}
function observe(old,next){check(!old||next.b.seq>=old.b.seq,'stale cert');check(!old||next.b.seq!==old.b.seq||next.digest===old.digest,'cert conflict');return old&&old.b.seq===next.b.seq?old:next}
const c1=await cert(B,K,1),c2=await cert(B,L,2),cw=await cert(B,null,3);
const v1=await verifyCert(c1,B.root),v2=await verifyCert(c2,B.root),vw=await verifyCert(cw,B.root);
const token=()=>b64(crypto.getRandomValues(new Uint8Array(16)));
async function verifyEnvelope(w,sender,recipient,current,at=now){
 check(typeof w==='string'&&bytes(w)<=1536,'message size');const e=JSON.parse(w),b=e.body;
 check(exact(e,['body','enc','ct','signature'])&&exact(b,msgFields),'message fields');
 check(JSON.stringify({body:canonicalObject(b,msgFields),enc:e.enc,ct:e.ct,signature:e.signature})===w,'message canonical');
 check(b.v===1&&b.suite===suite&&b.network===network&&b.sender===sender.root&&b.recipient===recipient&&sender.root!==recipient,'message pin');
 check(!current.b.withdrawn&&current.b.root===recipient&&current.b.expires>at&&b.cert===current.digest,'current key required');raw(b.id,16);
 check(safe(b.issued)&&safe(b.expires)&&b.issued-at<=5000&&b.expires>at&&b.expires>b.issued&&b.expires-b.issued<=3600000&&b.expires<=current.b.expires,'message lifetime');
 const p=raw(e.enc,65);check(p[0]===4,'encapsulation');await s.importKey('raw',p,dhCurve,false,[]);
 check(typeof e.ct==='string'&&e.ct.length<=704,'cipher cap');const ct=Buffer.from(e.ct,'base64url');check(ct.length>=17&&ct.length<=528&&b64(ct)===e.ct,'cipher encoding');
 const data=utf(['synapse/p2/message-signature/v1',...msgFields.map(k=>b[k]),e.enc,e.ct]);
 check(await s.verify(alg,sender.k.publicKey,raw(e.signature,64),data),'message signature');
 return {b,digest:await hash(data)};
}
import {createHmac} from 'node:crypto';
const cat=(...x)=>Buffer.concat(x), str=x=>Buffer.from(x,'utf8');
const u16=x=>Buffer.from([x>>8,x&255]);
const kem=cat(str('KEM'),u16(16)), hpSuite=cat(str('HPKE'),u16(16),u16(1),u16(1));
const extract=(salt,ikm)=>createHmac('sha256',salt.length?salt:Buffer.alloc(32)).update(ikm).digest();
function expand(prk,info,len){assert.ok(len<=32);return createHmac('sha256',prk).update(cat(info,Buffer.from([1]))).digest().subarray(0,len)}
const lx=(id,salt,label,ikm)=>extract(salt,cat(str('HPKE-v1'),id,str(label),ikm));
const le=(id,prk,label,info,len)=>expand(prk,cat(u16(len),str('HPKE-v1'),id,str(label),info),len);
const empty=Buffer.alloc(0);
const curve={name:'ECDH',namedCurve:'P-256'};
const ec=()=>s.generateKey(curve,false,['deriveBits']);
const pointBytes=async k=>Buffer.from(await s.exportKey('raw',k));
const pub=async x=>s.importKey('raw',x,curve,true,[]);
const dh=async (priv,p)=>Buffer.from(await s.deriveBits({...curve,public:p},priv,256));
async function derive(priv,other,enc,recipient,info){
 const shared=le(kem,lx(kem,empty,'eae_prk',await dh(priv,other)),'shared_secret',cat(enc,recipient),32);
 const context=cat(Buffer.from([0]),lx(hpSuite,empty,'psk_id_hash',empty),lx(hpSuite,empty,'info_hash',info));
 const secret=lx(hpSuite,shared,'secret',empty);
 return {shared,context,key:le(hpSuite,secret,'key',context,16),nonce:le(hpSuite,secret,'base_nonce',context,12)};
}
const aes=async key=>s.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']);
const crypt=async (op,k,nonce,aad,data)=>Buffer.from(await s[op]({name:'AES-GCM',iv:nonce,additionalData:aad,tagLength:128},await aes(k),data));
const seal=async (recipient,info,aad,pt)=>{const eph=await ec(),enc=await pointBytes(eph.publicKey),r=await pointBytes(recipient),d=await derive(eph.privateKey,recipient,enc,r,info);return {enc,ct:await crypt('encrypt',d.key,d.nonce,aad,pt)}};
const open=async (recipient,info,aad,x)=>{const d=await derive(recipient.privateKey,await pub(x.enc),x.enc,await pointBytes(recipient.publicKey),info);return crypt('decrypt',d.key,d.nonce,aad,x.ct)};
// Single-shot candidate integration. Pins and policies are injected by the synthetic fixture.
const senderPin=Object.freeze({root:A.root,k:Object.freeze({publicKey:A.k.publicKey})});
const info=b=>canonical('synapse/p2/message-info/v1',b,msgFields);
const aad=b=>canonical('synapse/p2/message-aad/v1',b,msgFields);
async function resign(e,signer=A){
 const data=utf(['synapse/p2/message-signature/v1',...msgFields.map(k=>e.body[k]),e.enc,e.ct]);
 return JSON.stringify({body:e.body,enc:e.enc,ct:e.ct,signature:b64(await s.sign(alg,signer.k.privateKey,data))});
}
function fixture(){
 const state={current:v1,key:K,time:now,allow:true,seen:new Map(),decryptions:0};
 const permitted=()=>{check(state.allow===true,'consent');return state.current};
 function boundary(snapshot,b){check(permitted()===snapshot,'key changed');check(!snapshot.b.withdrawn&&snapshot.b.expires>state.time,'current key required');check(b.expires>state.time,'message expired')}
 async function publish(pt,{id=token(),beforeHandoff=()=>{}}={}){
  const current=permitted(),at=state.time;
  check(!current.b.withdrawn&&current.b.expires>at,'current key required');
  check(Buffer.isBuffer(pt)&&pt.length>=1&&pt.length<=512,'plaintext limit');
  const body={v:1,suite,network,sender:A.root,recipient:B.root,cert:current.digest,id,issued:at,expires:Math.min(at+3600000,current.b.expires)};
  const x=await seal(await pub(raw(current.b.key,65)),info(body),aad(body),Buffer.from(pt));
  const w=await resign({body,enc:b64(x.enc),ct:b64(x.ct)});
  await verifyEnvelope(w,senderPin,B.root,current,at);beforeHandoff();boundary(current,body);return w;
 }
 async function receive(w,{beforeCommit=()=>{}}={}){
  const current=permitted(),key=state.key;
  const x=await verifyEnvelope(w,senderPin,B.root,current,state.time);
  boundary(current,x.b);
  check(b64(await pointBytes(key.publicKey))===current.b.key,'recipient key mismatch');
  boundary(current,x.b);
  const id=x.b.sender+':'+x.b.id;
  function prior(){const old=state.seen.get(id);check(!old||old.digest===x.digest,'message conflict');return old}
  if(prior())return {status:'duplicate'};
  const e=JSON.parse(w);state.decryptions++;
  const pt=await open(key,info(x.b),aad(x.b),{enc:raw(e.enc,65),ct:Buffer.from(e.ct,'base64url')});
  beforeCommit();boundary(current,x.b);check(state.key===key,'recipient key changed');
  if(prior())return {status:'duplicate'};
  check(state.seen.size<8,'message capacity');
  state.seen.set(id,{digest:x.digest,wire:w});
  return {status:'accepted',plaintext:pt};
 }
 return {state,publish,receive};
}
const pt=Buffer.from('Synthetic message from Genesis to Eve');
test('integrated certificate-bound HPKE and sender signature round-trip',async()=>{const f=fixture(),w=await f.publish(pt);assert.equal(f.state.seen.size,0);assert.ok(!w.includes(pt.toString()));const result=await f.receive(w);assert.equal(result.status,'accepted');assert.deepEqual(result.plaintext,pt);assert.equal(f.state.seen.size,1);assert.equal([...f.state.seen.values()][0].wire,w)});
test('unrelated private key cannot receive even if recipient certificate is current',async()=>{const f=fixture(),w=await f.publish(pt);f.state.key=L;await assert.rejects(f.receive(w),/recipient key mismatch/);assert.equal(f.state.seen.size,0)});
test('untrusted sender signature rejected before decryption',async()=>{const f=fixture(),w=await f.publish(pt);await assert.rejects(f.receive(await resign(JSON.parse(w),C)),/message signature/);assert.equal(f.state.decryptions,0)});
test('modified ciphertext without a new signature rejected before decryption',async()=>{const f=fixture(),e=JSON.parse(await f.publish(pt));const ct=Buffer.from(e.ct,'base64url');ct[0]^=1;e.ct=b64(ct);await assert.rejects(f.receive(JSON.stringify(e)),/message signature/);assert.equal(f.state.decryptions,0)});
test('valid sender signature over corrupted ciphertext still fails AEAD',async()=>{const f=fixture(),e=JSON.parse(await f.publish(pt));const ct=Buffer.from(e.ct,'base64url');ct[ct.length-1]^=1;e.ct=b64(ct);await assert.rejects(f.receive(await resign(e)),{name:'OperationError'});assert.equal(f.state.decryptions,1);assert.equal(f.state.seen.size,0)});
test('valid signature over changed header still fails HPKE context authentication',async()=>{const f=fixture(),e=JSON.parse(await f.publish(pt));e.body.id=token();await assert.rejects(f.receive(await resign(e)),{name:'OperationError'});assert.equal(f.state.seen.size,0)});
test('same immutable envelope retry returns duplicate without releasing plaintext again',async()=>{const f=fixture(),w=await f.publish(pt);await f.receive(w);assert.deepEqual(await f.receive(w),{status:'duplicate'});assert.equal(f.state.decryptions,1);assert.equal(f.state.seen.size,1)});
test('same message ID different correctly encrypted body rejects conflict',async()=>{const f=fixture(),id=token(),a=await f.publish(pt,{id}),b=await f.publish(Buffer.from('different'),{id});await f.receive(a);await assert.rejects(f.receive(b),/message conflict/);assert.equal(f.state.seen.size,1)});
test('concurrent duplicate attempts yield one local acceptance',async()=>{const f=fixture(),w=await f.publish(pt),results=await Promise.all([f.receive(w),f.receive(w)]);assert.deepEqual(results.map(x=>x.status).sort(),['accepted','duplicate']);assert.equal(f.state.seen.size,1)});
test('consent loss at sender handoff and receiver commit prevents acceptance',async()=>{const f=fixture();await assert.rejects(f.publish(pt,{beforeHandoff:()=>{f.state.allow=false}}),/consent/);f.state.allow=true;const w=await f.publish(pt);await assert.rejects(f.receive(w,{beforeCommit:()=>{f.state.allow=false}}),/consent/);assert.equal(f.state.seen.size,0)});
test('observed rotation rejects old envelope and permits newly encrypted object',async()=>{const f=fixture(),w=await f.publish(pt);f.state.current=v2;f.state.key=L;await assert.rejects(f.receive(w),/current key/);const n=await f.publish(pt);assert.deepEqual((await f.receive(n)).plaintext,pt);f.state.current=vw;await assert.rejects(f.publish(pt),/current key/)});
test('rotation or expiry during receive prevents local commit',async()=>{for(const mode of ['rotate','expire']){const f=fixture(),w=await f.publish(pt);await assert.rejects(f.receive(w,{beforeCommit:()=>{if(mode==='rotate'){f.state.current=v2;f.state.key=L}else f.state.time=now+3600000}}),/key changed|message expired/);assert.equal(f.state.seen.size,0)}});
test('bounded acceptance capacity rejects ninth distinct object without eviction',async()=>{const f=fixture();for(let i=0;i<8;i++)await f.receive(await f.publish(pt));const before=[...f.state.seen.keys()];await assert.rejects(f.receive(await f.publish(pt)),/capacity/);assert.deepEqual([...f.state.seen.keys()],before)});
test('actual 512-byte ciphertext and signed nested frame fit modeled caps',async()=>{const f=fixture(),plain=crypto.getRandomValues(Buffer.alloc(512)),w=await f.publish(plain);assert.deepEqual((await f.receive(w)).plaintext,plain);const n=b64(new Uint8Array(16)),payload=JSON.stringify({v:0,type:'MESSAGE_PUT',id:n,body:{record:w}}),frame=JSON.stringify({v:1,type:'DISCOVERY',session:n,seq:Number.MAX_SAFE_INTEGER,nonce:n,payload});assert.ok(bytes(w)<=1536&&bytes(payload)<=3000&&bytes(frame)<=4096);assert.equal(Buffer.from(JSON.parse(w).ct,'base64url').length,528);console.log(JSON.stringify({case:'P2-03c-encrypted-wire-reference',plaintext:plain.length,ciphertext:528,message:bytes(w),discovery:bytes(payload),frame:bytes(frame)}));await assert.rejects(f.publish(Buffer.alloc(513)),/plaintext limit/)});
