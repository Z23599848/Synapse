// Research only: combined HPKE, receipts and separate SQLite endpoint stores; no network.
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
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const receiptFields=['v','network','sender','recipient','id','digest','accepted'];
const receiptBytes=b=>canonical('synapse/p2/delivery-receipt/v1',b,receiptFields);
const pt=Buffer.from('Synthetic message from Genesis to Eve');
function dbOpen(path,role,provision=false){
 const db=new DatabaseSync(path);db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000');
 const local=role==='sender'?A.root:B.root;
 try{
  if(provision){db.exec('CREATE TABLE meta(scope TEXT NOT NULL,high INTEGER NOT NULL); CREATE TABLE messages(id TEXT PRIMARY KEY,digest TEXT NOT NULL,wire TEXT NOT NULL,issued INTEGER NOT NULL,expires INTEGER NOT NULL,accepted INTEGER,attempts INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL)');db.prepare('INSERT INTO meta VALUES(?,0)').run(JSON.stringify([network,local,role]));}
  const m=db.prepare('SELECT * FROM meta').all();check(m.length===1&&m[0].scope===JSON.stringify([network,local,role]),'scope mismatch');return db;
 }catch(e){db.close();throw e}
}
function transact(db,at,fn){db.exec('BEGIN IMMEDIATE');try{check(safe(at)&&at>=db.prepare('SELECT high FROM meta').get().high,'clock rollback');const result=fn();db.prepare('UPDATE meta SET high=?').run(at);db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}
const row=(db,id)=>db.prepare('SELECT * FROM messages WHERE id=?').get(id);
const count=db=>db.prepare('SELECT count(*) AS n FROM messages').get().n;
function endpointFixture(t){
 const dir=mkdtempSync(join(tmpdir(),'synapse-pair-')),sp=join(dir,'sender.db'),rp=join(dir,'recipient.db');let sd=dbOpen(sp,'sender',true),rd=dbOpen(rp,'recipient',true);
 const state={send:true,receive:true,receipt:true,time:now,current:v1,key:K};
 t.after(()=>{sd.close();rd.close();rmSync(dir,{recursive:true,force:true})});
 function gate(which,current,b){check(state[which]===true,'consent');check(state.current===current&&!current.b.withdrawn&&current.b.expires>state.time,'key changed');check(b.expires>state.time,'expired')}
 async function queue(plain=pt,{id=token()}={}){
  const c=state.current,at=state.time;check(state.send===true&&!c.b.withdrawn&&c.b.expires>at,'send denied');check(Buffer.isBuffer(plain)&&plain.length>=1&&plain.length<=512,'plaintext limit');
  const b={v:1,suite,network,sender:A.root,recipient:B.root,cert:c.digest,id,issued:at,expires:Math.min(at+3600000,c.b.expires)};
  const sealed=await seal(await pub(raw(c.b.key,65)),info(b),aad(b),Buffer.from(plain));const w=await resign({body:b,enc:b64(sealed.enc),ct:b64(sealed.ct)});const v=await verifyEnvelope(w,senderPin,B.root,c,at);
  transact(sd,state.time,()=>{gate('send',c,b);check(count(sd)<8,'outbox quota');sd.prepare("INSERT INTO messages(id,digest,wire,issued,expires,state) VALUES(?,?,?,?,?,'queued')").run(id,v.digest,w,b.issued,b.expires)});return w;
 }
 function attempt(id){return transact(sd,state.time,()=>{const r=row(sd,id);check(r&&['queued','sent-unconfirmed'].includes(r.state),'not pending');check(state.send===true,'consent');if(r.expires<=state.time||r.attempts>=3||JSON.parse(r.wire).body.cert!==state.current.digest||state.current.b.withdrawn){sd.prepare("UPDATE messages SET state='failed-unconfirmed' WHERE id=?").run(id);return null}sd.prepare("UPDATE messages SET attempts=attempts+1,state='sent-unconfirmed' WHERE id=?").run(id);return r.wire})}
 async function receive(w,{beforeCommit=()=>{},afterCommit=()=>{},fail=false}={}){
  const c=state.current,key=state.key,at=state.time;check(state.receive===true,'consent');const v=await verifyEnvelope(w,senderPin,B.root,c,at);gate('receive',c,v.b);
  check(b64(await pointBytes(key.publicKey))===c.b.key,'recipient key mismatch');const e=JSON.parse(w);const plain=await open(key,info(v.b),aad(v.b),{enc:raw(e.enc,65),ct:Buffer.from(e.ct,'base64url')});beforeCommit();
  const result=transact(rd,state.time,()=>{gate('receive',c,v.b);check(state.key===key,'key changed');const old=row(rd,v.b.id);if(old){check(old.digest===v.digest,'message conflict');return {accepted:old.accepted,duplicate:true}}check(count(rd)<8,'inbox quota');rd.prepare("INSERT INTO messages(id,digest,wire,issued,expires,accepted,state) VALUES(?,?,?,?,?,?,'accepted')").run(v.b.id,v.digest,w,v.b.issued,v.b.expires,state.time);check(!fail,'injected rollback');return {accepted:state.time,duplicate:false}});
  afterCommit();gate('receipt',c,v.b);gate('receive',c,v.b);const b={v:1,network,sender:A.root,recipient:B.root,id:v.b.id,digest:v.digest,accepted:result.accepted};const ack=JSON.stringify({body:b,signature:b64(await s.sign(alg,B.k.privateKey,receiptBytes(b)))});gate('receipt',c,v.b);gate('receive',c,v.b);return {ack,plaintext:result.duplicate?null:plain};
 }
 async function acknowledge(w){check(typeof w==='string'&&bytes(w)<=1024,'receipt size');const e=JSON.parse(w),b=e.body;check(exact(e,['body','signature'])&&exact(b,receiptFields)&&JSON.stringify({body:canonicalObject(b,receiptFields),signature:e.signature})===w,'receipt canonical');check(b.v===1&&b.network===network&&b.sender===A.root&&b.recipient===B.root,'receipt pin');raw(b.id,16);raw(b.digest,32);check(safe(b.accepted)&&b.accepted<=state.time,'receipt time');check(await s.verify(alg,B.k.publicKey,raw(e.signature,64),receiptBytes(b)),'receipt signature');return transact(sd,state.time,()=>{check(state.send===true,'consent');const r=row(sd,b.id);check(r&&r.digest===b.digest,'receipt mismatch');check(b.accepted>=r.issued-5000&&b.accepted<r.expires&&state.time<r.expires,'receipt expiry');check(r.attempts>0&&['sent-unconfirmed','acknowledged'].includes(r.state),'not sent');sd.prepare("UPDATE messages SET state='acknowledged' WHERE id=?").run(b.id);return 'acknowledged'})}
 return {state,queue,attempt,receive,acknowledge,get sd(){return sd},get rd(){return rd},sp,reopen(){sd.close();rd.close();sd=dbOpen(sp,'sender');rd=dbOpen(rp,'recipient')}};
}
const idOf=w=>JSON.parse(w).body.id;
test('actual encrypted object, independent stores and authenticated receipt',async t=>{const f=endpointFixture(t),w=await f.queue(),id=idOf(w);assert.equal(count(f.rd),0);assert.equal(f.attempt(id),w);const x=await f.receive(w,{afterCommit:()=>assert.equal(count(f.rd),1)});assert.deepEqual(x.plaintext,pt);assert.equal(row(f.sd,id).state,'sent-unconfirmed');assert.equal(await f.acknowledge(x.ack),'acknowledged');assert.ok(!row(f.rd,id).wire.includes(pt.toString()));assert.equal(row(f.sd,id).digest,JSON.parse(x.ack).body.digest)});
test('lost receipt, reopen both stores and exact retry',async t=>{const f=endpointFixture(t),w=await f.queue(),id=idOf(w);f.attempt(id);await f.receive(w);f.reopen();assert.equal(f.attempt(id),w);const x=await f.receive(w);assert.equal(x.plaintext,null);assert.equal(count(f.rd),1);await f.acknowledge(x.ack);assert.equal(row(f.sd,id).attempts,2)});
test('rollback produces no acceptance or receipt, retry succeeds',async t=>{const f=endpointFixture(t),w=await f.queue();f.attempt(idOf(w));await assert.rejects(f.receive(w,{fail:true}),/rollback/);f.reopen();assert.equal(count(f.rd),0);assert.deepEqual((await f.receive(w)).plaintext,pt)});
test('valid signature over corrupt ciphertext cannot commit',async t=>{const f=endpointFixture(t),e=JSON.parse(await f.queue());const ct=Buffer.from(e.ct,'base64url');ct[0]^=1;e.ct=b64(ct);await assert.rejects(f.receive(await resign(e)),{name:'OperationError'});assert.equal(count(f.rd),0)});
test('concurrent duplicate calls produce one accepted row and one plaintext release',async t=>{const f=endpointFixture(t),w=await f.queue();const x=await Promise.all([f.receive(w),f.receive(w)]);assert.equal(x.filter(y=>y.plaintext!==null).length,1);assert.equal(count(f.rd),1)});
test('postcommit receipt consent loss preserves acceptance and later retry',async t=>{const f=endpointFixture(t),w=await f.queue();await assert.rejects(f.receive(w,{afterCommit:()=>{f.state.receipt=false}}),/consent/);f.reopen();assert.equal(count(f.rd),1);f.state.receipt=true;assert.equal((await f.receive(w)).plaintext,null)});
test('rotation between decryption and commit prevents acceptance',async t=>{const f=endpointFixture(t),w=await f.queue();await assert.rejects(f.receive(w,{beforeCommit:()=>{f.state.current=v2;f.state.key=L}}),/key changed/);assert.equal(count(f.rd),0);assert.equal(f.attempt(idOf(w)),null)});
test('receipt tamper and unsolicited receipt cannot mark queued object delivered',async t=>{const f=endpointFixture(t),w=await f.queue(),id=idOf(w),x=await f.receive(w);await assert.rejects(f.acknowledge(x.ack),/not sent/);f.attempt(id);const e=JSON.parse(x.ack);e.body.accepted--;await assert.rejects(f.acknowledge(JSON.stringify(e)),/receipt signature/);assert.equal(row(f.sd,id).state,'sent-unconfirmed')});
test('retry budget survives reopen, final state remains unconfirmed',async t=>{const f=endpointFixture(t),w=await f.queue(),id=idOf(w);for(let i=0;i<3;i++){assert.equal(f.attempt(id),w);f.reopen()}assert.equal(f.attempt(id),null);assert.equal(row(f.sd,id).state,'failed-unconfirmed')});
test('swapped endpoint scope is rejected on reopen',async t=>{const f=endpointFixture(t);assert.throws(()=>dbOpen(f.sp,'recipient'),/scope mismatch/)});
