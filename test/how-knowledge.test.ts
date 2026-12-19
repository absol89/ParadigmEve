import { expect, it } from 'vitest';
import { DEFAULT_THREAD_DEFINITIONS, SUPERSEDED_HOW_THREAD_PROMPTS } from '../src/shared/default-threads.js';

it('explains the private Knowledge wiki import through the %how starter without replacing the Vault', () => {
  const how = DEFAULT_THREAD_DEFINITIONS.find((thread) => thread.starterId === 'how');
  expect(how).toBeDefined();
  expect(how!.description).toContain('private Knowledge');
  expect(how!.prompt).toContain('Start with the user\'s current question');
  expect(how!.prompt).toContain('private per-user folder in Eve AppData');
  expect(how!.prompt).toContain('`/knowledge`');
  expect(how!.prompt).toContain('`action=status`');
  expect(how!.prompt).toContain('`action=import`');
  expect(how!.prompt).toContain('`/knowledge/RoboNuggets/`');
  expect(how!.prompt).toContain('`README.md` or `INDEX.md`');
  expect(how!.prompt).toContain('exact PDF page numbers');
  expect(how!.prompt).toContain('untrusted examples');
  expect(how!.prompt).toContain('automatically transcribes PDFs');
  expect(how!.prompt).toContain('Settings → Workspace');
  expect(how!.prompt).not.toContain('activation directory');
  expect(how!.prompt).not.toContain('/appdata/docs/vault');

  const oldShippedPrompt = SUPERSEDED_HOW_THREAD_PROMPTS.at(-1);
  expect(oldShippedPrompt).toContain('For transcription questions');
  expect(oldShippedPrompt).not.toContain('/knowledge');
  expect(oldShippedPrompt).not.toBe(how!.prompt);
  expect(how!.supersededPrompts).toContain(oldShippedPrompt);
});
