import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity} from "../src/identity/identity.mjs";
import {signContact,verifyContact,ContactCache} from "../src/discovery/contacts.mjs";
import {DiscoveryNode} from "../src/discovery/node.mjs";
const now=Date.now();
test("signature, expiry, unknown fields and tamper",async()=>{
 const a=await createIdentity(),w=await signContact(a,{seq:1,introduce:true,now});
 assert.equal((await verifyContact(w,now)).body.peerId,a.peerId);
 await assert.rejects(verifyContact(w,now+60000));
 const x=JSON.parse(w);x.body.introduce=false;await assert.rejects(verifyContact(JSON.stringify(x),now),/signature/);
 x.body.extra=1;await assert.rejects(verifyContact(JSON.stringify(x),now),/fields/);
});
test("monotonic sequence, conflict, withdrawal and stale replay",async()=>{
 const a=await createIdentity(),c=new ContactCache(),w=await signContact(a,{seq:1,introduce:true,now});
 await c.ingest(w,now);assert.ok(c.get(a.peerId,now));await c.ingest(w,now);
 await assert.rejects(c.ingest(await signContact(a,{seq:1,introduce:false,now}),now),/Conflicting/);
 await c.ingest(await signContact(a,{seq:2,introduce:false,now}),now);
 assert.equal(c.get(a.peerId,now),null);await assert.rejects(c.ingest(w,now),/Stale/);
});
function connect(a,b){
 const pending=new Set();const make=()=>({ready:true,closed:false,setDiscoveryHandler(f){this.handler=f},sendDiscovery(w){const p=Promise.resolve().then(()=>this.other.handler(w));pending.add(p);p.finally(()=>pending.delete(p)).catch(()=>{});}});
 const x=make(),y=make();x.other=y;y.other=x;a.attach(b.identity.peerId,x);b.attach(a.identity.peerId,y);
 return async()=>{while(pending.size)await Promise.all([...pending])};
}
test("A discovers C through B without an A-C link; withdrawal respected",async t=>{
 const [a,b,c]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]).then(x=>x.map(i=>new DiscoveryNode(i)));t.after(()=>[a,b,c].forEach(n=>n.close()));
 const ab=connect(a,b),bc=connect(b,c);await c.advertise(true);await bc();
 assert.deepEqual(await a.query(b.identity.peerId),[c.identity.peerId]);await ab();assert.equal(a.links.has(c.identity.peerId),false);
 await c.advertise(false);await bc();assert.deepEqual(await a.query(b.identity.peerId),[]);await ab();
});
test("cold start, invalid limits and disconnect",async t=>{
 const a=new DiscoveryNode(await createIdentity()),b=new DiscoveryNode(await createIdentity());t.after(()=>{a.close();b.close()});
 assert.throws(()=>a.query(b.identity.peerId),/bootstrap/);connect(a,b);assert.throws(()=>a.query(b.identity.peerId,17));
 a.detach(b.identity.peerId);assert.throws(()=>a.query(b.identity.peerId),/bootstrap/);
});
