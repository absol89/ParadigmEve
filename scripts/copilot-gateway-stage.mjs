import { existsSync, lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function isStrictChildOf(target, parent) {
  const relative = path.relative(path.resolve(parent), target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/** Never recursively clear a caller-selected path outside generated packaging or temporary staging. */
export function safeCopilotGatewayStageTarget(candidate, repositoryRoot, temporaryRoot = os.tmpdir()) {
  const target = path.resolve(candidate);
  const packagingRoot = path.resolve(repositoryRoot, 'resources', 'packaging', 'copilot', 'win32');
  const allowedRoot = [packagingRoot, temporaryRoot].find(root => isStrictChildOf(target, root));
  if (!allowedRoot) {
    throw new Error('Unsafe Copilot gateway staging target: use generated win32 packaging or a child of the OS temporary directory.');
  }
  // Windows junctions and symlinks under an otherwise approved parent could
  // redirect recursive cleanup. Refuse them instead of following them.
  for (let current = target; current === path.resolve(allowedRoot) || isStrictChildOf(current, allowedRoot); current = path.dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
      throw new Error('Unsafe Copilot gateway staging target: symbolic link or junction.');
    }
  }
  return target;
}
