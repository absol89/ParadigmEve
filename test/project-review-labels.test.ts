import { expect, it } from 'vitest';
import {reviewAgentLabels} from '../src/main/codex/project-agent-review-labels.js';
import { projectReviewLabels } from '../src/main/codex/project-review-labels.js';
import { UI_LANGUAGES } from '../src/shared/ui-language.js';

const english = {
  inspect: 'View differences', back: 'Back to approval',
  previousFile: 'Previous file', nextFile: 'Next file', previousPage: 'Previous page', nextPage: 'Next page',
  binary: 'Binary file: no text preview.', oversize: 'Too large for a text preview.',
  baselineUnavailable: 'Original changed or is unavailable. No comparison shown.',
  contentUnavailable: 'Staged content could not be verified. No comparison shown.',
  apply: 'Apply changes', deny: 'Deny', title: 'Review sandbox changes',
  add: 'Added', modify: 'Modified', delete: 'Deleted'
} as const;

it('uses the specified English approval and preview vocabulary', () => {
  expect(projectReviewLabels('en')).toEqual(english);
});

it.each(UI_LANGUAGES)('%s supplies every native review label and keeps different decisions distinct', (language) => {
  const extra=reviewAgentLabels(language);expect(extra.length).toBe(4);
  for(const [i,t] of extra.entries()){expect(t.trim()).not.toBe('');if(language!=='en')expect(t).not.toBe(reviewAgentLabels('en')[i]);}
  const labels = projectReviewLabels(language);
  expect(Object.keys(labels).sort()).toEqual(Object.keys(english).sort());
  for (const key of Object.keys(english) as (keyof typeof english)[]) {
    expect(labels[key].trim()).not.toBe('');
    if (language !== 'en') expect(labels[key]).not.toBe(english[key]);
  }
  expect(new Set(Object.values(labels)).size).toBe(Object.keys(english).length);
});
