import { expect, it } from 'vitest';
import { boundBrief, stripAnalysisScratchpad } from '../src/main/session/brief-budget.js';
import { nativeHandoffPrompt } from '../src/main/session/handoff-prompt.js';

it('keeps focus specific to one handoff', () => {
  const focus = 'Check the Swedish keyboard shortcut';
  expect(nativeHandoffPrompt('token', true, focus)).toContain(focus);
  expect(nativeHandoffPrompt('token')).not.toContain(focus);
});

it('strips a leading scratchpad only and bounds a long handoff', () => {
  const content = '# Task\nKeep this <analysis>literal</analysis> example.';
  expect(stripAnalysisScratchpad('<analysis>hidden</analysis>\n' + content)).toBe(content);
  const brief = boundBrief(content + '\n# Evidence\n' + 'long line\n'.repeat(2000), 4000);
  expect(brief.truncated).toBe(true);
  expect(brief.text.length).toBeLessThanOrEqual(4000);
  expect(brief.text).toContain('Keep this');
});
