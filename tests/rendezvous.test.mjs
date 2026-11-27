import test from "node:test";
import assert from "node:assert/strict";
import {createMailbox} from "./support/rendezvous-mailbox.mjs";
import {offerViaMailbox,answerViaMailbox,selectMailbox} from "../src/discovery/rendezvous.mjs";
async function send(c,action,wire=""){return fetch(c.url,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+c.token},body:JSON.stringify({action,wire})})}
test("one-shot role isolation, ordering and replay rejection",async t=>{
 const m=await createMailbox({origins:[]});t.after(m.close);
 assert.equal((await send({...m.offer,token:"x".repeat(43)},"offer","x")).status,403);
 assert.equal((await send(m.answer,"offer","x")).status,403);
 assert.equal((await send(m.answer,"answer","x")).status,409);
 assert.equal((await send(m.answer,"take-offer")).status,204);
 assert.equal((await send(m.offer,"offer","synthetic offer")).status,204);
 assert.equal((await send(m.offer,"offer","duplicate")).status,409);
 assert.equal(await (await send(m.answer,"take-offer")).text(),"synthetic offer");
 assert.equal((await send(m.answer,"take-offer")).status,409);
 assert.equal((await send(m.answer,"answer","synthetic answer")).status,204);
 assert.equal(await (await send(m.offer,"take-answer")).text(),"synthetic answer");
 assert.equal((await send(m.offer,"take-answer")).status,409);
});
test("expired mailbox rejects requests",async t=>{
 const m=await createMailbox({origins:[],ttlMs:1});t.after(m.close);await new Promise(r=>setTimeout(r,15));
 assert.equal((await send(m.offer,"offer","x")).status,410);
});
test("client requires consent and fails closed on missing route",async t=>{
 const m=await createMailbox({origins:[]});await m.close();
 const fake=()=>({closed:false,async offer(){return "synthetic"},close(){this.closed=true}});
 let peer=fake();await assert.rejects(offerViaMailbox(peer,m.offer),/consent/);assert.equal(peer.closed,true);
 peer=fake();await assert.rejects(offerViaMailbox(peer,m.offer,{allow:()=>true}));assert.equal(peer.closed,true);
 peer=fake();await assert.rejects(answerViaMailbox(peer,m.answer,{allow:()=>true}));assert.equal(peer.closed,true);
});
test("automated signaling transfers only via mailbox and fails on invalid token",async t=>{
 const m=await createMailbox({origins:[]});t.after(m.close);
 const a={state:"new",async offer(){return "signed offer fixture"},async accept(w){assert.equal(w,"signed answer fixture");this.state="ready"},close(){this.closed=true}};
 const b={state:"new",async answer(w){assert.equal(w,"signed offer fixture");this.state="ready";return "signed answer fixture"},close(){this.closed=true}};
 await Promise.all([offerViaMailbox(a,m.offer,{allow:()=>true}),answerViaMailbox(b,m.answer,{allow:()=>true})]);
 assert.equal(a.state,"ready");assert.equal(b.state,"ready");
 const bad={...a,closed:false};await assert.rejects(offerViaMailbox(bad,{...m.offer,token:"z".repeat(43)},{allow:()=>true}),/403/);assert.equal(bad.closed,true);
});

test("route selection skips offline and expired routes without sending SDP",async t=>{
 const offline=await createMailbox({origins:[]}),expired=await createMailbox({origins:[],ttlMs:1}),live=await createMailbox({origins:[]});
 await offline.close();t.after(expired.close);t.after(live.close);await new Promise(r=>setTimeout(r,15));
 const a=await selectMailbox([offline.offer,expired.offer,live.offer],{allow:()=>true});
 const b=await selectMailbox([offline.answer,expired.answer,live.answer],{allow:()=>true});
 assert.equal(a.index,2);assert.equal(b.index,2);assert.deepEqual(a.attempts,[{index:0,status:"unreachable"},{index:1,status:"unavailable"},{index:2,status:"available"}]);
 assert.equal(live.stats().offerSent,false);assert.equal(live.stats().answerSent,false);
});
test("route selection stops on authorization failure and rejects missing trust or consent",async t=>{
 const a=await createMailbox({origins:[]}),b=await createMailbox({origins:[]});t.after(a.close);t.after(b.close);
 await assert.rejects(selectMailbox([{...a.offer,token:"x".repeat(43)},b.offer],{allow:()=>true}),/403/);
 assert.equal(b.stats().requests,0);
 await assert.rejects(selectMailbox([a.offer]),/consent/);
 await assert.rejects(selectMailbox([a.offer,a.offer],{allow:()=>true}),/Duplicate/);
 await assert.rejects(selectMailbox([],{allow:()=>true}),/budget/);
});
test("all unavailable routes fail explicitly",async()=>{
 const a=await createMailbox({origins:[]});await a.close();
 await assert.rejects(selectMailbox([a.offer],{allow:()=>true}),/No reachable trusted mailbox/);
});
