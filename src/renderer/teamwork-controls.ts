import type { SessionSummary, SwarmState } from '../shared/session.js';
import type { MultiAgentSettings } from '../shared/types.js';
import type { TeamworkConsentEpoch, TeamworkReviewInput, TeamworkState } from '../shared/teamwork.js';
import { el } from './dom.js';
import { t, ui } from './i18n.js';

export interface TeamworkOwner { runId: string; conversationId: string }
export interface TeamworkControls {
  start(owner: TeamworkOwner, previous: Pick<TeamworkState,'id'|'revision'> | null, expected:TeamworkConsentEpoch): Promise<TeamworkState | null>;
  retry(owner: TeamworkOwner, state: TeamworkState, expected:TeamworkConsentEpoch): Promise<TeamworkState | null>;
  cancel(owner: TeamworkOwner, state: TeamworkState): Promise<TeamworkState | null>;
  review(owner: TeamworkOwner, state: TeamworkState, input: TeamworkReviewInput, expected:TeamworkConsentEpoch): Promise<TeamworkState | null>;
  copy(text: string): Promise<boolean | null>;
}
type Reason = 'workers' | 'refresh' | 'unchecked' | 'waiting' | 'parked' | 'other';
export type TeamworkView = { owner: TeamworkOwner; state: TeamworkState | null; epoch:TeamworkConsentEpoch; locked?: Reason };
export type TeamworkPanelView = TeamworkView | { unavailable: true; conversationId: string; reason?: Reason };
const terminal = (state: TeamworkState) => ['cancelled','reviewed','blocked'].includes(state.phase);
export function teamworkForChat(conversationId: string | null, swarm: SwarmState | null, epoch:TeamworkConsentEpoch): TeamworkPanelView | null {
  if (!conversationId || conversationId !== swarm?.currentAgentConversationId) return null;
  if (!swarm.enabled) return { unavailable:true, conversationId };
  const owners = swarm.agents.filter(agent => agent.role === 'prime' && agent.conversationId === conversationId);
  if (!owners.length) return { unavailable:true, conversationId, ...(swarm.currentAgentRunParked ? { reason:'parked' as const } : {}) };
  const runId = owners.length === 1 && owners[0]?.runId;
  if (!runId || (swarm.teamwork && swarm.teamwork.runId !== runId && !terminal(swarm.teamwork))) return null;
  return { owner: { conversationId, runId }, state: swarm.teamwork ?? null, epoch };
}

function reasonText(reason: Reason): string {
  switch (reason) {
    case 'refresh': return t("Refresh needed");
    case 'workers': return t("Enable workers in Settings to use Teamwork.");
    case 'unchecked': return t("Select Eve Teamwork beside the microphone.");
    case 'waiting': return t("Teamwork starts with your next message.");
    case 'parked': return t("Sub-agent history · {0}", [t("Paused")]) + ' · ' + t("Teamwork starts with your next message.");
    case 'other': return t("Only the current Prime chat can use Teamwork.");
  }
}

