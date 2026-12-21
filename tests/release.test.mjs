import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {readFile} from "node:fs/promises";
import {createIdentity,randomNonce,digest} from "../src/identity/identity.mjs";
import {createRelease,verifyRelease,RELEASE_LIMITS} from "../src/distribution/release.mjs";
const signer=await createIdentity(),other=await createIdentity();
const networkId=await digest(new TextEncoder().encode("synthetic network"));
const files=new Map([["index.html","<h1>Synapse</h1>"],["src/main.mjs","export const version=2;"]]);
const params={networkId,protocol:1,sequence:2,files};
const release=await createRelease(signer,params);
const policy={networkId,signer:signer.peerId,protocol:1,minSequence:2,manifestId:release.manifestId};
test("signed release reproduces exact pinned application files",async()=>{
 const v=await verifyRelease(release.wire,policy);assert.deepEqual(v.files,files);assert.equal(v.sequence,2);
});
test("tampered file, missing file and forged signature fail closed",async()=>{
 let e=JSON.parse(release.wire);e.files[0][1]+="!";await assert.rejects(verifyRelease(JSON.stringify(e),policy),/Corrupt/);
 e=JSON.parse(release.wire);e.files.pop();await assert.rejects(verifyRelease(JSON.stringify(e),policy),/Incomplete/);
 e=JSON.parse(release.wire);e.signature=e.signature.replace(/^./,c=>c==="A"?"B":"A");await assert.rejects(verifyRelease(JSON.stringify(e),policy),/signature/);
});
test("rollback, wrong signer, incompatible protocol and unpinned release fail closed",async()=>{
 const older=await createRelease(signer,{...params,sequence:1});
 await assert.rejects(verifyRelease(older.wire,{...policy,manifestId:older.manifestId}),/rollback/);
 const wrong=await createRelease(other,params);await assert.rejects(verifyRelease(wrong.wire,policy),/Untrusted/);
 await assert.rejects(verifyRelease(release.wire,{...policy,protocol:2}),/Incompatible/);
 const equiv=await createRelease(signer,{...params,files:new Map([["index.html","different"]])});
 await assert.rejects(verifyRelease(equiv.wire,policy),/Unexpected release manifest/);
 await assert.rejects(verifyRelease(release.wire,null),/policy/);
});
test("unsafe paths and size limits fail closed",async()=>{
 for(const path of ["../escape","/absolute","a/../b","a\\b","a//b"]){
  await assert.rejects(createRelease(signer,{...params,files:new Map([[path,"x"]])}),/path/);
 }
 await assert.rejects(createRelease(signer,{...params,files:new Map([["a","x".repeat(RELEASE_LIMITS.fileBytes+1)]])}),/file|size/i);
 await assert.rejects(verifyRelease("x".repeat(RELEASE_LIMITS.wireBytes+1),policy),/size/);
});
async function serve(wire,t){
 const server=createServer((req,res)=>{if(req.url!=="/release"){res.writeHead(404).end();return}res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(wire)});
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const url="http://127.0.0.1:"+server.address().port+"/release";
 const stop=async()=>{if(server.listening){server.closeAllConnections();await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))}};
 t.after(stop);return {url,stop};
}
test("R5 alternate origin delivers exact lab application artifacts after primary shutdown",async t=>{
 const paths=["lab/webrtc/index.html","lab/webrtc/style.css","lab/webrtc/app.mjs","src/identity/identity.mjs","src/transport/session.mjs","src/transport/benchmark.mjs"];
 const actual=new Map();for(const path of paths)actual.set(path,await readFile(new URL("../"+path,import.meta.url),"utf8"));
 const pack=await createRelease(signer,{...params,files:actual});
 const trust={...policy,manifestId:pack.manifestId};
 const primary=await serve(pack.wire,t),alternate=await serve(pack.wire,t);
 assert.notEqual(primary.url,alternate.url);
 const get=async url=>{const res=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(5000)});assert.ok(res.ok);return verifyRelease(await res.text(),trust)};
 assert.deepEqual((await get(primary.url)).files,actual);
 await primary.stop();await assert.rejects(get(primary.url));
 const restored=await get(alternate.url);assert.deepEqual(restored.files,actual);
 console.log(JSON.stringify({case:"R5-artifact-delivery",physicalHosts:1,origins:2,primaryStopped:true,alternateVerified:true,files:actual.size,manifestId:pack.manifestId,executed:false}));
});
test("release creation rejects malformed Unicode text",async()=>{for(const value of [String.fromCharCode(0xd800),String.fromCharCode(0xdc00)])await assert.rejects(createRelease(signer,{...params,files:new Map([["index.html",value]])}),/Invalid UTF-8 release text/)});
test("release round trip preserves valid Unicode and leading BOM",async()=>{const files=new Map([["index.html","\uFEFFسلام 🌐 \uFFFD"],["empty.txt",""]]);const r=await createRelease(signer,{...params,files});const result=await verifyRelease(r.wire,{...policy,manifestId:r.manifestId});assert.deepEqual(result.files,files)});
test("release verification rejects malformed Unicode text",async()=>{const r=await createRelease(signer,{...params,files:new Map([["index.html","\uFFFD"]])});const envelope=JSON.parse(r.wire);envelope.files[0][1]=String.fromCharCode(0xd800);await assert.rejects(verifyRelease(JSON.stringify(envelope),{...policy,manifestId:r.manifestId}),/Invalid UTF-8 release text/)});
