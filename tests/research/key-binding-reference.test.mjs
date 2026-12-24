// Research only: signed key certificates and opaque envelope binding; no HPKE seal/open or persistence.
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
async function envelope(sender,recipient,certDigest,extra={},ct=crypto.getRandomValues(new Uint8Array(528))){
 const body={v:1,suite,network,sender:sender.root,recipient,cert:certDigest,id:token(),issued:now,expires:now+3600000,...extra};
 const point=b64(await s.exportKey('raw',(await encryption()).publicKey)),cipher=b64(ct);
 const signed=utf(['synapse/p2/message-signature/v1',...msgFields.map(k=>body[k]),point,cipher]);
 return JSON.stringify({body,enc:point,ct:cipher,signature:b64(await s.sign(alg,sender.k.privateKey,signed))});
}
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
const w=await envelope(A,B.root,v1.digest);
test('root-signed encryption key verifies and remains distinct/nonextractable',async()=>{assert.equal(v1.b.root,B.root);assert.notEqual(v1.b.keyId,B.root);assert.equal(K.privateKey.extractable,false);await assert.rejects(s.exportKey('jwk',K.privateKey));assert.equal((await verifyCert(c1,B.root)).digest,v1.digest)});
test('wrong root/network, signature tamper and signing-key reuse denied',async()=>{await assert.rejects(verifyCert(c1,C.root),/pin/);await assert.rejects(verifyCert(await cert(B,K,1,{network:C.root}),B.root),/pin/);const e=JSON.parse(c1);e.body.seq=2;await assert.rejects(verifyCert(JSON.stringify(e),B.root),/signature/);const p=Buffer.from(await s.exportKey('raw',B.k.publicKey));await assert.rejects(verifyCert(await cert(B,K,1,{key:b64(p),keyId:await hash(p)}),B.root),/reuse/)});
test('key expiry and noncanonical encoding denied',async()=>{await assert.rejects(verifyCert(c1,B.root,now+86400000),/lifetime/);await assert.rejects(verifyCert(' '+c1,B.root),/canonical/)});
test('rotation and withdrawal advance observed state, stale and conflict denied',async()=>{const current=observe(v1,v2);assert.equal(current.digest,v2.digest);assert.throws(()=>observe(current,v1),/stale/);assert.throws(()=>observe(v1,{...v2,b:{...v2.b,seq:1}}),/conflict/);assert.equal(observe(current,vw).b.withdrawn,true);assert.throws(()=>observe(vw,v2),/stale/)});
test('opaque signed envelope binds sender recipient and key certificate',async()=>{const x=await verifyEnvelope(w,A,B.root,v1);assert.equal(x.b.sender,A.root);assert.equal(x.b.cert,v1.digest);await assert.rejects(verifyEnvelope(w,C,B.root,v1),/pin/);await assert.rejects(verifyEnvelope(w,A,C.root,v1),/pin/)});
test('rotation/withdrawal prevents old envelope admission under current-only policy',async()=>{await assert.rejects(verifyEnvelope(w,A,B.root,v2),/current key/);await assert.rejects(verifyEnvelope(w,A,B.root,vw),/current key/)});
test('header, ciphertext and encapsulation substitution rejected',async()=>{for(const part of ['header','cipher','enc']){const e=JSON.parse(w);if(part==='header')e.body.id=token();if(part==='cipher')e.ct=b64(crypto.getRandomValues(new Uint8Array(528)));if(part==='enc')e.enc=b64(await s.exportKey('raw',L.publicKey));await assert.rejects(verifyEnvelope(JSON.stringify(e),A,B.root,v1),/signature/)}});
test('expiry, certificate horizon and suite downgrade denied',async()=>{await assert.rejects(verifyEnvelope(w,A,B.root,v1,now+3600000),/lifetime/);await assert.rejects(verifyEnvelope(await envelope(A,B.root,v1.digest,{suite:'other'}),A,B.root,v1),/pin/);const short=await verifyCert(await cert(B,K,1,{expires:now+1000}),B.root);await assert.rejects(verifyEnvelope(await envelope(A,B.root,short.digest),A,B.root,short),/lifetime/)});
test('immutable retry identity and conflicting message ID modeled',async()=>{const a=await verifyEnvelope(w,A,B.root,v1),b=await verifyEnvelope(w,A,B.root,v1),conflict=await verifyEnvelope(await envelope(A,B.root,v1.digest,{id:a.b.id}),A,B.root,v1);const seen=new Map();const accept=x=>{const k=x.b.sender+':'+x.b.id;const old=seen.get(k);check(!old||old===x.digest,'message conflict');if(old)return 'duplicate';seen.set(k,x.digest);return 'new'};assert.equal(accept(a),'new');assert.equal(accept(b),'duplicate');assert.throws(()=>accept(conflict),/conflict/);assert.equal(seen.size,1)});
test('maximum modeled opaque ciphertext envelope fits nested caps',async()=>{const t=Number.MAX_SAFE_INTEGER-86400000,certWire=await cert(B,K,Number.MAX_SAFE_INTEGER,{issued:t,expires:Number.MAX_SAFE_INTEGER}),current=await verifyCert(certWire,B.root,t);const wire=await envelope(A,B.root,current.digest,{issued:t,expires:t+3600000});await verifyEnvelope(wire,A,B.root,current,t);const n=b64(new Uint8Array(16)),payload=JSON.stringify({v:0,type:'MESSAGE_PUT',id:n,body:{record:wire}}),frame=JSON.stringify({v:1,type:'DISCOVERY',session:n,seq:Number.MAX_SAFE_INTEGER,nonce:n,payload});assert.ok(bytes(certWire)<=1024&&bytes(wire)<=1536&&bytes(payload)<=3000&&bytes(frame)<=4096);console.log(JSON.stringify({case:'P2-03b-envelope-model',certificate:bytes(certWire),message:bytes(wire),discovery:bytes(payload),frame:bytes(frame)}))});
