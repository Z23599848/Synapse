import test from "node:test";
import assert from "node:assert/strict";
import {summarize,iceConfig,measure} from "../src/transport/benchmark.mjs";
test("median and nearest-rank p95",()=>{assert.deepEqual(summarize([4,1,3,2]),{count:4,minMs:1,medianMs:2.5,p95Ms:4,maxMs:4});assert.equal(summarize([]).count,0);assert.throws(()=>summarize([NaN]))});
test("explicit network config and no default provider",()=>{assert.deepEqual(iceConfig("host"),{iceServers:[],iceTransportPolicy:"all"});assert.equal(iceConfig("stun","stun:example.test").iceServers[0].urls,"stun:example.test");assert.equal(iceConfig("turn","turns:example.test","u","p").iceTransportPolicy,"relay");assert.throws(()=>iceConfig("turn","turn:example.test"));assert.throws(()=>iceConfig("stun","https://example.test"))});
test("bounded foreground measurement",async()=>{let n=0;const a=await measure({ping:async()=>++n,shouldContinue:()=>n<3,max:100});assert.deepEqual(a.samples,[1,2,3]);assert.equal(a.stopped,true);await assert.rejects(measure({ping:async()=>1,max:101}));await assert.rejects(measure({ping:async()=>NaN}))});
test("summarize rejects an array with only holes",()=>{assert.throws(()=>summarize(Array(1)),/Invalid RTT samples/)});
test("summarize rejects sparse mixed RTT samples",()=>{assert.throws(()=>summarize([1,,2]),/Invalid RTT samples/)});
