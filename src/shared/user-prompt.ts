/** Transport framing, not a second prompt source. Length keeps marker-like user text literal. */
export const MAX_CHATGPT_MESSAGE_CHARS = 96_000;
const CONTEXT_MARKER = 'PARADIGMEVE_CONTEXT';
const continuation = (text: string): string => /^\[\[CLF-(?:HANDOFF|RESUME):[A-Za-z0-9_-]{16,64}\]\]\n\n/.exec(text)?.[0] ?? '';
export function userPromptText(text: string): string | null {
  text = text.replace(/\r\n?/g, '\n');
  const exact = framedUserText(text);
  if (exact !== null || !/&#x20;/i.test(text)) return exact;
  // ChatGPT can read an app-sent message back with some spaces serialized as the literal
  // `&#x20;`, so the declared frame length no longer lands on the closing marker and the whole
  // internal frame was shown as the user's message (upstream chat-on-steroids #821). Accept the
  // frame only when decoding that one entity makes the declared length exact.
  return framedUserText(text.replace(/&#x20;/gi, ' '));
}

function framedUserText(text: string): string | null {
  const identity = continuation(text);
  const header = /^\[\[(PARADIGMEVE_CONTEXT|COS_CONTEXT):(\d{1,6})\]\]\n/.exec(text.slice(identity.length));
  if (header) {
    const end = identity.length + header[0].length + Number(header[2]);
    const boundary = `\n[[/${header[1]}]]\n\n`;
    return text.startsWith(boundary, end) ? identity + text.slice(end + boundary.length) : null;
  }
  // New opening messages put the user's real request first, improving provider-owned
  // chat titles. The trailing frame is still exact-length, not a heuristic strip.
  const suffix = /\n\n\[\[(PARADIGMEVE_CONTEXT|COS_CONTEXT):(\d{1,6}):(\d{1,6})\]\]\n/g;
  for (const candidate of text.matchAll(suffix)) {
    const instructionStart = candidate.index! + candidate[0].length;
    const instructionEnd = instructionStart + Number(candidate[2]);
    if (candidate.index === Number(candidate[3]) &&
        text.slice(instructionEnd) === `\n[[/${candidate[1]}]]`)
      return text.slice(0, candidate.index);
  }
  return null;
}

export function prependUserPrompt(text: string, instructions: string): string {
  text = text.replace(/\r\n?/g, '\n');
  instructions = instructions.replace(/\r\n?/g, '\n');
  const authored = userPromptText(text) ?? text;
  const identity = continuation(authored);
  // Keep the existing API name for callers; only new message framing moves the
  // instructions after the original authored request. Legacy prefixes still parse.
  return `${identity}${authored.slice(identity.length)}\n\n[[${CONTEXT_MARKER}:${instructions.length}:${authored.length}]]\n${instructions}\n[[/${CONTEXT_MARKER}]]`;
}
