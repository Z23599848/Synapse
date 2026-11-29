// P1 lab transport; synthetic messages only. No automatic discovery or relay.
import {randomNonce, signSignal, verifySignal, ReplayGuard, signedBytes, digest} from "../identity/identity.mjs";
const enc = new TextEncoder();
export const LIMITS = Object.freeze({frame:4096,queue:65536,samples:100,setupMs:30000,pingMs:5000,disconnectGraceMs:5000});
export const INBOUND_AUTH_LIMITS=Object.freeze({frames:8,bytes:32768,minTimeoutMs:100,maxTimeoutMs:2000,defaultTimeoutMs:1000});
function inboundConfig(value){
 if(value===null)return null;
 requireThat(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).every(k=>["check","timeoutMs"].includes(k))&&typeof value.check==="function","Invalid inbound authorization");
 const timeoutMs=value.timeoutMs??INBOUND_AUTH_LIMITS.defaultTimeoutMs;
 requireThat(Number.isInteger(timeoutMs)&&timeoutMs>=INBOUND_AUTH_LIMITS.minTimeoutMs&&timeoutMs<=INBOUND_AUTH_LIMITS.maxTimeoutMs,"Invalid inbound authorization timeout");
 return Object.freeze({check:value.check,timeoutMs});
}
export const OUTBOUND_AUTH_LIMITS=Object.freeze({...INBOUND_AUTH_LIMITS});
function outboundConfig(value){
 if(value===null)return null;
 requireThat(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).every(k=>["check","timeoutMs"].includes(k))&&typeof value.check==="function","Invalid outbound authorization");
 const timeoutMs=value.timeoutMs??OUTBOUND_AUTH_LIMITS.defaultTimeoutMs;
 requireThat(Number.isInteger(timeoutMs)&&timeoutMs>=OUTBOUND_AUTH_LIMITS.minTimeoutMs&&timeoutMs<=OUTBOUND_AUTH_LIMITS.maxTimeoutMs,"Invalid outbound authorization timeout");
 return Object.freeze({check:value.check,timeoutMs});
}
const PEER = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
function requireThat(ok, message) { if (!ok) throw Error(message); }
function exact(o, keys) { return o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k=>Object.hasOwn(o,k)); }
export function parseFrame(wire, session, nextSeq) {
  requireThat(typeof wire === "string" && wire.length <= LIMITS.frame && enc.encode(wire).length <= LIMITS.frame,"Frame size/type");
  const f=JSON.parse(wire);
  const extension=f?.type==="DISCOVERY";
  requireThat(exact(f,extension?["v","type","session","seq","nonce","payload"]:["v","type","session","seq","nonce"]) && f.v===1 && f.session===session &&
    Number.isSafeInteger(f.seq) && f.seq===nextSeq && typeof f.nonce==="string" && TOKEN.test(f.nonce) &&
    ["HELLO","PING","PONG","DISCOVERY"].includes(f.type),"Invalid frame");
  if(extension)requireThat(typeof f.payload==="string"&&enc.encode(f.payload).length<=3000,"Discovery payload limit");
  return f;
}

// Private provenance of channels created after verified signed signaling.
const authenticatedBindings=new WeakMap();
export function authenticatedPeerBinding(link){return link?.ready&&!link.closed?authenticatedBindings.get(link)??null:null}

