import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

const directory = process.argv[2];
if (!directory || process.argv.length !== 3) throw new Error('Provide exactly one contained-program package directory.');
const root = path.resolve(directory);
const expected = new Map([
  ['pin-handles.exe', '277496ec94a9af33922f04a231b8ff3b5f650f5e76909dc4da7c1fb25066411f'],
  ['wxc-exec.exe', '99d697f3a29b16432ed6e53b339302acb554cf7750526a9815416e4311bc1bb5'],
  ['LICENSE.mxc.md', 'd9a1b1e30d633d5732ea18e3cba9538d293ebc53e1a9e4e96ab739e0c5c4f1cb']
]);
const expectedProvenance = readFileSync(new URL('../native/windows-contained-program/guard-provenance.json', import.meta.url));
expected.set('guard-provenance.json', createHash('sha256').update(expectedProvenance).digest('hex'));
for (const name of ['mxc-spdx-2.2.json', 'mxc-spdx-2.2.cat', 'mxc-spdx-3.0.json']) expected.set(name, null);
for (const [name, digest] of expected) {
  const full = path.join(root, name);
  const info = lstatSync(full);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0) throw new Error('Invalid contained-program resource: ' + name);
  if (digest && createHash('sha256').update(readFileSync(full)).digest('hex') !== digest) {
    throw new Error('Contained-program resource does not match the reviewed pin: ' + name);
  }
}
console.log('Contained-program package: verified Windows x64 sandbox, guard provenance and notices.');
