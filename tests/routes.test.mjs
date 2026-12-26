import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity,digest} from "../src/identity/identity.mjs";
import {DiscoveryNode} from "../src/discovery/node.mjs";
import {signRoute,verifyRoute,RouteCache,openPersistentRoutes,PersistentRouteGuard} from "../src/discovery/routes.mjs";
import {RouteDiscovery} from "../src/discovery/route-discovery.mjs";
const now=Date.now(),networkId=await digest(new TextEncoder().encode("synthetic R8")),otherNet=await digest(new TextEncoder().encode("other R8"));
const endpoints=["https://peer.example/mailbox","https://other.example/mailbox"];
function connect(a,b){
 const pending=new Set();const make=()=>({ready:true,closed:false,setDiscoveryHandler(f){this.handler=f},sendDiscovery(w){const p=Promise.resolve().then(()=>this.other.handler(w));pending.add(p);p.finally(()=>pending.delete(p)).catch(()=>{})}});
 const x=make(),y=make();x.other=y;y.other=x;a.attach(b.identity.peerId,x);b.attach(a.identity.peerId,y);
 return async()=>{while(pending.size)await Promise.all([...pending])};
}
test("signed routes are public hints with network binding, expiry and strict schema",async()=>{
 const id=await createIdentity(),wire=await signRoute(id,{networkId,seq:1,endpoints,now});
 assert.deepEqual((await verifyRoute(wire,networkId,now)).body.endpoints,endpoints);
 await assert.rejects(verifyRoute(wire,otherNet,now),/network/);
 await assert.rejects(verifyRoute(wire,networkId,now+60000),/Expired/);
 const x=JSON.parse(wire);x.body.endpoints[0]="https://evil.example/mailbox";await assert.rejects(verifyRoute(JSON.stringify(x),networkId,now),/signature/);
 x.body.token="not allowed";await assert.rejects(verifyRoute(JSON.stringify(x),networkId,now),/fields/);
 for(const e of ["https://peer.example/mailbox?token=x","http://peer.example/mailbox","https://u:p@peer.example/mailbox"])await assert.rejects(signRoute(id,{networkId,seq:2,endpoints:[e],now}),/endpoint/);
});
test("route cache rejects replay and conflicts after signed withdrawal",async()=>{
 const id=await createIdentity(),cache=new RouteCache(networkId),wire=await signRoute(id,{networkId,seq:1,endpoints,now});
 await cache.ingest(wire,now);assert.ok(cache.get(id.peerId,now));
 await assert.rejects(cache.ingest(await signRoute(id,{networkId,seq:1,endpoints:[],now}),now),/Conflicting/);
 await cache.ingest(await signRoute(id,{networkId,seq:2,endpoints:[],now}),now);
 assert.equal(cache.get(id.peerId,now),null);await assert.rejects(cache.ingest(wire,now),/Stale/);
});
test("A learns previously unknown C and two public endpoints via B without trusting C",async t=>{
 const nodes=(await Promise.all([createIdentity(),createIdentity(),createIdentity()])).map(i=>new DiscoveryNode(i));
 const [a,b,c]=nodes;const [ra,rb,rc]=nodes.map(n=>new RouteDiscovery(n,networkId));t.after(()=>nodes.forEach(n=>n.close()));
 const ab=connect(a,b),bc=connect(b,c);
 await assert.rejects(rc.advertise(endpoints),/consent/);
 await rc.advertise(endpoints,{allow:()=>true});await bc();
 assert.deepEqual(await ra.query(b.identity.peerId),[{peerId:c.identity.peerId,endpoints,trusted:false}]);await ab();
 assert.equal(a.links.has(c.identity.peerId),false);
 await rc.advertise([]);await bc();assert.deepEqual(await ra.query(b.identity.peerId),[]);await ab();
});
test("cold start and bootstrap loss fail closed",async t=>{
 const [a,b]=(await Promise.all([createIdentity(),createIdentity()])).map(i=>new DiscoveryNode(i));const ra=new RouteDiscovery(a,networkId);new RouteDiscovery(b,networkId);t.after(()=>[a,b].forEach(n=>n.close()));
 assert.throws(()=>ra.query(b.identity.peerId),/bootstrap/);connect(a,b);assert.throws(()=>ra.query(b.identity.peerId,5),/budget/);
 a.detach(b.identity.peerId);assert.throws(()=>ra.query(b.identity.peerId),/bootstrap/);
});

