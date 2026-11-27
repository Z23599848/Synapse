// Explicitly consented, one-hop discovery over already authenticated LabChannel.
import {randomNonce,decode64} from "../identity/identity.mjs";
import {ContactCache,CONTACT_LIMITS,signContact,verifyContact,exact,check,validId} from "./contacts.mjs";
const enc=new TextEncoder();
const MAX_PENDING=4,MAX_REQUESTS=32,QUERY_MS=5000;
const TYPES=["ADVERTISE","NEIGHBOR_QUERY","NEIGHBOR_RESPONSE","INTRO_SIGNAL","DNA_GET","DNA_RESULT","ROUTE_ADVERTISE","ROUTE_QUERY","ROUTE_RESPONSE"];
function parse(wire){
  check(typeof wire==="string"&&enc.encode(wire).length<=3000,"Discovery frame cap");
  const x=JSON.parse(wire);
  check(exact(x,["v","type","id","body"])&&x.v===0&&TYPES.includes(x.type),"Invalid discovery message");
  decode64(x.id,16);return x;
}
export class DiscoveryNode{
  constructor(identity,{restrictedDisclosure=false,allowDisclosure=()=>false}={}){check(typeof restrictedDisclosure==="boolean"&&typeof allowDisclosure==="function","Invalid disclosure policy");this.restrictedDisclosure=restrictedDisclosure;this.allowDisclosure=allowDisclosure;this.identity=identity;this.cache=new ContactCache();this.links=new Map();this.seq=0;this.advertisement=null;this.closed=false}
  canDisclose(kind,subject,recipient){
    if(!this.restrictedDisclosure)return true;
    try{
      const decision=this.allowDisclosure(Object.freeze({kind,subject,recipient}));
      if(decision&&typeof decision.then==="function")Promise.resolve(decision).catch(()=>{});
      return decision===true;
    }catch{return false}
  }
  attach(peerId,link){
    validId(peerId);check(!this.closed&&peerId!==this.identity.peerId&&link?.ready&&!link.closed&&!this.links.has(peerId)&&this.links.size<32,"Invalid discovery link");
    const state={link,seen:new Set(),pending:new Map(),record:null,contactDisclosed:false,routeDisclosed:false};this.links.set(peerId,state);
    try{link.setDiscoveryHandler(wire=>this.receive(peerId,wire))}catch(e){this.links.delete(peerId);throw e}
  }
  live(id){const s=this.links.get(id);check(!this.closed&&s&&s.link.ready&&!s.link.closed,"No live authenticated bootstrap");return s}
  send(state,type,id,body){state.link.sendDiscovery(JSON.stringify({v:0,type,id,body}))}
  async advertise(consent,now=Date.now()){
    check(!this.closed&&typeof consent==="boolean","Explicit consent required");
    const seq=++this.seq,wire=await signContact(this.identity,{seq,introduce:consent,now});
    if(this.closed||seq!==this.seq)return;
    this.advertisement=consent?wire:null;
    for(const [id,s] of this.links){
      if(!s.link.ready||s.link.closed)continue;
      if(consent?!this.canDisclose("contact",this.identity.peerId,id):this.restrictedDisclosure&&!s.contactDisclosed)continue;
      this.send(s,"ADVERTISE",randomNonce(),{record:wire});s.contactDisclosed=consent;
    }
  }
  async receive(peerId,wire){
    const s=this.live(peerId),x=parse(wire);
    if(x.type==="DNA_GET"||x.type==="DNA_RESULT"){check(this.dna,"DNA disabled");await this.dna.receive(peerId,x);return}
    if(x.type==="INTRO_SIGNAL"){check(this.introductions,"Introductions disabled");await this.introductions.receive(peerId,x.id,x.body);return}
    if(x.type==="ROUTE_RESPONSE"){check(this.routeDiscovery,"Route discovery disabled");await this.routeDiscovery.receive(peerId,x);return}
    if(x.type==="NEIGHBOR_RESPONSE"){
      check(exact(x.body,["records"])&&Array.isArray(x.body.records)&&x.body.records.length<=CONTACT_LIMITS.response,"Invalid response");
      const p=s.pending.get(x.id);check(p,"Unexpected response");s.pending.delete(x.id);clearTimeout(p.timer);
      try{
        const output=[],seen=new Set();
        for(const w of x.body.records){
          const verified=await verifyContact(w);const id=verified.body.peerId;
          check(id!==this.identity.peerId&&id!==peerId&&!seen.has(id)&&verified.body.introduce,"Invalid introduced contact");
          const rec=await this.cache.ingest(w);
          seen.add(id);if(this.cache.get(id))output.push(id);
        }
        p.resolve(output);
      }catch(e){p.reject(e);throw e}
      return;
    }
    check(!s.seen.has(x.id)&&s.seen.size<MAX_REQUESTS,"Duplicate or over-limit request");s.seen.add(x.id);
    if(x.type==="ROUTE_ADVERTISE"||x.type==="ROUTE_QUERY"){check(this.routeDiscovery,"Route discovery disabled");await this.routeDiscovery.receive(peerId,x);return}
    if(x.type==="ADVERTISE"){
      check(exact(x.body,["record"]),"Invalid advertisement");
      // Validate ownership before caching a direct peer's record.
      const raw=JSON.parse(x.body.record);check(raw?.body?.peerId===peerId,"Advertisement not from linked peer");
      const rec=await this.cache.ingest(x.body.record);s.record=rec.body.peerId;return;
    }
    check(x.type==="NEIGHBOR_QUERY"&&exact(x.body,["limit"])&&Number.isInteger(x.body.limit)&&x.body.limit>=1&&x.body.limit<=CONTACT_LIMITS.response,"Invalid query");
    const records=[];
    for(const [id,other] of this.links){
      if(id===peerId||!other.link.ready||other.link.closed||other.record!==id)continue;
      const rec=this.cache.get(id);if(!rec||!this.canDisclose("contact",id,peerId))continue;
      const candidate=[...records,rec.wire];
      if(enc.encode(JSON.stringify({v:0,type:"NEIGHBOR_RESPONSE",id:x.id,body:{records:candidate}})).length>3000)break;
      records.push(rec.wire);if(records.length>=x.body.limit)break;
    }
    this.send(s,"NEIGHBOR_RESPONSE",x.id,{records});
  }
  query(peerId,limit=16){
    const s=this.live(peerId);check(Number.isInteger(limit)&&limit>=1&&limit<=16&&s.pending.size<MAX_PENDING,"Query limit");
    const id=randomNonce();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{s.pending.delete(id);reject(Error("Discovery timeout"))},QUERY_MS);
      s.pending.set(id,{resolve,reject,timer});
      try{this.send(s,"NEIGHBOR_QUERY",id,{limit})}catch(e){clearTimeout(timer);s.pending.delete(id);reject(e)}
    });
  }
  detach(id){this.routeDiscovery?.detach(id);const s=this.links.get(id);if(!s)return;this.links.delete(id);for(const p of s.pending.values()){clearTimeout(p.timer);p.reject(Error("Bootstrap disconnected"))}s.pending.clear()}
  close(){this.routeDiscovery?.close();this.dna?.close();this.introductions?.close();this.closed=true;for(const id of this.links.keys())this.detach(id);this.advertisement=null}
}
