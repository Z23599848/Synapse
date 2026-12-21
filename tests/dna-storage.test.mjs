import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity} from "../src/identity/identity.mjs";
import {createDNA,createPersistentDNA,verifyManifest} from "../src/dna/manifest.mjs";
import {encodeBundle,decodeBundle} from "../src/dna/storage.mjs";
const genesis=await createIdentity(),now=Date.now(),data=[new Uint8Array([1,2,3]),new Uint8Array([4,5])];
test("immutable v1 lineage survives old TTL; v0 still expires",async()=>{
 const old=await createDNA(genesis,data,now),fresh=await createPersistentDNA(genesis,data,now);
 const pin={genesis:genesis.peerId,networkId:fresh.networkId};
 const wire=await encodeBundle(fresh,pin,now);
 const restored=await decodeBundle(wire,pin,now+86400000*365);
 assert.equal(restored.pin.networkId,fresh.networkId);assert.equal(restored.chunks.size,2);
 await assert.rejects(verifyManifest(old.wire,{genesis:genesis.peerId,networkId:old.networkId},now+300000),/Expired/);
});
test("stored bytes cannot substitute a different trusted lineage or corrupt chunks",async()=>{
 const b=await createPersistentDNA(genesis,data,now),pin={genesis:genesis.peerId,networkId:b.networkId},wire=await encodeBundle(b,pin,now);
 const x=JSON.parse(wire);x.chunks[0][1]="AAAA";await assert.rejects(decodeBundle(JSON.stringify(x),pin,now),/Corrupt/);
 x.chunks.pop();await assert.rejects(decodeBundle(JSON.stringify(x),pin,now),/Incomplete/);
 const other=await createPersistentDNA(genesis,[new Uint8Array([7])],now);await assert.rejects(decodeBundle(wire,{...pin,networkId:other.networkId},now),/network/);
});
test("blocked DNA open closes a late successful connection",async()=>{const {openDNAStore}=await import("../src/dna/storage.mjs");const request={};let closed=0;const pending=openDNAStore("blocked-test",{open:()=>request});request.onblocked();await assert.rejects(pending,/blocked/);request.result={close(){closed++}};request.onsuccess();assert.equal(closed,1)});
test("normal DNA open remains usable and closes on version change",async()=>{const {openDNAStore}=await import("../src/dna/storage.mjs");const request={};let closed=0;const db={close(){closed++}};const pending=openDNAStore("normal-test",{open:()=>request});request.result=db;request.onsuccess();assert.equal(await pending,db);assert.equal(closed,0);db.onversionchange();assert.equal(closed,1)});
