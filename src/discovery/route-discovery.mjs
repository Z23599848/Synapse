// One-hop route lookup over an already authenticated DiscoveryNode; no implicit trust.
import {randomNonce} from "../identity/identity.mjs";
import {check,exact,validId} from "./contacts.mjs";
import {RouteCache,signRoute} from "./routes.mjs";
const enc=new TextEncoder(),LIMIT=4;
export class RouteDiscovery{
 constructor(node,networkId,{ledger}={}){check(!node.routeDiscovery,"Route discovery already enabled");this.node=node;this.cache=new RouteCache(networkId,{ledger});if(ledger!==undefined)ledger.assertScope(networkId,node.identity.peerId);this.seq=0;this.pending=new Map();this.closed=false;node.routeDiscovery=this}
 async advertise(endpoints,{allow=()=>false}={}){
  check(!this.closed&&Array.isArray(endpoints),"Route consent required");
  const snapshot=[...endpoints],positive=snapshot.length>0;
  check(!positive||allow()===true,"Route consent required");
  const seq=++this.seq,record=await signRoute(this.node.identity,{networkId:this.cache.networkId,seq,endpoints:snapshot});
  check(!this.closed&&seq===this.seq&&(!positive||allow()===true),"Route advertisement cancelled");
  for(const [id,s] of this.node.links){
   if(!s.link.ready||s.link.closed)continue;
   if(positive?!this.node.canDisclose("route",this.node.identity.peerId,id):this.node.restrictedDisclosure&&!s.routeDisclosed)continue;
   this.node.send(s,"ROUTE_ADVERTISE",randomNonce(),{record});s.routeDisclosed=positive;
  }
  return record;
 }
 async receive(peerId,x){
  check(!this.closed,"Route discovery closed");const s=this.node.live(peerId);
  if(x.type==="ROUTE_ADVERTISE"){
   check(exact(x.body,["record"])&&typeof x.body.record==="string","Invalid route advertisement");
   check(JSON.parse(x.body.record)?.body?.peerId===peerId,"Route advertisement not from linked peer");
   await this.cache.ingest(x.body.record);return;
  }
  if(x.type==="ROUTE_QUERY"){
   check(exact(x.body,["limit"])&&Number.isInteger(x.body.limit)&&x.body.limit>=1&&x.body.limit<=LIMIT,"Invalid route query");
   const records=[];
   for(const [id,link] of this.node.links){
    if(id===peerId||!link.link.ready||link.link.closed)continue;
    const r=this.cache.get(id);if(!r||!this.node.canDisclose("route",id,peerId))continue;
    const next=[...records,r.wire];
    if(enc.encode(JSON.stringify({v:0,type:"ROUTE_RESPONSE",id:x.id,body:{records:next}})).length>3000)break;
    records.push(r.wire);if(records.length>=x.body.limit)break;
   }
   this.node.send(s,"ROUTE_RESPONSE",x.id,{records});return;
  }
  const p=this.pending.get(x.id);check(x.type==="ROUTE_RESPONSE"&&p&&p.peerId===peerId,"Unexpected route response");
  this.pending.delete(x.id);clearTimeout(p.timer);
  try{
   check(exact(x.body,["records"])&&Array.isArray(x.body.records)&&x.body.records.length<=p.limit,"Invalid route response");
   const results=[],seen=new Set();
   for(const wire of x.body.records){
    const id=JSON.parse(wire)?.body?.peerId;validId(id);
    check(id!==peerId&&id!==this.node.identity.peerId&&!seen.has(id),"Invalid discovered peer");
    const r=await this.cache.ingest(wire);seen.add(id);
    check(r.body.endpoints.length>0,"Withdrawn route");
    results.push({peerId:id,endpoints:[...r.body.endpoints],trusted:false});
   }
   p.resolve(results);
  }catch(e){p.reject(e);throw e}
 }
 query(peerId,limit=LIMIT){
  const s=this.node.live(peerId);check(!this.closed&&Number.isInteger(limit)&&limit>=1&&limit<=LIMIT&&this.pending.size<4,"Route query budget");
  const id=randomNonce();
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(Error("Route query timeout"))},5000);
   this.pending.set(id,{peerId,limit,timer,resolve,reject});
   try{this.node.send(s,"ROUTE_QUERY",id,{limit})}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e)}
  });
 }
 detach(peerId){for(const [id,p] of this.pending)if(p.peerId===peerId){clearTimeout(p.timer);this.pending.delete(id);p.reject(Error("Route bootstrap disconnected"))}}
 close(){this.closed=true;for(const id of [...this.pending.keys()]){const p=this.pending.get(id);clearTimeout(p.timer);this.pending.delete(id);p.reject(Error("Route discovery closed"))}}
}
