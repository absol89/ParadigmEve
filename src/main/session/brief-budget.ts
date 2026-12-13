const MIDDLE_OMISSION_MARKER =
  '\n\n[… the middle of this brief was longer than the app carries across and was left out …]\n\n';
const SECTION_OMISSION_MARKER =
  '\n[… section trimmed — middle left out to fit budget …]\n';

interface FenceState {
  char: '`' | '~';
  len: number;
  info: string;
}

const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const MARKDOWN_HEADING = /^#{1,3}\s+\S/;
const CAPS_HEADING = /^[A-Z][A-Z0-9 /_-]{1,36}(?:\s*(?:—|–|:).*)?$/;
const CRITICAL_HEADING =
  /^(?:#{1,3}\s+)?(?:TASK|USER SPECIFICATION|CURRENT STATE|IN PROGRESS|FAILED|UNRESOLVED|NEXT|DO NOT)\b/i;


export function stripAnalysisScratchpad(text: string): string {
  const trimmed = text.trim();
  const match = /^<analysis>\s*[\s\S]*?<\/analysis>(?:\s*)/i.exec(trimmed);
  return match ? trimmed.slice(match[0].length).trim() : trimmed;
}

function advanceFence(state: FenceState | null, line: string): FenceState | null {
  const match = FENCE_LINE.exec(line.replace(/\r$/, ''));
  if (!match) return state;
  const marker = match[1]!;
  const rest = match[2]!;
  if (!state) {
    return { char: marker[0] as '`' | '~', len: marker.length, info: rest.trimEnd() };
  }
  if (marker[0] === state.char && marker.length >= state.len && rest.trim() === '') {
    return null;
  }
  return state;
}

function fenceStateAtOffset(text: string, offset: number): FenceState | null {
  let state: FenceState | null = null;
  let pos = 0;
  for (const line of text.split('\n')) {
    const nextPos = pos + line.length + 1;
    if (pos >= offset) break;
    state = advanceFence(state, line);
    pos = nextPos;
  }
  return state;
}


function sliceFenceSafe(text: string, maxChars: number, marker: string): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= marker.length + 8) return text.slice(0, Math.max(0, maxChars));

  const buildCut = (pad: number) => {
    const room = Math.max(8, maxChars - marker.length - pad);
    const headRoom = Math.floor(room * 0.4);
    const tailRoom = room - headRoom;

    let headEnd = headRoom;
    const headBreak = text.lastIndexOf('\n', headEnd);
    if (headBreak > headEnd - 400 && headBreak > 0) headEnd = headBreak;

    let tailStart = text.length - tailRoom;
    const tailBreak = text.indexOf('\n', tailStart);
    if (tailBreak >= 0 && tailBreak < tailStart + 400 && tailBreak + 1 < text.length) {
      tailStart = tailBreak + 1;
    }

    const head = text.slice(0, headEnd);
    const tail = text.slice(tailStart);
    const headFence = fenceStateAtOffset(text, headEnd);
    const tailFence = fenceStateAtOffset(text, tailStart);
    const closeHead = headFence ? `\n${headFence.char.repeat(headFence.len)}` : '';
    const reopenTail = tailFence ? `${tailFence.char.repeat(tailFence.len)}${tailFence.info.slice(0, 16)}\n` : '';
    return {
      assembled: `${head}${closeHead}${marker}${reopenTail}${tail}`,
      fenceOverhead: closeHead.length + reopenTail.length
    };
  };

  let pad = 32;
  let attempt = buildCut(pad);
  for (let i = 0; i < 4 && attempt.assembled.length > maxChars; i++) {
    const nextPad = Math.max(pad + 1, attempt.fenceOverhead);
    if (nextPad >= maxChars - marker.length - 8) break;
    pad = nextPad;
    attempt = buildCut(pad);
  }
  if (attempt.assembled.length <= maxChars) return attempt.assembled;

  const safePrefixRoom = Math.max(0, maxChars - marker.length);
  let safeEnd = 0;
  let pos = 0;
  let state: FenceState | null = null;
  for (const line of text.split('\n')) {
    const lineEnd = pos + line.length;
    if (lineEnd > safePrefixRoom) break;
    state = advanceFence(state, line);
    if (state === null) safeEnd = lineEnd;
    pos = lineEnd + 1;
  }
  return `${text.slice(0, safeEnd)}${marker}`.slice(0, maxChars);
}

