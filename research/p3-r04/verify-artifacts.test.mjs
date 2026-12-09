import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { verifyLocalArtifacts } from './verify-artifacts.mjs';

function fixture() {
  const data = new Map([
    ['model.safetensors', 'synthetic-weights'],
    ['config.json', '{}'],
    ['tokenizer.json', '{"toy":true}'],
  ]);
  const files = new Map([...data].map(([name, value]) => [name, new Blob([value])]));
  const pins = { schema: 1, status: 'approved-for-verification', repository: 'lab/toy',
    revision: 'a'.repeat(40), artifacts: [...data].map(([path, value]) => ({
      path, bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex'),
    })) };
  const controller = new AbortController();
  const options = { consent: true, signal: controller.signal, maxBytes: 4096 };
  return { data, files, pins, controller, options };
}

test('complete pinned synthetic bundle returns verified bytes but cannot authorize execution', async () => {
  const {data,files,pins,options} = fixture();
  const r = await verifyLocalArtifacts(pins,files,options);
  assert.equal(r.status,'verified-artifacts');
  assert.equal(r.executionAllowed,false);
  assert.equal(r.repository,pins.repository);
  assert.equal(r.revision,pins.revision);
  assert.equal(r.totalBytes,[...files.values()].reduce((n,b)=>n+b.size,0));
  for (const [path,value] of data) assert.equal(new TextDecoder().decode(r.buffers.get(path)),value);
});
test('actual unverified model candidate and missing or duplicate pins fail closed', async () => {
  const {files,pins,options} = fixture();
  const candidate = JSON.parse(await readFile(new URL('../p3-r03/model-candidate.json', import.meta.url),'utf8'));
  await assert.rejects(verifyLocalArtifacts(candidate,files,options),/trusted verification pins/);
  pins.artifacts[0].sha256 = null;
  await assert.rejects(verifyLocalArtifacts(pins,files,options),/invalid artifact pin/);
  const f = fixture();
  f.pins.artifacts[1] = {...f.pins.artifacts[0]};
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/invalid artifact pin/);
});
test('reject missing, extra, non-Blob and substituted path', async () => {
  const f = fixture();
  f.files.delete('config.json');
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/exact artifact set/);
  f.files.set('other.json',new Blob(['{}']));
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/local Blob/);
  f.files.set('config.json',new Blob(['{}']));
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/exact artifact set/);
  f.files.delete('other.json'); f.files.set('config.json','{}');
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/local Blob/);
});
test('reject wrong length before reading and same-length corrupt bytes after hashing', async () => {
  const f = fixture();
  f.files.set('config.json',new Blob(['x']));
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/length mismatch/);
  f.files.set('config.json',new Blob(['[]']));
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/digest mismatch/);
});
test('explicit consent, signal and bounded aggregate budget required', async () => {
  const f = fixture();
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,{...f.options,consent:false}),/consent/);
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,{...f.options,signal:null}),/signal/);
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,{...f.options,maxBytes:1}),/budget exceeded/);
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,{...f.options,maxBytes:Infinity}),/budget/);
  f.pins.artifacts[1].bytes = 65537;
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),/invalid artifact pin/);
});
test('abort before and during verification never returns partial bundle', async () => {
  const f = fixture(); f.controller.abort();
  await assert.rejects(verifyLocalArtifacts(f.pins,f.files,f.options),{name:'AbortError'});
  const g = fixture();
  const pending = verifyLocalArtifacts(g.pins,g.files,g.options);
  g.controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});
test('pins and selected file references are snapshotted before asynchronous reads', async () => {
  const f = fixture();
  const pending = verifyLocalArtifacts(f.pins,f.files,f.options);
  f.pins.artifacts[1].sha256 = '0'.repeat(64);
  f.files.set('config.json',new Blob(['[]']));
  f.pins.revision = 'b'.repeat(40);
  const r = await pending;
  assert.equal(r.revision,'a'.repeat(40));
  assert.equal(new TextDecoder().decode(r.buffers.get('config.json')),'{}');
});
