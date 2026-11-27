// R9 lab: authorization primitive, not a network transport. Never gossip the grant.
import {digest,encode64,decode64,randomNonce,ReplayGuard,PersistentReplayGuard} from "../identity/identity.mjs";
import {check,exact,validId} from "./contacts.mjs";
import {verifyRoute} from "./routes.mjs";
const enc=new TextEncoder(),alg={name:"ECDSA",hash:"SHA-256"};
const REQUEST=["v","networkId","requester","target","role","routeHash","endpoint","nonce","issued","expires"];
const GRANT=["v","issuer","requestHash","role","token","issued","expires"];
export const CAP_LIMITS=Object.freeze({ttl:15000,wire:2048,replay:64});
const bytes=(domain,fields,b)=>enc.encode(JSON.stringify([domain,...fields.map(k=>b[k])]));
const reqBytes=b=>bytes("synapse/p1/cap-request/v1",REQUEST,b);
const grantBytes=b=>bytes("synapse/p1/cap-grant/v1",GRANT,b);
function lifetime(b,now){check(Number.isFinite(now)&&Number.isSafeInteger(b.issued)&&Number.isSafeInteger(b.expires)&&b.issued<=now+5000&&b.expires>now&&b.expires>b.issued&&b.expires-b.issued<=CAP_LIMITS.ttl,"Expired or invalid capability lifetime")}
function envelope(wire,fields){
 check(typeof wire==="string"&&wire.length<=CAP_LIMITS.wire&&enc.encode(wire).length<=CAP_LIMITS.wire,"Capability wire cap");
 const e=JSON.parse(wire);check(exact(e,["body","spki","signature"])&&exact(e.body,fields)&&e.body.v===1,"Invalid capability fields");return e;
}
async function signed(identity,body,canonical){
 const wire=JSON.stringify({body,spki:identity.spki,signature:encode64(await crypto.subtle.sign(alg,identity.privateKey,canonical(body)))});
 check(enc.encode(wire).length<=CAP_LIMITS.wire,"Capability wire cap");return wire;
}
async function signature(e,id,canonical){
 const spki=decode64(e.spki,91);check(await digest(spki)===id,"Capability key mismatch");
 const key=await crypto.subtle.importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 check(await crypto.subtle.verify(alg,key,decode64(e.signature,64),canonical(e.body)),"Invalid capability signature");
}
function allowed(policy,b){check(typeof policy==="function"&&policy(Object.freeze({...b}))===true,"Capability authorization denied")}
async function boundRoute(b,routeWire,now){
 for(const x of [b.networkId,b.requester,b.target,b.routeHash])validId(x);
 check(b.requester!==b.target&&["offer","answer"].includes(b.role),"Invalid capability parties or role");decode64(b.nonce,16);lifetime(b,now);
 const route=await verifyRoute(routeWire,b.networkId,now);
 check(route.body.peerId===(b.role==="offer"?b.target:b.requester)&&route.hash===b.routeHash&&route.body.endpoints.includes(b.endpoint)&&b.expires<=route.body.expires,"Capability route mismatch");
 return route;
}
export function capabilityReplay(){return new ReplayGuard(CAP_LIMITS.replay)}
function checkedReplay(replay,networkId,principal,purpose){
 check(replay instanceof ReplayGuard||replay instanceof PersistentReplayGuard,"Capability replay guard required");
 if(replay instanceof PersistentReplayGuard)replay.assertScope(networkId,principal,purpose);
}
export async function createCapabilityRequest(identity,routeWire,{networkId,target,endpoint,role="offer",allow=()=>false,now,clock=Date.now}){
 const readTime=now===undefined?clock:()=>now;now=readTime();
 const route=await verifyRoute(routeWire,networkId,now);
 const b={v:1,networkId,requester:identity.peerId,target,role,routeHash:route.hash,endpoint,nonce:randomNonce(),issued:now,expires:Math.min(now+CAP_LIMITS.ttl,route.body.expires)};
 await boundRoute(b,routeWire,now);allowed(allow,b);
 const wire=await signed(identity,b,reqBytes);lifetime(b,readTime());allowed(allow,b);return wire;
}
async function verifiedRequest(wire,routeWire,now){
 const e=envelope(wire,REQUEST),b=e.body;await boundRoute(b,routeWire,now);await signature(e,b.requester,reqBytes);return b;
}
// mint must return a fresh token for the signed request role from an independently approved provider.
export async function issueCapability(issuer,requestWire,routeWire,{allow=()=>false,mint,replay,clock=Date.now}={}){
 const now=clock(),b=await verifiedRequest(requestWire,routeWire,now);allowed(allow,b);
 checkedReplay(replay,b.networkId,issuer.peerId,"issuer");check(typeof mint==="function","Issuer mint required");
 const verifiedAt=clock();lifetime(b,verifiedAt);allowed(allow,b);
 await replay.consume(b.requester,b.nonce,b.expires,verifiedAt);
 lifetime(b,clock());allowed(allow,b);
 const token=await mint(Object.freeze({...b}));decode64(token,32);
 const issued=clock();await boundRoute(b,routeWire,issued);allowed(allow,b);
 const g={v:1,issuer:issuer.peerId,requestHash:await digest(reqBytes(b)),role:b.role,token,issued,expires:Math.min(issued+CAP_LIMITS.ttl,b.expires)};
 const wire=await signed(issuer,g,grantBytes);lifetime(g,clock());allowed(allow,b);return wire;
}
export async function redeemCapability(grantWire,requestWire,routeWire,{issuer,requester,allow=()=>false,replay,now,clock=Date.now}={}){
 const readTime=now===undefined?clock:()=>now;now=readTime();
 validId(issuer);validId(requester);
 const b=await verifiedRequest(requestWire,routeWire,now);check(b.requester===requester,"Wrong capability recipient");allowed(allow,b);
 const e=envelope(grantWire,GRANT),g=e.body;
 check(g.issuer===issuer&&g.role===b.role&&g.requestHash===await digest(reqBytes(b)),"Capability grant binding mismatch");
 lifetime(g,now);check(g.expires<=b.expires&&g.issued>=b.issued,"Capability grant lifetime mismatch");decode64(g.token,32);
 await signature(e,issuer,grantBytes);allowed(allow,b);
 checkedReplay(replay,b.networkId,requester,"redeemer");const verifiedAt=readTime();lifetime(b,verifiedAt);lifetime(g,verifiedAt);await replay.consume(issuer,b.nonce,g.expires,verifiedAt);
 const committedAt=readTime();lifetime(b,committedAt);lifetime(g,committedAt);allowed(allow,b);
 return {url:b.endpoint,token:g.token};
}
