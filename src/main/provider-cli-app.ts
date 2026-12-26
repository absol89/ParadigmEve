import { getConfig } from './config.js';
import { currentCall } from './mcp/call-context.js';
import { runProgramsAutoApprove } from './delegate-approval.js';
import { exactPrimeSession } from './codex/contained-program-app.js';
import { createElectronCommandApprovalPresenter } from './codex/command-approval-native.js';
import { readDurable, writeDurableSoon } from './durable.js';
import { createProviderCliService, type ProviderCliAuthority, type ProviderCliService, type ProviderSessionRecord, type TeamworkCliCancellationScope } from './mcp/provider-cli-tool.js';

const SESSIONS = 'provider-cli-sessions';
const MAX_SESSIONS = 200;
const key = (record: ProviderSessionRecord) => JSON.stringify([record.provider, record.sessionId, record.cwd, record.model]);

let service: ProviderCliService | null = null;
let sessions: ProviderSessionRecord[] = [];
let loaded: Promise<void> | null = null;

function authority(): ProviderCliAuthority | null {
  const config = getConfig();
  if (!config.roots.length) return null;
  const sessionId = exactPrimeSession();
  return sessionId ? { owner: { sessionId, runId: null, workerId: null }, roots: config.roots, generation: config } : null;
}

export function cancelTeamworkCli(scope: TeamworkCliCancellationScope) {
  return service?.cancelTeamwork(scope) ?? {pending:0,requested:[]};
}

export function appProviderCliService(): ProviderCliService {
  loaded ??= readDurable<ProviderSessionRecord[]>(SESSIONS).then(saved => {
    if (Array.isArray(saved)) sessions = saved.filter(entry => entry && typeof entry.sessionId === 'string').slice(-MAX_SESSIONS);
  }, () => {});
  return service ??= createProviderCliService({
    authority,
    approvedModel: provider => getConfig().agentRuntime[provider]?.model ?? '',
    approvedEffort:provider=>getConfig().agentRuntime[provider]?.reasoningEffort,
    autoApprove: () => !currentCall()?.caller.appChatPrincipal && runProgramsAutoApprove(getConfig()),
    decide: createElectronCommandApprovalPresenter(owner => authority()?.owner.sessionId === owner.sessionId),
    sessions: {
      has: record => sessions.some(entry => key(entry) === key(record)),
      add: record => {
        sessions = [...sessions.filter(entry => key(entry) !== key(record)), record].slice(-MAX_SESSIONS);
        writeDurableSoon(SESSIONS, sessions);
      }
    }
  });
}
