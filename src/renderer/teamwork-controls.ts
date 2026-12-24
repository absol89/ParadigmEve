import type { SwarmState } from '../shared/session.js';
import type { TeamworkReviewInput, TeamworkState } from '../shared/teamwork.js';
import { el } from './dom.js';
import { t } from './i18n.js';

export interface TeamworkOwner { runId: string; conversationId: string }
export interface TeamworkControls {
  start(owner: TeamworkOwner, previous: Pick<TeamworkState,'id'|'revision'> | null): Promise<TeamworkState | null>;
  cancel(owner: TeamworkOwner, state: TeamworkState): Promise<TeamworkState | null>;
  review(owner: TeamworkOwner, state: TeamworkState, input: TeamworkReviewInput): Promise<TeamworkState | null>;
  copy(text: string): Promise<boolean | null>;
}
export type TeamworkView = { owner: TeamworkOwner; state: TeamworkState | null };
export type TeamworkPanelView = TeamworkView | { unavailable: true; conversationId: string };
const terminal = (state: TeamworkState) => ['cancelled','reviewed','blocked'].includes(state.phase);
export function teamworkForChat(conversationId: string | null, swarm: SwarmState | null): TeamworkPanelView | null {
  if (!conversationId || conversationId !== swarm?.currentAgentConversationId) return null;
  if (!swarm.enabled) return { unavailable:true, conversationId };
  const owners = swarm.agents.filter(agent => agent.role === 'prime' && agent.conversationId === conversationId);
  if (!owners.length) return { unavailable:true, conversationId };
  const runId = owners.length === 1 && owners[0]?.runId;
  if (!runId || (swarm.teamwork && swarm.teamwork.runId !== runId && !terminal(swarm.teamwork))) return null;
  return { owner: { conversationId, runId }, state: swarm.teamwork ?? null };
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
  const heading = el('summary', '', () => t("Assisted teamwork"));
  const body = el('div', 'teamwork-body');
  box.append(heading, body); box.hidden = true;
  let current: TeamworkView | null = null, serial = 0;
  let signature = '', pending = false;
  function show(incoming: TeamworkPanelView | null): void {
    if (incoming && 'unavailable' in incoming) {
      const key = 'unavailable:' + incoming.conversationId;
      if (key === signature) return;
      current = null; signature = key; serial++; pending = false;
      box.open = false; box.hidden = false;
      body.replaceChildren(el('p', 'hint', () => t("Enable workers and start one in this Prime chat to use teamwork.")));
      return;
    }
    const view = incoming;
    const key = JSON.stringify(view && [view.owner.conversationId, view.owner.runId, view.state?.id, view.state?.revision]);
    if (current?.state && view?.owner.runId === current.owner.runId && view.owner.conversationId === current.owner.conversationId && view.state && view.state.revision < current.state.revision) return;
    if (signature === key) return;
    const previous = current;
    if (previous?.owner.conversationId !== view?.owner.conversationId || previous?.owner.runId !== view?.owner.runId) box.open = false;
    current = view; signature = key; const generation = ++serial; pending = false;
    body.replaceChildren(); box.hidden = !view;
    if (!view) return;
    const { owner, state } = view;
    body.append(el('p', 'hint', () => t("Build in this chat or bring work from {0}. Reviews from {1} and {2} must be imported by hand. Eve does not launch or verify those models.", ['Dot / Astra 6.2 Ultra','Neon High','Claude Opus 5.6'])));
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
          if (serial === generation && next?.runId === owner.runId) show({ owner, state: next });
        } catch { if (serial === generation) body.append(el('p', 'hint is-warn', () => t("Refresh needed"))); }
        finally { if (serial === generation) { pending = false; for (const [b, disabled] of buttons) b.disabled = disabled; } }
      };
      return button;
    };
    body.append(el('p', 'meta', () => t("Observed models") + ': ' + t("Not reported")));
    if (!state) { body.append(action(() => t("Start"), () => api.start(owner, null))); return; }
    if (state.runId !== owner.runId) {
      if (terminal(state)) {
        body.append(el('p', 'hint', () => t("The previous workflow is closed. Start a new workflow for this run.")),
          action(() => t("Start"), () => api.start(owner, {id:state.id, revision:state.revision})));
      }
      return;
    }
    body.append(el('strong', '', () => phaseText(state.phase)),
      el('p', 'meta', () => t("Attempt {0} of {1} · revision {2}", [state.attempt, 3, state.revision])));
    if (state.phase === 'builder' || (state.phase === 'integration' && !state.test && !state.pending)) {
      body.append(el('p', 'hint', () => t("Ask Prime to register the candidate files and run the test.")));
    }
    const detail = (label: () => string, content: unknown) => {
      const row = document.createElement('details');
      row.append(el('summary', '', label), el('code', '', typeof content === 'string' ? content : JSON.stringify(content)));
      body.append(row);
    };
    detail(() => t("See result"), {id:state.id, runId:state.runId, revision:state.revision, phase:state.phase});
    if (state.packet) detail(() => t("Build candidate") + ' · SHA-256', state.packet.digest);
    for (const repair of state.repairs) {
      detail(() => t("Request changes") + ' · ' + repair.attempt, repair);
    }
    if (state.pending) body.append(el('p','hint', () => t("Awaiting receipt")));
    if (state.test) {
      const test = state.test;
      detail(() => t("Test receipt") + ' · ' + t("Result") + ': ' + test.exitCode, test);
    }
    for (const vote of [state.integration, state.final]) {
      if (vote) detail(() => t("Imported review") + ' · ' + phaseText(vote.role), vote);
    }
    if (state.blocker) body.append(el('p', 'hint is-warn', state.blocker));
    const role = state.phase;
    if ((role === 'integration' || role === 'system') && state.packet && state.test?.exitCode === 0 && !state.pending) {
      const candidateDigest = state.packet.digest;
      const label = el('label', 'hint');
      const input = document.createElement('textarea');
      input.maxLength = 8000; input.rows = 3;
      label.append(el('span','', () => t("Paste the independent review for this candidate.")), input);
      const ready = () => !!input.value.trim() && input.value.length <= input.maxLength;
      const vote = (verdict: TeamworkReviewInput['verdict']) => api.review(owner, state, {role, candidateDigest, review:input.value, verdict});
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
      body.append(label, el('p', 'hint', () => t("If changes are needed, copy the findings into the builder chat before recording the review. Only the review's SHA-256 digest is saved.")), copy, pass, repair);
    }
    if (terminal(state)) {
      body.append(action(() => t("Start"), () => api.start(owner, {id:state.id, revision:state.revision})));
    } else {
      body.append(action(() => t("Cancel"), () => api.cancel(owner, state)));
    }
  }
  return { node:box, show };
}
