import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** One digest over every staged gateway file and its relative path, so `_internal` is covered too. */
export function copilotGatewayTreeSha256(directory) {
  const hash = createHash('sha256');
  const names = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .filter((name) => name !== 'build-provenance.json')
    .sort();
  for (const name of names) {
    hash.update(`${name}\0`);
    hash.update(createHash('sha256').update(readFileSync(path.join(directory, name))).digest());
  }
  return hash.digest('hex');
}
