import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach } from 'vitest';
import type { RunnerTestCase, RunnerTestSuite } from 'vitest';

type Entry = { file: string; name: string; prefix?: boolean };
const listed: Entry[] = JSON.parse(readFileSync(path.join(process.cwd(), 'test', 'skip-in-full-verify.json'), 'utf8')).tests;

function fullName(test: RunnerTestCase): string {
  const names = [test.name];
  for (let suite: RunnerTestSuite | undefined = test.suite; suite && suite.name; suite = suite.suite) names.unshift(suite.name);
  return names.join(' > ');
}

beforeEach((context) => {
  const file = path.relative(process.cwd(), context.task.file.filepath).split(path.sep).join('/');
  const name = fullName(context.task);
  if (listed.some((entry) => entry.file === file && (entry.prefix ? name.startsWith(entry.name) : name === entry.name))) {
    context.skip('listed in test/skip-in-full-verify.json; runs with npm test');
  }
});
