// Research only: SQLite transaction/receipt model for preverified opaque messages.
// No browser storage, transport, HPKE verification or production database selection.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const s=crypto.subtle,alg={name:'ECDSA',hash:'SHA-256'},curve={name:'ECDSA',namedCurve:'P-256'};
const enc=x=>Buffer.from(JSON.stringify(x)),b64=x=>Buffer.from(x).toString('base64url');
const hash=async x=>b64(await s.digest('SHA-256',x));
const check=(v,m)=>{if(!v)throw Error(m)};
const identity=async()=>{const keys=await s.generateKey(curve,false,['sign','verify']);return {keys,id:await hash(await s.exportKey('spki',keys.publicKey))}};
const A=await identity(),B=await identity(),C=await identity(),network=b64(new Uint8Array(32));
const fields=['v','network','sender','recipient','id','digest','accepted'];
const signed=b=>enc(['synapse/p2/delivery-receipt/v1',...fields.map(k=>b[k])]);
const now=1700000000000,ttl=3600000;
const token=()=>b64(crypto.getRandomValues(new Uint8Array(16)));
const message=async(id=token(),wire=b64(crypto.getRandomValues(new Uint8Array(528))))=>({id,wire,digest:await hash(Buffer.from(wire)),expires:now+ttl});
function open(path,provision=false){
 const db=new DatabaseSync(path,{open:true});
 db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000');
 if(provision)db.exec("CREATE TABLE inbox(id TEXT PRIMARY KEY,digest TEXT NOT NULL,wire TEXT,expires INTEGER NOT NULL,accepted INTEGER NOT NULL,removed INTEGER NOT NULL DEFAULT 0); CREATE TABLE outbox(id TEXT PRIMARY KEY,digest TEXT NOT NULL,wire TEXT NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'queued'); CREATE TABLE meta(high INTEGER NOT NULL); INSERT INTO meta VALUES(0)");
 try{check(db.prepare('SELECT high FROM meta').all().length===1,'missing scope')}catch(e){db.close();throw e}
 return db;
}
function tx(db,at,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const {high}=db.prepare('SELECT high FROM meta').get();check(Number.isSafeInteger(at)&&at>=high,'clock rollback');const result=fn();db.prepare('UPDATE meta SET high=?').run(at);db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
}
function enqueue(db,m,at=now){return tx(db,at,()=>{check(m.expires>at,'expired');db.prepare('INSERT INTO outbox(id,digest,wire,expires) VALUES(?,?,?,?)').run(m.id,m.digest,m.wire,m.expires)})}
function attempt(db,id,at=now){return tx(db,at,()=>{const r=db.prepare('SELECT * FROM outbox WHERE id=?').get(id);check(r&&['queued','sent-unconfirmed'].includes(r.state),'not pending');if(r.expires<=at||r.attempts>=3){db.prepare("UPDATE outbox SET state='expired-or-failed' WHERE id=?").run(id);return null}db.prepare("UPDATE outbox SET state='sent-unconfirmed',attempts=attempts+1 WHERE id=?").run(id);return r.wire})}
async function receipt(m,accepted,signer=B){const body={v:1,network,sender:A.id,recipient:B.id,id:m.id,digest:m.digest,accepted};return JSON.stringify({body,signature:b64(await s.sign(alg,signer.keys.privateKey,signed(body)))})}
async function receive(db,m,{at=now,allow=true,fail=false,afterCommit=()=>{}}={}){
 const accepted=tx(db,at,()=>{check(allow===true,'consent');check(m.expires>at,'expired');const old=db.prepare('SELECT * FROM inbox WHERE id=?').get(m.id);if(old){check(old.digest===m.digest,'conflict');check(!old.removed,'removed');return old.accepted}check(db.prepare('SELECT count(*) AS n FROM inbox').get().n<8,'capacity');db.prepare('INSERT INTO inbox(id,digest,wire,expires,accepted) VALUES(?,?,?,?,?)').run(m.id,m.digest,m.wire,m.expires,at);check(!fail,'injected rollback');return at});
 afterCommit();return receipt(m,accepted);
}
async function acknowledge(db,w,at=now){
 check(typeof w==='string'&&Buffer.byteLength(w)<=1024,'receipt size');const e=JSON.parse(w),b=e.body;
 check(b&&JSON.stringify({body:Object.fromEntries(fields.map(k=>[k,b[k]])),signature:e.signature})===w,'canonical');
 check(b.v===1&&b.network===network&&b.sender===A.id&&b.recipient===B.id,'pin');
 check(Number.isSafeInteger(b.accepted)&&b.accepted>=0&&b.accepted<=at,'receipt time');
 const sig=Buffer.from(e.signature,'base64url');check(sig.length===64&&b64(sig)===e.signature,'signature encoding');
 check(await s.verify(alg,B.keys.publicKey,sig,signed(b)),'signature');
 return tx(db,at,()=>{const r=db.prepare('SELECT * FROM outbox WHERE id=?').get(b.id);check(r&&r.digest===b.digest,'receipt mismatch');check(b.accepted<r.expires&&at<r.expires,'expired');check(r.attempts>0&&['sent-unconfirmed','acknowledged'].includes(r.state),'not sent');db.prepare("UPDATE outbox SET state='acknowledged' WHERE id=?").run(b.id);return 'acknowledged'});
}
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'synapse-delivery-')),path=join(dir,'research.db');let db=open(path,true);t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});return {get db(){return db},reopen(){db.close();db=open(path)},path}}
const count=db=>db.prepare('SELECT count(*) AS n FROM inbox').get().n;
const status=(db,id)=>db.prepare('SELECT state,attempts FROM outbox WHERE id=?').get(id);
test('signed receipt follows committed ciphertext and is verifiable after reopen',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);assert.equal(attempt(f.db,m.id),m.wire);const w=await receive(f.db,m,{afterCommit:()=>assert.equal(count(f.db),1)});f.reopen();assert.equal(f.db.prepare('SELECT wire FROM inbox').get().wire,m.wire);assert.equal(await acknowledge(f.db,w),'acknowledged');assert.equal(status(f.db,m.id).state,'acknowledged')});
test('injected failure rolls back insertion and yields no receipt',async t=>{const f=fixture(t),m=await message();await assert.rejects(receive(f.db,m,{fail:true}),/rollback/);f.reopen();assert.equal(count(f.db),0)});
test('lost receipt followed by immutable retry after reopen retains one row',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);attempt(f.db,m.id);await receive(f.db,m);f.reopen();assert.equal(attempt(f.db,m.id),m.wire);const w=await receive(f.db,m,{at:now+1});assert.equal(JSON.parse(w).body.accepted,now);assert.equal(count(f.db),1);await acknowledge(f.db,w,now+1);assert.equal(status(f.db,m.id).attempts,2)});
test('same ID different digest is rejected without replacing ciphertext',async t=>{const f=fixture(t),m=await message();await receive(f.db,m);await assert.rejects(receive(f.db,await message(m.id)),/conflict/);assert.equal(f.db.prepare('SELECT wire FROM inbox').get().wire,m.wire)});
test('foreign signature and signed receipt for different digest rejected',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);attempt(f.db,m.id);await assert.rejects(acknowledge(f.db,await receipt(m,now,C)),/signature/);await assert.rejects(acknowledge(f.db,await receipt(await message(m.id),now)),/mismatch/);assert.equal(status(f.db,m.id).state,'sent-unconfirmed')});
test('valid receipt before send cannot mark queued item delivered',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);await assert.rejects(acknowledge(f.db,await receipt(m,now)),/not sent/);assert.equal(status(f.db,m.id).state,'queued')});
test('receipt tamper rejected and duplicate receipt idempotent',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);attempt(f.db,m.id);const w=await receive(f.db,m),e=JSON.parse(w);e.body.accepted--;await assert.rejects(acknowledge(f.db,JSON.stringify(e)),/signature/);await acknowledge(f.db,w);f.reopen();await acknowledge(f.db,w);assert.equal(status(f.db,m.id).state,'acknowledged')});
test('retry budget persists; fourth attempt fails without sending',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);for(let i=0;i<3;i++){assert.equal(attempt(f.db,m.id),m.wire);f.reopen()}assert.equal(attempt(f.db,m.id),null);assert.equal(status(f.db,m.id).state,'expired-or-failed');assert.equal(status(f.db,m.id).attempts,3)});
test('expiry prevents acceptance, retries and late receipt',async t=>{const f=fixture(t),m=await message();enqueue(f.db,m);attempt(f.db,m.id);const w=await receive(f.db,m);await assert.rejects(acknowledge(f.db,w,m.expires),/expired/);assert.equal(attempt(f.db,m.id,m.expires),null);await assert.rejects(receive(f.db,m,{at:m.expires}),/expired/)});
test('local removal retains replay marker and cannot restore ciphertext',async t=>{const f=fixture(t),m=await message();await receive(f.db,m);tx(f.db,now,()=>f.db.prepare('UPDATE inbox SET wire=NULL,removed=1 WHERE id=?').run(m.id));f.reopen();assert.equal(f.db.prepare('SELECT wire FROM inbox').get().wire,null);await assert.rejects(receive(f.db,m),/removed/);assert.equal(count(f.db),1)});
test('quota failure leaves eight prior rows unchanged',async t=>{const f=fixture(t);for(let i=0;i<8;i++)await receive(f.db,await message());await assert.rejects(receive(f.db,await message()),/capacity/);f.reopen();assert.equal(count(f.db),8)});
test('consent denial and persisted clock rollback do not mutate state',async t=>{const f=fixture(t),m=await message();await assert.rejects(receive(f.db,m,{allow:false}),/consent/);await receive(f.db,m,{at:now+1});f.reopen();await assert.rejects(receive(f.db,await message()),/clock rollback/);assert.equal(count(f.db),1)});
