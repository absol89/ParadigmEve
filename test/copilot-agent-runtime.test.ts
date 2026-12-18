import { describe, expect, it, vi } from 'vitest';
import { CopilotNotDispatchedError } from '../src/main/copilot-client.js';
import { APP_VERSION } from '../src/main/version.js';
import { copilotReadEvealGuide, createCopilotAgentModelRuntime, parseCopilotDecision } from '../src/main/copilot-agent-runtime.js';
import {
  issueLocalAgentExecutionPrincipal, revokeLocalAgentExecutionPrincipal,
  runLocalAgent, type LocalAgentTool
} from '../src/main/local-agent-runtime.js';

vi.mock('../src/main/secrets.js', () => ({ getSecret: async () => null, setSecret: async () => undefined }));

describe('CopilotEve structured tool decisions', () => {
  const names = new Set(['read', 'update_plan']);

  it('reuses one Microsoft conversation across tool rounds and sends only new transcript content', async () => {
    const microsoftId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const sent: Array<{ id: string | null; prompt: string }> = [];
    const commits: Array<[string | null, string]> = [];
    const stage = vi.fn(async () => undefined);
    let turn = 0;
    const runtime = createCopilotAgentModelRuntime(undefined, {
      conversationId: null, accountFingerprint: 'a'.repeat(64),
      async send(_model, messages, _signal, identity) {
        sent.push({ id: identity.conversationId, prompt: messages[0]!.content });
        return {
          conversationId: microsoftId,
          text: ++turn === 1
            ? '{"kind":"tool_calls","calls":[{"name":"read","arguments":{"paths":["/paradigmeve-eveal/EVEAL.md"]}}]}'
            : '{"kind":"final","content":"Done."}'
        };
      },
      async commit(requestedId, returnedId) { commits.push([requestedId, returnedId]); },
      stage,
      unstage: async () => { throw new Error('nothing to undo'); }
    });
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'chat:identity', agentId: 'turn:identity' });
    try {
      const result = await runLocalAgent({
        backend: 'custom', principal, model: 'copilot', endpoint: 'http://127.0.0.1:8000',
        system: '', task: 'FIRST_ONLY_DISTINCT_TASK_MARKER',
        tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' },
          invoke: async () => ({ content: 'VERIFIED_FROM_EVE_ONLY', isError: false }) }],
        runtime
      });
      expect(result.toolCalls).toBe(1);
      expect(sent.map(row => row.id)).toEqual([null, microsoftId]);
      expect(commits).toEqual([[null, microsoftId], [microsoftId, microsoftId]]);
      expect(stage).toHaveBeenCalledTimes(1);
      expect(sent[0]!.prompt).toContain('FIRST_ONLY_DISTINCT_TASK_MARKER');
      expect(sent[0]!.prompt.startsWith('FIRST_ONLY_DISTINCT_TASK_MARKER')).toBe(true);
      expect(sent[0]!.prompt).toContain(`# ParadigmEve ${APP_VERSION}`);
      expect(sent[0]!.prompt).toContain('Plans and checklists: use update_plan');
      expect(sent[0]!.prompt).toContain('native recording, transcription and local speaker diarization');
      expect(sent[0]!.prompt).toContain('scheduled chat-review heartbeat');
      expect(sent[1]!.prompt).not.toContain('FIRST_ONLY_DISTINCT_TASK_MARKER');
      expect(sent[1]!.prompt).not.toContain(`ParadigmEve ${APP_VERSION}`);
      expect(sent[1]!.prompt).toContain('VERIFIED_FROM_EVE_ONLY');
      expect(sent[1]!.prompt).toMatch(/^EVE VERIFIED TOOL RESULT/);
      expect(sent[1]!.prompt).not.toContain('Available Eve tools');
    } finally { revokeLocalAgentExecutionPrincipal(principal); }
  });

  it('leads a new EVE-Al conversation with an executable read request, then stops demanding it after a real tool call', async () => {
    const microsoftId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const prompts: string[] = [];
    let rounds = 0;
    const runtime = createCopilotAgentModelRuntime(undefined, {
      conversationId: null, accountFingerprint: 'a'.repeat(64),
      requiredFirstRead: '/paradigmeve-eveal/EVEAL.md',
      async send(_model, messages) {
        prompts.push(messages[0]!.content);
        return {
          conversationId: microsoftId,
          text: ++rounds === 1
            ? '{"kind":"tool_calls","calls":[{"name":"read","arguments":{"paths":["/paradigmeve-eveal/EVEAL.md"]}}]}'
            : '{"kind":"final","content":"I received the actual Eve read result."}'
        };
      },
      commit: async () => undefined, stage: async () => undefined,
      unstage: async () => undefined
    });
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'chat:eveal', agentId: 'turn:eveal' });
    const invoked = vi.fn(async () => ({ content: 'VERIFIED_EVEAL_READ', isError: false }));
    try {
      const result = await runLocalAgent({ backend: 'custom', principal, model: 'copilot',
        endpoint: 'http://127.0.0.1:8000', system: '', task: 'Hjälp mig att komma igång med %eveal',
        runtime, tools: [{ name: 'read', description: 'Read approved files', inputSchema: { type: 'object' }, invoke: invoked }] });
      expect(result.toolCalls).toBe(1);
      expect(invoked).toHaveBeenCalledWith({ paths: ['/paradigmeve-eveal/EVEAL.md'] }, principal);
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).toMatch(/^# ACTION REQUIRED BEFORE ANSWERING THE USER/);
      expect(prompts[0]).toContain('"kind":"tool_calls"');
      expect(prompts[0]).toContain('Hjälp mig att komma igång med %eveal');
      expect(prompts[1]).toMatch(/^EVE VERIFIED TOOL RESULT/);
      expect(prompts[1]).toContain('VERIFIED_EVEAL_READ');
      expect(prompts[1]).not.toContain('ACTION REQUIRED BEFORE ANSWERING THE USER');
    } finally { revokeLocalAgentExecutionPrincipal(principal); }
  });

  it('does not manufacture an EVE-Al read when Microsoft answers with prose instead of a tool request', async () => {
    let prompt = '';
    const runtime = createCopilotAgentModelRuntime(undefined, {
      conversationId: null, accountFingerprint: 'a'.repeat(64),
      requiredFirstRead: '/paradigmeve-eveal/EVEAL.md',
      async send(_model, messages) {
        prompt = messages[0]!.content;
        return { conversationId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          text: 'I cannot access the Eve tools from this chat.' };
      },
      commit: async () => undefined, stage: async () => undefined,
      unstage: async () => undefined
    });
    const result = await runtime.complete({ model: 'copilot',
      messages: [{ role: 'user', content: 'Hjälp mig att komma igång med %eveal' }],
      tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' } }] } as never);
    expect(prompt).toContain('ACTION REQUIRED BEFORE ANSWERING THE USER');
    expect(result).toEqual({ type: 'final', content: 'I cannot access the Eve tools from this chat.' });
  });

  it('sends the exact new USER content on a bound Copilot thread without the repeated opening or schemas', async () => {
    const microsoftId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const sent: Array<{ id: string | null; text: string }> = [];
    const stage = vi.fn(async () => undefined);
    const runtime = createCopilotAgentModelRuntime(undefined, {
      conversationId: microsoftId, accountFingerprint: 'a'.repeat(64),
      async send(_model, messages, _signal, identity) {
        sent.push({ id: identity.conversationId, text: messages[0]!.content });
        return { conversationId: microsoftId, text: 'Yes, I am back.' };
      },
      commit: async () => undefined, stage,
      unstage: async () => { throw new Error('nothing to undo'); }
    });
    const result = await runtime.complete({
      model: 'copilot',
      messages: [
        { role: 'system', content: 'PRIOR_CONTEXT_SHOULD_NOT_BE_SENT '.repeat(10_000) },
        { role: 'user', content: 'is copilot back now?' }
      ],
      tools: [{ name: 'read', description: 'Previously shared tool', inputSchema: { type: 'object' } }]
    } as never);
    expect(result).toEqual({ type: 'final', content: 'Yes, I am back.' });
    expect(sent).toEqual([{ id: microsoftId, text: 'is copilot back now?' }]);
    expect(stage).toHaveBeenCalledTimes(1);
  });

  const dispatchRuntime = (send: (...args: never[]) => Promise<{ conversationId: string; text: string }>) => {
    const calls: string[] = [];
    return {
      calls,
      runtime: createCopilotAgentModelRuntime(undefined, {
        conversationId: null, accountFingerprint: 'a'.repeat(64),
        send: send as never,
        commit: async () => { calls.push('commit'); },
        stage: async () => { calls.push('stage'); },
        unstage: async () => { calls.push('unstage'); }
      })
    };
  };
  const complete = (runtime: ReturnType<typeof dispatchRuntime>['runtime'], content: string) =>
    runtime.complete({ model: 'copilot', messages: [{ role: 'user', content }], tools: [] } as never);

  it('reaches no barrier when the prompt fails local validation, so nothing is marked uncertain', async () => {
    const send = vi.fn(async () => ({ conversationId: 'x', text: 'no' }));
    const { runtime, calls } = dispatchRuntime(send);
    await expect(complete(runtime, 'x'.repeat(180_001))).rejects.toThrow('COPILOT_CONTEXT_LIMIT');
    expect(calls).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('undoes the barrier only for a proven non-dispatch; an ambiguous failure stays fenced', async () => {
    const refused = dispatchRuntime(async () => { throw new CopilotNotDispatchedError('rate limited'); });
    await expect(complete(refused.runtime, 'hello')).rejects.toThrow('rate limited');
    expect(refused.calls).toEqual(['stage', 'unstage']);
    const ambiguous = dispatchRuntime(async () => { throw new Error('socket closed'); });
    await expect(complete(ambiguous.runtime, 'hello')).rejects.toThrow('socket closed');
    expect(ambiguous.calls).toEqual(['stage']);
  });

  it('accepts only whole-response JSON for permitted tools and object arguments', () => {
    const decision = parseCopilotDecision('{"kind":"tool_calls","calls":[{"id":"r1","name":"read","arguments":{"paths":["/paradigmeve-eveal/EVEAL.md"]}}]}', names);
    expect(decision).toMatchObject({ type: 'tool_calls', calls: [{ id: 'r1', name: 'read' }] });
    expect(parseCopilotDecision('Here is JSON: {"kind":"tool_calls","calls":[{"name":"read","arguments":{}}]}', names))
      .toMatchObject({ type: 'final' });
    expect(() => parseCopilotDecision('{"kind":"tool_calls","calls":[{"name":"exec_command","arguments":{}}]}', names))
      .toThrow('COPILOT_TOOL_PROTOCOL_REJECTED');
    expect(() => parseCopilotDecision('{"kind":"tool_calls","calls":[{"name":"read","arguments":[]},{"name":"read","arguments":{}}]}', names))
      .toThrow('COPILOT_TOOL_PROTOCOL_REJECTED');
    const nineCalls = JSON.stringify({ kind: 'tool_calls', calls: Array.from({ length: 9 }, () => ({
      name: 'read', arguments: { paths: ['/paradigmeve-manual'] }
    })) });
    expect(() => parseCopilotDecision(nineCalls, names)).toThrow('COPILOT_TOOL_PROTOCOL_REJECTED');
    expect(() => parseCopilotDecision('{"kind":"tool_calls","calls":[{"name":"read","arguments":{"paths":["x"]}}],}', names))
      .toThrow('COPILOT_TOOL_PROTOCOL_REJECTED');
    expect(() => parseCopilotDecision('{"kind":"final","content":""}', names))
      .toThrow('COPILOT_TOOL_PROTOCOL_REJECTED');
    expect(parseCopilotDecision('{"kind":"final","content":"A natural answer."}', names))
      .toEqual({ type: 'final', content: 'A natural answer.' });
    expect(parseCopilotDecision('I located the manual in Eve.', names))
      .toEqual({ type: 'final', content: 'I located the manual in Eve.' });
  });

  it('asks for natural first-turn replies, preserves exact tool schemas, and trims verbose descriptions', async () => {
    let prompt = '';
    const runtime = createCopilotAgentModelRuntime(async (_model, messages) => {
      prompt = messages[0]?.content ?? '';
      return 'The file is in the approved installers folder.';
    });
    const result = await runtime.complete({
      endpoint: 'http://127.0.0.1:8000', model: 'copilot',
      messages: [{ role: 'system', content: 'Follow the user.' }, { role: 'user', content: 'Where is the file?' }],
      tools: [{
        name: 'read', description: 'Verbose intro ' + 'extra detail '.repeat(120),
        inputSchema: { type: 'object', properties: { paths: { type: 'array', description: 'Allowed paths are exact.' } } }
      }]
    });
    expect(result).toEqual({ type: 'final', content: 'The file is in the approved installers folder.' });
    expect(prompt).toContain('Where is the file?');
    expect(prompt.startsWith('Where is the file?')).toBe(true);
    expect(prompt).toContain('answer normally as helpful prose, not JSON');
    expect(prompt).toContain(`ParadigmEve ${APP_VERSION}`);
    expect(prompt).toContain('speaker diarization');
    expect(prompt).toContain('Request at most 8 calls');
    expect(prompt).toContain('Allowed paths are exact.');
    expect(prompt).not.toContain('Reply with ONE JSON object');
    expect(prompt).not.toContain('extra detail '.repeat(120));
  });

  it('requires an actual successful Eve read of EVEAL.md, not a model claim or a different path', () => {
    expect(copilotReadEvealGuide({ paths: ['/paradigmeve-eveal/EVEAL.md'] }, { content: 'suite' })).toBe(true);
    expect(copilotReadEvealGuide({ paths: ['/paradigmeve-eveal/EVEAL.md:1-25'] }, { content: 'suite' })).toBe(true);
    expect(copilotReadEvealGuide({ paths: ['/paradigmeve-eveal/EVEAL.md'] }, { content: 'TOOL_REJECTED', isError: true })).toBe(false);
    expect(copilotReadEvealGuide({ paths: ['/paradigmeve-eveal/tasks/pitfalls.md'] }, { content: 'task' })).toBe(false);
    expect(copilotReadEvealGuide({ paths: ['C:\\temp\\EVEAL.md'] }, { content: 'wrong file' })).toBe(false);
  });

  it('actually invokes a bounded Eve read, feeds the verified result to Copilot and returns the final response', async () => {
    const seen: string[] = [];
    const tools: LocalAgentTool[] = [{
      name: 'read', description: 'Read an authorized file',
      inputSchema: { type: 'object', properties: { paths: { type: 'array' } } },
      async invoke(args) {
        seen.push(JSON.stringify(args));
        return { content: 'EVEAL.md contents were read from the authorized fixture', isError: false };
      }
    }];
    let rounds = 0;
    const runtime = createCopilotAgentModelRuntime(async (_model, messages) => {
      const prompt = messages[0]?.content ?? '';
      if (++rounds === 1) {
        expect(prompt).toContain('Available Eve tools');
        return '{"kind":"tool_calls","calls":[{"id":"read-1","name":"read","arguments":{"paths":["/paradigme-eveal/EVEAL.md"]}}]}';
      }
      expect(prompt).toContain('EVE VERIFIED TOOL RESULT');
      expect(prompt).toContain('EVEAL.md contents were read');
      return 'I read the file using Eve.';
    });
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'chat:test', agentId: 'copilot-turn:test' });
    try {
      const result = await runLocalAgent({
        backend: 'custom', principal, model: 'copilot', endpoint: 'http://127.0.0.1:8000',
        system: '', task: 'Read EVEAL', tools, runtime, maxTurns: 3, maxToolCalls: 3
      });
      expect(result).toEqual({ final: 'I read the file using Eve.', turns: 2, toolCalls: 1 });
      expect(seen).toHaveLength(1);
    } finally {
      revokeLocalAgentExecutionPrincipal(principal);
    }
  });

  it('does not execute any tool or show raw JSON when a first turn asks for nine tools in one batch', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'chat:oversize', agentId: 'turn:oversize' });
    let actualCalls = 0;
    const runtime = createCopilotAgentModelRuntime(async () => JSON.stringify({
      kind: 'tool_calls', calls: Array.from({ length: 9 }, () => ({ name: 'read', arguments: { paths: ['/paradigmeve-manual'] } }))
    }));
    try {
      await expect(runLocalAgent({
        backend: 'custom', principal, endpoint: 'http://127.0.0.1:8000', model: 'copilot',
        system: '', task: 'Use every Core tool', runtime,
        tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' },
          invoke: async () => { actualCalls++; return { content: 'read' }; } }]
      })).rejects.toThrow('COPILOT_TOOL_PROTOCOL_REJECTED');
      expect(actualCalls).toBe(0);
    } finally { revokeLocalAgentExecutionPrincipal(principal); }
  });

  it('can create a real Plan only by invoking the returned update_plan tool', async () => {
    let accepted = 0;
    const tools: LocalAgentTool[] = [{
      name: 'update_plan', description: 'Update Eve Plan',
      inputSchema: { type: 'object' },
      async invoke(args) {
        expect(args).toMatchObject({ plan: [{ step: 'Read EVE-Al instructions', status: 'in_progress' }] });
        accepted++;
        return { content: 'Eve Plan saved with durable revision 42', isError: false };
      }
    }];
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'chat:plan', agentId: 'copilot-turn:plan' });
    let turn = 0;
    try {
      const runtime = createCopilotAgentModelRuntime(async () => ++turn === 1
        ? '{"kind":"tool_calls","calls":[{"name":"update_plan","arguments":{"plan":[{"step":"Read EVE-Al instructions","status":"in_progress"}]}}]}'
        : '{"kind":"final","content":"Eve saved the Plan."}');
      const result = await runLocalAgent({
        backend: 'custom', principal, model: 'copilot', endpoint: 'http://127.0.0.1:8000',
        system: '', task: 'Make a Plan', tools, runtime
      });
      expect(result.toolCalls).toBe(1);
      expect(accepted).toBe(1);
    } finally { revokeLocalAgentExecutionPrincipal(principal); }
  });

  it('cannot exceed the tool budget or turn a denied tool into success', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'chat:limit', agentId: 'copilot-turn:limit' });
    let count = 0;
    const tools: LocalAgentTool[] = [{ name: 'read', description: '', inputSchema: { type: 'object' },
      invoke: async () => { count++; return { content: 'TOOL_REJECTED', isError: true }; }
    }];
    try {
      const runtime = createCopilotAgentModelRuntime(async () =>
        '{"kind":"tool_calls","calls":[{"name":"read","arguments":{}}]}');
      await expect(runLocalAgent({
        backend: 'custom', principal, model: 'copilot', endpoint: 'http://127.0.0.1:8000',
        system: '', task: 'Try again', tools, runtime, maxTurns: 2, maxToolCalls: 2
      })).rejects.toThrow(/COPILOT_TOOL_PROTOCOL_REJECTED|LOCAL_AGENT_TURN_LIMIT|LOCAL_AGENT_TOOL_LIMIT/);
      expect(count).toBe(2);
    } finally { revokeLocalAgentExecutionPrincipal(principal); }
  });
});