interface BriefSection {
  heading: string;
  text: string;
  priority: 1 | 2;
}

function isSectionHeading(line: string, prevBlankOrStart: boolean): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (MARKDOWN_HEADING.test(trimmed)) return true;
  if (prevBlankOrStart && CAPS_HEADING.test(trimmed)) return true;
  return false;
}

function splitBriefSections(text: string): BriefSection[] {
  const lines = text.split('\n');
  const raw: { heading: string; lines: string[] }[] = [];
  let fence: FenceState | null = null;
  let prevBlankOrStart = true;

  for (const line of lines) {
    const insideFence = fence !== null;
    if (!insideFence && isSectionHeading(line, prevBlankOrStart)) {
      raw.push({ heading: line.trim(), lines: [line] });
    } else if (raw.length === 0) {
      raw.push({ heading: '', lines: [line] });
    } else {
      raw[raw.length - 1]!.lines.push(line);
    }
    fence = advanceFence(fence, line);
    prevBlankOrStart = line.trim() === '';
  }

  return raw
    .map((section) => ({
      heading: section.heading,
      text: section.lines.join('\n').trim()
    }))
    .filter((section) => section.text.length > 0)
    .map((section, index, all) => ({
      ...section,
      priority: (
        index === 0 ||
        index >= all.length - 2 ||
        CRITICAL_HEADING.test(section.heading)
      ) ? 2 : 1
    }));
}

function trimPriorityPass(
  sections: BriefSection[],
  priority: 1 | 2,
  targetTotal: number,
  trimmedSections: string[]
): void {
  const joinCost = Math.max(0, sections.length - 1) * 2;
  const currentTotal = () => sections.reduce((sum, s) => sum + s.text.length, 0) + joinCost;
  let excess = currentTotal() - targetTotal;
  if (excess <= 0) return;

  const candidates = sections
    .map((section, index) => ({
      index,
      section,
      floor: Math.min(section.text.length, Math.max(240, section.heading.length + SECTION_OMISSION_MARKER.length + 80))
    }))
    .filter((item) => item.section.priority === priority && item.section.text.length > item.floor);

  let remainingShrinkable = candidates.reduce((sum, item) => sum + (item.section.text.length - item.floor), 0);
  if (remainingShrinkable <= 0) return;

  for (const item of candidates) {
    if (excess <= 0 || remainingShrinkable <= 0) break;
    const shrinkable = item.section.text.length - item.floor;
    const share = Math.min(shrinkable, Math.ceil((shrinkable / remainingShrinkable) * excess));
    remainingShrinkable -= shrinkable;
    const budget = Math.max(item.floor, item.section.text.length - share);
    if (budget < item.section.text.length) {
      item.section.text = sliceFenceSafe(item.section.text, budget, SECTION_OMISSION_MARKER);
      trimmedSections.push(item.section.heading || `section-${item.index + 1}`);
      excess = currentTotal() - targetTotal;
    }
  }
}


export function boundBrief(text: string, maxChars: number): { text: string; truncated: boolean; trimmedSections: string[] } {
  if (text.length <= maxChars) return { text, truncated: false, trimmedSections: [] };

  const sections = splitBriefSections(text);
  if (sections.length < 3) {
    return { text: sliceFenceSafe(text, maxChars, MIDDLE_OMISSION_MARKER), truncated: true, trimmedSections: [] };
  }

  const trimmedSections: string[] = [];
  trimPriorityPass(sections, 1, maxChars, trimmedSections);
  trimPriorityPass(sections, 2, maxChars, trimmedSections);

  const joined = sections.map((s) => s.text).join('\n\n');
  if (joined.length <= maxChars) {
    return { text: joined, truncated: true, trimmedSections };
  }
  return { text: sliceFenceSafe(joined, maxChars, MIDDLE_OMISSION_MARKER), truncated: true, trimmedSections };
}