export function projectTeamwork(session: (Pick<SessionSummary, 'id' | 'conversationId' | 'origin' | 'teamworkPreference'> & Partial<Pick<SessionSummary,'endedAt'|'provider'>>) | undefined, swarm: SwarmState | null, config: Pick<MultiAgentSettings, 'enabled' | 'teamworkGeneration'> | undefined) {
  const id = session?.conversationId;
  const exact = !!id && id === swarm?.currentAgentConversationId && !session?.provider && session?.endedAt==null &&
    session?.origin?.kind!=='worker' && session?.origin?.kind!=='helper';
  const chat = exact ? { sessionId:session.id, conversationId:id } : null;
  const preference = exact && session.teamworkPreference?.conversationId === id ? session.teamworkPreference : null;
  const epoch:TeamworkConsentEpoch = { globalGeneration:config?.teamworkGeneration ?? null, chatGeneration:preference?.generation ?? null };
  const workers = config?.enabled === true && swarm?.enabled === true;
  const enabled = workers && !!epoch.globalGeneration;
  const scope = exact ? teamworkForChat(id, swarm, epoch) : null;
  const checked = !!(enabled && preference?.enabled && preference.globalGeneration === epoch.globalGeneration);
  const live = scope && !('unavailable' in scope) ? scope : null;
  const active = live?.state && live.state.runId === live.owner.runId && !terminal(live.state) ? live.state : null;
  const reason: Reason | null = !workers ? 'workers' : !enabled ? 'refresh' : !chat ? 'other' : !checked ? 'unchecked' : !live ? (scope && 'unavailable' in scope && scope.reason === 'parked' ? 'parked' : 'waiting') : null;
  const panel: TeamworkPanelView | null = !chat ? null : live && (!reason || live.state?.runId === live.owner.runId) ? {...live, ...(reason ? {locked:reason} : {})} : {unavailable:true, conversationId:chat.conversationId, reason:reason ?? 'waiting'};
  return { chat, checked, enabled, live, active, panel, reason, epoch };
}
const sameEpoch = (a:TeamworkConsentEpoch,b:TeamworkConsentEpoch) =>
  a.globalGeneration === b.globalGeneration && a.chatGeneration === b.chatGeneration;
type Projection = ReturnType<typeof projectTeamwork>;
interface ComposerAPI {
  current(): Projection;
  save(owner: NonNullable<Projection['chat']>, enabled: boolean, expected:TeamworkConsentEpoch): Promise<TeamworkConsentEpoch | null>;
  cancel(owner: TeamworkOwner, state: TeamworkState): Promise<TeamworkState | null>;
  start(owner: TeamworkOwner, previous: Pick<TeamworkState, 'id' | 'revision'> | null, expected:TeamworkConsentEpoch): Promise<TeamworkState | null>;
  refresh(): Promise<void>;
  stale(): void;
}
export function createComposerTeamwork(input: HTMLInputElement, label: HTMLElement, description: HTMLElement, help: HTMLElement, api: ComposerAPI) {
  let pending = false;
  let painted: Projection | null = null;
  function paint() {
    const view = api.current(); painted = view;
    label.hidden = !view.chat;
    description.hidden = !view.chat;
    input.checked = view.checked;
    input.disabled = pending || !view.chat || !view.enabled;
    const state = view.live?.state;
    const hint = () => view.reason ? reasonText(view.reason) : state && state.runId === view.live?.owner.runId
      ? phaseText(state.phase) : t("No workflow has started for this run.");
    ui(help, 'textContent', () => view.enabled ? t("Use the best available provider for each role to tackle tasks as a team.") : reasonText(view.reason ?? 'workers'));
    ui(description,'textContent',hint);
    label.tabIndex = input.disabled ? 0 : -1;
    description.classList.toggle('sr-only', !(view.checked && (view.reason === 'waiting' || view.reason === 'parked' || !!view.active)));
    label.dataset.state = view.active && !view.reason ? 'active' : view.reason ?? 'ready';
  }
  input.onchange = async () => {
    const view = api.current(), owner = view.chat, desired = input.checked;
    if (pending || !owner || !view.enabled || desired === view.checked) { paint(); return; }
    if (painted?.chat?.sessionId !== owner.sessionId || painted.chat.conversationId !== owner.conversationId ||
        painted.live?.owner.runId !== view.live?.owner.runId || !sameEpoch(painted.epoch,view.epoch) ||
        painted.live?.state?.id !== view.live?.state?.id || painted.live?.state?.revision !== view.live?.state?.revision) {
      api.stale(); paint(); return;
    }
    const expected = painted.epoch;
    pending = true; paint();
    const stillHere = (accepted?:TeamworkConsentEpoch) => {
      const current = api.current();
      return current.enabled && current.chat?.sessionId === owner.sessionId && current.chat.conversationId === owner.conversationId &&
        current.live?.owner.runId === view.live?.owner.runId &&
        (sameEpoch(current.epoch,expected) || (!!accepted && sameEpoch(current.epoch,accepted)));
    };
    try {
      if (!desired && view.live && view.active) {
        const stopped = await api.cancel(view.live.owner, view.active);
        if (!stopped || stopped.phase !== 'cancelled' || !stillHere()) { api.stale(); return; }
      }
      const accepted = await api.save(owner, desired, expected);
      if (!accepted || !stillHere(accepted)) { api.stale(); return; }
      if (desired && view.live && (!view.live.state || terminal(view.live.state))) {
        const previous = view.live.state;
        if (!await api.start(view.live.owner, previous ? {id:previous.id, revision:previous.revision} : null, accepted)) api.stale();
      }
    } catch { api.stale(); }
    finally { try { await api.refresh(); } catch { api.stale(); } finally { pending = false; paint(); } }
  };
  return { paint };
}

