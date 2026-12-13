const CHAT_HOSTS = new Set(['chatgpt.com', 'chat.openai.com']);
const CHAT_PATH = /^\/(?:g\/[^/]+\/)?c\/([0-9a-f-]{8,64})\/?$/i;

export function conversationIdFromChatUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 400 || /\s/.test(trimmed)) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : /^[a-z0-9.-]+\//i.test(trimmed) ? `https://${trimmed}` : null;
  if (!withScheme) return null;
  let url: URL;
  try { url = new URL(withScheme); } catch { return null; }
  if (url.username || url.password || !CHAT_HOSTS.has(url.hostname.toLowerCase())) return null;
  const match = CHAT_PATH.exec(url.pathname);
  return match ? match[1]!.toLowerCase() : null;
}
