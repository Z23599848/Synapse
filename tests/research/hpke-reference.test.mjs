// Research only: RFC 9180 A.3.1 receiver vector and single-shot Base mode probe.
// Never use the public test keys in a product. No runtime, storage or transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createHmac} from 'node:crypto';
const s=crypto.subtle, h=x=>Buffer.from(x,'hex'), cat=(...x)=>Buffer.concat(x), str=x=>Buffer.from(x,'utf8');
const u16=x=>Buffer.from([x>>8,x&255]);
const kem=cat(str('KEM'),u16(16)), suite=cat(str('HPKE'),u16(16),u16(1),u16(1));
const extract=(salt,ikm)=>createHmac('sha256',salt.length?salt:Buffer.alloc(32)).update(ikm).digest();
function expand(prk,info,len){assert.ok(len<=32);return createHmac('sha256',prk).update(cat(info,Buffer.from([1]))).digest().subarray(0,len)}
const lx=(id,salt,label,ikm)=>extract(salt,cat(str('HPKE-v1'),id,str(label),ikm));
const le=(id,prk,label,info,len)=>expand(prk,cat(u16(len),str('HPKE-v1'),id,str(label),info),len);
const empty=Buffer.alloc(0);
const curve={name:'ECDH',namedCurve:'P-256'};
const ec=()=>s.generateKey(curve,false,['deriveBits']);
const raw=async k=>Buffer.from(await s.exportKey('raw',k));
const pub=async x=>s.importKey('raw',x,curve,true,[]);
const dh=async (priv,p)=>Buffer.from(await s.deriveBits({...curve,public:p},priv,256));
async function derive(priv,other,enc,recipient,info){
 const shared=le(kem,lx(kem,empty,'eae_prk',await dh(priv,other)),'shared_secret',cat(enc,recipient),32);
 const context=cat(Buffer.from([0]),lx(suite,empty,'psk_id_hash',empty),lx(suite,empty,'info_hash',info));
 const secret=lx(suite,shared,'secret',empty);
 return {shared,context,key:le(suite,secret,'key',context,16),nonce:le(suite,secret,'base_nonce',context,12)};
}
const aes=async key=>s.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']);
const crypt=async (op,k,nonce,aad,data)=>Buffer.from(await s[op]({name:'AES-GCM',iv:nonce,additionalData:aad,tagLength:128},await aes(k),data));
const seal=async (recipient,info,aad,pt)=>{const eph=await ec(),enc=await raw(eph.publicKey),r=await raw(recipient),d=await derive(eph.privateKey,recipient,enc,r,info);return {enc,ct:await crypt('encrypt',d.key,d.nonce,aad,pt)}};
const open=async (recipient,info,aad,x)=>{const d=await derive(recipient.privateKey,await pub(x.enc),x.enc,await raw(recipient.publicKey),info);return crypt('decrypt',d.key,d.nonce,aad,x.ct)};
// Public RFC fixture, not a real credential. Derive the public point from the published scalar.
const vector={sk:'f3ce7fdae57e1a310d87f1ebbde6f328be0a99cdbcadf4d6589cf29de4b8ffd2',enc:'04a92719c6195d5085104f469a8b9814d5838ff72b60501e2c4466e5e67b325ac98536d7b61a1af4b78e5b7f951c0900be863c403ce65c9bfcb9382657222d18c4',recipient:'04fe8c19ce0905191ebc298a9245792531f26f0cece2460639e8bc39cb7f706a826a779b4cf969b8a0e539c7f62fb3d30ad6aa8f80e30f1d128aafd68a2ce72ea0',shared:'c0d26aeab536609a572b07695d933b589dcf363ff9d93c93adea537aeabb8cb8',key:'868c066ef58aae6dc589b6cfdd18f97e',nonce:'4e0bc5018beba4bf004cca59',info:'4f6465206f6e2061204772656369616e2055726e',pt:'4265617574792069732074727574682c20747275746820626561757479',aad:'436f756e742d30',ct:'5ad590bb8baa577f8619db35a36311226a896e7342a6d836d8b7bcd2f20b6c7f9076ac232e3ab2523f39513434'};
test('RFC 9180 A.3.1 P-256 Base shared secret, key, nonce and ciphertext',async()=>{
 const e=createECDH('prime256v1');e.setPrivateKey(h(vector.sk));const p=e.getPublicKey();assert.deepEqual(p,h(vector.recipient));
 const k=await s.importKey('jwk',{kty:'EC',crv:'P-256',d:h(vector.sk).toString('base64url'),x:p.subarray(1,33).toString('base64url'),y:p.subarray(33).toString('base64url')},curve,false,['deriveBits']);
 const d=await derive(k,await pub(h(vector.enc)),h(vector.enc),p,h(vector.info));
 for(const field of ['shared','key','nonce'])assert.deepEqual(d[field],h(vector[field]));
 assert.deepEqual(await crypt('decrypt',d.key,d.nonce,h(vector.aad),h(vector.ct)),h(vector.pt));
 assert.deepEqual(await crypt('encrypt',d.key,d.nonce,h(vector.aad),h(vector.pt)),h(vector.ct));
});
const R=await ec(),W=await ec(), info=str('synapse/p2/research/v1'), aad=str('synthetic header'), pt=str('synthetic message');
test('fresh independent recipient decrypts; nonextractable private key',async()=>{const x=await seal(R.publicKey,info,aad,pt);assert.deepEqual(await open(R,info,aad,x),pt);assert.equal(R.privateKey.extractable,false);await assert.rejects(s.exportKey('jwk',R.privateKey))});
test('wrong recipient cannot decrypt',async()=>{const x=await seal(R.publicKey,info,aad,pt);await assert.rejects(open(W,info,aad,x))});
test('altered context and associated data fail authentication',async()=>{const x=await seal(R.publicKey,info,aad,pt);await assert.rejects(open(R,str('other context'),aad,x));await assert.rejects(open(R,info,str('other header'),x))});
test('ciphertext or tag corruption fails authentication',async()=>{const x=await seal(R.publicKey,info,aad,pt);for(const i of [0,x.ct.length-1]){const ct=Buffer.from(x.ct);ct[i]^=1;await assert.rejects(open(R,info,aad,{...x,ct}))}});
test('fresh encapsulations differ; invalid public point rejected',async()=>{const a=await seal(R.publicKey,info,aad,pt),b=await seal(R.publicKey,info,aad,pt);assert.notDeepEqual(a.enc,b.enc);assert.notDeepEqual(a.ct,b.ct);await assert.rejects(open(R,info,aad,{...a,enc:Buffer.alloc(65)}))});
test('Base mode alone neither authenticates sender nor prevents replay',async()=>{const a=await seal(R.publicKey,info,aad,pt);assert.deepEqual(await open(R,info,aad,a),pt);assert.deepEqual(await open(R,info,aad,a),pt)});
test('retained recipient key decrypts previously recorded ciphertext',async()=>{const old=await seal(R.publicKey,info,aad,pt);await seal(R.publicKey,info,aad,str('later'));assert.deepEqual(await open(R,info,aad,old),pt)});
test('separate root signing key authenticates exact ciphertext and context in isolation',async()=>{
 const root=await s.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),foreign=await s.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const x=await seal(R.publicKey,info,aad,pt), bytes=ctx=>str(JSON.stringify(['synapse/p2/research-signature/v1',ctx.toString('base64url'),x.enc.toString('base64url'),x.ct.toString('base64url')]));
 const alg={name:'ECDSA',hash:'SHA-256'},sig=await s.sign(alg,root.privateKey,bytes(aad));assert.equal(await s.verify(alg,root.publicKey,sig,bytes(aad)),true);assert.equal(await s.verify(alg,root.publicKey,sig,bytes(str('changed'))),false);assert.equal(await s.verify(alg,foreign.publicKey,sig,bytes(aad)),false);
});
