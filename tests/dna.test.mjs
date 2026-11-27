import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity} from "../src/identity/identity.mjs";
import {createDNA,verifyManifest,verifyChunk,LIMITS} from "../src/dna/manifest.mjs";
import {DNAReplica} from "../src/dna/replica.mjs";
import {DiscoveryNode} from "../src/discovery/node.mjs";
const [a,b,c]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]);
const sample=()=>createDNA(a,[new Uint8Array([1,2,3]),new Uint8Array([4,5,6])]);
test("DNA rejects wrong genesis, expiry, tampered manifest and corrupt chunk",async()=>{
 const x=await sample(),pin={genesis:a.peerId,networkId:x.networkId},body=await verifyManifest(x.wire,pin);
 await assert.rejects(verifyManifest(x.wire,{...pin,genesis:b.peerId}),/genesis/);await assert.rejects(verifyManifest(x.wire,pin,body.expires),/Expired/);
 const m=JSON.parse(x.wire);m.body.chunks[0].bytes=2;await assert.rejects(verifyManifest(JSON.stringify(m),pin),/network/);
 await assert.rejects(verifyChunk("AAAA",body.chunks[0]),/Corrupt/);await assert.rejects(createDNA(a,[new Uint8Array(LIMITS.chunkBytes+1)]),/cap/);
});
function link(a,b){const make=()=>({ready:true,closed:false,setDiscoveryHandler(f){this.handler=f},sendDiscovery(w){queueMicrotask(()=>this.other.handler(w).catch(()=>{}))}});const x=make(),y=make();x.other=y;y.other=x;a.attach(b.identity.peerId,x);b.attach(a.identity.peerId,y)}
test("Eve supplies DNA after Genesis leaves; missing chunk fails atomically",async t=>{
 const [g,e,n]=[a,b,c].map(i=>new DiscoveryNode(i));t.after(()=>[g,e,n].forEach(x=>x.close()));link(g,e);
 const gr=new DNAReplica(g,{serve:true}),er=new DNAReplica(e,{serve:true}),nr=new DNAReplica(n),x=await sample(),pin={genesis:a.peerId,networkId:x.networkId};
 await gr.install(x,pin);await er.replicate(a.peerId,pin);g.close();e.detach(a.peerId);link(e,n);
 const hash=er.bundle.chunks.keys().next().value,data=er.bundle.chunks.get(hash);er.bundle.chunks.delete(hash);
 await assert.rejects(nr.replicate(b.peerId,pin),/unavailable/);assert.equal(nr.bundle,null);
 er.bundle.chunks.set(hash,data);await nr.replicate(b.peerId,pin);assert.equal(nr.bundle.chunks.size,2);
});
test("missing bootstrap fails",async t=>{const n=new DiscoveryNode(c),r=new DNAReplica(n);t.after(()=>n.close());const x=await sample();await assert.rejects(r.replicate(b.peerId,{genesis:a.peerId,networkId:x.networkId}),/bootstrap/);assert.equal(r.bundle,null)});
