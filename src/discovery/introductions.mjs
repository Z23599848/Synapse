// Lab-only, one-hop signed SDP forwarding. No general relay or executable messages.
import {randomNonce,decode64} from "../identity/identity.mjs";
import {PeerLab} from "../transport/session.mjs";
import {check,exact,validId,verifyContact} from "./contacts.mjs";
const enc=new TextEncoder(),dec=new TextDecoder("utf-8",{fatal:true});
export const INTRO_LIMITS=Object.freeze({wireBytes:24576,chunkChars:1200,parts:28,live:4,attempts:32,timeoutMs:90000});
function b64(bytes){let s="";for(const b of bytes)s+=String.fromCharCode(b);return btoa(s)}
export function fragment(wire){
  check(typeof wire==="string","Signal type");
  const bytes=enc.encode(wire);check(bytes.length>0&&bytes.length<=INTRO_LIMITS.wireBytes,"Introduction signal cap");
  const data=b64(bytes),parts=[];
  for(let i=0;i<data.length;i+=INTRO_LIMITS.chunkChars)parts.push(data.slice(i,i+INTRO_LIMITS.chunkChars));
  check(parts.length<=INTRO_LIMITS.parts,"Too many parts");return parts;
}
function validatePart(x){
  check(exact(x,["source","target","role","index","total","data"]),"Invalid introduction fields");
  validId(x.source);validId(x.target);
  check(x.source!==x.target&&["offer","answer"].includes(x.role)&&Number.isInteger(x.index)&&Number.isInteger(x.total)&&x.total>=1&&x.total<=INTRO_LIMITS.parts&&x.index>=0&&x.index<x.total,"Invalid introduction route");
  check(typeof x.data==="string"&&x.data.length>0&&x.data.length<=INTRO_LIMITS.chunkChars&&/^[A-Za-z0-9+/]+={0,2}$/.test(x.data)&&x.data.length%4===0,"Invalid fragment");
  check(x.index===x.total-1||x.data.length===INTRO_LIMITS.chunkChars&&!x.data.includes("="),"Invalid fragment length");
}
export class Parts{
  constructor(){this.items=[];this.total=null}
  push(x){
    validatePart(x);if(this.total===null)this.total=x.total;
    check(this.total===x.total&&x.index===this.items.length,"Fragment order");
    this.items.push(x.data);if(this.items.length!==this.total)return null;
    const b=this.items.join(""),raw=atob(b),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
    check(bytes.length<=INTRO_LIMITS.wireBytes&&b64(bytes)===b,"Noncanonical or oversized signal");
    return dec.decode(bytes);
  }
}
function step(track,x){
  if(track.total===null)track.total=x.total;
  check(track.total===x.total&&track.next===x.index,"Route fragment order");track.next++;
  return track.next===track.total;
}
const track=()=>({next:0,total:null});
export class Introductions{
  constructor(node,{allowInbound=()=>false,makePeer=(identity,id)=>new PeerLab(identity,id)}={}){
    check(!node.introductions,"Introduction handler already exists");
    this.node=node;this.local=node.identity.peerId;this.allowInbound=allowInbound;this.makePeer=makePeer;
    this.routes=new Map();this.outgoing=new Map();this.incoming=new Map();this.used=new Set();this.direct=new Map();this.closed=false;node.introductions=this;
  }
  claim(id,map){
    decode64(id,16);check(!this.closed&&!this.used.has(id)&&this.used.size<INTRO_LIMITS.attempts&&this.routes.size+this.outgoing.size+this.incoming.size<INTRO_LIMITS.live,"Introduction budget");
    this.used.add(id);
  }
  send(via,id,source,target,role,wire){
    const s=this.node.live(via),parts=fragment(wire);
    for(let index=0;index<parts.length;index++)this.node.send(s,"INTRO_SIGNAL",id,{source,target,role,index,total:parts.length,data:parts[index]});
  }
  expire(map,id,state){
    state.timer=setTimeout(()=>{
      if(map.get(id)!==state)return;
      map.delete(id);state.peer?.close("Introduction timeout");state.reject?.(Error("Introduction timeout"));
    },INTRO_LIMITS.timeoutMs);
  }
  finish(map,id,state){clearTimeout(state.timer);map.delete(id)}
  async connect(via,target){
    validId(target);check(target!==via&&target!==this.local&&this.node.cache.get(target)&&!this.direct.has(target),"Target not discovered or already connected");
    this.node.live(via);
    const id=randomNonce();this.claim(id,this.outgoing);
    const peer=this.makePeer(this.node.identity,target),state={via,target,peer,parts:new Parts()};
    this.outgoing.set(id,state);
    const result=new Promise((resolve,reject)=>{state.resolve=resolve;state.reject=reject});
    // Always observe rejection even if offer generation is still pending.
    result.catch(()=>{});this.expire(this.outgoing,id,state);
    try{
      const wire=await peer.offer();
      check(this.outgoing.get(id)===state&&!this.closed,"Introduction cancelled");
      this.send(via,id,this.local,target,"offer",wire);
    }catch(e){this.finish(this.outgoing,id,state);peer.close("Introduction failed");state.reject(e)}
    return result;
  }
  async receive(via,id,x){
    check(!this.closed,"Introductions closed");validatePart(x);decode64(id,16);
    if(x.source===this.local||x.target===this.local)return this.endpoint(via,id,x);
    // Intermediary can forward only between two of its existing live peers.
    let route=this.routes.get(id);
    if(!route){
      check(x.role==="offer"&&x.index===0&&via===x.source&&this.node.cache.get(x.target),"Invalid or unconsented introduction");
      this.node.live(x.target);this.claim(id,this.routes);
      route={source:x.source,target:x.target,offer:track(),answer:track(),offerDone:false};this.routes.set(id,route);this.expire(this.routes,id,route);
    }
    check(route.source===x.source&&route.target===x.target,"Route mismatch");
    if(x.role==="offer"){
      check(via===route.source&&!route.offerDone&&this.node.cache.get(route.target),"Offer route/consent mismatch");
      route.offerDone=step(route.offer,x);
      this.node.send(this.node.live(route.target),"INTRO_SIGNAL",id,x);
    }else{
      check(via===route.target&&route.offerDone,"Answer route mismatch");
      const done=step(route.answer,x);
      this.node.send(this.node.live(route.source),"INTRO_SIGNAL",id,x);
      if(done)this.finish(this.routes,id,route);
    }
  }
  async endpoint(via,id,x){
    if(x.role==="answer"){
      const s=this.outgoing.get(id);
      check(s&&via===s.via&&x.source===this.local&&x.target===s.target,"Unexpected answer route");
      const wire=s.parts.push(x);if(wire===null)return;
      try{
        await s.peer.accept(wire);check(this.outgoing.get(id)===s&&!this.closed,"Introduction cancelled");
        this.direct.set(s.target,s.peer);this.finish(this.outgoing,id,s);s.resolve(s.peer);
      }catch(e){this.finish(this.outgoing,id,s);s.peer.close("Answer rejected");s.reject(e);throw e}
      return;
    }
    check(x.target===this.local&&x.source!==via,"Unexpected offer route");
    let s=this.incoming.get(id);
    if(!s){
      check(x.index===0&&!this.direct.has(x.source)&&this.node.advertisement,"Introduction not consented");
      const ad=await verifyContact(this.node.advertisement);
      check(ad.body.introduce&&this.allowInbound(x.source,via)===true,"Inbound fingerprint not approved");
      this.claim(id,this.incoming);s={via,source:x.source,parts:new Parts(),peer:null};this.incoming.set(id,s);this.expire(this.incoming,id,s);
    }
    check(s.via===via&&s.source===x.source&&this.node.advertisement&&this.allowInbound(x.source,via)===true,"Inbound route or consent changed");
    const wire=s.parts.push(x);if(wire===null)return;
    const peer=this.makePeer(this.node.identity,s.source);s.peer=peer;
    try{
      const answer=await peer.answer(wire);
      check(this.incoming.get(id)===s&&!this.closed&&this.node.advertisement&&this.allowInbound(s.source,via)===true,"Consent withdrawn");
      await verifyContact(this.node.advertisement);
      this.send(via,id,s.source,this.local,"answer",answer);
      this.direct.set(s.source,peer);this.finish(this.incoming,id,s);
    }catch(e){this.finish(this.incoming,id,s);peer.close("Offer rejected");throw e}
  }
  close(){
    if(this.closed)return;this.closed=true;
    for(const map of [this.routes,this.outgoing,this.incoming])for(const [id,s] of map){this.finish(map,id,s);s.peer?.close("Introduction cancelled");s.reject?.(Error("Introduction cancelled"))}
    // Established direct connections are caller-owned and do not depend on this relay.
  }
}
