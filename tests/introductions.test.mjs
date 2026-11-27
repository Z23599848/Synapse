import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity,randomNonce} from "../src/identity/identity.mjs";
import {fragment,Parts,Introductions,INTRO_LIMITS} from "../src/discovery/introductions.mjs";
import {DiscoveryNode} from "../src/discovery/node.mjs";
const [a,b,c]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]);
const frame=(parts,index)=>({source:a.peerId,target:c.peerId,role:"offer",index,total:parts.length,data:parts[index]});
test("fragmented Unicode SDP round trips with strict ordering and cap",()=>{
 const wire="synthetic 🌐\r\n".repeat(500),chunks=fragment(wire),p=new Parts();let got;
 for(let i=0;i<chunks.length;i++)got=p.push(frame(chunks,i));
 assert.equal(got,wire);assert.throws(()=>new Parts().push(frame(chunks,1)),/order/);
 assert.throws(()=>fragment("x".repeat(INTRO_LIMITS.wireBytes+1)),/cap/);
});
test("cold start and unpinned inbound are rejected",async t=>{
 const node=new DiscoveryNode(a),intro=new Introductions(node);t.after(()=>node.close());
 await assert.rejects(intro.connect(b.peerId,c.peerId),/discovered/);
 const id=randomNonce(),parts=fragment("synthetic");
 await assert.rejects(intro.receive(b.peerId,id,{...frame(parts,0),source:c.peerId,target:a.peerId}),/consented/);
});
test("relay cannot accept unsolicited answer",async t=>{
 const node=new DiscoveryNode(b),intro=new Introductions(node);t.after(()=>node.close());
 await assert.rejects(intro.receive(c.peerId,randomNonce(),{...frame(fragment("synthetic"),0),role:"answer"}),/Invalid/);
});
