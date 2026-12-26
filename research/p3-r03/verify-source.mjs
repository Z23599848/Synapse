// Offline provenance inspection only. Never imports or executes vendored modules.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';

export async function verifySources(root, lock) {
  if (lock?.schema !== 1 || !Array.isArray(lock.files) || lock.files.length !== 10 ||
      !/^[0-9a-f]{40}$/.test(lock.revision)) throw new Error('invalid lock');
  const expected = new Map();
  for (const f of lock.files) {
    if (typeof f.path !== 'string' ||
        !/^(?:LICENSE|engine\/(?:wgsl\/)?[a-z]+\.js)$/.test(f.path) ||
        !/^[0-9a-f]{40}$/.test(f.gitBlobSha1) || expected.has(f.path))
      throw new Error('invalid lock entry');
    expected.set(f.path, f.gitBlobSha1);
  }
  if (!expected.has('LICENSE') || !expected.has('engine/dense.js') ||
      !expected.has('engine/tokenizer.js')) throw new Error('missing required source');
  const files = new Map();
  async function walk(dir) {
    for (const e of await readdir(dir, {withFileTypes:true})) {
      const full = join(dir,e.name), rel = relative(root,full).split(sep).join('/');
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        if (!expected.has(rel)) throw new Error('unexpected source: '+rel);
        const bytes = await readFile(full);
        const hash = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
        if (hash !== expected.get(rel)) throw new Error('source mismatch: '+rel);
        files.set(rel,bytes);
      } else throw new Error('unsupported file: '+rel);
    }
  }
  await walk(root);
  if (files.size !== expected.size) throw new Error('missing source');
  // Inventory check for this pinned JS source, not a general-purpose JS parser.
  let edges = 0;
  for (const [path,bytes] of files) {
    if (!path.endsWith('.js')) continue;
    for (const m of bytes.toString('utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"'\n]+)\1/g)) {
      const spec = m[2];
      if (!spec.startsWith('./') && !spec.startsWith('../')) throw new Error('external import: '+spec);
      const target = relative(root,resolve(root,path,'..',spec)).split(sep).join('/');
      if (!files.has(target)) throw new Error('missing import: '+target);
      edges++;
    }
  }
  return {files:files.size,edges};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = fileURLToPath(new URL('.',import.meta.url));
  const lock = JSON.parse(await readFile(join(dir,'source-lock.json'),'utf8'));
  const result = await verifySources(join(dir,'vendor/pooled'),lock);
  const model = JSON.parse(await readFile(join(dir,'model-candidate.json'),'utf8'));
  if (model.executionAllowed !== false || model.status !== 'candidate-not-verified' ||
      model.artifacts.every(a => /^[0-9a-f]{64}$/.test(a.sha256 ?? '')))
    throw new Error('unexpected model readiness state');
  console.log(JSON.stringify({...result,modelExecution:'blocked',reason:'incomplete verified artifact pins'}));
}