// Reliable ordered channel protocol. Start only after verified signaling.
export class LabChannel {
  #inbound;#frames=[];#bytes=0;#running=false;#cancel=null;
  #outbound;#outFrames=[];#outBytes=0;#outRunning=false;#outCancel=null;
  constructor(channel, session, {onStatus=()=>{}, onSample=()=>{}, maxMessage=()=>LIMITS.frame, initiator=true, onHandshake=()=>{}, inboundAuthorization=null,outboundAuthorization=null}={}) {
    this.#inbound=inboundConfig(inboundAuthorization);this.#outbound=outboundConfig(outboundAuthorization);
    requireThat(TOKEN.test(session),"Invalid session");
    this.channel=channel; this.session=session; this.onStatus=onStatus; this.onSample=onSample; this.maxMessage=maxMessage;this.initiator=initiator;this.onHandshake=onHandshake;
    this.discoveryHandler=null;this.discoveryQueue=Promise.resolve();this.discoveryPending=0;this.discoveryReceived=0;this.discoverySent=0;
    this.tx=0; this.rx=0; this.helloSent=false; this.helloReceived=false; this.ready=false; this.closed=false; this.samples=[]; this.pending=null; this.receivedPings=0;
    this.onOpen=()=>this.safe(()=>this.start());
    this.onMessage=e=>this.safe(()=>this.receive(e.data));
    this.onClose=()=>this.close("Channel closed");
    this.onError=()=>this.close("Channel error");
    channel.addEventListener("open",this.onOpen);
    channel.addEventListener("message",this.onMessage);
    channel.addEventListener("close",this.onClose);
    channel.addEventListener("error",this.onError);
    this.helloTimer=setTimeout(()=>this.close("HELLO timeout"),LIMITS.setupMs);
    // An open state may precede or outlive the open event. Recheck only until HELLO is sent.
    this.openPoll=setInterval(()=>this.onOpen(),50);
    if(channel.readyState==="open") this.onOpen();
  }
  safe(fn) { if(this.closed)return; try{fn()}catch(e){this.close(e.message)} }
  start() {
    if(this.helloSent||this.channel.readyState!=="open"||(!this.initiator&&!this.helloReceived))return;
    this.helloSent=true;clearInterval(this.openPoll);this.send("HELLO",randomNonce());this.onHandshake("hello-sent");this.maybeReady();
  }
  maybeReady() {
    if(this.closed||this.ready||!this.helloSent||!this.helloReceived)return;
    this.ready=true;clearTimeout(this.helloTimer);this.onStatus("ready");
  }
  send(type,nonce,payload) {
    requireThat(!this.closed && this.channel.readyState==="open","Channel not open");
    const frame={v:1,type,session:this.session,seq:++this.tx,nonce};
    if(type==="DISCOVERY")frame.payload=payload;
    const wire=JSON.stringify(frame);
    const bytes=enc.encode(wire).length, limit=this.maxMessage();
    requireThat(bytes<=LIMITS.frame && (limit===0||bytes<=limit) && this.channel.bufferedAmount+bytes<=LIMITS.queue,"Backpressure or message limit");
    if(!this.#outbound||type==="HELLO"){this.channel.send(wire);return}
    requireThat(this.ready&&["PING","PONG","DISCOVERY"].includes(type),"Invalid outbound application frame");
    requireThat(this.#outFrames.length<OUTBOUND_AUTH_LIMITS.frames&&this.#outBytes+bytes<=OUTBOUND_AUTH_LIMITS.bytes,"Outbound authorization queue limit");
    this.#outFrames.push({wire,bytes});this.#outBytes+=bytes;
    if(!this.#outRunning){this.#outRunning=true;void this.#drainOutbound()}
  }
  async #drainOutbound(){
    try{
      while(!this.closed&&this.#outFrames.length){
        const entry=this.#outFrames[0];let timer;
        try{
          const decision=await Promise.race([
            new Promise((_,reject)=>{
              this.#outCancel=()=>reject(Error("Outbound authorization cancelled"));
              timer=setTimeout(()=>reject(Error("Outbound authorization timeout")),this.#outbound.timeoutMs);
            }),
            Promise.resolve().then(()=>this.closed?false:this.#outbound.check())
          ]);
          if(this.closed)return;
          requireThat(decision===true,"Outbound authorization denied");
        }finally{clearTimeout(timer);this.#outCancel=null}
        if(this.closed)return;
        const limit=this.maxMessage();
        requireThat(this.ready&&this.channel.readyState==="open"&&entry.bytes<=LIMITS.frame&&(limit===0||entry.bytes<=limit)&&this.channel.bufferedAmount+entry.bytes<=LIMITS.queue,"Backpressure or message limit");
        this.channel.send(entry.wire);
        this.#outFrames.shift();this.#outBytes-=entry.bytes;
      }
    }catch(e){if(!this.closed)this.close(e?.message||"Outbound authorization failed")}
    finally{this.#outRunning=false}
  }
  setDiscoveryHandler(handler) {
    requireThat(this.ready&&!this.closed&&typeof handler==="function"&&!this.discoveryHandler,"Discovery handler not allowed");
    this.discoveryHandler=handler;
  }
  sendDiscovery(payload) {
    requireThat(this.ready&&!this.closed&&typeof payload==="string"&&enc.encode(payload).length<=3000,"Discovery send not allowed");
    requireThat(this.discoverySent<256,"Discovery send budget");this.discoverySent++;
    try{this.send("DISCOVERY",randomNonce(),payload)}catch(e){this.close(e.message);throw e}
  }
  receive(wire) {
    const f=parseFrame(wire,this.session,this.rx+1);
    this.rx++;
    if(!this.helloReceived){
      requireThat(f.type==="HELLO","Expected HELLO");
      this.helloReceived=true;this.onHandshake("hello-received");
      this.start();this.maybeReady();return;
    }
    requireThat(this.ready && f.type!=="HELLO","Invalid channel state");
    if(!this.#inbound){this.#dispatch(f);return}
    const bytes=enc.encode(wire).length;
    requireThat(this.#frames.length<INBOUND_AUTH_LIMITS.frames&&this.#bytes+bytes<=INBOUND_AUTH_LIMITS.bytes,"Inbound authorization queue limit");
    this.#frames.push({f,bytes});this.#bytes+=bytes;
    if(!this.#running){this.#running=true;void this.#drain()}
  }
  async #drain(){
    try{
      while(!this.closed&&this.#frames.length){
        const entry=this.#frames[0];
        let timer;
        try{
          const decision=await Promise.race([
            new Promise((_,reject)=>{
              this.#cancel=()=>reject(Error("Inbound authorization cancelled"));
              timer=setTimeout(()=>reject(Error("Inbound authorization timeout")),this.#inbound.timeoutMs);
            }),
            Promise.resolve().then(()=>this.closed?false:this.#inbound.check())
          ]);
          if(this.closed)return;
          requireThat(decision===true,"Inbound authorization denied");
        }finally{clearTimeout(timer);this.#cancel=null}
        if(this.closed)return;
        this.#frames.shift();this.#bytes-=entry.bytes;
        this.#dispatch(entry.f);
      }
    }catch(e){if(!this.closed)this.close(e.message||"Inbound authorization failed")}
    finally{this.#running=false}
  }
  #dispatch(f){
    if(f.type==="DISCOVERY"){
      requireThat(this.discoveryHandler&&++this.discoveryReceived<=256&&this.discoveryPending<16,"Discovery unavailable or budget exceeded");
      this.discoveryPending++;
      this.discoveryQueue=this.discoveryQueue.then(async()=>{if(!this.closed)await this.discoveryHandler(f.payload)})
        .catch(e=>this.close("Discovery protocol failure")).finally(()=>this.discoveryPending--);
      return;
    }
    if(f.type==="PING"){
      requireThat(++this.receivedPings<=LIMITS.samples,"Receive sample limit");
      this.send("PONG",f.nonce);return;
    }
    requireThat(f.type==="PONG" && this.pending && f.nonce===this.pending.nonce,"Unexpected PONG");
    const p=this.pending;this.pending=null;clearTimeout(p.timer);
    const elapsed=performance.now()-p.start;
    this.samples.push(elapsed);p.resolve(elapsed);this.onSample(elapsed,this.samples.length);
  }
  ping() {
    requireThat(this.ready && !this.closed && !this.pending && this.samples.length<LIMITS.samples,"Ping not allowed");
    return new Promise((resolve,reject)=>{
      const nonce=randomNonce();
      this.pending={nonce,start:performance.now(),resolve,reject,timer:setTimeout(()=>this.close("Ping timeout"),LIMITS.pingMs)};
      try{this.send("PING",nonce)}catch(e){this.close(e.message)}
    });
  }
  close(reason="Closed") {
    if(this.closed)return;
    this.closed=true;this.ready=false;this.discoveryHandler=null;clearTimeout(this.helloTimer);clearInterval(this.openPoll);
    this.#frames=[];this.#bytes=0;this.#cancel?.();
    this.#outFrames=[];this.#outBytes=0;this.#outCancel?.();
    if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(Error(reason));this.pending=null}
    for(const [n,fn] of [["open",this.onOpen],["message",this.onMessage],["close",this.onClose],["error",this.onError]])this.channel.removeEventListener(n,fn);
    try{this.channel.close()}catch{}
    this.onStatus(reason);
  }
}
function waitForIce(pc) {
  if(pc.iceGatheringState==="complete")return Promise.resolve();
  return new Promise((resolve,reject)=>{
    let timer;
    function done(error){clearTimeout(timer);pc.removeEventListener("icegatheringstatechange",change);pc.removeEventListener("connectionstatechange",change);error?reject(error):resolve()}
    function change(){if(pc.iceGatheringState==="complete")done();else if(["closed","failed"].includes(pc.connectionState))done(Error("ICE aborted"))}
    timer=setTimeout(()=>done(Error("ICE gathering timeout")),LIMITS.setupMs);
    pc.addEventListener("icegatheringstatechange",change);pc.addEventListener("connectionstatechange",change);change();
  });
}
export class PeerLab {
  #inbound;#outbound;
  constructor(identity, peerId, {iceServers=[], iceTransportPolicy="all", onStatus=()=>{}, onSample=()=>{}, disconnectGraceMs=LIMITS.disconnectGraceMs, pcFactory=config=>new RTCPeerConnection(config),inboundAuthorization=null,outboundAuthorization=null}={}) {
    this.#inbound=inboundConfig(inboundAuthorization);this.#outbound=outboundConfig(outboundAuthorization);
    requireThat(PEER.test(peerId)&&peerId!==identity.peerId,"Pin other peer's fingerprint");
    this.identity=identity;this.peerId=peerId;this.onStatus=onStatus;this.onSample=onSample;this.guard=new ReplayGuard();
    this.pc=pcFactory({iceServers,iceTransportPolicy});this.state="new";this.startedAt=performance.now();this.readyAt=null;this.session=null;this.offerDigest=null;this.channel=null;this.protocol=null;this.verified=false;this.closed=false;
    requireThat(Number.isInteger(disconnectGraceMs)&&disconnectGraceMs>=1&&disconnectGraceMs<=10000,"Invalid disconnect grace");
    this.disconnectGraceMs=disconnectGraceMs;this.disconnectTimer=null;this.events=[];this.closeReason=null;
    this.onConnection=()=>this.connectionChanged();
    this.onIce=()=>this.record("ice");
    this.pc.addEventListener("connectionstatechange",this.onConnection);
    this.pc.addEventListener("iceconnectionstatechange",this.onIce);
    this.pc.addEventListener("icegatheringstatechange",this.onIce);
    this.record("created");
    this.pc.addEventListener("datachannel",e=>{
      if(this.channel||this.role!=="answer"||e.channel.label!=="synapse-p1"||!e.channel.ordered||e.channel.maxRetransmits!==null||e.channel.maxPacketLifeTime!==null){e.channel.close();this.close("Unexpected channel");return}
      this.attach(e.channel);
    });
  }
  record(event){
    // Fixed state names only, never SDP, candidate addresses or peer IDs.
    const allowed=(v,values)=>values.includes(v)?v:null;
    this.events.push({event,ms:Math.round(performance.now()-this.startedAt),
      connection:allowed(this.pc.connectionState,["new","connecting","connected","disconnected","failed","closed"]),
      ice:allowed(this.pc.iceConnectionState,["new","checking","connected","completed","disconnected","failed","closed"]),
      gathering:allowed(this.pc.iceGatheringState,["new","gathering","complete"]),
      channel:allowed(this.channel?.readyState,["connecting","open","closing","closed"])});
    if(this.events.length>32)this.events.shift();
  }
  diagnostics(){return {state:this.state,closeReason:this.closeReason,events:this.events.map(e=>({...e}))}}
  connectionChanged(){
    if(this.closed)return;
    this.record("connection");
    const state=this.pc.connectionState;
    if(state==="failed"||state==="closed"){this.close("Peer "+state);return}
    if(state==="disconnected"){
      if(this.disconnectTimer===null)this.disconnectTimer=setTimeout(()=>{
        this.disconnectTimer=null;
        if(!this.closed&&this.pc.connectionState==="disconnected")this.close("Peer disconnect grace expired");
      },this.disconnectGraceMs);
    }else{clearTimeout(this.disconnectTimer);this.disconnectTimer=null}
  }
  attach(c){this.channel=c;this.record("channel-attached");this.activate()}
  activate(){
    if(!this.verified||!this.channel||this.protocol||this.closed)return;
    this.protocol=new LabChannel(this.channel,this.session,{inboundAuthorization:this.#inbound,outboundAuthorization:this.#outbound,initiator:this.role==="offer",onHandshake:event=>this.record(event),maxMessage:()=>this.pc.sctp?.maxMessageSize??LIMITS.frame,onSample:this.onSample,onStatus:s=>{
      if(s==="ready"){this.state="ready";this.record("authenticated-ready");this.readyAt=performance.now();clearTimeout(this.setupTimer);this.onStatus(s)}else this.close(s);
    }});
    authenticatedBindings.set(this.protocol,Object.freeze({local:this.identity.peerId,peerId:this.peerId}));
  }
  ensureLive(){requireThat(!this.closed,"Session closed")}
  async makeWire(role,sdp,offerDigest){
    const now=Date.now();
    return signSignal(this.identity,{role,sessionId:this.session,senderPeerId:this.identity.peerId,recipientPeerId:this.peerId,issuedAtUtc:new Date(now).toISOString(),expiresAtUtc:new Date(now+300000).toISOString(),nonce:randomNonce(),offerDigest,sdp},now);
  }
  async offer(){
    try{
      requireThat(this.state==="new"&&!this.closed,"Invalid offer state");
      this.state="making-offer";this.role="offer";this.session=randomNonce();
      this.attach(this.pc.createDataChannel("synapse-p1",{ordered:true}));
      await this.pc.setLocalDescription(await this.pc.createOffer());await waitForIce(this.pc);this.ensureLive();
      const wire=await this.makeWire("offer",this.pc.localDescription.sdp,"");
      this.offerDigest=await digest(signedBytes(JSON.parse(wire).body));this.ensureLive();this.state="waiting-answer";this.onStatus(this.state);
      // Human copy/paste has a distinct bounded wait; signature expires in five minutes.
      this.setupTimer=setTimeout(()=>this.close("Signaling expired"),300000);return wire;
    }catch(e){this.close(e.message);throw e}
  }
  async answer(wire){
    try{
      requireThat(this.state==="new"&&!this.closed,"Invalid answer state");this.state="verifying-offer";this.role="answer";
      const v=await verifySignal(wire,{peerId:this.peerId,localPeerId:this.identity.peerId,role:"offer"},this.guard);this.ensureLive();
      this.session=v.body.sessionId;this.offerDigest=v.digest;
      await this.pc.setRemoteDescription({type:"offer",sdp:v.body.sdp});
      await this.pc.setLocalDescription(await this.pc.createAnswer());await waitForIce(this.pc);this.ensureLive();
      const response=await this.makeWire("answer",this.pc.localDescription.sdp,this.offerDigest);this.ensureLive();this.verified=true;this.state="answer-created";
      this.setupTimer=setTimeout(()=>this.close("Connection setup timeout"),300000);this.onStatus(this.state);this.activate();return response;
    }catch(e){this.close(e.message);throw e}
  }
  async accept(wire){
    try{
      requireThat(this.state==="waiting-answer"&&!this.closed,"Invalid accept state");this.state="verifying-answer";
      const v=await verifySignal(wire,{peerId:this.peerId,localPeerId:this.identity.peerId,role:"answer",sessionId:this.session,offerDigest:this.offerDigest},this.guard);this.ensureLive();
      clearTimeout(this.setupTimer);
      // Signature and pinned peer are verified before installing channel listeners.
      // Install before setRemoteDescription can trigger early open/message events.
      this.verified=true;this.state="connecting";
      this.setupTimer=setTimeout(()=>this.close("Connection setup timeout"),LIMITS.setupMs);
      this.onStatus(this.state);this.activate();
      await this.pc.setRemoteDescription({type:"answer",sdp:v.body.sdp});this.ensureLive();
    }catch(e){this.close(e.message);throw e}
  }
  ping(){requireThat(this.protocol&&this.state==="ready","Not authenticated and ready");return this.protocol.ping()}
  async stats(){
    const report=await this.pc.getStats();const pairs=[...report.values()].filter(x=>x.type==="transport"&&x.selectedCandidatePairId);
    const pair=pairs.length?report.get(pairs[0].selectedCandidatePairId):undefined;
    return {localCandidateType:pair?report.get(pair.localCandidateId)?.candidateType??null:null,remoteCandidateType:pair?report.get(pair.remoteCandidateId)?.candidateType??null:null,setupElapsedMs:this.readyAt===null?null:this.readyAt-this.startedAt,transportBytesSent:pair?.bytesSent??null,transportBytesReceived:pair?.bytesReceived??null,samples:this.protocol?.samples.slice()??[]};
  }
  close(reason="Closed"){
    if(this.closed)return;
    this.closed=true;this.state="closed";this.closeReason=reason;this.record("closing");clearTimeout(this.setupTimer);clearTimeout(this.disconnectTimer);this.disconnectTimer=null;
    this.pc.removeEventListener("connectionstatechange",this.onConnection);this.pc.removeEventListener("iceconnectionstatechange",this.onIce);this.pc.removeEventListener("icegatheringstatechange",this.onIce);
    if(this.protocol)this.protocol.close(reason);else try{this.channel?.close()}catch{}
    try{this.pc.close()}catch{}this.onStatus(reason);
  }
}
