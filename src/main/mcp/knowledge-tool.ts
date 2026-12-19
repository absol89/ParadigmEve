import { z } from 'zod';
import path from 'node:path';
import { rawPromises as fs } from '../rawfs.js';
import { knowledgeDirectory, ensureKnowledgeDirectory, importKnowledge } from '../knowledge.js';
import { currentCallMayUseEveAuthority } from '../eve-access.js';
import { selfMaintenanceRoots } from '../self-maintenance.js';
import { guard, fail, type SurfaceRegistrar } from './kernel.js';
import { toolDeclaration } from './tool-declarations.js';
export function registerKnowledgeTool(reg: SurfaceRegistrar): void {
  if (!reg.exposedCaps.read && !reg.exposedCaps.browse) return;
  reg.register('knowledge', toolDeclaration('knowledge', () => ({
    title: 'Private Knowledge library',
    description:
      'Find Eve’s private per-user knowledge library, separate from the Vault and the Git repo. ' +
      'Use action=status for the stable folder path and existing collections; action=import ' +
      'to COPY a file or entire folder from an already approved Workspace root, without ' +
      'overwriting sources or a prior collection. Read imported materials with /knowledge/<collection> paths. ' +
      'Only the current Eve/Eva owner may access it; no PDFs or private materials are bundled.',
    inputSchema: z.discriminatedUnion('action', [
      z.object({ action: z.literal('status') }).strict(),
      z.object({
        action: z.literal('import'),
        source: z.string().min(1).max(4096).describe('File or directory in an approved Workspace root; native absolute paths inside that root are supported.'),
        collection: z.string().min(1).max(80).describe('New unique collection folder name under /knowledge; existing names are never overwritten.')
      }).strict()
    ]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  })), async (args) => guard('knowledge', async () => {
    if (!currentCallMayUseEveAuthority()) {
      return fail('KNOWLEDGE_OWNER_REQUIRED: only this installation’s current Eve/Eva conversation may access its private Knowledge.');
    }
    if (!reg.caps.read && !reg.caps.browse) {
      return fail('TOOL_DISABLED: enable reading or folder browsing in Eve before accessing Knowledge.');
    }
    const managed = selfMaintenanceRoots().find((root) => root.name === 'knowledge');
    if (!managed) return fail('KNOWLEDGE_UNAVAILABLE: Eve has not initialized its AppData location.');
    const real = await ensureKnowledgeDirectory(path.dirname(managed.path));
    if (args.action === 'status') {
      const collections = (await fs.readdir(real, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.import-'))
        .map((entry) => entry.name).slice(0, 100);
      return {
        content: [{ type: 'text' as const, text:
          `Private knowledge: /knowledge (host folder: ${knowledgeDirectory(path.dirname(managed.path))}). ` +
          `Separate from the managed Vault, never included in an installer. ` +
          `Collections: ${collections.join(', ') || '(empty)'}. ` +
          'Use knowledge import for large approved folders and read/find/file_action for their content.' }],
        structuredContent: { virtual: '/knowledge', host_path: real, collections }
      };
    }
    if (!reg.caps.read || !reg.caps.create || reg.ctx.readOnly) {
      return fail('TOOL_DISABLED: importing a knowledgebase requires both file reading and creation permission.');
    }
    const saved = await importKnowledge(reg.ctx.roots, args.source, args.collection, real);
    return {
      content: [{ type: 'text' as const, text:
        `Imported ${saved.files} file(s), ${saved.bytes} bytes to ${saved.virtual}. ` +
        'The original source was not moved, changed, or deleted. Private Knowledge data is not in Git.' }],
      structuredContent: { ...saved }
    };
  }));
}