test("persistent route guard requires explicit storage and cannot be fabricated",async()=>{
 const local=await createIdentity();
 await assert.rejects(openPersistentRoutes({networkId,principal:local.peerId,factory:null}),/unavailable/);
 await assert.rejects(openPersistentRoutes({networkId,principal:"invalid",factory:null}));
 assert.throws(()=>new PersistentRouteGuard(null,networkId,local.peerId),/openPersistentRoutes/);
 assert.throws(()=>new RouteCache(networkId,{ledger:{observe:async()=>{}}}),/Invalid persistent route guard/);
});

test("restricted route advertisements and withdrawals disclose only to intended links",async t=>{
 const [ia,ib,ic]=await Promise.all(Array.from({length:3},()=>createIdentity()));
 let enabled=false;
 const a=new DiscoveryNode(ia,{restrictedDisclosure:true,allowDisclosure:x=>enabled&&x.kind==="route"&&x.subject===ia.peerId&&x.recipient===ib.peerId}),b=new DiscoveryNode(ib),c=new DiscoveryNode(ic);
 const [ra,rb,rc]=[a,b,c].map(n=>new RouteDiscovery(n,networkId));t.after(()=>[a,b,c].forEach(n=>n.close()));
 const ab=connect(a,b),ac=connect(a,c);
 await ra.advertise(endpoints,{allow:()=>true});await ab();await ac();
 assert.equal(rb.cache.get(ia.peerId),null);assert.equal(rc.cache.get(ia.peerId),null);
 enabled=true;await ra.advertise(endpoints,{allow:()=>true});await ab();await ac();
 assert.deepEqual(rb.cache.get(ia.peerId).body.endpoints,endpoints);assert.equal(rc.cache.get(ia.peerId),null);
 enabled=false;await ra.advertise([]);await ab();await ac();
 assert.equal(rb.cache.get(ia.peerId),null);assert.equal(rc.cache.get(ia.peerId),null);
 assert.equal(c.links.get(ia.peerId).seen.size,0);
});
test("restricted relay filters route metadata independently of contact policy",async t=>{
 const [ia,ib,ic,id]=await Promise.all(Array.from({length:4},()=>createIdentity()));
 let mode="contact";
 const a=new DiscoveryNode(ia),b=new DiscoveryNode(ib,{restrictedDisclosure:true,allowDisclosure:x=>x.kind===mode&&x.subject===ic.peerId&&x.recipient===ia.peerId}),c=new DiscoveryNode(ic),d=new DiscoveryNode(id);
 const [ra,rb,rc,rd]=[a,b,c,d].map(n=>new RouteDiscovery(n,networkId));t.after(()=>[a,b,c,d].forEach(n=>n.close()));
 const ab=connect(a,b),bc=connect(b,c),bd=connect(b,d);
 await rc.advertise(endpoints,{allow:()=>true});await bc();
 assert.deepEqual(await ra.query(ib.peerId),[]);await ab();
 mode="route";assert.deepEqual(await rd.query(ib.peerId),[]);await bd();
 assert.deepEqual(await ra.query(ib.peerId),[{peerId:ic.peerId,endpoints,trusted:false}]);await ab();
 mode="none";assert.deepEqual(await ra.query(ib.peerId),[]);await ab();
 assert.ok(ra.cache.get(ic.peerId));
});
test("mutating caller endpoints cannot convert positive advertisement into withdrawal",async t=>{
 const [ia,ib]=await Promise.all([createIdentity(),createIdentity()]);
 const a=new DiscoveryNode(ia,{restrictedDisclosure:true}),b=new DiscoveryNode(ib);
 const ra=new RouteDiscovery(a,networkId),rb=new RouteDiscovery(b,networkId);t.after(()=>[a,b].forEach(n=>n.close()));
 const drain=connect(a,b),mutable=[...endpoints];
 const work=ra.advertise(mutable,{allow:()=>true});mutable.length=0;
 const wire=await work;await drain();
 assert.deepEqual((await verifyRoute(wire,networkId)).body.endpoints,endpoints);
 assert.equal(rb.cache.get(ia.peerId),null);assert.equal(b.links.get(ia.peerId).seen.size,0);
});
test("route signing requires an explicit bounded endpoint array",async()=>{const id=await createIdentity();for(const bad of ["",new Set(endpoints),new Set()])await assert.rejects(signRoute(id,{networkId,seq:1,endpoints:bad,now}),/Route endpoint budget/);assert.deepEqual((await verifyRoute(await signRoute(id,{networkId,seq:1,endpoints:[],now}),networkId,now)).body.endpoints,[]);assert.deepEqual((await verifyRoute(await signRoute(id,{networkId,seq:2,endpoints,now}),networkId,now)).body.endpoints,endpoints)});
