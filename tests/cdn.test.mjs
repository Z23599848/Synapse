import test from "node:test";
import assert from "node:assert/strict";
import {planPlacement} from "../src/cdn/placement.mjs";
const now=100000,bytes=1000000;
const p=(id,rttMs,overrides={})=>({id,rttMs,observedAt:now,samples:5,mbps:100,uptime:1,freeBytes:bytes,consent:true,reachable:true,verified:true,...overrides});
test("RTT versus adaptive bandwidth-aware ranking",()=>{
 const peers=[p("near-slow",5,{mbps:1}),p("medium-fast",20),p("far-fast",40)];
 assert.deepEqual(planPlacement(peers,{now,bytes,mode:"rtt"}).selected,["near-slow","medium-fast"]);
 assert.deepEqual(planPlacement(peers,{now,bytes}).selected,["medium-fast","far-fast"]);
});
test("churn retains verified source and plans replacement",()=>{
 let peers=[p("A",10),p("B",12),p("C",20,{verified:false})];
 const before=planPlacement(peers,{now,bytes});assert.deepEqual(before.selected,["A","B"]);assert.equal(before.deficit,0);
 peers=peers.map(x=>x.id==="A"?{...x,reachable:false}:x);
 const after=planPlacement(peers,{now,bytes,previous:before.selected});
 assert.deepEqual(after.selected,["B","C"]);assert.deepEqual(after.sources,["B"]);assert.deepEqual(after.copyTo,["C"]);assert.equal(after.deficit,1);
 const confirmed=planPlacement(peers.map(x=>x.id==="C"?{...x,verified:true}:x),{now,bytes,previous:after.selected});assert.equal(confirmed.deficit,0);
 console.log(JSON.stringify({case:"G4-churn-simulation",before:before.selected,after:after.selected,verifiedBeforeCopy:after.verifiedSelected,verifiedAfterCopy:confirmed.verifiedSelected,simulated:true}));
});
test("no source, stale, opt-out, capacity and sample limits",()=>{
 const peers=[p("A",1,{verified:false}),p("B",1,{observedAt:now-30001}),p("C",1,{consent:false}),p("D",1,{verified:false,freeBytes:0}),p("E",1,{samples:2})];
 const result=planPlacement(peers,{now,bytes});assert.deepEqual(result.selected,["A"]);assert.equal(result.available,false);assert.deepEqual(result.copyTo,[]);assert.equal(result.deficit,2);
});
test("incumbent stability never overrides withdrawal",()=>{
 const peers=[p("A",10),p("B",12),p("C",11.5)];
 assert.deepEqual(planPlacement(peers,{now,bytes,mode:"rtt",previous:["A","B"]}).selected,["A","B"]);
 assert.deepEqual(planPlacement(peers.map(x=>x.id==="B"?{...x,consent:false}:x),{now,bytes,mode:"rtt",previous:["A","B"]}).selected,["A","C"]);
});
test("duplicate IDs and invalid input are rejected",()=>{
 assert.throws(()=>planPlacement([p("A",1),p("A",2)],{now,bytes}),/duplicate/);
 assert.throws(()=>planPlacement(Array.from({length:65},(_,i)=>p("P"+i,1)),{now,bytes}),/cap/);
 assert.throws(()=>planPlacement([],{now,bytes:0}),/Invalid/);
});
test("prior placement rejects sparse history",()=>{assert.throws(()=>planPlacement([p("A",1)],{now,bytes,previous:Array(1)}),/Invalid prior placement/)});
test("prior placement rejects a hole alongside a valid incumbent",()=>{assert.throws(()=>planPlacement([p("A",1)],{now,bytes,previous:["A",,]}),/Invalid prior placement/);assert.deepEqual(planPlacement([p("A",1)],{now,bytes,previous:["A"]}).selected,["A"])});
