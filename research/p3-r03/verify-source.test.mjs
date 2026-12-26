import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, rm, readFile, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySources } from './verify-source.mjs';

const root = fileURLToPath(new URL('./vendor/pooled/',import.meta.url));
const lock = JSON.parse(await readFile(new URL('./source-lock.json',import.meta.url),'utf8'));
test('pinned source closure and licence match', async () => {
  assert.deepEqual(await verifySources(root,lock),{files:10,edges:8});
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'synapse-source-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await cp(root,dir,{recursive:true});
  return dir;
}
test('changed bytes fail closed',async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'engine/dense.js'),'changed');
  await assert.rejects(verifySources(dir,lock),/source mismatch/);
});
test('missing file fails closed',async t=>{
  const dir=await fixture(t);
  await rm(join(dir,'LICENSE'));
  await assert.rejects(verifySources(dir,lock),/missing source/);
});
test('unexpected file fails closed',async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'extra.js'),'');
  await assert.rejects(verifySources(dir,lock),/unexpected source/);
});
test('symbolic link fails closed',async t=>{
  const dir=await fixture(t);
  await rm(join(dir,'LICENSE'));
  await symlink(join(root,'LICENSE'),join(dir,'LICENSE'));
  await assert.rejects(verifySources(dir,lock),/unsupported file/);
});
