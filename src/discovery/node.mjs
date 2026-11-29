// Explicitly consented, one-hop discovery over already authenticated LabChannel.
import {authenticatedPeerBinding} from "../transport/session.mjs";
import {randomNonce,decode64} from "../identity/identity.mjs";
import {ContactCache,CONTACT_LIMITS,signContact,verifyContact,exact,check,validId} from "./contacts.mjs";
const enc=new TextEncoder();
const MAX_PENDING=4,MAX_REQUESTS=32,QUERY_MS=5000;
export const DISCOVERY_RESOURCE_LIMITS=Object.freeze({identities:64,peerFrames:256,peerBytes:256*1024,totalFrames:2048,totalBytes:2*1024*1024,peerInFlight:4,totalInFlight:16});
function resourceLimits(overrides){
  check(overrides!==null&&typeof overrides==="object"&&!Array.isArray(overrides),"Invalid discovery resource limits");
  const out={...DISCOVERY_RESOURCE_LIMITS};
  for(const k of Object.keys(overrides)){
    check(Object.hasOwn(out,k)&&Number.isSafeInteger(overrides[k])&&overrides[k]>=1&&overrides[k]<=out[k],"Invalid discovery resource limit");
    out[k]=overrides[k];
  }
  return Object.freeze(out);
}
// Optional local frame-rate caps; never replace the lifetime/byte/concurrency limits.
export const DISCOVERY_RATE_LIMITS=Object.freeze({peerBurst:8,peerPerSecond:4,sharedBurst:16,sharedPerSecond:8,reservedBurst:4,reservedPerSecond:2});
function rateConfig(rate,restricted){
  if(rate===null)return null;
  check(rate&&typeof rate==="object"&&!Array.isArray(rate),"Invalid discovery rate config");
  const {clock=()=>performance.now(),reservedPeers=[],...overrides}=rate;
  check(typeof clock==="function"&&Array.isArray(reservedPeers)&&reservedPeers.length<=64,"Invalid discovery rate config");
  check(reservedPeers.length===0||restricted,"Reserved rate class requires restricted admission");
  const pins=new Set();
  for(const id of reservedPeers){validId(id);check(!pins.has(id),"Duplicate reserved peer");pins.add(id)}
  const limits={...DISCOVERY_RATE_LIMITS};
  for(const k of Object.keys(overrides)){
    check(Object.hasOwn(limits,k)&&Number.isSafeInteger(overrides[k])&&overrides[k]>=1&&overrides[k]<=limits[k],"Invalid discovery rate limit");
    limits[k]=overrides[k];
  }
  const now=clock();check(Number.isFinite(now)&&now>=0,"Invalid discovery rate clock");
  return {limits,clock,pins,last:now,shared:{tokens:limits.sharedBurst,at:now},reserved:{tokens:limits.reservedBurst,at:now},denied:0};
}
function refill(bucket,now,burst,perSecond){
  bucket.tokens=Math.min(burst,bucket.tokens+(now-bucket.at)*perSecond/1000);
  bucket.at=now;
}
const TYPES=["ADVERTISE","NEIGHBOR_QUERY","NEIGHBOR_RESPONSE","INTRO_SIGNAL","DNA_GET","DNA_RESULT","ROUTE_ADVERTISE","ROUTE_QUERY","ROUTE_RESPONSE","NAME_ADVERTISE","NAME_QUERY","NAME_RESPONSE"];
function parse(wire){
  check(typeof wire==="string"&&enc.encode(wire).length<=3000,"Discovery frame cap");
  const x=JSON.parse(wire);
  check(exact(x,["v","type","id","body"])&&x.v===0&&TYPES.includes(x.type),"Invalid discovery message");
  decode64(x.id,16);return x;
}
export class DiscoveryNode{
  #history=new Map();#totals={frames:0,bytes:0,inFlight:0};#limits;#restrictedAdmission;#allowAdmission;#rate;
  constructor(identity,{restrictedDisclosure=false,allowDisclosure=()=>false,limits={},restrictedAdmission=false,allowAdmission=()=>false,rate=null}={}){check(typeof restrictedAdmission==="boolean"&&typeof allowAdmission==="function","Invalid admission policy");this.#restrictedAdmission=restrictedAdmission;this.#allowAdmission=allowAdmission;this.#rate=rateConfig(rate,restrictedAdmission);this.#limits=resourceLimits(limits);check(typeof restrictedDisclosure==="boolean"&&typeof allowDisclosure==="function","Invalid disclosure policy");this.restrictedDisclosure=restrictedDisclosure;this.allowDisclosure=allowDisclosure;this.identity=identity;this.cache=new ContactCache();this.links=new Map();this.seq=0;this.advertisement=null;this.closed=false}
  canDisclose(kind,subject,recipient){
    if(!this.restrictedDisclosure)return true;
    try{
      const decision=this.allowDisclosure(Object.freeze({kind,subject,recipient}));
      if(decision&&typeof decision.then==="function")Promise.resolve(decision).catch(()=>{});
      return decision===true;
    }catch{return false}
  }
  #admitted(peerId,link){
    if(!this.#restrictedAdmission)return true;
    const binding=authenticatedPeerBinding(link);
    if(!binding||binding.local!==this.identity.peerId||binding.peerId!==peerId)return false;
    try{
      const decision=this.#allowAdmission(Object.freeze({local:binding.local,peerId}));
      if(decision&&typeof decision.then==="function")Promise.resolve(decision).catch(()=>{});
      return decision===true;
    }catch{return false}
  }
  #deny(peerId,state){
    if(this.links.get(peerId)!==state)return;
    this.detach(peerId);
    state.link.close("Discovery admission denied");
  }
  eligible(peerId,state){
    if(this.closed||this.links.get(peerId)!==state||!state?.link.ready||state.link.closed)return false;
    if(this.#admitted(peerId,state.link))return true;
    this.#deny(peerId,state);return false;
  }
  enforceAdmission(){
    let removed=0;
    if(!this.#restrictedAdmission)return removed;
    for(const [id,s] of this.links){
      if(!this.#admitted(id,s.link)){this.#deny(id,s);removed++}
    }
    return removed;
  }
  resourceStats(){return Object.freeze({identities:this.#history.size,frames:this.#totals.frames,bytes:this.#totals.bytes,inFlight:this.#totals.inFlight})}
  #available(h){
    const l=this.#limits,t=this.#totals;
    check(t.frames<l.totalFrames&&t.bytes<l.totalBytes&&(!h||h.frames<l.peerFrames&&h.bytes<l.peerBytes),"Discovery lifetime budget exhausted");
  }
  rateStats(){return Object.freeze({enabled:this.#rate!==null,denied:this.#rate?.denied??0})}
  #chargeRate(peerId,h){
    const r=this.#rate;if(!r)return;
    const now=r.clock();check(Number.isFinite(now)&&now>=r.last,"Invalid or regressing discovery rate clock");
    r.last=now;
    const l=r.limits,reserved=r.pins.has(peerId),pool=reserved?r.reserved:r.shared;
    if(!h.rate)h.rate={tokens:l.peerBurst,at:now};
    refill(h.rate,now,l.peerBurst,l.peerPerSecond);
    refill(pool,now,reserved?l.reservedBurst:l.sharedBurst,reserved?l.reservedPerSecond:l.sharedPerSecond);
    if(h.rate.tokens<1||pool.tokens<1){r.denied=Math.min(Number.MAX_SAFE_INTEGER,r.denied+1);throw Error("Discovery rate budget exhausted")}
    h.rate.tokens-=1;pool.tokens-=1;
  }
  #reserve(peerId,wire){
    const h=this.#history.get(peerId),t=this.#totals,l=this.#limits;
    check(h,"Discovery identity not admitted");
    this.#available(h);
    check(typeof wire==="string"&&wire.length<=3000,"Discovery frame cap");
    const bytes=enc.encode(wire).length;
    check(bytes<=3000,"Discovery frame cap");
    check(h.bytes+bytes<=l.peerBytes&&t.bytes+bytes<=l.totalBytes,"Discovery byte budget");
    check(h.inFlight<l.peerInFlight&&t.inFlight<l.totalInFlight,"Discovery concurrency budget");
    this.#chargeRate(peerId,h);
    h.frames++;h.bytes+=bytes;h.inFlight++;t.frames++;t.bytes+=bytes;t.inFlight++;
    return ()=>{h.inFlight--;t.inFlight--};
  }
  attach(peerId,link){
    validId(peerId);check(!this.closed&&peerId!==this.identity.peerId&&link?.ready&&!link.closed&&!this.links.has(peerId)&&this.links.size<32,"Invalid discovery link");
    check(this.#admitted(peerId,link),"Discovery admission denied or unauthenticated binding");
    const prior=this.#history.get(peerId);
    this.#available(prior);
    check(prior||this.#history.size<this.#limits.identities,"Discovery identity history full");
    const state={peerId,link,seen:new Set(),pending:new Map(),record:null,contactDisclosed:false,routeDisclosed:false};
    if(!prior)this.#history.set(peerId,{frames:0,bytes:0,inFlight:0});
    this.links.set(peerId,state);
    try{link.setDiscoveryHandler(wire=>{
      check(this.links.get(peerId)===state,"Stale discovery link");
      return this.receive(peerId,wire);
    })}catch(e){this.links.delete(peerId);if(!prior)this.#history.delete(peerId);throw e}
  }
  live(id){const s=this.links.get(id);check(!this.closed&&s&&s.link.ready&&!s.link.closed,"No live authenticated bootstrap");check(this.eligible(id,s),"Discovery admission denied");return s}
  send(state,type,id,body){check(this.eligible(state.peerId,state),"Discovery admission denied or stale link");state.link.sendDiscovery(JSON.stringify({v:0,type,id,body}))}
  async advertise(consent,now=Date.now()){
    check(!this.closed&&typeof consent==="boolean","Explicit consent required");
    const seq=++this.seq,wire=await signContact(this.identity,{seq,introduce:consent,now});
    if(this.closed||seq!==this.seq)return;
    this.advertisement=consent?wire:null;
    for(const [id,s] of this.links){
      if(!this.eligible(id,s))continue;
      if(consent?!this.canDisclose("contact",this.identity.peerId,id):this.restrictedDisclosure&&!s.contactDisclosed)continue;
      this.send(s,"ADVERTISE",randomNonce(),{record:wire});s.contactDisclosed=consent;
    }
  }
  async receive(peerId,wire){
    const s=this.live(peerId),release=this.#reserve(peerId,wire);
    try{return await this.#dispatch(peerId,wire,s)}finally{release()}
  }
  async #dispatch(peerId,wire,s){
    const x=parse(wire);
    if(x.type==="DNA_GET"||x.type==="DNA_RESULT"){check(this.dna,"DNA disabled");await this.dna.receive(peerId,x);return}
    if(x.type==="INTRO_SIGNAL"){check(this.introductions,"Introductions disabled");await this.introductions.receive(peerId,x.id,x.body);return}
    if(x.type==="NAME_RESPONSE"){check(this.nameLookup,"Name lookup disabled");await this.nameLookup.receive(peerId,x,s);return}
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
    if(x.type==="NAME_QUERY"){check(this.nameLookup,"Name lookup disabled");await this.nameLookup.receive(peerId,x,s);return}
    if(x.type==="NAME_ADVERTISE"){check(this.nameDiscovery,"Name discovery disabled");await this.nameDiscovery.receive(peerId,x,s);return}
    if(x.type==="ADVERTISE"){
      check(exact(x.body,["record"]),"Invalid advertisement");
      // Validate ownership before caching a direct peer's record.
      const raw=JSON.parse(x.body.record);check(raw?.body?.peerId===peerId,"Advertisement not from linked peer");
      const rec=await this.cache.ingest(x.body.record);s.record=rec.body.peerId;return;
    }
    check(x.type==="NEIGHBOR_QUERY"&&exact(x.body,["limit"])&&Number.isInteger(x.body.limit)&&x.body.limit>=1&&x.body.limit<=CONTACT_LIMITS.response,"Invalid query");
    const records=[];
    for(const [id,other] of this.links){
      if(id===peerId||!this.eligible(id,other)||other.record!==id)continue;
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
  detach(id){this.nameLookup?.detach(id);this.routeDiscovery?.detach(id);const s=this.links.get(id);if(!s)return;this.links.delete(id);for(const p of s.pending.values()){clearTimeout(p.timer);p.reject(Error("Bootstrap disconnected"))}s.pending.clear()}
  close(){this.nameLookup?.close();this.nameDiscovery?.close();this.routeDiscovery?.close();this.dna?.close();this.introductions?.close();this.closed=true;for(const id of this.links.keys())this.detach(id);this.advertisement=null}
}
