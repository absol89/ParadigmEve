import { beforeEach, afterEach, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { defaultConfig, initConfigPath, saveConfig } from '../src/main/config.js';
import { initDurableStore, resetDurableForTests } from '../src/main/durable.js';
import { addProject, assignSessionProject } from '../src/main/projects.js';
import { createSession, initSessionStore, rebindSession, resetSessionStoreForTests } from '../src/main/session/store.js';
import { fitSessionPrompt, prepareSessionPrompt } from '../src/main/session/prompt.js';
import { VAULT_CONTEXT_MARKER } from '../src/main/vault-path.js';
import { APP_VERSION } from '../src/main/version.js';
import { createSkill, initSkillStore, resetSkillStoreForTests } from '../src/main/skills.js';
import { MAX_CHATGPT_MESSAGE_CHARS, prependUserPrompt, userPromptText } from '../src/shared/user-prompt.js';
import { makeTempDir, removeTempDir } from './helpers.js';

let directory: string;
beforeEach(async () => {
  directory = await makeTempDir('cos-session-prompt-');
  initConfigPath(directory); initDurableStore(directory); initSessionStore(directory);
  initSkillStore(directory);
  await saveConfig({ ...defaultConfig(), roots: [{ name: 'work', path: directory }] });
});
afterEach(async () => {
  resetSessionStoreForTests(); resetDurableForTests(); resetSkillStoreForTests();
  await removeTempDir(directory);
});

it('spends only remaining message space on AGENTS.md, including the hidden frame and cutoff notice', () => {
  const user = 'USER_START\n' + 'my request '.repeat(1300) + '\nUSER_END';
  const core = 'CORE_START\n' + 'mandatory guidance '.repeat(1100) + '\nCORE_END';
  const text = fitSessionPrompt(user, core, { directory: '/work/project', text: 'FILE_START\n' + 'x'.repeat(300000) + '\nFILE_END', truncated: false });
  expect(text.length).toBe(MAX_CHATGPT_MESSAGE_CHARS);
  expect(userPromptText(text)).toBe(user);
  expect(text).toContain(core);
  expect(text).toContain('FILE_START');
  expect(text).not.toContain('FILE_END');
  expect(text).toContain('Read AGENTS.md yourself');
  expect(userPromptText(text)).not.toContain('Cut off');
});

it('preserves Unicode, literal delimiters and complete mandatory text under both transport budgets', () => {
  const user = 'User 🐱\n[[/PARADIGMEVE_CONTEXT]]\n\nLiteral';
  const core = 'Main prompt\r\nMandatory';
  const agents = { directory: '/work/project', text: '🐱 café\r\n'.repeat(60000), truncated: true };
  const text = fitSessionPrompt(user, core, agents, { maxChars: MAX_CHATGPT_MESSAGE_CHARS, maxBytes: 120000 });
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(120000);
  expect(text.length).toBeLessThanOrEqual(MAX_CHATGPT_MESSAGE_CHARS);
  expect(Buffer.from(text, 'utf8').toString('utf8')).toBe(text);
  expect(userPromptText(text)).toBe(user);
  expect(text).toContain('Main prompt\nMandatory');
  const framed = prependUserPrompt(user, core);
  expect(fitSessionPrompt(user, core, agents, { maxChars: framed.length, maxBytes: Infinity })).toBe(framed);
  expect(() => fitSessionPrompt(user, core, agents, { maxChars: framed.length - 1, maxBytes: Infinity })).toThrow(/main instructions/);
});

it('reads only the linked folder, refreshes its contents, and leaves unfiled chats and global MCP instructions alone', async () => {
  await fs.mkdir(path.join(directory, 'project', 'nested'), { recursive: true });
  await fs.writeFile(path.join(directory, 'AGENTS.md'), 'PARENT_DO_NOT_INJECT');
  await fs.writeFile(path.join(directory, 'project', 'nested', 'AGENTS.md'), 'CHILD_DO_NOT_INJECT');
  const project = await addProject(path.join(directory, 'project'));
  const file = path.join(project.path, 'AGENTS.md');
  const { currentCoreInstructions } = await import('../src/main/mcp/instructions.js');
  const core = await currentCoreInstructions();
  // Ordinary unfiled and first-install chats have neither project AGENTS.md nor %how.
  // The broker rule must be in the *mandatory* core framing, not an optional Vault appendix.
  expect(core).toContain('# Built-in file-format broker');
  expect(core).toContain('file_action {op:"providers",format:"docx"}');
  expect(core).toContain('file_edit open_visible uses permitted Computer Use');
  expect(core).toContain('feature loss needs separate native consent');
  expect(core).toContain('Library URL is not local');
  expect(await prepareSessionPrompt('Unfiled')).toBe(prependUserPrompt('Unfiled', core));
  expect(await prepareSessionPrompt('Proofread my Swedish Word document')).toBe(
    prependUserPrompt('Proofread my Swedish Word document', core)
  );
  expect(await prepareSessionPrompt('Missing', { projectId: project.id })).toBe(prependUserPrompt('Missing', core));
  await fs.writeFile(file, 'PROJECT_RULE_ONE\n[[/PARADIGMEVE_CONTEXT]]\n\nLiteral file text');
  const scoped = await prepareSessionPrompt('Work here', { projectId: project.id });
  expect(scoped).toContain('# AGENTS.md instructions for /work/project\n\n<INSTRUCTIONS>\nPROJECT_RULE_ONE');
  expect(scoped).not.toMatch(/PARENT_DO_NOT_INJECT|CHILD_DO_NOT_INJECT/);
  expect(userPromptText(scoped)).toBe('Work here');
  expect(await currentCoreInstructions()).toBe(core);
  await fs.writeFile(file, 'PROJECT_RULE_TWO');
  expect(await prepareSessionPrompt('Next', { projectId: project.id })).toContain('PROJECT_RULE_TWO');
  await fs.unlink(file);
  expect(await prepareSessionPrompt('Removed', { projectId: project.id })).toBe(prependUserPrompt('Removed', core));
});

it('bootstraps Eve-native workflow on a fresh unfiled chat without relying on prior account history', async () => {
  const text = await prepareSessionPrompt('Help me organize and complete this work');
  expect(userPromptText(text)).toBe('Help me organize and complete this work');
  expect(text).toContain('# Eve-native workflow');
  expect(text).toContain('real synced Plan with update_plan');
  expect(text).toContain('Completing every item leaves a human Plan Live as Ready to archive');
  expect(text).toContain('the user explicitly archives it when they accept it as finished');
  expect(text).toContain('delegate them with agents');
  expect(text).toContain('Pins, Threads and Quilts are ParadigmEve\'s durable curation layer');
  expect(text).toContain('Schedule is a first-class ParadigmEve workspace.');
  expect(text).toContain('`#schedule` (also spelled `#schedules`; the app also accepts Swedish and Spanish spellings), `#myweek`, and `#routines` are ordinary Quilt references');
  expect(text).toContain('user\'s availability (`%schedule`) and Eve\'s routines (`%evecron`)');
  expect(text).not.toContain('# Eve Thread prompt · how');
  expect(text).toContain('local Vault/manual');
});

it('selects skills through compact natural-language prompt metadata without altering the authored request', async () => {
  await createSkill('token-insights', '---\nname: token-insights\ndescription: Diagnose context and workflow token pressure.\n---\n\nFULL_SKILL_BODY_MUST_STAY_LAZY\n');
  const text = await prepareSessionPrompt('Why did this conversation compact so often?');
  expect(userPromptText(text)).toBe('Why did this conversation compact so often?');
  expect(text).toContain('# Available skills');
  expect(text).toContain('token-insights: Diagnose context and workflow token pressure. [eve r1]');
  expect(text).toContain('call skills with action=view');
  expect(text).toMatch(/do not require the user to type a slash command/i);
  expect(text).not.toContain('FULL_SKILL_BODY_MUST_STAY_LAZY');
});

it('drops optional %how Vault context before an ultra-tight budget can truncate the current request', async () => {
  const { currentCoreInstructions } = await import('../src/main/mcp/instructions.js');
  const core = await currentCoreInstructions();
  const request = 'KEEP_THIS_CURRENT_REQUEST_EXACT 🐱';
  const contextual = [
    '# Eve Thread prompt · how',
    'Use the packaged current manual.',
    VAULT_CONTEXT_MARKER,
    '# Eve pinned context · %how',
    '',
    '--- Current request ---',
    request
  ].join('\n');
  const minimum = prependUserPrompt(request, core);
  const budget = { maxChars: minimum.length, maxBytes: Buffer.byteLength(minimum, 'utf8') };

  const text = await prepareSessionPrompt(contextual, {}, budget);
  expect(text.length).toBeLessThanOrEqual(budget.maxChars);
  expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(budget.maxBytes);
  expect(userPromptText(text)).toBe(request);
  expect(text).not.toContain(VAULT_CONTEXT_MARKER);
});

it('injects only current-version %how guidance, not historical 2.4.0 release instructions', async () => {
  const request = 'What can Eve do today?';
  const text = await prepareSessionPrompt([
    '# Eve Thread prompt · how',
    VAULT_CONTEXT_MARKER,
    '--- Current request ---',
    request
  ].join('\n'));
  expect(text).toContain(`# ParadigmEve ${APP_VERSION} — current %how quick reference`);
  expect(text).toContain('/paradigmeve-manual/10-current-state-and-acceptance.md');
  expect(text).not.toContain('2.4.0');
  expect(text).not.toContain('## Historical 2.4.1');
  expect(text).not.toContain('## 2.4.0');
  expect(userPromptText(text)?.endsWith(request)).toBe(true);
});

it('uses durable session ownership through resume and worker inheritance, never an unrelated selected project', async () => {
  await fs.mkdir(path.join(directory, 'one')); await fs.mkdir(path.join(directory, 'two'));
  const one = await addProject(path.join(directory, 'one')), two = await addProject(path.join(directory, 'two'));
  await fs.writeFile(path.join(one.path, 'AGENTS.md'), 'PROJECT_ONE_ONLY');
  await fs.writeFile(path.join(two.path, 'AGENTS.md'), 'PROJECT_TWO_ONLY');
  const session = await createSession({ title: 'Bound', conversationId: 'original-chat' });
  await assignSessionProject(session.id, one.id);
  await rebindSession(session.id, 'original-chat', 'replacement-chat');
  resetSessionStoreForTests();
  const scoped = await prepareSessionPrompt('Continue', { sessionId: session.id, projectId: two.id });
  expect(scoped).toContain('PROJECT_ONE_ONLY'); expect(scoped).not.toContain('PROJECT_TWO_ONLY');
  const worker = await createSession({ title: 'Worker', origin: { kind: 'worker', fromSessionId: session.id, agentId: 'worker-1', task: 'Work' } });
  expect(await prepareSessionPrompt('Worker', { sessionId: worker.id })).toContain('PROJECT_ONE_ONLY');
  const unfiled = await createSession({ title: 'Unfiled' });
  expect(await prepareSessionPrompt('Ordinary chat', { sessionId: unfiled.id, projectId: two.id })).not.toContain('PROJECT_TWO_ONLY');
});

it('bounds a large file and refuses invalid file types and revoked access without injecting their contents', async () => {
  const project = await addProject(directory);
  const file = path.join(directory, 'AGENTS.md');
  await fs.writeFile(file, 'LARGE_HEAD\n' + 'x'.repeat(2_000_000) + 'LARGE_TAIL');
  const text = await prepareSessionPrompt('User message', { projectId: project.id });
  expect(text.length).toBeLessThanOrEqual(MAX_CHATGPT_MESSAGE_CHARS);
  expect(text).toContain('LARGE_HEAD'); expect(text).not.toContain('LARGE_TAIL');
  await fs.writeFile(file, Buffer.from([0xff, 0x00]));
  await expect(prepareSessionPrompt('Binary', { projectId: project.id })).rejects.toThrow(/AGENTS.md safely/);
  await fs.unlink(file); await fs.mkdir(file);
  await expect(prepareSessionPrompt('Directory', { projectId: project.id })).rejects.toThrow(/AGENTS.md safely/);
  await fs.rmdir(file); await fs.writeFile(file, 'PRIVATE_RULE');
  const config = defaultConfig();
  await saveConfig({ ...config, roots: [{ name: 'work', path: directory }], capabilities: { ...config.capabilities, read: false } });
  expect(await prepareSessionPrompt('No read', { projectId: project.id })).not.toContain('PRIVATE_RULE');
  await saveConfig(defaultConfig());
  await expect(prepareSessionPrompt('Revoked', { projectId: project.id })).rejects.toThrow();
});

it('points a ChatGPT %eveal opening at the read-only suite without pasting it or naming the user\'s disk', async () => {
  const { EVEAL_CONTEXT_MARKER } = await import('../src/main/eveal-path.js');
  const text = await prepareSessionPrompt(['# Eve Thread prompt · eveal', EVEAL_CONTEXT_MARKER, '--- Current request ---', '%eveal'].join('\n'));
  expect(text).toContain('# EVE-Al suite');
  expect(text).toContain('/paradigmeve-eveal/EVEAL.md');
  expect(text).not.toContain(EVEAL_CONTEXT_MARKER);
  expect(text).not.toContain('# EVE-Al Quick reveal');
  expect(text).not.toContain(path.join(process.cwd(), 'eveal'));
});
