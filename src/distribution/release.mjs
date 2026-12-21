// R5 lab: signed UTF-8 application artifacts. Verification does not execute files.
import {digest,encode64,decode64} from "../identity/identity.mjs";
import {check,exact,validId} from "../discovery/contacts.mjs";
const enc=new TextEncoder(),alg={name:"ECDSA",hash:"SHA-256"};
export const RELEASE_LIMITS=Object.freeze({files:64,fileBytes:262144,totalBytes:1048576,wireBytes:8388608});
const fields=["v","networkId","protocol","sequence","signer","files"];
function validPath(path){
 return typeof path==="string"&&path.length<=160&&path.split("/").every(p=>/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(p)&&!p.endsWith("."));
}
function validCounter(n){return Number.isSafeInteger(n)&&n>=1}
function manifestBytes(b){
 return enc.encode(JSON.stringify(["synapse/release/v1",b.v,b.networkId,b.protocol,b.sequence,b.signer,b.files.map(f=>[f.path,f.bytes,f.hash])]));
}
function validate(b){
 check(exact(b,fields)&&b.v===1&&validCounter(b.protocol)&&validCounter(b.sequence),"Invalid release manifest");
 validId(b.networkId);validId(b.signer);
 check(Array.isArray(b.files)&&b.files.length>=1&&b.files.length<=RELEASE_LIMITS.files,"File count");
 let previous="",total=0;
 for(const f of b.files){
  check(exact(f,["path","bytes","hash"])&&validPath(f.path)&&f.path>previous,"Invalid or duplicate release path");
  check(Number.isSafeInteger(f.bytes)&&f.bytes>=0&&f.bytes<=RELEASE_LIMITS.fileBytes,"File size");
  validId(f.hash);total+=f.bytes;previous=f.path;
 }
 check(total<=RELEASE_LIMITS.totalBytes,"Release size");
}
function textBytes(value){check(typeof value==="string"&&value.length<=RELEASE_LIMITS.fileBytes,"Invalid release file");const b=enc.encode(value);check(b.length<=RELEASE_LIMITS.fileBytes,"File size");check(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(b)===value,"Invalid UTF-8 release text");return b}
export async function createRelease(identity,{networkId,protocol,sequence,files}){
 check(files instanceof Map&&files.size>=1&&files.size<=RELEASE_LIMITS.files,"File count");
 const descriptors=[],entries=[];let total=0;
 for(const [path,text] of [...files].sort(([a],[b])=>a<b?-1:a>b?1:0)){
  check(validPath(path),"Invalid release path");
  const bytes=textBytes(text);total+=bytes.length;check(total<=RELEASE_LIMITS.totalBytes,"Release size");
  descriptors.push({path,bytes:bytes.length,hash:await digest(bytes)});entries.push([path,text]);
 }
 const body={v:1,networkId,protocol,sequence,signer:identity.peerId,files:descriptors};validate(body);
 const canonical=manifestBytes(body),signature=encode64(await crypto.subtle.sign(alg,identity.privateKey,canonical));
 const wire=JSON.stringify({body,spki:identity.spki,signature,files:entries});
 check(enc.encode(wire).length<=RELEASE_LIMITS.wireBytes,"Release wire size");
 return {wire,manifestId:await digest(canonical)};
}
// Policy and pins come from a separate trusted source, never the downloaded bundle.
export async function verifyRelease(wire,trust){
 check(exact(trust,["networkId","signer","protocol","minSequence","manifestId"])&&validCounter(trust.protocol)&&validCounter(trust.minSequence),"Independent release policy required");
 validId(trust.networkId);validId(trust.signer);validId(trust.manifestId);
 const policy={...trust};
 check(typeof wire==="string"&&wire.length<=RELEASE_LIMITS.wireBytes&&enc.encode(wire).length<=RELEASE_LIMITS.wireBytes,"Release wire size");
 const e=JSON.parse(wire);check(exact(e,["body","spki","signature","files"]),"Invalid release envelope");
 const b=e.body;validate(b);
 check(b.networkId===policy.networkId&&b.signer===policy.signer,"Untrusted release lineage or signer");
 check(b.protocol===policy.protocol,"Incompatible protocol");check(b.sequence>=policy.minSequence,"Release rollback");
 const canonical=manifestBytes(b),spki=decode64(e.spki,91);
 check(await digest(spki)===policy.signer,"Release key mismatch");
 const key=await crypto.subtle.importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 check(await crypto.subtle.verify(alg,key,decode64(e.signature,64),canonical),"Invalid release signature");
 check(await digest(canonical)===policy.manifestId,"Unexpected release manifest");
 check(Array.isArray(e.files)&&e.files.length===b.files.length,"Incomplete release");
 const files=new Map();
 for(let i=0;i<b.files.length;i++){
  const f=b.files[i],item=e.files[i];
  check(Array.isArray(item)&&item.length===2&&item[0]===f.path,"Unexpected release file");
  const bytes=textBytes(item[1]);check(bytes.length===f.bytes&&await digest(bytes)===f.hash,"Corrupt release file");
  files.set(f.path,item[1]);
 }
 return {manifestId:policy.manifestId,sequence:b.sequence,protocol:b.protocol,files};
}