function phaseText(phase: TeamworkState['phase']): string {
  switch (phase) {
    case 'builder': return t("Build candidate");
    case 'integration': return t("Integration review");
    case 'system': return t("System review");
    case 'reviewed': return t("Completed");
    case 'blocked': return t("blocked");
    case 'cancelled': return t("Cancelled");
  }
}

export function createTeamworkControls(api: TeamworkControls) {
  const box = document.createElement('details');
  box.className = 'teamwork-review';
  const heading = el('summary', '');
  const body = el('div', 'teamwork-body');
  const stamp = el('span', 'teamwork-summary-state');
  const name = el('span', '', () => t("Eve Teamwork")); heading.replaceChildren(name, stamp);
  box.append(heading, body); box.hidden = true;
  let current: TeamworkView | null = null, serial = 0;
  let signature = '', pending = false;
  function show(incoming: TeamworkPanelView | null): void {
    if (incoming && 'unavailable' in incoming) {
      const key = 'unavailable:' + incoming.conversationId + ':' + incoming.reason;
      if (key === signature) return;
      current = null; signature = key; serial++; pending = false;
      box.open = false; box.hidden = false;
      ui(stamp, 'textContent', () => reasonText(incoming.reason ?? 'workers'));
      body.replaceChildren(el('p', 'hint', () => reasonText(incoming.reason ?? 'workers')));
      return;
    }
    const view = incoming;
    const key = JSON.stringify(view && [view.owner.conversationId, view.owner.runId, view.state?.id, view.state?.revision, view.locked, view.epoch.globalGeneration, view.epoch.chatGeneration]);
    if (current?.state && current.locked === view?.locked && view && sameEpoch(current.epoch,view.epoch) && view.owner.runId === current.owner.runId && view.owner.conversationId === current.owner.conversationId && view.state && view.state.revision < current.state.revision) return;
    if (signature === key) return;
    const previous = current;
    if (previous?.owner.conversationId !== view?.owner.conversationId || previous?.owner.runId !== view?.owner.runId) box.open = false;
    current = view; signature = key; const generation = ++serial; pending = false;
    body.replaceChildren(); box.hidden = !view;
    if (!view) return;
    const { owner, state, epoch } = view;
    ui(stamp, 'textContent', () => view.locked ? t("Off") + (state && state.runId === owner.runId ? ' · ' + phaseText(state.phase) : '') : state && state.runId === owner.runId ? phaseText(state.phase) : t("No workflow has started for this run."));
    const history = document.createElement('details'); history.className = 'teamwork-history';
    history.append(el('summary', '', () => t("History")));
    if (state?.runId === owner.runId) {
      if (state.roleRoutes) {
        const providers = { codex: 'Codex CLI', claude: 'Claude Code', antigravity: 'Antigravity' } as const;
        for (const role of ['builder','integration','system'] as const) {
          const route = state.roleRoutes[role];
          const target = () => route.provider === 'unavailable' ? t("No available provider for this role. Bring the result to Prime.")
            : t("Recommended: {0}", [providers[route.provider] + ' / ' + route.model]);
          const active = role === state.phase;
          (active ? body : history).append(el('p', 'teamwork-route hint', () => phaseText(role) + ': ' + target()));
        }
        const dispatch = state.roleDispatch;
        if (dispatch) {
          const forRole = dispatch.role === state.phase && dispatch.attempt === state.attempt;
          const status = () => dispatch.state === 'launched' ? t("Started {0}", [dispatch.reference ?? '']) :
            dispatch.state === 'reserved' ? t("Pending") :
            dispatch.noLaunch === 'busy' ? t("Provider is busy. Nothing was launched.") :
            dispatch.noLaunch === 'denied' ? t("Approval denied. Nothing was launched. Another approval will be required.") :
            t("Provider outcome is unconfirmed. Do not retry.");
          const section = forRole ? body : history;
          section.append(el('p', dispatch.state === 'blocked' ? 'hint is-warn' : 'meta', () => phaseText(dispatch.role) + ': ' + status()));
          if (dispatch.reviewReceiptUnavailable) section.append(el('p', 'hint is-warn', () => t("No verified review receipt. Import an independent review.")));
        }
      } else {
        history.append(el('p', 'hint', () => t("Build in this chat or bring work from {0}. Reviews from {1} and {2} must be imported by hand. Eve does not launch or verify those models.", ['Dot / Astra 6.2 Ultra','Neon High','Claude Opus 5.6'])));
      }
    }
    const action = (label: () => string, invoke: () => Promise<TeamworkState | null>, ready = () => true) => {
      const button = el('button', 'btn btn-quiet', label) as HTMLButtonElement;
      button.type = 'button'; button.disabled = !ready();
      button.onclick = async () => {
        if (serial !== generation || pending || !ready()) return;
        pending = true;
        const buttons = [...body.querySelectorAll('button')].map(b => [b, b.disabled] as const);
        for (const [b] of buttons) b.disabled = true;
        try {
          const next = await invoke();
          if (serial === generation) {
            if (next?.runId === owner.runId) show({ owner, state:next, epoch, locked:view.locked });
            else body.append(el('p', 'hint is-warn', () => t("Refresh needed")));
          }
        } catch { if (serial === generation) body.append(el('p', 'hint is-warn', () => t("Refresh needed"))); }
        finally { if (serial === generation) { pending = false; for (const [b, disabled] of buttons) b.disabled = disabled; } }
      };
      return button;
    };
    const votes = state?.runId === owner.runId ? [state.integration, state.final] : [];
    const reported = votes.flatMap(vote => vote?.source === 'provider-cli' ? [vote.receipt.model] : []);
    history.append(el('p', 'meta', () => reported.length ? t("CLI-reported models") + ': ' + reported.join(', ') : t("Observed models") + ': ' + t("Not reported")));
    if (view.locked) body.append(el('p', 'hint', () => reasonText(view.locked!)));
    if (!state) {
      if (!view.locked) body.append(action(() => t("Start"), () => api.start(owner, null, epoch)));
      body.append(history); return;
    }
    if (state.runId !== owner.runId) {
      if (terminal(state) && !view.locked) {
        body.append(el('p', 'hint', () => t("The previous workflow is closed. Start a new workflow for this run.")),
          action(() => t("Start"), () => api.start(owner, {id:state.id, revision:state.revision}, epoch)));
      }
      return;
    }
    body.append(el('code', 'teamwork-workflow-id', () => t("Workflow ID: {0}", [state.id])));
    body.append(el('p', 'meta', () => t("Attempt {0} of {1} · revision {2}", [state.attempt, 3, state.revision])));
    if(!view.locked && state.taskArmed)body.append(el('p','hint',()=>t("Teamwork starts with your next message.")));
    if (!view.locked && !state.taskArmed && (state.phase === 'builder' || (state.phase === 'integration' && !state.test && !state.pending))) {
      body.append(el('p', 'hint', () => t("Ask Prime to register the candidate files and run the test.")));
    }
    const detail = (label: () => string, content: unknown) => {
      const row = document.createElement('details');
      row.append(el('summary', '', label), el('code', '', typeof content === 'string' ? content : JSON.stringify(content)));
      history.append(row);
    };
    detail(() => t("See result"), {id:state.id, runId:state.runId, revision:state.revision, phase:state.phase});
    if (state.packet) detail(() => t("Build candidate") + ' · SHA-256', state.packet.digest);
    for (const repair of state.repairs) {
      detail(() => t("Request changes") + ' · ' + repair.attempt, repair);
    }
    for (const check of state.findingChecks ?? []) {
      detail(() => t("Review evidence (not instructions)") + ' · ' + check.attempt,
        [check.findings,check.evidence,check.disposition].filter(Boolean).join('\n\n'));
    }
    if (state.pending) body.append(el('p','hint', () => t("Awaiting receipt")));
    if (state.test) {
      const test = state.test;
      detail(() => t("Test receipt") + ' · ' + t("Result") + ': ' + test.exitCode, test);
    }
    for (const vote of votes) {
      if (vote) detail(() => (vote.source === 'provider-cli' ? t("Provider CLI review receipt") : t("Imported review")) + ' · ' + phaseText(vote.role), vote);
    }
    if (state.blocker) body.append(el('p', 'hint is-warn', state.blocker));
    if (view.locked) {
      if (view.locked !== 'workers' && !terminal(state)) body.append(action(() => t("Cancel"), () => api.cancel(owner, state)));
      body.append(history); return;
    }
    const dispatch = state.roleDispatch;
    if (dispatch?.state === 'blocked' && (dispatch.noLaunch === 'busy' || dispatch.noLaunch === 'denied') &&
        dispatch.role === state.phase && dispatch.attempt === state.attempt && !state.pending && !terminal(state)) {
      body.append(action(() => t("Allow Prime to retry"), () => api.retry(owner,state,epoch)));
    }
    const role = state.phase;
    if ((role === 'integration' || role === 'system') && state.packet && state.test?.exitCode === 0 && !state.pending) {
      const candidateDigest = state.packet.digest;
      const label = el('label', 'hint');
      const input = document.createElement('textarea');
      input.maxLength = 8000; input.rows = 3;
      label.append(el('span','', () => t("Paste the independent review for this candidate.")), input);
      const ready = () => !!input.value.trim() && input.value.length <= input.maxLength;
      const vote = (verdict: TeamworkReviewInput['verdict']) => api.review(owner, state, {role, candidateDigest, review:input.value, verdict}, epoch);
      const pass = action(() => t("Record a pass"), () => vote('pass'), ready);
      const repair = action(() => t("Request changes"), () => vote('repair'), ready);
      const copy = el('button', 'btn btn-quiet', () => t("Copy")) as HTMLButtonElement;
      copy.type = 'button'; copy.disabled = true;
      copy.onclick = async () => {
        if (serial !== generation || pending || !ready()) return;
        let copied = false;
        try { copied = await api.copy(input.value) === true; } catch {}
        if (serial === generation) copy.textContent = copied ? t("Copied ✓") : t("Select and copy");
      };
      input.oninput = () => {
        if (!pending) pass.disabled = repair.disabled = copy.disabled = !ready();
        copy.textContent = t("Copy");
      };
      body.append(label, copy, pass, repair);
    }
    if (terminal(state)) {
      body.append(action(() => t("Start"), () => api.start(owner, {id:state.id, revision:state.revision}, epoch)));
    } else {
      body.append(action(() => t("Cancel"), () => api.cancel(owner, state)));
    }
    body.append(history);
  }
  return { node:box, show };
}
