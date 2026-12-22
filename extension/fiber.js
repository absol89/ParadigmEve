/**
 * The only code this extension runs in ChatGPT's own JavaScript context.
 *
 * A collapsed connector row shows the word "Called tool" and
 * nothing else, but the React Fiber behind it already knows exactly which tool ran, under
 * which connector, and how many further calls that single row is standing in for. That
 * last part is why this file has to exist at all — the page renders one row for a run of
 * calls, not always to the same tool, so the visible rows are not a list of the calls, and
 * no amount of DOM reading from the isolated world can recover the ones it folded away.
 * The same bounded bridge also reads account-evaluated model choices and the installed
 * connector's public tool declarations. Neither path exports account/session objects or
 * invokes React action callbacks; the named serverId$ signal is read only for durable
 * conversation identity. The isolated world owns UI actions and operation claims.
 *
 * Everything here is written on the assumption that it is the least trusted code in the
 * extension:
 *
 *  · **It runs where the page can reach it.** ChatGPT could replace `JSON.parse`,
 *    `postMessage`, `Array.prototype.map` — anything this file touches. Native references
 *    are captured at load, before the page has had a chance to react to us, and the file
 *    is kept short so there is little to subvert.
 *  · **It emits an allowlist, never a filtered copy.** Only the named fields below cross
 *    into the extension. Copying the props and deleting the sensitive parts would be a
 *    denylist, and one renamed field would be a leak — the request JSON has been observed
 *    carrying tool arguments verbatim.
 *  · **It emits no argument values at all, and does not even parse them.** Tool arguments
 *    are the user's own text and this app's own secrets, and there is no key-level
 *    allowlist that generalises across tools. The request payload is never handed to
 *    `JSON.parse`; only the tool path anchored at the very front of it is read, so `args`
 *    is never walked at all. The tool's identity is what relabelling actually needs; the
 *    app already knows the arguments for every call it ran itself.
 *  · **It fails closed.** An unrecognised Fiber shape yields `null` for that row, which
 *    leaves the row exactly as ChatGPT drew it. Guessing would put a wrong tool name on a
 *    real call, which is worse than the generic label it replaced.
 *
 * The receiving side treats everything here as page-controlled evidence regardless: the
 * page can post these same messages itself. See the trust note in content.js.
 */

(() => {
  'use strict';

  /** Bumped when the descriptor shape changes, so a stale pair cannot half-understand. */
  const VERSION = 12;
  // The MAIN world survives an extension reload because the ChatGPT document survives it.
  // Recovery may therefore execute this file again in a page that still has an older helper
  // listener. Keep at most one listener for this protocol version; content.js rejects older
  // versions, so a v5 listener can coexist harmlessly until the document itself navigates.
  const ACTIVE_HELPER = '__clfFiberHelper';
  const ASK = 'clf-fiber-ask';
  const REPLY = 'clf-fiber-reply';
  /** Only a successfully described connector row carries this scan reference. */
  const CONNECTOR = '[data-clf-fiber]';
  /**
   * A runaway guard on the climb, not a claim about how the page is shaped.
   *
   * This was 30, taken from an observed depth, and the live page put the group node at
   * exactly 30 — one past `up < MAX_CLIMB`. Every row of every chat then produced no
   * descriptor at all, silently, because failing closed is indistinguishable from a
   * browser where this helper never ran. What stops the climb now is `groupOf`'s own test
   * for the shape it wants; this number only keeps a detached or cyclic tree from looping.
   */
  const MAX_CLIMB = 80;
  const MAX_ROOT_DEPTH = 2048;
  const MAX_TEXT = 200;
  /** A page with more connector rows than this is not one we need to read exhaustively. */
  const MAX_ROWS = 400;
  /** Assistant turns whose message model is read for per-call evidence, newest first. */
  const MAX_TURNS = 6;
  /** Connector requests reported for one turn. Far above any real turn's call count. */
  const MAX_CALLS = 200;
  /** Public generated-image descriptors retained per turn. Pixels never cross this boundary. */
  const MAX_GENERATED_IMAGES = 200;
  /** ChatGPT's own assistant turn sections, which is where a turn's message model hangs. */
  const TURN_SECTION = 'section[data-testid^="conversation-turn"]';
  /**
   * The 2026-09-24 renderer: one element per exchange (user message + reply), keyed by the user
   * message id. Its message model is no longer reachable by climbing; it hangs below the element.
   */
  const EXCHANGE = '[data-turn-key]';
  const SHELL_TURN = ':is([data-app-shell-main-surface], [data-app-shell-focus-area="main"]) [data-thread-find-target="conversation"] [data-turn-key]';
  const SEARCH_UNIT = '[data-chatgpt-search-unit-key], [data-content-search-unit-key]';
  const USER_UNIT = '[data-turn-key] [data-chatgpt-search-unit-key$=":user"], [data-turn-key] [data-content-search-unit-key$=":user"]';
  /** Budget for one exchange's downward model search. The probe saw every hit well inside it. */
  const MAX_BELOW = 6000;
  const MAX_TURN_ITEMS = 5000;
  /** ChatGPT-rendered authored prose. Tool rows and this extension's own surfaces are excluded. */
  const MARKDOWN = '.markdown, [data-markdown-text-style]:not([data-markdown-text-style*="user"])';
  const TOOL = 'span[class*="tool-message"], div.pointer-events-none.contents';
  const GENERATED_IMAGE = '[class~="group/imagegen-image"] img';
  const OWN_SURFACES = '.clf-stream, .clf-stage, .clf-composer, .clf-boot';
  const MAX_RENDERED_HTML = 120_000;
  // A 15k–20k-token compaction answer is routinely 60k–90k characters. Capping public
  // assistant prose at 32k here made the canonical session transcript lose the back half
  // even though Compact & Resume itself carried the full DOM answer. One event still stays
  // comfortably below the 512 KiB bridge body cap alongside its bounded rendered HTML.
  // Safety guard only. Compact & Resume is specified in tokens (up to 30k), so this must be
  // comfortably larger than a normal handoff rather than acting as a second token budget.
  const MAX_RENDERED_TEXT = 256_000;
  /** Aggregate authored text/HTML copied through MAIN -> isolated world in one scan. */
  const MAX_RESPONSE_TEXT = MAX_TURNS * 512 * 1024;
  const MAX_TURN_TEXT = 512 * 1024;

  function budgetedText(value, budget, perValueLimit) {
    if (typeof value !== 'string' || !value || !budget || budget.remaining <= 0) return '';
    const limit = Math.max(0, Math.min(perValueLimit, budget.remaining));
    if (limit === 0) return '';
    const taken = value.slice(0, limit);
    budget.remaining -= taken.length;
    return taken;
  }
  /**
   * The connectors this app is reached through. Nothing else is ours to vouch for.
   *
   * ParadigmEve is the current primary app name. Historical Core/Desktop names stay here
   * because older conversations can keep those exact resource names cached for a long time;
   * dropping them would make their calls lose page evidence and be filed outside the chat
   * that made them. The name is not user input: ChatGPT takes `app_name`
   * from the `resource_name` this app serves in its own protected-resource metadata
   * (`server.ts`), so these are this app naming itself rather than labels somebody typed.
   * The pre-1.7.1 name stays for the same reason.
   *
   * Exact names, never a prefix: `ParadigmEve Backup` would be somebody else's
   * connector, and a prefix test would have this app vouch for its traffic.
   */
  const OUR_APPS = ['Eve', 'ParadigmEve', 'ParadigmEve Core', 'ParadigmEve Desktop', 'TobisComputer'];

  /** Whether an `invoked_resource.app_name` names one of this app's own connectors. */
  function ourApp(name) {
    if (typeof name !== 'string') return false;
    for (let at = 0; at < OUR_APPS.length; at++) if (OUR_APPS[at] === name) return true;
    return false;
  }

  /** Whether a request path — `/<connector>/link_…/<tool>` — is one of ours. */
  function ourPath(path) {
    if (typeof path !== 'string' || path.charCodeAt(0) !== 47) return false;
    const end = path.indexOf('/', 1);
    return end > 1 && ourApp(path.slice(1, end));
  }
  /**
   * The tool path at the very front of a request payload.
   *
   * Anchored, and it stops at the first quote, so it can only ever see the path — never a
   * key or value from `args`, including the `path` argument a file tool takes, which is a
   * second `"path"` later in the same string.
   */
  const PATH_HEAD = /^\s*\{\s*"path"\s*:\s*"([^"\\]{1,200})"/;
  /** A tool name we are willing to put on a row. */
  const NAME = /^[a-z0-9_.-]{1,64}$/i;

  // Captured before the page can swap them. If the page has already replaced one of these
  // at load time there is nothing to be done about it, but it cannot do so afterwards.
  const post = window.postMessage.bind(window);
  const own = Object.prototype.hasOwnProperty;

  /** A short, plain string or null. Never a number, object, or anything with a toString. */
  function str(value) {
    return typeof value === 'string' && value.length > 0 ? value.slice(0, MAX_TEXT) : null;
  }

  function num(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  function int(value) {
    const raw = num(value);
    return raw === null ? 0 : Math.max(0, Math.min(999, Math.round(raw)));
  }

  let currentPaths = null;
  function committedPath(fiber) {
    const path = [], seen = new Set();
    let at = fiber, base = null, paired = false;
    const view = (node, parent) => ({ key: node.key, memoizedProps: node.memoizedProps,
      memoizedState: node.memoizedState, updateQueue: node.updateQueue, dependencies: node.dependencies,
      tag: node.tag, stateNode: node.stateNode, child: node.child, sibling: node.sibling, return: parent });
    const remember = (node, value) => {
      currentPaths?.set(node, value);
      if (node.alternate) currentPaths?.set(node.alternate, value);
    };
    while (at && path.length < MAX_ROOT_DEPTH) {
      if (seen.has(at)) return null;
      seen.add(at);
      const cached = currentPaths?.get(at);
      if (cached && cached.root.current === cached.current) { base = cached; break; }
      paired ||= !!at.alternate;
      if (at.tag === 3) {
        const root = at.stateNode, current = root?.current;
        if (!current || (current !== at && current !== at.alternate)) return null;
        base = { root, current, node: current, view: view(current, null) };
        remember(at, base);
        break;
      }
      path.push(at); at = at.return;
    }
    if (!base) return !paired && !at && path.every(node => typeof node.tag !== 'number') ? fiber : null;
    let budget = 4096;
    for (let index = path.length - 1; index >= 0; index--) {
      const wanted = path[index];
      let selected = null;
      for (let child = base.node.child; child; child = child.sibling) {
        if (--budget < 0) return null;
        if (child !== wanted && child !== wanted.alternate) continue;
        if (selected) return null;
        selected = child;
      }
      if (!selected || base.root.current !== base.current) return null;
      base = { root: base.root, current: base.current, node: selected, view: view(selected, base.view) };
      remember(wanted, base);
    }
    return base.view;
  }

  /**
   * The React Fiber node for a DOM element.
   *
   * React hangs it off a property whose name carries a per-build random suffix, so the
   * key has to be discovered rather than named.
   */
  function fiberOf(node) {
    for (const key in node) {
      if (key.charCodeAt(0) === 95 && key.indexOf('__reactFiber$') === 0) return committedPath(node[key]);
    }
    return null;
  }

  /**
   * The props of the node that renders exactly this row's group of messages.
   *
   * Two shapes are reachable by climbing from a row, and only one of them may be used.
   * The near one — observed live at depth 30 — carries `messages`, where `messages[0]` is
   * this row's own request and everything after it is other rows' business. The far one,
   * around depth 43, carries `allMessages`/`turn` for the *whole* turn; reading a row's
   * identity out of that means picking one of a turn's many requests by position, which is
   * how a row ends up labelled with a neighbour's tool. So the turn-level node is not a
   * fallback, it is a stop: reaching it means this row's group was not found, and a row
   * with no group keeps the label ChatGPT gave it.
   */
  function groupOf(fiber) {
    let at = fiber;
    for (let up = 0; at && up < MAX_CLIMB; up++, at = at.return) {
      const props = at.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      if (Array.isArray(props.allMessages) || (props.turn && typeof props.turn === 'object')) return null;
      if (Array.isArray(props.messages) && props.messages.length > 0) return props;
    }
    return null;
  }
  /**
   * The complete message list for this logical turn, read separately from the row group.
   *
   * Row identity must never come from this list because it contains many requests. For
   * attribution cardinality, though, that is exactly the useful property: it lets us count
   * how many requests in the turn actually target TobisComputer instead of treating
   * ChatGPT's folded-row count as if api_tool metadata calls were local MCP calls.
   */
  function turnMessagesOf(fiber) {
    let at = fiber;
    for (let up = 0; at && up < MAX_CLIMB; up++, at = at.return) {
      const props = at.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const turn = props.turn;
      if (turn && typeof turn === 'object' && Array.isArray(turn.messages)) return turn.messages;
      if (Array.isArray(props.allMessages)) return props.allMessages;
    }
    return null;
  }

  /** ChatGPT's message model shape: an id and an author role. Nothing else is trusted here. */
  function modelMessage(value) {
    return Boolean(value && typeof value === 'object' && typeof value.id === 'string' && value.id &&
      value.author && typeof value.author === 'object' && typeof value.author.role === 'string');
  }

  /** Page-model phases of a rendered assistant item, mapped to the model's own channel names. */
  const ITEM_CHANNELS = { final_answer: 'final', commentary: 'commentary' };

  /**
   * One rendered assistant item as a page-model message, or null.
   *
   * Live 2026-09-26 the renderer stopped passing message objects through props at all. Each unit
   * renders `props.item = { type: 'assistant-message', messageId, latestMessageId,
   * sourceMessageIds, content: '<markdown>', phase: 'final_answer', completed: true,
   * turnExchangeId }`, and a provider below it carries `props.value = { messageId, isStreaming,
   * conversationId, turnId }`. Nothing else about the message is exposed, so this is the model.
   *
   * Identity is the provider's own id and must be unanimous: an item built from several messages,
   * or one whose context names another conversation, is not guessed at. A phase this file does
   * not know may be private reasoning and is dropped. The item is final only when ChatGPT says so
   * three ways — `final_answer`, `completed`, and a context that is not streaming — so a reply
   * still being written stays partial however complete its text already looks.
   */
  /** A reply that is nothing but content references to other messages. */
  const ONLY_CONTENT_REFERENCES = /^\s*(?:::chatgpt-content-reference\{[^}\n]*\}\s*)+$/;
  /**
   * The words of a rendered assistant item. ChatGPT's GPT-6 renderer (DIL, 2026-10-08, ported from
   * Chat On Steroids 2.1.31) leaves only `::chatgpt-content-reference{…}` in `content` and keeps the
   * reply as `fallbackMarkdown` on the one `dil` reference that names this same message, the text the
   * page shows when its widget cannot render. Read before this, every GPT-6 reply reached Eve's chat
   * and archive as a reference id. Anything else keeps its content; an unresolved wrapper stays the
   * wrapper so the recorder can hold it as incomplete evidence.
   */
  function renderItemText(item) {
    const content = typeof item?.content === 'string' ? item.content : '';
    if (!ONLY_CONTENT_REFERENCES.test(content)) return content;
    const id = str(item.messageId);
    const own = (Array.isArray(item.contentReferences) ? item.contentReferences : []).filter(reference =>
      reference && reference.type === 'dil' && id && reference.source_message_id === id &&
      typeof reference.model_dil_v2?.fallbackMarkdown === 'string' && reference.model_dil_v2.fallbackMarkdown.trim());
    // Rich replies may have several DIL blocks pointing at the same provider message.
    // A shared fallback represents the complete reply, not one paragraph per widget.
    // Never concatenate differing fallbacks: their ordering/completeness is unproven.
    const fallbacks = [...new Set(own.map(reference => reference.model_dil_v2.fallbackMarkdown))];
    return fallbacks.length === 1 ? unescapeFallbackMarkdown(fallbacks[0]).slice(0, MAX_RENDERED_TEXT) : content;
  }
  /**
   * The reply as the model wrote it. `fallbackMarkdown` keeps formatting but backslash-escapes every
   * literal punctuation mark in plain text (GPT-6, 2026-10-09: `2\^10 = 1024 \[ok\]`), while code spans
   * and fenced code keep theirs verbatim. Outside code each `\` before ASCII punctuation is dropped,
   * as Markdown does on rendering.
   */
  function unescapeFallbackMarkdown(markdown) {
    let fence = null;
    return markdown.split('\n').map(line => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.slice(line.indexOf(marker) + marker.length).trim()) fence = null;
        return line;
      }
      if (marker && !(marker[0] === '`' && line.slice(line.indexOf(marker) + marker.length).includes('`'))) { fence = marker; return line; }
      let out = '';
      for (let at = 0; at < line.length;) {
        const char = line[at];
        if (char === '\\' && /[!-\/:-@[-`{-~]/.test(line[at + 1] || '')) { out += line[at + 1]; at += 2; continue; }
        if (char === '`') {
          const run = /^`+/.exec(line.slice(at))[0];
          const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(line.slice(at + run.length));
          if (close) { const end = at + run.length + close.index + run.length; out += line.slice(at, end); at = end; continue; }
          out += run; at += run.length; continue;
        }
        out += char; at++;
      }
      return out;
    }).join('\n');
  }

  const TEMPORARY_CONVERSATION = /^(?:local-chatgpt:|WEB:)/;
  function typedItemMessage(item, contexts, pageConversationId, diagnostic) {
    const id = str(item.messageId) || str(item.latestMessageId);
    const sources = Array.isArray(item.sourceMessageIds) ? item.sourceMessageIds : [];
    const own = contexts.filter(context => context.messageId === id);
    const note = (key, seen) => { if (diagnostic && seen) diagnostic[key]++; };
    note('answerNoId', !id);
    note('answerOtherId', item.latestMessageId != null && item.latestMessageId !== id);
    note('answerOtherSource', sources.some(source => source !== id));
    note('answerTemporaryChat', own.some(context => TEMPORARY_CONVERSATION.test(context.conversationId || '')));
    note('answerForeignChat', own.some(context => context.conversationId && context.conversationId !== pageConversationId &&
      !TEMPORARY_CONVERSATION.test(context.conversationId)));
    note('answerNoText', !renderItemText(item));
    note('answerPhase', item.phase != null && !Object.prototype.hasOwnProperty.call(ITEM_CHANNELS, item.phase));
    return renderItemMessage({ ...item, messageId: id, latestMessageId: id, sourceMessageIds: null },
      contexts.filter(context => !TEMPORARY_CONVERSATION.test(context.conversationId || '')), pageConversationId);
  }

  function renderItemMessage(item, contexts, pageConversationId) {
    if (!item || typeof item !== 'object' || item.type !== 'assistant-message') return null;
    const id = str(item.messageId);
    if (!id || !/^[a-zA-Z0-9._:-]{1,256}$/.test(id)) return null;
    if (item.latestMessageId !== undefined && item.latestMessageId !== null && item.latestMessageId !== id) return null;
    if (item.sourceMessageIds !== undefined && item.sourceMessageIds !== null &&
        (!Array.isArray(item.sourceMessageIds) || item.sourceMessageIds.some(source => source !== id))) return null;
    const text = renderItemText(item);
    if (!text) return null;
    const phase = item.phase === undefined || item.phase === null ? null : item.phase;
    if (phase !== null && !Object.prototype.hasOwnProperty.call(ITEM_CHANNELS, phase)) return null;
    const own = contexts.filter(context => context.messageId === id);
    if (own.some(context => context.conversationId && pageConversationId && context.conversationId !== pageConversationId)) return null;
    const final = phase === 'final_answer' && item.completed === true &&
      own.length > 0 && own.every(context => context.isStreaming === false);
    const turnExchangeId = str(item.turnExchangeId);
    return {
      id,
      author: { role: 'assistant' },
      recipient: 'all',
      ...(phase ? { channel: ITEM_CHANNELS[phase] } : {}),
      status: item.completed === true ? 'finished_successfully' : 'in_progress',
      end_turn: final,
      content: { content_type: 'text', parts: [text] },
      metadata: turnExchangeId ? { turn_exchange_id: turnExchangeId } : {},
      // A finished item's provider id is the server's final message id: durable without a creation
      // time, which render items do not carry. See authoredAssistantMessages.
      renderItemFinal: final
    };
  }

  /**
   * One rendered user item as a page-model message, or null.
   *
   * The same renderer renders the user side as `props.item = { type: 'user-message', messageId,
   * serverMessageId, message: '<exact authored text>' }` (live 2026-09-27). Compact & Resume finds its
   * `[[CLF-HANDOFF:…]]` / `[[CLF-RESUME:…]]` markers in exactly these messages, so without them every
   * handoff was sent, answered with a full brief, and never collected. Identity must be unanimous:
   * `serverMessageId` agrees, and the item is the user message its exchange is keyed by.
   */
  /**
   * Rendered user items keep browser uploads in several lists. Live 2.3.6 c14 (2026-10-06): an image
   * attached on chatgpt.com left `attachments` empty while ChatGPT showed it; the item also carries
   * `chatGptImageAttachments`, `chatGptFileAttachments` and `images`. Every list is read the same way:
   * only an explicit provider file id (a typed pointer, or an id field) is identity, and an image MIME
   * type is required except in the two lists that hold nothing but images. DOM URLs never supply identity.
   */
  const USER_ITEM_UPLOAD_LISTS = ['attachments', 'chatGptImageAttachments', 'chatGptFileAttachments', 'images'];
  const USER_ITEM_IMAGE_ONLY_LISTS = new Set(['chatGptImageAttachments', 'images']);
  const PROVIDER_FILE_ID = /^file[_-][A-Za-z0-9_-]{8,100}$/;
  const PROVIDER_FILE_POINTER = /^(?:sediment:\/\/(file_[A-Za-z0-9_-]{8,100})|file-service:\/\/(file-[A-Za-z0-9_-]{8,100}))$/;
  function userItemFileId(value) {
    if (typeof value !== 'string') return null;
    if (PROVIDER_FILE_ID.test(value)) return value;
    const pointer = PROVIDER_FILE_POINTER.exec(value);
    return pointer ? pointer[1] || pointer[2] : null;
  }
  function userItemUpload(entry, imageOnly) {
    if (typeof entry === 'string') {
      const id = userItemFileId(entry);
      return id && imageOnly ? { id, mime: null } : null;
    }
    if (!entry || typeof entry !== 'object') return null;
    const ids = [entry.id, entry.fileId, entry.file_id, entry.assetId, entry.asset_pointer, entry.assetPointer]
      .map(userItemFileId).filter(Boolean);
    if (!ids.length || ids.some(other => other !== ids[0])) return null;
    const mimes = [entry.mime_type, entry.mimeType, entry.contentType, entry.content_type]
      .filter(value => typeof value === 'string' && value);
    if (mimes.some(other => other !== mimes[0])) return null;
    const mime = mimes[0] || null;
    if (mime ? !/^image\/[a-z0-9.+-]{1,80}$/i.test(mime) : !imageOnly) return null;
    const name = [entry.name, entry.fileName, entry.file_name].find(value => typeof value === 'string' && value.length > 0 && value.length <= 200) || null;
    const size = [entry.size, entry.fileSize, entry.size_bytes].find(value => Number.isSafeInteger(value) && value >= 0 && value <= 512 * 1024 * 1024);
    const width = Number.isInteger(entry.width) && entry.width > 0 && entry.width <= 30_000 ? entry.width : null;
    const height = Number.isInteger(entry.height) && entry.height > 0 && entry.height <= 30_000 ? entry.height : null;
    return { id: ids[0], mime, name, size: size ?? null, width, height };
  }
  function userItemUploads(item) {
    const uploads = [];
    const seen = new Set();
    for (const list of USER_ITEM_UPLOAD_LISTS) {
      const entries = Array.isArray(item[list]) ? item[list] : [];
      for (const entry of entries.slice(0, 20)) {
        const upload = userItemUpload(entry, USER_ITEM_IMAGE_ONLY_LISTS.has(list));
        if (!upload || seen.has(upload.id)) continue;
        seen.add(upload.id);
        uploads.push(upload);
        if (uploads.length >= 4) return uploads;
      }
    }
    return uploads;
  }
  /** Shape only, for the field-key trace: list lengths, element types and element key names. */
  function userItemUploadShape(item) {
    const shape = {};
    for (const list of USER_ITEM_UPLOAD_LISTS) {
      const entries = Array.isArray(item[list]) ? item[list] : null;
      if (!entries) continue;
      const first = entries[0];
      const kind = first === undefined ? 'none' : typeof first === 'string'
        ? (PROVIDER_FILE_ID.test(first) ? 'file-id' : PROVIDER_FILE_POINTER.test(first) ? 'pointer' : 'string')
        : first && typeof first === 'object' ? 'object' : typeof first;
      const keys = first && typeof first === 'object' ? Object.keys(first).filter(key => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)).slice(0, 12) : [];
      shape[list] = { len: Math.min(99, entries.length), kind, keys };
    }
    return shape;
  }

  function renderUserItemMessage(item, exchangeKey) {
    if (!item || typeof item !== 'object' || item.type !== 'user-message') return null;
    const id = str(item.messageId);
    if (!id || !/^[a-zA-Z0-9._:-]{1,256}$/.test(id) || id !== exchangeKey) return null;
    if (item.serverMessageId !== undefined && item.serverMessageId !== null && item.serverMessageId !== id) return null;
    if (typeof item.message !== 'string') return null;
    // Render items, rather than model messages, now own browser uploads too. Copy only
    // explicit provider file identity and image metadata; DOM URLs never supply identity.
    const attachments = [];
    const parts = [];
    for (const upload of userItemUploads(item)) {
      parts.push({ content_type: 'image_asset_pointer',
        asset_pointer: (upload.id.startsWith('file_') ? 'sediment://' : 'file-service://') + upload.id,
        ...(upload.width ? { width: upload.width } : {}), ...(upload.height ? { height: upload.height } : {}) });
      if (upload.name && upload.size !== null) {
        attachments.push({ id: upload.id, name: upload.name, size: upload.size, mime_type: upload.mime || 'image/png' });
      }
    }
    if (!item.message && !parts.length) return null;
    parts.push(item.message);
    return { id, author: { role: 'user' }, recipient: 'all', status: 'finished_successfully',
      content: { content_type: parts.length > 1 ? 'multimodal_text' : 'text', parts },
      metadata: attachments.length ? { attachments } : {} };
  }

  /** The conversation this page shows, from its own address. */
  function pageConversationId() {
    try {
      const match = /\/c\/([0-9a-f-]{36})(?:[/?#]|$)/i.exec(location.pathname);
      return match ? match[1].toLowerCase() : null;
    } catch {
      return null;
    }
  }

  /**
   * The message model of one current-renderer exchange, read below its element.
   *
   * Climbing 60 levels up from `[data-turn-key]` finds only conversation ids now; the turn's
   * messages are props of its descendants (per-unit `message`/`messages`, or a whole
   * `turn.messages` list). Collect every model-shaped message in the subtree once by id. A whole
   * turn list is taken as-is only when it already holds every message found, because it is then in
   * ChatGPT's order; otherwise the union is ordered by create_time and then by tree order. Only this
   * exchange's own subtree is walked, so no neighbour's messages can be picked up.
   *
   * The reply is not allowed to depend on how much precedes it. A tool-heavy exchange mounts its
   * user bubble and a large "Worked for …" activity tree before the reply unit, and one budgeted
   * depth-first walk found the request ids there but ran out before the reply's own `message`
   * (live 2026-09-25/26: every Eve reply missing while its tool calls were attributed). So:
   * rendered prose is never descended into (it cannot hold the model and is most of the tree),
   * and when the walk is still cut short every search unit of this exchange gets its own branch
   * read — climbing from the unit to the exchange and a bounded walk below it — so each unit's
   * message is reached directly.
   */
  /**
   * ChatGPT's typed record of one exchange (`entry.turn.items`), when this section's Fiber branch
   * carries it, or null. Bound to the exchange by id: an entry for another turn is never read
   * (Chat On Steroids `shellTurnSource`).
   */
  function typedTurnOf(fiber, turnId, section, diagnostic = null) {
    if (!turnId) return null;
    for (let at = fiber, up = 0; at && up < 16; up++, at = at.return) {
      const entry = at.memoizedProps && typeof at.memoizedProps === 'object' ? at.memoizedProps.entry : null;
      if (!entry || typeof entry !== 'object' || !entry.turn || !Array.isArray(entry.turn.items)) continue;
      if (diagnostic) diagnostic.typedCandidates++;
      if (entry.turn.items.length > MAX_TURN_ITEMS) {
        if (diagnostic) diagnostic.typedTooLarge++;
        return null;
      }
      let shellConversationId = null;
      if (section?.matches?.(SHELL_TURN) && entry.id !== turnId) {
        const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
        const keys = [...new Set([...section.querySelectorAll('[data-content-search-turn-key]')]
          .filter(node => node.closest(EXCHANGE) === section)
          .map(node => node.getAttribute('data-content-search-turn-key')))];
        const users = entry.turn.items.filter(item => item?.type === 'user-message');
        const opening = users[0];
        if (!uuid.test(turnId) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 ||
            keys.length !== 1 ||
            (keys[0] !== entry.id && keys[0] !== turnId && !/^fallback-turn-\d{1,6}$/.test(keys[0]))) {
          if (diagnostic) diagnostic.typedKeyRefused++;
          return null;
        }
        if (opening?.messageId !== turnId ||
            (opening.serverMessageId != null && opening.serverMessageId !== turnId) ||
            users.filter(item => item.messageId === turnId).length !== 1) {
          if (diagnostic) diagnostic.typedOwnerRefused++;
          return null;
        }
        const route = pageConversationId();
        const entryId = str(entry.conversationId);
        const evidence = conversationEvidenceOf(fiber);
        const serverEntry = entryId && !entryId.startsWith('local-chatgpt:') && !entryId.startsWith('WEB:');
        const bound = !serverEntry
          ? shellConversation(shellQueries(fiber), entryId, evidence)
          : evidence.conflict || (evidence.conversationId && evidence.conversationId !== entryId)
            ? { conversationId: null, conflict: true }
            : { conversationId: entryId, conflict: false };
        if (!route || bound.conflict || bound.conversationId !== route) {
          if (diagnostic) diagnostic.typedConversationRefused++;
          return null;
        }
        shellConversationId = route;
      } else if (entry.id !== turnId) {
        if (diagnostic) diagnostic.typedKeyRefused++;
        return null;
      }
      if (diagnostic) diagnostic.typedAccepted++;
      return { entry, items: entry.turn.items, complete: entry.turn.status === 'complete', shellConversationId };
    }
    return null;
  }

  /** The mounted query owner's cache; never retained across navigation (Chat On Steroids). */
  function shellQueries(fiber) {
    try {
      for (let at = fiber, up = 0; at && up < MAX_CLIMB; up++, at = at.return) {
        const client = at.memoizedProps && at.memoizedProps.client;
        if (!client || typeof client.getQueryCache !== 'function') continue;
        const queries = client.getQueryCache()?.getAll();
        return Array.isArray(queries) && queries.length <= 512 ? queries : [];
      }
    } catch { /* Optional metadata must not cost the mounted transcript. */ }
    return [];
  }

  /** Exact local/server pair only; a route or the latest cached chat is not a join. */
  function shellConversation(queries, localId, evidence) {
    if (evidence.conflict || !localId || !localId.startsWith('local-chatgpt:')) return evidence;
    let found = evidence.conversationId;
    for (const query of queries) {
      const key = query && query.queryKey;
      if (!Array.isArray(key) || key.length !== 2 || key[0] !== 'chatgpt-conversation-details' || key[1]?.clientConversationId !== localId) continue;
      const server = key[1].serverConversationId;
      if (typeof server !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(server)) continue;
      if (found && found !== server) return { conversationId: null, conflict: true };
      found = server;
    }
    return { conversationId: found, conflict: false };
  }

  /**
   * The live mapping the GPT-6 shell renders this exact entry from. Reads published React values
   * only, fenced by the entry, its turn object and its user message id; false when two disagree.
   */
  function shellLiveMapping(fiber, entry) {
    const user = entry.turn.items.find(item => item && item.type === 'user-message');
    const userId = str(user && user.messageId) || str(user && user.serverMessageId);
    if (!userId) return null;
    const snapshots = new Map();
    const inspected = new WeakSet();
    const value = (object, key) => object && typeof object === 'object'
      ? Object.getOwnPropertyDescriptor(object, key)?.value : undefined;
    let conflict = false;
    const inspect = candidate => {
      if (!candidate || typeof candidate !== 'object' || inspected.has(candidate)) return;
      inspected.add(candidate);
      const conversation = value(candidate, 'renderedConversation'), turns = value(candidate, 'renderedTurns');
      const mapping = value(conversation, 'mapping');
      if (!mapping || !Array.isArray(turns) || turns.length > 4096 ||
          turns.filter(turn => turn && turn.id === entry.id && turn.turn === entry.turn).length !== 1) return;
      const node = value(mapping, userId), message = value(node, 'message');
      if (value(node, 'id') !== userId || value(message, 'id') !== userId || message.author?.role !== 'user') return;
      const prior = snapshots.get(mapping);
      if (prior && prior.renderedConversation.current_node !== conversation.current_node) conflict = true;
      snapshots.set(mapping, candidate);
    };
    let remaining = 2048;
    for (let at = fiber, up = 0; at && up < MAX_CLIMB && remaining > 0; up++, at = at.return) {
      if (at.memoizedProps?.conversationId !== entry.conversationId) continue;
      for (let hook = at.memoizedState; hook && remaining-- > 0; hook = hook.next) {
        const state = value(hook, 'memoizedState');
        inspect(state); if (Array.isArray(state)) inspect(state[0]);
      }
      const data = at.updateQueue?.memoCache?.data;
      if (!Array.isArray(data) || data.length > 32) continue;
      for (const row of data) {
        if (!Array.isArray(row) || row.length > 1024) continue;
        for (const item of row) { if (--remaining < 0) break; inspect(item); }
      }
    }
    return conflict || snapshots.size > 1 || remaining <= 0 ? false : snapshots.values().next().value || null;
  }

  /** The rendered current path back to this entry's own user message, or nothing. */
  function shellCurrentPath(snapshot, entry) {
    if (!snapshot || snapshot.renderedTurns.at(-1)?.turn !== entry.turn) return [];
    const mapping = snapshot.renderedConversation.mapping, ids = [], seen = new Set();
    let id = snapshot.renderedConversation.current_node;
    for (let at = 0; at < MAX_ROWS && typeof id === 'string' && id.length <= MAX_TEXT && !seen.has(id); at++) {
      const node = Object.getOwnPropertyDescriptor(mapping, id)?.value, message = node && node.message;
      if (!node || node.id !== id || !message || message.id !== id) return [];
      seen.add(id); ids.push(id);
      if (message.author?.role === 'user') {
        const user = entry.turn.items.find(item => item && item.type === 'user-message');
        return id === (user?.messageId || user?.serverMessageId) && entry.turn.messageIds.every(value => seen.has(value))
          ? ids.reverse() : [];
      }
      id = node.parent;
    }
    return [];
  }

  /**
   * The request ids of one GPT-6 typed exchange, read from ChatGPT's own message mapping.
   *
   * The typed items the shell renders carry no `metadata.request_id`, so `requestIdsOf` found none
   * and every connector call of a GPT-6 chat was filed under Unattributed activity (2026-10-12: a
   * whole session of exec_command calls, and `agents` refused with WORKER_IDENTITY_LOST). The
   * mapping holds the same messages with their metadata. Ids only, fenced as in Chat On Steroids
   * 2.1.35 (`shellRequestMetadata`): one exact conversation, one live snapshot of this entry.
   */
  function typedTurnRequestIds(fiber, typed) {
    const entry = typed && typed.entry;
    const ids = entry && entry.turn.messageIds;
    if (!Array.isArray(ids) || ids.length > MAX_ROWS) return [];
    const queries = shellQueries(fiber);
    const conversation = shellConversation(queries, str(entry.conversationId),
      typed.shellConversationId ? { conversationId: typed.shellConversationId, conflict: false } : conversationEvidenceOf(fiber));
    if (conversation.conflict) return [];
    let live;
    try { live = shellLiveMapping(fiber, entry); } catch { return []; }
    if (live === false || (!conversation.conversationId && !live)) return [];
    const matches = conversation.conversationId ? queries.filter(query => Array.isArray(query?.queryKey) && query.queryKey.length === 2 &&
      query.queryKey[0] === 'chatgpt-conversation' && query.queryKey[1] === conversation.conversationId) : [];
    if (matches.length > 1) return [];
    const data = matches[0]?.state?.data;
    if (data?.conversation_id && data.conversation_id !== conversation.conversationId) return [];
    const mapping = live?.renderedConversation?.mapping || data?.mapping;
    if (!mapping || typeof mapping !== 'object') return [];
    const wanted = new Set([...ids, ...shellCurrentPath(live, entry)]);
    // A connector call's invocation message can leave messageIds once its result replaces it.
    const visit = items => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (item && item.type === 'chatgpt-reasoning-group') visit(item.items);
        else if (item && item.type === 'mcp-tool-call' && str(item.callId)) wanted.add(str(item.callId));
      }
    };
    visit(entry.turn.items);
    const messages = [];
    for (const id of wanted) {
      if (messages.length >= MAX_ROWS) break;
      if (typeof id !== 'string' || !id || id.length > MAX_TEXT || !own.call(mapping, id)) continue;
      const node = Object.getOwnPropertyDescriptor(mapping, id)?.value, message = node && node.message;
      if (!node || node.id !== id || !message || message.id !== id) continue;
      const request = str(message.metadata?.request_id), cached = data?.mapping?.[id]?.message;
      // The live and cached copies of one message must not disagree about its request.
      if (live && cached?.id === id && request && cached.metadata?.request_id && cached.metadata.request_id !== request) return [];
      messages.push({ id, create_time: num(message.create_time), metadata: { request_id: request } });
    }
    return requestIdsOf(messages);
  }

  function exchangeMessagesOf(fiber, section, imageTraces, typed, diagnostic = null) {
    const byId = new Map();
    let whole = null;
    let order = 0;
    const items = new Map();
    const contexts = [];
    const add = (value, itemOrder) => {
      order++;
      if (!modelMessage(value) || byId.has(value.id)) return;
      byId.set(value.id, { message: value, order: itemOrder ?? order });
    };
    const read = (at) => {
      const props = at.memoizedProps;
      if (!props || typeof props !== 'object') return;
      if (props.item && typeof props.item === 'object' &&
          (props.item.type === 'assistant-message' || props.item.type === 'user-message') && !items.has(props.item)) {
        items.set(props.item, ++order);
      }
      const value = props.value;
      if (value && typeof value === 'object' && typeof value.messageId === 'string' && typeof value.isStreaming === 'boolean' &&
          !contexts.includes(value)) contexts.push(value);
      const turn = props.turn && typeof props.turn === 'object' ? props.turn : null;
      const lists = [turn && turn.messages, props.allMessages, props.messages];
      for (let l = 0; l < lists.length; l++) {
        const list = lists[l];
        if (!Array.isArray(list)) continue;
        if (l < 2 && list.length > 0 && list.every(modelMessage) && (!whole || list.length > whole.length)) whole = list;
        for (let m = 0; m < list.length; m++) add(list[m]);
      }
      add(props.message);
    };
    const prose = (at) => {
      try {
        const node = at.stateNode;
        return Boolean(node && node.nodeType === 1 && node.matches(MARKDOWN));
      } catch {
        return false;
      }
    };
    const below = (root, budget) => {
      const stack = [root && root.child];
      let visited = 0;
      while (stack.length && visited < budget) {
        const at = stack.pop();
        if (!at) continue;
        visited++;
        read(at);
        if (at.sibling) stack.push(at.sibling);
        if (at.child && !prose(at)) stack.push(at.child);
      }
      return stack.some(Boolean);
    };
    // A complete walk has already read every unit's branch.
    const truncated = below(fiber, MAX_BELOW);
    let units = [];
    try {
      units = truncated && section ? [...section.querySelectorAll(SEARCH_UNIT)]
        .filter(unit => unit.closest(EXCHANGE) === section && !unit.parentElement?.closest(SEARCH_UNIT)) : [];
    } catch {
      units = [];
    }
    for (const unit of units) {
      const own = fiberOf(unit);
      if (!own) continue;
      // The unit's wrappers up to (not including) the exchange's own element.
      const climbed = [];
      for (let at = own, up = 0; at && at !== fiber && up < MAX_CLIMB; up++, at = at.return) climbed.push(at);
      for (let at = climbed.length - 1; at >= 0; at--) read(climbed[at]);
      below(own, MAX_BELOW);
    }
    // Rendered items come after every model message, so a page still carrying the model wins.
    const conversationId = pageConversationId();
    // The exchange is keyed by its own user message; that item comes first, as on the page.
    const exchangeKey = section && section.getAttribute ? str(section.getAttribute('data-turn-key')) : null;
    for (const [item, itemOrder] of items) if (item.type === 'user-message') {
      const message = renderUserItemMessage(item, exchangeKey);
      if (item.messageId === exchangeKey && /^[0-9a-f-]{36}$/i.test(exchangeKey) && imageTraces.length < 4) {
        const keys = value => value && typeof value === 'object' ? Object.keys(value)
          .filter(key => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)).slice(0, 16) : [];
        const files = Array.isArray(item.attachments) ? item.attachments : [];
        const observed = byId.get(exchangeKey)?.message || message;
        const imageParts = Array.isArray(observed?.content?.parts) ? observed.content.parts : [];
        imageTraces.push({ msg: exchangeKey.slice(0, 8), source: byId.has(exchangeKey) ? 'model' : 'rendered-item',
          parts: Math.min(99, imageParts.filter(part => part?.content_type === 'image_asset_pointer').length),
          metaAtt: Math.min(99, files.length), uploads: Math.min(99, userItemUploads(item).length),
          itemKeys: keys(item), attachmentKeys: keys(files[0]), uploadShape: userItemUploadShape(item) });
      }
      add(message, itemOrder);
    }
    for (const [item, itemOrder] of items) if (item.type === 'assistant-message') {
      add(renderItemMessage(item, contexts, conversationId), itemOrder);
    }
    // The turn's own typed data (Chat On Steroids 2.1.35, 80d2b5a2/3874e9e6). GPT-6 writes each
    // interim sentence of a running turn as an assistant message nested in its collapsed working
    // group, which React does not render, so the walk above never meets it; and a reply ChatGPT
    // could not draw ("This response couldn't load") has no rendered streaming context to prove it
    // finished. ChatGPT's turn entry still holds both. Only ids the walk did not find are added: a
    // nested interim message is commentary and never ends the turn, and a top-level final answer
    // is final only when the item and the whole turn are complete.
    if (typed) {
      const topLevel = new Set(typed.items.filter(item => item?.type === 'assistant-message')
        .map(item => str(item.messageId) || str(item.latestMessageId)).filter(Boolean));
      for (const item of typed.items) {
        if (item?.type === 'user-message') {
          const message = renderUserItemMessage(item, exchangeKey);
          if (message && !byId.has(message.id)) add(message);
        } else if (item?.type === 'assistant-message') {
          const message = typedItemMessage(item, contexts, conversationId, diagnostic);
          if (!message) continue;
          if (!message.end_turn && item.phase === 'final_answer' && item.completed === true && typed.complete) {
            message.end_turn = true;
            message.renderItemFinal = true;
          }
          const known = byId.get(message.id);
          if (!known) add(message);
          else if (message.end_turn && !known.message.end_turn && 'renderItemFinal' in known.message) known.message = message;
        } else if (item?.type === 'chatgpt-reasoning-group' && Array.isArray(item.items)) {
          for (const step of item.items.slice(0, MAX_ROWS)) {
            const id = step?.type === 'assistant-message' ? str(step.messageId) || str(step.latestMessageId) : null;
            if (!id || topLevel.has(id) || byId.has(id)) continue;
            const message = typedItemMessage(step, contexts, conversationId, null);
            if (message && !ONLY_CONTENT_REFERENCES.test(message.content.parts[0])) {
              add({ ...message, channel: 'commentary', end_turn: false, renderItemFinal: false });
            }
          }
        }
      }
    }
    if (whole &&[...byId.keys()].every(id => whole.some(message => message.id === id))) return whole.slice();
    if (byId.size === 0) return null;
    const time = entry => {
      const raw = entry.message.create_time;
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : Infinity;
    };
    const entries = [...byId.values()];
    // Server timestamps cannot order a mixed model/render-item stream: rendered
    // commentary has none. Retain its original unit discovery ordinal instead of
    // moving it behind a timestamped final answer when synthesis runs at the end.
    const allTimed = entries.every(entry => time(entry) !== Infinity);
    return entries
      // The rendered user has no create_time. Sorting missing times last put its
      // causally earlier upload after a real model reply in mixed-renderer exchanges.
      .sort((left, right) => Number(right.message.id === exchangeKey) - Number(left.message.id === exchangeKey) ||
        (allTimed ? time(left) - time(right) : 0) || left.order - right.order)
      .map(entry => entry.message);
  }

  /**
   * ChatGPT's internal conversation identity attached to this Fiber branch.
   *
   * Absence and contradiction are deliberately different states. During navigation React can
   * leave props from chat A and chat B mounted on one branch for a tick. Returning plain null
   * for that shape used to make content.js treat the branch exactly like one that simply had
   * no conversation metadata, which let stale assistant messages from another chat be recorded
   * under the current URL. Preserve the conflict bit so the isolated world can fail closed.
   */
  function conversationEvidenceOf(fiber) {
    let found = null;
    const conversations = new Map();
    let at = fiber;
    for (let up = 0; at && up < MAX_CLIMB; up++, at = at.return) {
      const props = at.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const turn = props.turn && typeof props.turn === 'object' ? props.turn : null;
      // The mounted conversation.id can be a local WEB identity, not the /c id.
      // Its serverId$ signal is the read-only durable identity used by that same
      // conversation object. Read it once per object; never equate the local id
      // with the page route or infer ownership from the URL itself.
      const conversation = props.conversation && typeof props.conversation === 'object' ? props.conversation : null;
      if (conversation && !conversations.has(conversation)) {
        let serverId = null;
        try {
          const value = typeof conversation.serverId$ === 'function' ? conversation.serverId$() : null;
          if (typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) serverId = value;
        } catch { /* Unresolved signal carries no durable identity. */ }
        conversations.set(conversation, serverId);
      }
      const values = [props.clientThreadId, props.conversationId, conversation && conversation.id,
        Array.isArray(props.entry?.turn?.items) ? props.entry.conversationId : null,
        conversations.get(conversation), turn && turn.clientThreadId, turn && turn.conversationId];
      for (let index = 0; index < values.length; index++) {
        const value = str(values[index]);
        if (!value || value.startsWith('WEB:') || value.startsWith('local-chatgpt:')) continue;
        if (found && found !== value) return { conversationId: null, conflict: true };
        found = value;
      }
    }
    return { conversationId: found, conflict: false };
  }

  /** An authored assistant message object, when a rendered prose node exposes one directly. */
  function messageOf(fiber) {
    let found = null;
    let at = fiber;
    for (let up = 0; at && up < MAX_CLIMB; up++, at = at.return) {
      const props = at.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const candidate = props.message;
      if (!candidate || typeof candidate !== 'object') continue;
      const author = candidate.author;
      const id = str(candidate.id);
      if (!id || !author || author.role !== 'assistant') continue;
      if (requestOf(candidate) || resultOf(candidate)) continue;
      if (found && found !== id) return null;
      found = id;
    }
    return found;
  }

  /**
   * ChatGPT's own name for what a public assistant message is *for*.
   *
   * The page model routes assistant prose down three named channels, and they are not
   * interchangeable. `final` is the answer. `commentary` is the running narration a
   * tool-using turn shows between calls. `analysis` is the model's private scratch, which
   * this extension never records and never shows.
   *
   * Read as a plain string, absent included: page data old enough to carry no channel at all
   * keeps behaving exactly as it did before this field was known, rather than being
   * reclassified by a default.
   */
  function channelOf(message) {
    return message && typeof message === 'object' ? str(message.channel) : '';
  }

  /**
   * Whether this message is ChatGPT's private reasoning scratch rather than something it
   * said. Recording it would put chain-of-thought in the transcript; letting it stand as the
   * turn's newest public prose is worse, and is measured below.
   */
  function analysisMessage(message) {
    return channelOf(message) === 'analysis';
  }

  /**
   * Whether this message is, by ChatGPT's own routing, incapable of being the answer.
   *
   * Live 2026-08-31, on a finished tool-heavy turn with the Stop control already gone, the
   * page model held: the answer on `channel:'final'` with `end_turn:true` and
   * `status:'finished_successfully'`, and *after* it an empty message on `channel:'analysis'`
   * left at `status:'in_progress'` forever. A trailing `commentary` message left at
   * `end_turn:false` behaves the same way. Neither is a turn that is still running and
   * neither can ever become the answer — so neither may stand in front of the message that
   * is one.
   */
  function neverTerminalChannel(message) {
    const channel = channelOf(message);
    return channel === 'analysis' || channel === 'commentary';
  }

  function hiddenMessage(message) {
    const meta = message && typeof message === 'object' ? message.metadata : null;
    return Boolean(
      meta &&
      typeof meta === 'object' &&
      (meta.is_visually_hidden_from_conversation === true || meta.is_visually_hidden === true)
    );
  }

  /** Whether one page-model message is ChatGPT's own reasoning/thought object. */
  function thoughtMessage(message) {
    if (!message || typeof message !== 'object') return false;
    const author = message.author;
    const content = message.content;
    return Boolean(
      author &&
      author.role === 'assistant' &&
      content &&
      typeof content === 'object' &&
      content.content_type === 'thoughts' &&
      str(message.id)
    );
  }

  /**
   * ChatGPT's row-local identity for a rendered thought item.
   *
   * The live renderer exposes `memoizedProps.item = { type: 'thought', key:
   * 'thought-<message UUID>-<item index>', ... }` only a few Fibers above the visible row.
   * The UUID portion must resolve to an actual thought message in this turn; the full key is
   * retained because the suffix is page identity too and can distinguish two items owned by
   * one thought if ChatGPT ever emits them.
   */
  function thoughtItemOf(fiber, thoughtIds) {
    let found = null;
    let at = fiber;
    for (let up = 0; at && up < MAX_CLIMB; up++, at = at.return) {
      const props = at.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const item = props.item;
      if (!item || typeof item !== 'object' || item.type !== 'thought') continue;
      const key = str(item.key);
      if (!key) continue;
      const suffixAt = key.lastIndexOf('-');
      const suffix = suffixAt >= 0 ? key.slice(suffixAt + 1) : '';
      const owner = key.startsWith('thought-') && /^\d{1,6}$/.test(suffix) ? key.slice(8, suffixAt) : null;
      if (owner && !thoughtIds.has(owner)) continue;
      if (!owner) continue;
      if (found && found.messageId !== key) return null;
      found = { messageId: key, thoughtMessageId: owner };
    }
    return found;
  }

  /**
   * The public authored text carried by one ChatGPT assistant message, or null.
   *
   * Live turns contain many assistant-authored *internal* messages as well: connector
   * requests are `code`, and reasoning/tool-summary state is `thoughts`. The latter is the
   * shape that broke canonical prose capture in 1.8.1: a turn with 3 real text messages also
   * held 23 `thoughts` records, so the old positional fallback saw 26 candidate ids for 18
   * rendered Markdown nodes and (correctly) refused to guess. `content_type: text` is the
   * page model's explicit boundary for authored prose; `parts` then carries the raw Markdown
   * exactly as ChatGPT authored it.
   *
   * Do not fall back to arbitrary object/string fields. This helper runs in the page world
   * and its allowlist is a privacy boundary: only the public text payload crosses worlds.
   */
  function authoredText(message) {
    const content = message && typeof message === 'object' ? message.content : null;
    if (!content || typeof content !== 'object') return null;
    // ChatGPT Voice stores each spoken turn as `multimodal_text`: the words are
    // `audio_transcription` parts beside audio pointers. Before 2.3.5 only `text` was read, so
    // most Voice replies never reached Eve. Only the transcription text crosses worlds; audio
    // pointers and every other part stay in the page.
    if (content.content_type === 'multimodal_text') return voiceMessage(message) ? multimodalText(content) : null;
    if (content.content_type !== 'text') return null;
    if (Array.isArray(content.parts)) {
      let value = '';
      for (let at = 0; at < content.parts.length; at++) {
        const part = content.parts[at];
        if (typeof part !== 'string') continue;
        if (value) value += '\n';
        value += part;
        if (value.length >= MAX_RENDERED_TEXT) break;
      }
      value = value.slice(0, MAX_RENDERED_TEXT);
      return value.length > 0 ? value : null;
    }
    return typeof content.text === 'string' && content.text.length > 0
      ? content.text.slice(0, MAX_RENDERED_TEXT)
      : null;
  }

  /**
   * ChatGPT Voice can publish a final text message that is only a pointer to another
   * provider message, e.g. `::chatgpt-content-reference{index="0"
   * source_message_id="..."}`. The local archive must never treat that transport token as
   * the assistant's words. Parse only the exact observed wrapper and only an ordinary
   * provider message id; everything else stays ordinary authored text.
   */
  function contentReference(value) {
    if (typeof value !== 'string') return null;
    const match = /^::chatgpt-content-reference\{index="(\d{1,3})"\s+source_message_id="([A-Za-z0-9._:-]{1,256})"\}\s*$/.exec(value.trim());
    if (!match) return null;
    return { index: Number(match[1]), sourceMessageId: match[2] };
  }

  /** Resolve a provider content-reference through messages already present in this exact turn. */
  function resolvedAuthoredText(message, messagesById) {
    let current = message;
    const visited = new Set();
    for (let depth = 0; depth < 4; depth++) {
      const value = authoredText(current);
      const reference = contentReference(value);
      if (!reference) return { text: value, incomplete: false };
      if (visited.has(reference.sourceMessageId)) return { text: value, incomplete: true };
      visited.add(reference.sourceMessageId);
      const source = messagesById.get(reference.sourceMessageId);
      if (!source || source === current || source.author?.role !== 'assistant' || requestOf(source) || resultOf(source) ||
          hiddenMessage(source) || analysisMessage(source)) return { text: value, incomplete: true };
      current = source;
    }
    const value = authoredText(current);
    return { text: value, incomplete: Boolean(contentReference(value)) };
  }

  /**
   * Public words of a `multimodal_text` message: plain string parts and the `text` of
   * `audio_transcription` parts (Voice), in part order. Null when it holds none.
   */
  function multimodalText(content) {
    if (!content || !Array.isArray(content.parts)) return null;
    let value = '';
    for (let at = 0; at < content.parts.length; at++) {
      const part = content.parts[at];
      const text = typeof part === 'string' ? part
        : part && typeof part === 'object' && part.content_type === 'audio_transcription' && typeof part.text === 'string' ? part.text
          : '';
      if (!text) continue;
      if (value) value += '\n';
      value += text;
      if (value.length >= MAX_RENDERED_TEXT) break;
    }
    value = value.slice(0, MAX_RENDERED_TEXT);
    return value.trim() ? value : null;
  }

  /** True for a turn ChatGPT Voice spoke or heard (it carries an `audio_transcription` part). */
  function voiceMessage(message) {
    const content = message && typeof message === 'object' ? message.content : null;
    return Boolean(content && content.content_type === 'multimodal_text' && Array.isArray(content.parts) &&
      content.parts.some(part => part && typeof part === 'object' && part.content_type === 'audio_transcription'));
  }

  /** ChatGPT's own message creation time, normalized to epoch milliseconds when present. */
  function authoredTime(message) {
    const raw = message && typeof message === 'object' ? Number(message.create_time) : NaN;
    if (!Number.isFinite(raw) || raw <= 0) return null;
    // The live model uses epoch seconds (often fractional). Accept milliseconds too so a
    // renderer change cannot move a valid timestamp ~54,000 years into the past.
    return Math.round(raw < 10_000_000_000 ? raw * 1000 : raw);
  }

  /** Whether two optional page turn identities contradict one another. */
  function turnIdentityContradicts(left, right) {
    return Boolean(left && right && left !== right);
  }

  /**
   * Stable public-assistant identity before the owning thought object necessarily mounts.
   *
   * ChatGPT can rotate the child text-message UUID while one commentary item streams, so the
   * raw message id is not identity. Three pieces of ChatGPT's own server-authored metadata
   * are: `working_turn_id` and `turn_exchange_id` name the branch, and `create_time` names
   * the message inside it. That tuple is the same before and after a reload, which the
   * previous `parent_id` tuple was not: rehydrating a conversation from the server re-parents
   * the text message, so every already-recorded message came back under a second key and the
   * transcript showed each one twice.
   *
   * No text, DOM position, or local observation time takes part. `create_time` here is
   * ChatGPT's own creation stamp for that exact message, read from the page model.
   *
   * `parent_id` remains the fallback identity for page data old enough to carry no
   * `create_time`. A bare parent_id is deliberately insufficient even then: Retry/Regenerate
   * branches can share a parent. With no turn/exchange discriminator at all there is no exact
   * identity to use, and the raw message id stands until one exists.
   */
  function assistantLogicalId(id, parentId, workingTurnId, turnExchangeId, createTime) {
    if ((workingTurnId || turnExchangeId) && createTime) {
      const stable = `assistant:${workingTurnId || ''}:${turnExchangeId || ''}:${createTime}`;
      if (stable.length <= 190) return stable;
    }
    if (!parentId || (!workingTurnId && !turnExchangeId)) return id;
    const value = `assistant:${parentId}:${workingTurnId || ''}:${turnExchangeId || ''}`;
    return value.length <= 190 ? value : id;
  }

  /** Public assistant messages in ChatGPT's own turn model, in model order. */
  function authoredAssistantMessages(messages, budget) {
    const out = [];
    const seen = new Set();
    const logicalIds = new Set();
    const thoughtParents = new Map();
    const messagesById = new Map();
    if (!Array.isArray(messages)) return out;
    for (const candidate of messages) {
      if (thoughtMessage(candidate)) thoughtParents.set(str(candidate.id), candidate);
      const candidateId = modelMessage(candidate) ? str(candidate.id) : null;
      if (candidateId && !messagesById.has(candidateId)) messagesById.set(candidateId, candidate);
    }
    for (let index = 0; index < messages.length; index++) {
      if (!budget || budget.remaining <= 0) break;
      const message = messages[index];
      if (!message || typeof message !== 'object') continue;
      const author = message.author;
      if (!author || author.role !== 'assistant') continue;
      if (requestOf(message) || resultOf(message) || hiddenMessage(message)) continue;
      // Private reasoning, by ChatGPT's own routing. Never a transcript row.
      if (analysisMessage(message)) continue;
      const id = str(message.id);
      const resolved = resolvedAuthoredText(message, messagesById);
      const rawText = budgetedText(resolved.text, budget, MAX_RENDERED_TEXT);
      if (!id || !rawText) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      const meta = message.metadata && typeof message.metadata === 'object' ? message.metadata : null;
      const parentId = meta ? str(meta.parent_id) : null;
      const workingTurnId = meta ? str(meta.working_turn_id) : null;
      const turnExchangeId = meta ? str(meta.turn_exchange_id) : null;
      const createTime = authoredTime(message);
      const authoredId = assistantLogicalId(id, parentId, workingTurnId, turnExchangeId, createTime);
      // Two messages of one branch sharing a creation millisecond would collide on that
      // identity. Keep the first and hand the later one the parent tuple instead, so a
      // collision costs a weaker key rather than a swallowed message.
      const collides = logicalIds.has(authoredId);
      let logicalId = collides ? assistantLogicalId(id, parentId, workingTurnId, turnExchangeId, null) : authoredId;
      // The reload-durable identity needs no thought parent to be trustworthy.
      let stable = !collides && Boolean(createTime) && logicalId !== id && logicalId !== parentId;
      if (!collides && message.renderItemFinal === true) stable = true;
      // A provider pointer whose source is absent is explicitly incomplete evidence. Keep the
      // exact token for diagnosis, but never let a final-looking wrapper become stable prose.
      if (resolved.incomplete) stable = false;

      // Live streaming can replace the raw text-message UUID while the same commentary block
      // keeps growing. The page already supplies a stronger relation: public commentary is a
      // child of the thought object that owns that reasoning step. Use that thought id only
      // when the parent is actually present in this same turn model and its own turn metadata
      // does not contradict the child. No text, order, timing or DOM position participates.
      if (parentId) {
          const parent = thoughtParents.get(parentId);
          if (parent) {
          const parentMeta = parent.metadata && typeof parent.metadata === 'object' ? parent.metadata : null;
          const parentWorking = parentMeta ? str(parentMeta.working_turn_id) : null;
          const parentExchange = parentMeta ? str(parentMeta.turn_exchange_id) : null;
          if (!turnIdentityContradicts(workingTurnId, parentWorking) && !turnIdentityContradicts(turnExchangeId, parentExchange)) {
          // Keep the same exact tuple chosen above. If older page data has a thought parent
          // but no working/exchange metadata, parent_id itself is the stronger identity.
          if (logicalId === id) logicalId = parentId;
          stable = true;
          }
        }
      }
      // The parent fallback can itself collide when the page publishes two authored blocks
      // with the same relation and no creation stamp. Raw ids are weaker across reloads but
      // still strictly better than swallowing one of two distinct messages in this scan.
      if (logicalIds.has(logicalId)) {
        logicalId = id;
        stable = false;
      }
      // Keep the position from ChatGPT's own turn model. `messages` and native activity are
      // transported as separate arrays below for validation, so without this ordinal the
      // isolated-world recorder has no way to put them back together. That was visible on
      // the first interim update of a turn: the prose and the preceding thinking headline
      // often arrived in one scan, and content.js always emitted all prose before all
      // headlines regardless of the order ChatGPT actually rendered them.
      out.push({
        id,
        messageId: logicalId,
        role: 'assistant',
        stable,
        ...(resolved.incomplete ? { referenceIncomplete: true } : {}),
        rawText,
        order: index,
        createTime
      });
      logicalIds.add(logicalId);
    }
    return out;
  }

  /**
   * Public user messages in ChatGPT's own turn model.
   *
   * The DOM usually exposes `data-message-id` for user prose, but the first message of a
   * brand-new chat can exist in the React model before that attribute is mounted. That is
   * exactly the gap where the live recorder used to miss the opening prompt and only recover
   * it after a reload. The model id is already ChatGPT's durable identity, so there is no
   * reason to make user capture depend on the DOM having caught up.
   */
  function authoredUserMessages(messages, budget) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(messages)) return out;
    for (let index = 0; index < messages.length; index++) {
      if (!budget || budget.remaining <= 0) break;
      const message = messages[index];
      if (!message || typeof message !== 'object') continue;
      const author = message.author;
      if (!author || author.role !== 'user') continue;
      const id = str(message.id);
      const content = message.content;
      const multimodal = content?.content_type === 'multimodal_text' && Array.isArray(content.parts);
      const imageCount = multimodal ? content.parts.filter(part => part?.content_type === 'image_asset_pointer').length : 0;
      const attachments = imageCount > 0 && Array.isArray(message.metadata?.attachments)
        ? message.metadata.attachments.filter(file => file && typeof file.id === 'string' && file.id.length > 0 && file.id.length <= 100 &&
          typeof file.name === 'string' && file.name.length > 0 && file.name.length <= 200 &&
          /^image\/[a-z0-9.+-]{1,80}$/i.test(file.mime_type) && Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= 512 * 1024 * 1024)
          .slice(0, Math.min(4, imageCount)).map(file => ({ id: file.id, name: file.name, size: file.size, mimeType: file.mime_type })) : [];
      const authored = multimodal ? multimodalText(content) || '' : authoredText(message);
      const rawText = budgetedText(authored, budget, MAX_RENDERED_TEXT) || '';
      if (!id || (!rawText && !attachments.length)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        messageId: id,
        role: 'user',
        stable: true,
        rawText,
        ...(voiceMessage(message) ? { voice: true } : {}),
        ...(attachments.length ? { attachments } : {}),
        order: index,
        createTime: authoredTime(message)
      });
    }
    return out;
  }

  /**
   * Public native generated-image outputs in ChatGPT's typed turn model, and since 2.3.6 the
   * images a user attached on the ChatGPT page (providerRole 'user'), so Eve's archive keeps them.
   * Provider message + sediment file identity is authoritative; DOM is pixel evidence only.
   */
  function generatedImagesOf(sections, messages, exactImageNodes) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(messages)) return out;
    for (let index = 0; index < messages.length && out.length < MAX_GENERATED_IMAGES; index++) {
      const message = messages[index];
      if (!message || typeof message !== 'object' || hiddenMessage(message) || analysisMessage(message)) continue;
      const role = message.author && (message.author.role === 'tool' || message.author.role === 'assistant' || message.author.role === 'user')
        ? message.author.role : null;
      if (!role || message.recipient !== 'all' || neverTerminalChannel(message)) continue;
      const messageId = str(message.id);
      const content = message.content;
      if (!messageId || !content || typeof content !== 'object' ||
          content.content_type !== 'multimodal_text' || !Array.isArray(content.parts)) continue;
      for (let partOrder = 0; partOrder < content.parts.length && out.length < MAX_GENERATED_IMAGES; partOrder++) {
        const part = content.parts[partOrder];
        if (!part || typeof part !== 'object' || part.content_type !== 'image_asset_pointer') continue;
        const pointer = str(part.asset_pointer);
        const match = pointer && /^(?:sediment:\/\/(file_[A-Za-z0-9_-]{8,100})|file-service:\/\/(file-[A-Za-z0-9_-]{8,100}))$/.exec(pointer);
        if (!match) continue;
        const assetId = match[1] || match[2];
        const key = messageId + '\u0000' + assetId;
        if (seen.has(key)) continue;
        seen.add(key);
        const width = Number.isInteger(part.width) && part.width > 0 && part.width <= 30_000 ? part.width : null;
        const height = Number.isInteger(part.height) && part.height > 0 && part.height <= 30_000 ? part.height : null;
        out.push({
          messageId,
          assetId,
          providerRole: role,
          providerChannel: channelOf(message) || null,
          providerStatus: message.status === 'finished_successfully' || message.status === 'in_progress'
            ? message.status : null,
          order: index,
          partOrder,
          createTime: authoredTime(message),
          ...(width ? { width } : {}),
          ...(height ? { height } : {})
        });
      }
    }

    const descriptorsByAsset = new Map();
    for (const image of out) {
      const list = descriptorsByAsset.get(image.assetId) || [];
      list.push(image);
      descriptorsByAsset.set(image.assetId, list);
    }
    const nodesByAsset = new Map();
    for (const section of sections) {
      let nodes = [];
      // Generated images carry the imagegen class; a user's upload does not. Either way only an
      // image whose same-origin estuary URL names the exact provider file id is pixel evidence.
      try { nodes = section.querySelectorAll(descriptorsByAsset.size ? `${GENERATED_IMAGE}, img` : GENERATED_IMAGE); } catch { nodes = []; }
      for (const node of nodes) {
        try {
          const url = new URL(node.currentSrc || node.src, location.href);
          if (url.origin !== location.origin || url.pathname !== '/backend-api/estuary/content') continue;
          const assetId = url.searchParams.get('id');
          if (!assetId || !descriptorsByAsset.has(assetId)) continue;
          const list = nodesByAsset.get(assetId) || [];
          if (!list.includes(node)) list.push(node);
          nodesByAsset.set(assetId, list);
        } catch {
          // Provider URL is never copied or persisted; malformed nodes simply have no pixels.
        }
      }
    }
    for (const [assetId, descriptors] of descriptorsByAsset) {
      const nodes = nodesByAsset.get(assetId) || [];
      if (descriptors.length !== 1 || nodes.length === 0) continue;
      for (const node of nodes) exactImageNodes.set(node, descriptors[0]);
    }
    // Some newer ChatGPT user uploads render from a blob/asset thumbnail rather than an
    // estuary URL containing their file id. Do not lose their pixels merely because the URL
    // is opaque. The *message* can still prove ownership: match only the explicitly keyed
    // user unit, only if every user image pointer has one unique visible img in DOM order,
    // and never take a node already claimed by an exact file-id match. A generic image in
    // the exchange, a mismatched count, duplicate user messages or unloaded virtualization
    // is NOT sufficient evidence; those cases stay metadata-only/unavailable.
    const userGroups = new Map();
    for (const descriptor of out) {
      if (descriptor.providerRole !== 'user') continue;
      const list = userGroups.get(descriptor.messageId) || [];
      list.push(descriptor);
      userGroups.set(descriptor.messageId, list);
    }
    for (const [messageId, descriptors] of userGroups) {
      if (descriptors.every(image => [...exactImageNodes.values()].includes(image))) continue;
      const userUnits = [];
      for (const section of sections) {
        if (!section || !section.querySelectorAll) continue;
        try {
          if (section.matches(EXCHANGE) && section.getAttribute('data-turn-key') === messageId) {
            userUnits.push(...section.querySelectorAll('[data-chatgpt-search-unit-key$=":user"]'));
          } else if (section.matches(TURN_SECTION) && section.getAttribute('data-turn') === 'user' &&
              messages.filter(message => message?.author?.role === 'user' && message.id).length === 1 &&
              messages.some(message => message?.id === messageId && message?.author?.role === 'user')) {
            userUnits.push(section);
          }
        } catch { /* an unreadable page branch cannot prove image ownership */ }
      }
      const distinctUnits = [...new Set(userUnits)];
      if (distinctUnits.length !== 1) continue;
      const unit = distinctUnits[0];
      const candidates = [...unit.querySelectorAll('img')].filter(node => node.isConnected && !exactImageNodes.has(node));
      const unmatched = descriptors.filter(image => ![...exactImageNodes.values()].includes(image));
      // Partial URL matches are not a reliable ordering witness, so accept positional
      // evidence only when the *whole* exact user message has no exact URL matches.
      if (unmatched.length !== descriptors.length || candidates.length !== descriptors.length ||
          new Set(descriptors.map(image => image.assetId)).size !== descriptors.length) continue;
      // A contradictory explicit file id is stronger than relative position. Opaque
      // thumbnails have no provider file id in the URL at all.
      const contradictoryId = candidates.some(node => {
        try {
          const url = new URL(node.currentSrc || node.src, location.href);
          return url.pathname === '/backend-api/estuary/content' && url.searchParams.has('id');
        } catch { return true; }
      });
      if (contradictoryId) continue;
      descriptors.sort((left, right) => left.partOrder - right.partOrder);
      candidates.forEach((node, index) => exactImageNodes.set(node, descriptors[index]));
    }
    return out;
  }

  /**
   * Whether ChatGPT's own message model says this turn reached a terminal successful end.
   *
   * Live 2026-08-19 evidence: an actively generating turn can already expose
   * `isFinalTurn:true`, and interim public messages can already have
   * `status:'finished_successfully'`; neither is completion. The final assistant message is
   * the one that additionally carries direct `end_turn:true`. Only that boolean plus the
   * assistant role/status crosses worlds. No private reasoning or finish payload is copied.
   */
  function turnEndMessageId(messages) {
    if (!Array.isArray(messages)) return null;
    // The latest public message that *could* be the answer is the current state of the assistant
    // turn. A Retry/Regenerate can leave the previous finished attempt in the same model while
    // a newer public message is active; searching for *any* older end_turn=true would
    // incorrectly keep the new attempt terminal forever. So the first such message from the
    // tail decides, fail closed.
    //
    // "Could be the answer" is ChatGPT's own routing, not a guess about content: a turn's
    // trailing `analysis` or `commentary` message is not a turn still in flight, it is a
    // message on a channel that never carries answers. Skipping those is what stops one empty
    // scratch message — live, an `analysis` row stuck at `status:'in_progress'` after the
    // Stop control had already gone — from hiding a completed answer forever, leaving the real
    // final prose recorded as partial and the turn permanently open. See neverTerminalChannel.
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (!message || typeof message !== 'object') continue;
      const author = message.author;
      if (!author || author.role !== 'assistant') continue;
      const content = message.content;
      if (!content || typeof content !== 'object' || !['text', 'multimodal_text', 'image'].includes(content.content_type)) continue;
      if (neverTerminalChannel(message)) continue;
      if (message.end_turn === true && message.status === 'finished_successfully') return str(message.id);
      // Voice has no Stop control, so this model evidence is the only way a spoken turn can end.
      // A finished spoken reply ends its turn unless ChatGPT says the turn goes on
      // (`end_turn: false`, e.g. "Checking." before a tool call).
      if (voiceMessage(message) && message.end_turn !== false && message.status === 'finished_successfully') return str(message.id);
      return null;
    }
    return null;
  }

  /** Whitespace-only normalisation for an optional DOM decoration match. */
  function visibleText(value) {
    return typeof value === 'string' ? value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim() : '';
  }

  /**
   * Public authored prose from ChatGPT's own message model, optionally decorated with the
   * rendered HTML of the matching visible block.
   *
   * Identity and raw Markdown come from the model, not the DOM. That is the important
   * invariant: a renderer refactor may cost rich HTML for one message, but can no longer make
   * the message disappear or mint a new identity for each streaming snapshot.
   *
   * HTML is decoration only. Prefer an explicit DOM/Fiber message id. Where the page no
   * longer exposes one, an exact whitespace-normalised text equality may attach a block, but
   * only when that match is unique on both sides. Markdown whose rendered text differs from
   * its raw source simply keeps `renderedHtml: ''` and the recorder still has the canonical
   * raw Markdown. Finally, the old positional fallback remains only for the fully balanced
   * case, where every remaining candidate has exactly one remaining visible block.
   */
  function renderedMessagesOf(sections, messages, budget) {
    const assistantCandidates = authoredAssistantMessages(messages, budget);
    const userCandidates = authoredUserMessages(messages, budget);
    if (assistantCandidates.length === 0 && userCandidates.length === 0) return [];

    const blocks = [];
    const blockSections = [];
    for (let sectionAt = 0; sectionAt < sections.length; sectionAt++) {
      const section = sections[sectionAt];
      let found;
      try {
        found = section.querySelectorAll(MARKDOWN);
      } catch {
        continue;
      }
      for (let at = 0; at < found.length; at++) {
        const block = found[at];
        if (block.closest && (block.closest(TOOL) || block.closest(OWN_SURFACES) || block.closest(USER_UNIT))) continue;
        const parent = block.parentElement && block.parentElement.closest ? block.parentElement.closest(MARKDOWN) : null;
        if (parent && section.contains(parent)) continue;
        blocks.push(block);
        blockSections.push(sectionAt);
      }
    }

    const used = new Set();
    const ids = [];
    for (let at = 0; at < blocks.length; at++) {
      const block = blocks[at];
      let id = null;
      try {
        // The per-exchange renderer names the reply on its selection holder instead.
        const holder = block.closest && block.closest('[data-message-id], [data-chatgpt-selection-message-id]');
        id = holder ? str(holder.getAttribute('data-message-id') || holder.getAttribute('data-chatgpt-selection-message-id')) : null;
      } catch {
        id = null;
      }
      if (!id) {
        try {
          const fiber = fiberOf(block);
          if (fiber) id = messageOf(fiber);
        } catch {
          id = null;
        }
      }
      let known = false;
      for (let c = 0; c < assistantCandidates.length; c++) if (assistantCandidates[c].id === id) known = true;
      if (!known) id = null;
      if (id) used.add(id);
      ids.push(id);
    }

    const freeBlocks = [];
    for (let at = 0; at < ids.length; at++) if (!ids[at]) freeBlocks.push(at);
    const freeCandidates = [];
    for (let c = 0; c < assistantCandidates.length; c++) {
      let taken = false;
      if (used.has(assistantCandidates[c].id)) taken = true;
      if (!taken) freeCandidates.push(assistantCandidates[c]);
    }

    // The live 2026-08-19 page no longer exposes a message id on authored Markdown blocks.
    // Attach HTML by exact visible text only when the equality is unique in both directions.
    for (let c = 0; c < freeCandidates.length; c++) {
      const candidate = freeCandidates[c];
      const wanted = visibleText(candidate.rawText);
      if (!wanted) continue;
      let match = -1;
      let count = 0;
      for (let b = 0; b < freeBlocks.length; b++) {
        const blockAt = freeBlocks[b];
        let text = '';
        try {
          text = visibleText(blocks[blockAt] && blocks[blockAt].textContent);
        } catch {
          text = '';
        }
        if (text !== wanted) continue;
        match = blockAt;
        count += 1;
      }
      if (count !== 1) continue;
      let candidateCount = 0;
      for (let other = 0; other < freeCandidates.length; other++) {
        if (visibleText(freeCandidates[other].rawText) === wanted) candidateCount += 1;
      }
      if (candidateCount !== 1) continue;
      ids[match] = candidate.id;
      used.add(candidate.id);
    }

    const remainingBlocks = [];
    for (let at = 0; at < ids.length; at++) if (!ids[at]) remainingBlocks.push(at);
    const remainingCandidates = [];
    for (let c = 0; c < assistantCandidates.length; c++) {
      let taken = false;
      if (used.has(assistantCandidates[c].id)) taken = true;
      if (!taken) remainingCandidates.push(assistantCandidates[c]);
    }
    if (remainingBlocks.length === remainingCandidates.length) {
      for (let at = 0; at < remainingBlocks.length; at++) ids[remainingBlocks[at]] = remainingCandidates[at].id;
    }

    // One canonical record per model message whether or not HTML could be attached.
    const out = [];
    for (let c = 0; c < assistantCandidates.length; c++) {
      out.push({
        messageId: assistantCandidates[c].messageId,
        rawMessageId: assistantCandidates[c].id,
        role: 'assistant',
        stable: assistantCandidates[c].stable,
        ...(assistantCandidates[c].referenceIncomplete ? { referenceIncomplete: true } : {}),
        order: assistantCandidates[c].order,
        createTime: assistantCandidates[c].createTime,
        rawText: assistantCandidates[c].rawText,
        renderedHtml: ''
      });
    }
    for (let c = 0; c < userCandidates.length; c++) {
      out.push({
        messageId: userCandidates[c].messageId,
        rawMessageId: userCandidates[c].id,
        role: 'user',
        stable: true,
        order: userCandidates[c].order,
        createTime: userCandidates[c].createTime,
        rawText: userCandidates[c].rawText,
        ...(userCandidates[c].attachments ? { attachments: userCandidates[c].attachments } : {}),
        ...(userCandidates[c].voice ? { voice: true } : {}),
        renderedHtml: ''
      });
    }
    for (let at = 0; at < blocks.length; at++) {
      const id = ids[at];
      if (!id) continue;
      let target = -1;
      for (let c = 0; c < out.length; c++) if (out[c].rawMessageId === id) target = c;
      if (target < 0 || out[target].renderedHtml) continue;
      const block = blocks[at];
      let renderedHtml = '';
      try {
        // All of the markup or none of it. Cutting HTML at a character count cuts it mid-tag,
        // and ChatGPT's code blocks carry several hundred characters of wrapper chrome around
        // a few lines of code — so a cut lands inside one often, and everything after it is
        // lost while the visible remainder ends as an unclosed box. The canonical raw text is
        // always carried beside this, so an absent capture costs presentation, never content.
        const markup = block.innerHTML;
        renderedHtml =
          markup.length <= Math.min(MAX_RENDERED_HTML, budget.remaining)
            ? budgetedText(markup, budget, MAX_RENDERED_HTML)
            : '';
      } catch {
        renderedHtml = '';
      }
      if (renderedHtml) {
        out[target].renderedHtml = renderedHtml;
        // This is rendered ownership, not model identity: the message id above came from the
        // Fiber/model join, and this ordinal says which exact sibling section supplied its
        // unique visible block. content.js uses it only as corroboration for a completed-message
        // action when end_turn is missing; no unique rendered join means null/fail closed.
        out[target].sectionIndex = blockSections[at];
      }
    }
    out.sort((left, right) => left.order - right.order);
    return out;
  }

  /**
   * Visible ChatGPT-native activity, keyed by the thought object that owns the rendered row.
   *
   * The label is display data only. React may replace the DOM row or rewrite its text from
   * "Inspecting" to "Inspected"; neither can create a new record because the identity is the
   * page-model thought `message.id`. If two simultaneously rendered rows claim one thought
   * with different labels (a transition/reparent race), that scan is ambiguous and emits
   * neither version. The next stable scan reconciles it.
   */
  function nativeActivitiesOf(sections, messages) {
    const thoughtIds = new Set();
    const thoughtOrder = new Map();
    for (let at = 0; at < messages.length; at++) {
      if (!thoughtMessage(messages[at])) continue;
      const id = str(messages[at].id);
      if (id) {
        thoughtIds.add(id);
        thoughtOrder.set(id, at);
      }
    }
    if (thoughtIds.size === 0) return [];

    const held = [];
    for (let sectionAt = 0; sectionAt < sections.length; sectionAt++) {
      const section = sections[sectionAt];
      let found;
      try {
        found = section.querySelectorAll(TOOL);
      } catch {
        continue;
      }
      const rows = [];
      const candidates = new Set(found);
      const nestedParents = new Set();
      for (let at = 0; at < found.length; at++) {
        const row = found[at];
        let parent = row && row.parentElement;
        while (parent && parent !== section) {
          if (candidates.has(parent)) nestedParents.add(parent);
          parent = parent.parentElement;
        }
      }
      for (let at = 0; at < found.length; at++) {
        if (!nestedParents.has(found[at])) rows.push(found[at]);
      }

      for (let at = 0; at < rows.length; at++) {
        const row = rows[at];
        try {
          if (row.closest && row.closest(OWN_SURFACES)) continue;
          if ((row.querySelector && row.querySelector(CONNECTOR)) || (row.closest && row.closest(CONNECTOR))) continue;
          if (row.querySelector && row.querySelector(MARKDOWN)) continue;
        } catch {
          continue;
        }
        const label = visibleText(row.textContent).slice(0, 300);
        if (!label || label.length > 300) continue;
        let activity = null;
        try {
          const fiber = fiberOf(row);
          if (fiber) activity = thoughtItemOf(fiber, thoughtIds);
        } catch {
          activity = null;
        }
        if (!activity) continue;

        let prior = null;
        for (let entryAt = 0; entryAt < held.length; entryAt++) {
          if (held[entryAt].messageId === activity.messageId) prior = held[entryAt];
        }
        if (!prior) {
          held.push({
            messageId: activity.messageId,
            label,
            order: thoughtOrder.get(activity.messageId),
            conflicted: false
          });
        } else if (prior.label !== label) {
          prior.conflicted = true;
        }
      }
    }
    const out = [];
    for (let at = 0; at < held.length; at++) {
      if (!held[at].conflicted) {
        out.push({ messageId: held[at].messageId, label: held[at].label, order: held[at].order });
      }
    }
    return out;
  }

  /**
   * The connector request this row stands for, or null if `message` is not one.
   *
   * A connector request is an assistant message whose `recipient` names the API tool
   * bridge. The tool is at the front of its content, which is *nearly* JSON: the live page
   * stores the payload truncated — `Unterminated string in JSON at position 741` on a
   * routine call — so parsing it fails on most rows, and the old fallback of naming the row
   * after the recipient turned every one of those into `call_tool`, a tool this app does
   * not have. The path is read off the front of the string instead, which survives the
   * truncation because it is the first field, and nothing else in the payload is looked at.
   */
  function requestOf(message) {
    if (!message || typeof message !== 'object') return null;
    const author = message.author;
    if (!author || author.role !== 'assistant') return null;
    const recipient = str(message.recipient);
    if (!recipient || recipient.indexOf('api_tool') !== 0) return null;

    let path = null;
    const text = message.content && message.content.text;
    if (typeof text === 'string' && text.length > 0) {
      const head = PATH_HEAD.exec(text);
      if (head) path = str(head[1]);
    }

    // ChatGPT stamps every connector request with its own request id, and the same id
    // reaches the app on the MCP request itself — a deterministic join between the page and
    // the call, so two workers calling one tool at once need no timing heuristic to tell
    // apart. Allowlisted like everything else here — an opaque id, never arguments.
    const meta = message.metadata && typeof message.metadata === 'object' ? message.metadata : null;
    return {
      path,
      messageId: str(message.id),
      requestId: meta ? str(meta.request_id) : null,
      createTime: num(message.create_time)
    };
  }

  /**
   * Every request id ChatGPT has stamped anywhere in this turn.
   *
   * `callsOf` deliberately answers a narrow question — which rows are *this app's* connector
   * calls, so they can be labelled and rendered — and to answer it, it requires a readable
   * `api_tool` recipient and a parseable tool path. That filter is right for a tool row and
   * wrong for attribution, and the difference cost an entire class of calls.
   *
   * ChatGPT stamps `metadata.request_id` on the plain `recipient: "all"` message the moment a
   * turn starts a connector request, and only materializes the `api_tool` message once its
   * safety check clears — live 2026-08-21, forty seconds later, well past the app's fifteen
   * second evidence window. The id was on screen and readable the whole time; this file threw
   * it away because it was not yet attached to a row worth *drawing*. The app then filed the
   * call under `Unattributed activity`, refused identity-sensitive calls, and the chat looked
   * broken for reasons no log named.
   *
   * The request id is opaque, and the join it feeds is exact: id -> conversation, nothing
   * else. So harvest it from every message in the turn, with no opinion about recipient, path
   * or tool name, and let the app decide. Nothing here is rendered and nothing here is parsed
   * from `content.text` — this list carries three allowlisted primitives per entry and never
   * appears in the transcript.
   */
  function requestIdsOf(messages) {
    if (!Array.isArray(messages)) return [];
    const out = [];
    const seen = new Set();
    for (let at = 0; at < messages.length && out.length < MAX_CALLS; at++) {
      const message = messages[at];
      if (!message || typeof message !== 'object') continue;
      const meta = message.metadata && typeof message.metadata === 'object' ? message.metadata : null;
      const requestId = meta ? str(meta.request_id) : null;
      if (!requestId || seen.has(requestId)) continue;
      seen.add(requestId);
      out.push({
        requestId,
        messageId: str(message.id),
        createTime: num(message.create_time)
      });
    }
    return out;
  }

  /** "/ParadigmEve Core/link_…/read" -> "read", or null if that is not a name. */
  function toolName(value) {
    if (typeof value !== 'string' || value.length === 0) return null;
    const tail = value.slice(value.lastIndexOf('/') + 1);
    return NAME.test(tail) ? tail : null;
  }

  /**
   * The tool a row ran, from both sources or neither.
   *
   * The request names it and so does the result — `invoked_resource.resource_uri`, which
   * is structured and needs no parsing. Where both are readable they must agree: two
   * sources naming different tools means the pairing is wrong, and a row labelled with the
   * wrong tool is worse than one left saying "Called tool". Where only one is readable it
   * is used, because an unanswered call has no result yet and a truncated payload has no
   * path.
   */
  function identify(request, result) {
    const asked = toolName(request.path);
    const answered = result ? toolName(result.resource) : null;
    if (asked && answered) return asked === answered ? asked : null;
    return asked || answered;
  }

  /** The connector a result came back through, and whether it came back at all. */
  function resultOf(message) {
    if (!message || typeof message !== 'object') return null;
    const meta = message.metadata;
    const resource = meta && meta.invoked_resource;
    if (!resource || typeof resource !== 'object') return null;
    return { app: str(resource.app_name), resource: str(resource.resource_uri) };
  }
  /** Exact number of this app's own invocations represented by the whole turn, or null. */
  function localCountOf(messages) {
    if (!Array.isArray(messages)) return null;
    const ids = [];
    let anonymous = 0;
    const remember = (id) => {
      if (!id) {
        anonymous += 1;
        return;
      }
      for (let at = 0; at < ids.length; at++) if (ids[at] === id) return;
      ids.push(id);
    };

    for (let at = 0; at < messages.length; at++) {
      const message = messages[at];
      const request = requestOf(message);
      if (request && ourPath(request.path)) {
        remember(request.messageId);
      }

      const result = resultOf(message);
      if (result && ourApp(result.app)) {
        const meta = message && typeof message === 'object' ? message.metadata : null;
        remember(meta && typeof meta === 'object' ? str(meta.parent_id) : null);
      }
    }
    return Math.min(999, ids.length + anonymous);
  }

  /**
   * One row's descriptor, or null when the shape is not the one we know.
   *
   * The representative call is `messages[0]` — the group's own request, and the one whose
   * name the row shows. It is also the *last* call of what the row stands for: ChatGPT's
   * own "Open tool call list" for a turn that ran five calls showed four rows whose
   * requests were calls two to five, with call one folded under the first row.
   *
   * The result is found by `parent_id`, never by position. Everything after `messages[0]`
   * is a result, but only the one whose `metadata.parent_id` is this request's id answered
   * *this* call; the rest are chained to requests that are not in this array at all.
   * Taking the nearest one instead — which is what scanning forward does — pairs a row with
   * whatever came back next, and that is the live symptom of a row headed `Search files`
   * sitting over another tool's output.
   */
  function describe(row, index) {
    const fiber = fiberOf(row);
    if (!fiber) return null;

    const group = groupOf(fiber);
    if (!group) return null;

    const turnMessages = turnMessagesOf(fiber);
    const localCount = localCountOf(turnMessages);
    const messages = group.messages;
    const request = requestOf(messages[0]);
    if (!request) return null;

    let result = null;
    if (request.messageId) {
      // An index loop and no array method: this walks page-owned data, and the page can
      // replace Array.prototype.find but it cannot replace the language.
      for (let at = 1; at < messages.length && result === null; at++) {
        const message = messages[at];
        const meta = message && typeof message === 'object' ? message.metadata : null;
        if (meta && typeof meta === 'object' && str(meta.parent_id) === request.messageId) {
          result = resultOf(message);
        }
      }
    }

    /**
     * How many calls the row shows in place of, as the page counts them.
     *
     * Presentation cardinality and nothing else. The prop is named for a run of calls to
     * the same tool, but the live page folds different tools together — `list_resources`
     * under one `agents` call — so it says how many the row stands for, never which.
     */
    const hidden = int(own.call(group, 'collapsedSameToolCallCount') ? group.collapsedSameToolCallCount : null);
    const turnId = str(group.turnId);

    return {
      v: VERSION,
      index,
      tool: identify(request, result),
      path: request.path,
      app: result ? result.app : null,
      resource: result ? result.resource : null,
      messageId: request.messageId,
      turnId,
      conversationId: str(group.clientThreadId) || str(group.conversationId),
      createTime: request.createTime,
      hidden,
      // Turn-wide cardinality only. No request arguments or message bodies cross worlds.
      localCount,
      /** Whether the page has shown a result for the representative call yet. */
      answered: result !== null
    };
  }

  /**
   * Every connector request this turn issued, one entry per call.
   *
   * This is the evidence the app's attribution was missing, and it was here the whole time.
   * The visible rows are a *rendering* of these messages: ChatGPT folds a run of calls into
   * one row and on a fast turn draws no row at all until well after the call was answered,
   * so counting rows counts fewer calls than the turn made. Everything the row count could
   * not account for was then filed outside the chat that made it — a single conversation
   * splitting itself into its real session plus a permanently growing pile of unattributed
   * work. The message list does not fold: each request is its own message, with its own id
   * and its own tool path, whatever the renderer decides to draw.
   *
   * Restricted to this app's own connector. A Gmail or Calendar request in the same turn is
   * some other integration's business, and vouching for it would put a stranger's call into
   * this app's session — the precise false match that made a bare connector row weak
   * evidence in the first place.
   *
   * The allowlist is the same one everything else here obeys, and is if anything tighter:
   * a message id, a tool name derived from the front of the path, the position in the turn
   * and whether a result has come back. No argument values, no result bodies, no reasoning,
   * no whole objects. `content.text` is never parsed — only the anchored path is read off
   * the front of it, exactly as `requestOf` already does.
   */
  function callsOf(messages) {
    if (!Array.isArray(messages)) return [];
    const out = [];
    const seen = new Set();
    const answered = new Set();
    // Results first, so a request can say whether its own answer has arrived. `parent_id`
    // is what pairs them; position does not, and pairing by position is how a row came to
    // sit over another tool's output.
    for (let at = 0; at < messages.length && answered.size < MAX_CALLS; at++) {
      const message = messages[at];
      const result = resultOf(message);
      if (!result || !ourApp(result.app)) continue;
      const meta = message && typeof message === 'object' ? message.metadata : null;
      const parent = meta && typeof meta === 'object' ? str(meta.parent_id) : null;
      if (parent) answered.add(parent);
    }

    const duplicated = new Set();
    for (let at = 0; at < messages.length && out.length < MAX_CALLS; at++) {
      const request = requestOf(messages[at]);
      if (!request || !ourPath(request.path)) continue;
      const tool = toolName(request.path);
      const id = request.messageId;
      if (!tool || !id) continue;
      // An id reported twice is an ambiguity, not a second call, and it is dropped on
      // *both* sides: keeping the first would still hand the app one identity standing
      // for two different requests, which is the same piece of evidence spent twice.
      if (seen.has(id)) duplicated.add(id);
      seen.add(id);
      const hasResult = answered.has(id);
      out.push({
        messageId: id,
        tool,
        order: 0,
        answered: hasResult,
        // ChatGPT's own id for the request, and its own timestamp for when the request was
        // created. The app's existing stamp is when the *extension* observed the row, which
        // is a poll tick and jitters per tab; these are the only values on either side that
        // say which request this is and when it was actually issued.
        requestId: request.requestId || null,
        createTime: request.createTime
      });
    }

    const kept = [];
    for (let at = 0; at < out.length; at++) {
      if (duplicated.has(out[at].messageId)) continue;
      out[at].order = kept.length;
      kept.push(out[at]);
    }
    return kept;
  }

  /**
   * The per-turn call evidence for the assistant turns currently on screen.
   *
   * Read from the turn sections rather than from the connector rows, because the case this
   * exists for is the turn that rendered *no* row: climbing from a row cannot reach a turn
   * that has none, which is exactly the turn whose calls went missing.
   */
  function turnsOf(scanToken, diagnostic = null) {
    const out = [];
    let sections;
    try {
      sections = document.querySelectorAll(TURN_SECTION + ', ' + EXCHANGE);
    } catch {
      return out;
    }
    // A descriptor index is valid for one scan only. Stale stamps must disappear when a
    // still-mounted section becomes unreadable, but clearing every stamp up front is not
    // harmless: these attributes are observed by the isolated-world MutationObserver, so
    // remove+restore on every scan creates a self-sustaining scan/mutation loop. Build the
    // desired stamp set first, then change only attributes whose value actually differs.
    const desiredTurnStamps = new Map();
    // ChatGPT can publish the first user message in its React turn model before the
    // rendered bubble receives a data-message-id. Keep the provider's exact user id
    // beside the existing scan-qualified turn stamp so the isolated-world recorder can
    // join that visible turn back to the canonical raw message without inventing a
    // positional or text-derived identity. This marker is ephemeral page evidence only.
    const desiredUserMessageStamps = new Map();
    const desiredImageStamps = new Map();
    const groups = [];
    for (let at = 0; at < sections.length; at++) {
      const section = sections[at];
      if (section.matches && section.matches(EXCHANGE) && !section.matches(TURN_SECTION)) {
        // One exchange is one descriptor. Its own element comes first: that is the assistant
        // turn's node in chatgpt-dom.js, so sectionIndex 0 names it. The user unit is stamped too
        // so the user turn joins the same descriptor.
        const user = [...section.querySelectorAll(USER_UNIT)].find(node => node.closest(EXCHANGE) === section);
        groups.push({ turnId: str(section.getAttribute('data-turn-key')), sections: user ? [section, user] : [section], exchange: true });
        continue;
      }
      const id = str(section.getAttribute('data-turn-id'));
      const previous = groups[groups.length - 1];
      if (id && previous && !previous.exchange && previous.turnId === id) previous.sections.push(section);
      else groups.push({ turnId: id, sections: [section] });
    }
    const first = Math.max(0, groups.length - MAX_TURNS);
    if (diagnostic) { diagnostic.sections = sections.length; diagnostic.groups = groups.length - first; }
    const responseBudget = { remaining: MAX_RESPONSE_TEXT };
    for (let at = first; at < groups.length; at++) {
      const group = groups[at];
      const section = group.sections[0];
      let entry = null;
      try {
        const fiber = fiberOf(section);
        if (!fiber) { if (diagnostic) diagnostic.fiberMissing++; continue; }
        const imageTraces = [];
        const typed = group.exchange ? typedTurnOf(fiber, group.turnId, section, diagnostic) : null;
        const messages = group.exchange ? exchangeMessagesOf(fiber, section, imageTraces, typed, diagnostic) || turnMessagesOf(fiber) : turnMessagesOf(fiber);
        if (diagnostic && typed) {
          diagnostic.typedAssistant += typed.items.filter(item => item?.type === 'assistant-message').length;
          diagnostic.typedComplete += Number(typed.complete === true);
        }
        if (diagnostic && Array.isArray(messages)) diagnostic.sourceAssistant += messages.filter(message => message?.author?.role === 'assistant').length;
        const calls = callsOf(messages);
        const requests = requestIdsOf(messages);
        if (group.exchange) {
          const known = new Set(requests.map(request => request.requestId));
          for (const request of typedTurnRequestIds(fiber, typed)) {
            if (requests.length >= MAX_CALLS) break;
            if (!known.has(request.requestId)) { known.add(request.requestId); requests.push(request); }
          }
        }
        const turnBudget = { remaining: Math.min(MAX_TURN_TEXT, responseBudget.remaining) };
        const before = turnBudget.remaining;
        const renderedMessages = renderedMessagesOf(group.sections, messages, turnBudget);
        responseBudget.remaining -= before - turnBudget.remaining;
        const activities = nativeActivitiesOf(group.sections, messages);
        const exactImageNodes = new Map();
        const generatedImages = generatedImagesOf(group.sections, messages, exactImageNodes);
        const endMessageId = turnEndMessageId(messages);
        if (diagnostic) {
          diagnostic.renderedAssistant += renderedMessages.filter(message => message.role === 'assistant').length;
          if (endMessageId) diagnostic.terminal++;
        }
        if (
          calls.length === 0 &&
          requests.length === 0 &&
          renderedMessages.length === 0 &&
          activities.length === 0 && generatedImages.length === 0 && imageTraces.length === 0 && !endMessageId
        ) continue;
        const index = out.length;
        const conversation = typed?.shellConversationId
          ? { conversationId: typed.shellConversationId, conflict: false }
          : conversationEvidenceOf(fiber);
        entry = {
          index,
          turnId: group.turnId,
          conversationId: conversation.conversationId,
          conversationConflict: conversation.conflict,
          endMessageId,
          calls,
          requests,
          messages: renderedMessages,
          activities,
          images: generatedImages,
          ...(imageTraces.length ? { imageTraces } : {})
        };
        // The isolated-world renderer needs to know which visible section this exact Fiber
        // turn descriptor came from. Remember the desired ephemeral scan index now and apply
        // it after the scan, so a stable scan produces no attribute mutation at all.
        for (let sectionAt = 0; sectionAt < group.sections.length; sectionAt++) {
          const stamped = group.sections[sectionAt];
          if (stamped) {
            desiredTurnStamps.set(stamped, `${scanToken}:${index}`);
            if (stamped.getAttribute('data-turn') === 'user' || (stamped.matches && stamped.matches(USER_UNIT))) {
              const users = renderedMessages.filter(message => message?.role === 'user' && message.stable === true &&
                typeof message.rawMessageId === 'string' && /^[a-zA-Z0-9._:-]{1,256}$/.test(message.rawMessageId));
              if (users.length === 1) desiredUserMessageStamps.set(stamped, users[0].rawMessageId);
            }
          }
        }
        if (!conversation.conflict) {
          for (const [node, image] of exactImageNodes) {
            desiredImageStamps.set(node,
              scanToken + ':' + index + ':' + encodeURIComponent(image.messageId) + ':' + encodeURIComponent(image.assetId));
          }
        }
      } catch {
        if (diagnostic) diagnostic.turnErrors++;
        // One unreadable turn must not cost the others their evidence.
        entry = null;
      }
      // `data-turn-id` is presentation metadata, not transcript identity. ChatGPT's current
      // virtualized renderer can omit it from a perfectly readable assistant section while
      // the underlying turn model still exposes exact conversation/message/request ids.
      // Dropping that descriptor made opening or scrolling an old chat lose precisely those
      // messages until another render happened to restore the attribute. Keep the descriptor;
      // content.js will simply leave local turn ownership unset when the page turn id is null.
      if (entry) out.push(entry);
    }
    let stampable = sections;
    try {
      stampable = [...sections, ...document.querySelectorAll(USER_UNIT)];
    } catch {
      stampable = sections;
    }
    for (let at = 0; at < stampable.length; at++) {
      const section = stampable[at];
      try {
        if (!section || !section.getAttribute) continue;
        // Includes exact-message opaque/blob thumbnails now eligible for user-only
        // stamps, while desiredImageStamps still decides which nodes are proven.
        for (const node of section.querySelectorAll('img, [data-clf-fiber-image]')) {
          const wantedImage = desiredImageStamps.get(node);
          const currentImage = node.getAttribute('data-clf-fiber-image');
          if (wantedImage === undefined) {
            if (currentImage !== null) node.removeAttribute('data-clf-fiber-image');
          } else if (currentImage !== wantedImage) {
            node.setAttribute('data-clf-fiber-image', wantedImage);
          }
        }
        const wanted = desiredTurnStamps.get(section);
        const current = section.getAttribute('data-clf-fiber-turn');
        if (wanted === undefined) {
          if (current !== null && section.removeAttribute) section.removeAttribute('data-clf-fiber-turn');
        } else if (current !== wanted && section.setAttribute) {
          section.setAttribute('data-clf-fiber-turn', wanted);
        }
        const wantedUser = desiredUserMessageStamps.get(section);
        const currentUser = section.getAttribute('data-clf-user-message-id');
        if (wantedUser === undefined) {
          if (currentUser !== null && section.removeAttribute) section.removeAttribute('data-clf-user-message-id');
        } else if (currentUser !== wantedUser && section.setAttribute) {
          section.setAttribute('data-clf-user-message-id', wantedUser);
        }
      } catch {
        // One hostile/stale DOM node must not cost the remaining turns their evidence.
      }
    }
    return out;
  }

  /**
   * Answers a request from the isolated world.
   *
   * The rows are stamped with their index before the reply is sent, so the two worlds
   * agree on which descriptor belongs to which row without relying on both querying the
   * DOM at the same instant — React can re-render between the two.
   */
  function scan(nonce, debug = false) {
    const previousPaths = currentPaths;
    currentPaths = new WeakMap();
    try { return scanMounted(nonce, debug); }
    finally { currentPaths = previousPaths; }
  }

  function scanMounted(nonce, debug) {
    const diagnostic = debug ? { helperSchema: 1, sections: 0, groups: 0, fiberMissing: 0, typedCandidates: 0,
      typedAccepted: 0, typedKeyRefused: 0, typedOwnerRefused: 0, typedConversationRefused: 0,
      typedTooLarge: 0, typedAssistant: 0, typedComplete: 0,
      answerNoId: 0, answerOtherId: 0, answerOtherSource: 0, answerTemporaryChat: 0, answerForeignChat: 0, answerNoText: 0, answerPhase: 0, turnErrors: 0, sourceAssistant: 0, renderedAssistant: 0, terminal: 0 } : null;
    // The existing scan also refreshes mounted-picker evidence; no new poll timer.
    try { pickerSnapshot(); } catch { /* An unknown picker cannot affect recording. */ }
    // The request nonce already uniquely names this scan across the two worlds. Reuse it as
    // the ephemeral frame token rather than minting a second random value: every DOM stamp
    // can then prove both which descriptor index it names and which exact scan produced it.
    // A stamp from scan N is therefore unusable against descriptors from scan N+1 even when
    // React leaves the old DOM node mounted and both scans happen to use index 0.
    const scanToken = nonce;
    const rows = [];
    let turns = [];
    let scanOk = true;
    let found;
    try {
      // Inspect existing native tool containers, never translated control labels.
      // The row-local Fiber group is the authority; built-in tools fail describe().
      found = [...document.querySelectorAll(TOOL)].filter(row => !row.closest(OWN_SURFACES));
      for (const old of document.querySelectorAll(CONNECTOR)) old.removeAttribute('data-clf-fiber');
    } catch {
      return post({ source: REPLY, nonce, scanToken, v: VERSION, scanOk: false, rows: [], turns }, location.origin);
    }
    const limit = Math.min(found.length, MAX_ROWS);
    for (let index = 0; index < limit; index++) {
      const row = found[index];
      let descriptor = null;
      try {
        descriptor = describe(row, index);
      } catch {
        // One unreadable row must not cost the rest of the page its labels.
        descriptor = null;
      }
      try {
        if (descriptor) row.setAttribute('data-clf-fiber', `${scanToken}:${index}`);
      } catch {
        // If the page will not take the marker, the descriptor is unusable: drop it
        // rather than let the other side match it to a row by position.
        descriptor = null;
      }
      if (descriptor) rows.push(descriptor);
    }
    // Row stamps must exist before native activity projection excludes connectors.
    try {
      turns = turnsOf(scanToken, diagnostic);
    } catch {
      turns = [];
      scanOk = false;
    }
    post({ source: REPLY, nonce, scanToken, v: VERSION, scanOk, rows, turns, ...(diagnostic ? { diagnostic } : {}) }, location.origin);
  }

  /** Picker data is account-evaluated state, never a scraped English announcement.
   * Copy only selection metadata; no conversation, account object or callbacks cross worlds. */
  function pickerSnapshot() {
    // The closed native trigger retains the same picker owner. Passive recording
    // must not depend on discovery opening its portal first.
    const nativeControls = 'button[data-testid="send-button"], button[data-testid="stop-button"], ' +
      'button[data-testid="composer-stop-button"], button[aria-label="Stop streaming"], ' +
      'button[aria-label="Stop generating"], button[aria-label="Stop answering"], button[aria-label^="Send" i], ' +
      'button[data-testid="composer-speech-button"], button[data-testid="composer-dictate-button"], ' +
      'button[aria-label^="Dictate" i], button[aria-label^="Voice" i], ' +
      'button[aria-label="Start dictation" i], button[aria-label="Start Voice" i], ' +
      '[data-testid="composer-trailing-actions"], [data-testid="composer-footer-actions"], [class~="[grid-area:trailing]"]';
    const editors = [...document.querySelectorAll('[role="textbox"][contenteditable="true"]')]
      .filter(editor => !editor.closest(`${OWN_SURFACES},[hidden],[aria-hidden="true"],[inert]`) &&
        editor.closest('form')?.querySelector(nativeControls));
    const editor = document.querySelector('#prompt-textarea') ||
      document.querySelector('form[data-chatgpt-composer] [contenteditable="true"][role="textbox"]') ||
      (editors.length === 1 ? editors[0] : null);
    const form = editor?.closest('form');
    const reported = '[data-codex-intelligence-trigger],[data-composer-navigation-target="reasoning"]';
    const named = [...document.querySelectorAll('button[aria-label="Select ChatGPT model"]')];
    const triggers = [...new Set([
      ...(form?.querySelectorAll('button[aria-haspopup="menu"]') || []),
      ...named,
      ...document.querySelectorAll(reported)
    ])].filter(node => node.matches('button,[role="button"]') &&
      !node.closest(`${OWN_SURFACES},[data-testid^="conversation-turn"],[data-message-author-role],.markdown,[contenteditable],[hidden],[aria-hidden="true"],[inert]`) &&
      node.getClientRects().length > 0 && node.id !== 'composer-plus-btn' && node.getAttribute('data-testid') !== 'composer-plus-btn');
    const candidates = [];
    if (triggers.length <= 8) for (const trigger of triggers) {
      try {
        const picker = readPickerSnapshot(trigger) || readShellPickerSnapshot(trigger);
        if (picker) candidates.push({ node: trigger, picker });
      } catch { /* An unrelated native menu is not picker evidence. */ }
    }
    /**
     * One provider picker can now expose two controls in the same composer: the intelligence
     * trigger and the reasoning/navigation trigger. Treating those two projections as two
     * independent pickers made fresh worker chats fail `picker_trigger_ambiguous` even when both
     * climbed to the exact same provider-owned state. Collapse only equivalent state from this
     * exact composer; genuinely different picker owners remain ambiguous and fail closed.
     */
    const samePicker = (left, right) => left.version === right.version && left.currentBucket === right.currentBucket &&
      left.versions.length === right.versions.length && left.choices.length === right.choices.length &&
      left.versions.every((version, index) => {
        const other = right.versions[index];
        return other && version.id === other.id && version.label === other.label;
      }) && left.choices.every((choice, index) => {
        const other = right.choices[index];
        return other && choice.bucket === other.bucket && choice.id === other.id && choice.label === other.label &&
          choice.familyId === other.familyId && choice.familyLabel === other.familyLabel &&
          choice.effort === other.effort && choice.available === other.available;
      });
    const chooseEquivalent = pool => {
      if (!pool.length) return null;
      if (!pool.every(candidate => samePicker(candidate.picker, pool[0].picker))) return null;
      const rank = candidate => candidate.node.getAttribute('data-clf-picker-route') === location.pathname ? 50
        : form?.contains(candidate.node) && candidate.node.matches('[data-codex-intelligence-trigger]') ? 40
        : form?.contains(candidate.node) && candidate.node.getAttribute('aria-label') === 'Select ChatGPT model' ? 35
        : form?.contains(candidate.node) && candidate.node.matches('[data-composer-navigation-target="reasoning"]') ? 30
        : form?.contains(candidate.node) ? 20
        : candidate.node.matches('[data-codex-intelligence-trigger]') ? 15
        : candidate.node.getAttribute('aria-label') === 'Select ChatGPT model' ? 10
        : candidate.node.matches('[data-composer-navigation-target="reasoning"]') ? 5 : 0;
      const best = Math.max(...pool.map(rank));
      const winners = pool.filter(candidate => rank(candidate) === best);
      return winners.length === 1 ? winners[0] : null;
    };
    const localCandidates = candidates.filter(candidate => form?.contains(candidate.node));
    const localIdentified = chooseEquivalent(localCandidates);
    // If the exact composer contains provider picker evidence, a second different local state is
    // an ambiguity, not permission to fall through to a convenient global button.
    const identified = localCandidates.length > 0
      ? localIdentified
      : chooseEquivalent(candidates.filter(candidate => candidate.node.matches(reported))) || chooseEquivalent(candidates);
    const native = triggers.filter(trigger => trigger.matches(reported));
    const fallback = native.length === 1 ? native[0] : triggers.length === 1 ? triggers[0] : null;
    const node = document.querySelector('[data-testid="composer-intelligence-picker-content"], [data-model-picker-view]') || identified?.node || fallback;
    let state = null;
    try { state = identified?.picker || readPickerSnapshot(node) || readShellPickerSnapshot(node); } catch { /* Unknown state invalidates prior proof. */ }
    const selected = state ? state.choices.find(choice => choice.bucket === state.currentBucket && choice.available)
      : (node && node === fallback ? closedPickerSelection(node) : null);
    const provenTrigger = identified?.node || (selected && node === fallback ? fallback : null);
    for (const previous of document.querySelectorAll('[data-clf-picker-route]')) {
      if (previous !== provenTrigger && !triggers.includes(previous)) previous.removeAttribute('data-clf-picker-route');
    }
    for (const previous of document.querySelectorAll('[data-clf-selected-route]')) {
      if (previous === node) continue;
      for (const attribute of ['data-clf-selected-model', 'data-clf-selected-effort', 'data-clf-selected-route']) previous.removeAttribute(attribute);
    }
    for (const trigger of triggers) {
      if (trigger !== provenTrigger) trigger.removeAttribute('data-clf-picker-route');
      else if (trigger.getAttribute('data-clf-picker-route') !== location.pathname) trigger.setAttribute('data-clf-picker-route', location.pathname);
      if (trigger !== node) for (const attribute of ['data-clf-selected-model', 'data-clf-selected-effort', 'data-clf-selected-route']) trigger.removeAttribute(attribute);
    }
    for (const [attribute, value] of [['data-clf-selected-model', selected?.id], ['data-clf-selected-effort', selected?.effort], ['data-clf-selected-route', selected && location.pathname]]) {
      if (!value) node?.removeAttribute(attribute);
      else if (node.getAttribute(attribute) !== value) node.setAttribute(attribute, value);
    }
    return state;
  }
  // The native closed picker does not mount composerIntelligencePickerState.
  // Its own ancestor carries the current execution model; its visible label
  // carries the selected effort. These are observation, never catalog discovery.
  function closedPickerSelection(node) {
    const machine = node.getAttribute('data-selected-reasoning-effort');
    const effort = machine !== null ? (['none','minimal','low','medium','high','xhigh','max','ultra','pro'].includes(machine) ? machine : null)
      : ({ instant: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high',
        'extra high': 'xhigh', max: 'max', ultra: 'ultra', pro: 'pro' })[String(node.textContent || '').trim().toLowerCase().replace(/^thinking effort\s*/, '')];
    if (!effort) return null;
    let model = null;
    for (let fiber = fiberOf(node), up = 0; fiber && up < MAX_CLIMB; up++, fiber = fiber.return) {
      const current = fiber.memoizedProps?.currentModelId;
      if (current === undefined) continue;
      if (typeof current !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(current) || (model && model !== current)) return null;
      model = current;
    }
    return model ? { id: model, effort } : null;
  }
  function readPickerSnapshot(node) {
    let fiber = node && fiberOf(node), state = null, data = null;
    const denialMaps = [];
    for (let up = 0; fiber && up < MAX_CLIMB; up++, fiber = fiber.return) {
      // Current ChatGPT has used both adjacent React owners and an unmounted dropdownContent
      // child for the same picker. Treat the exact return chain as the structural join and take
      // only the nearest bounded piece of each kind; never require a particular render layout.
      const owner = fiber.memoizedProps;
      for (const props of [owner, owner?.dropdownContent?.props]) {
        if (!props) continue;
        if (!state && props.composerIntelligencePickerState) state = props.composerIntelligencePickerState;
        if (!data && Array.isArray(props.modelsData?.versions)) data = props.modelsData;
        if (props.modelSwitcherDenialsBySlug && typeof props.modelSwitcherDenialsBySlug === 'object') denialMaps.push(props.modelSwitcherDenialsBySlug);
      }
    }
    if (!state || !data || data.versions.length > PICKER_MAX_ENTRIES || !Array.isArray(state.bucketSelections) ||
        state.bucketSelections.length > PICKER_MAX_ENTRIES) return null;
    {
      const id = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value) ? value : null;
      const groupId = value => typeof value === 'string' && value.length <= 80 && /^[\p{L}\p{N}._ :-]+$/u.test(value) && value.trim() === value && value.trim() ? value : null;
      const label = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 80 ? value.trim() : null;
      const effortOf = choice => choice.category?.modelLane === 'pro' ? 'pro'
        : ['auto', 'instant'].includes(choice.category?.modelLane) ? 'none'
        : choice.thinkingEffort === 'max' && choice.modelConfig?.isWorkModeModel === true ? 'max'
        : ({ min: 'low', standard: 'medium', extended: 'high', max: 'xhigh', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', ultra: 'ultra' })[choice.thinkingEffort] || null;
      const allChoices = state.bucketSelections.map(choice => {
        const name = label(choice.category?.shortLabel);
        const familyId = id(choice.category?.modelVersion) || id(choice.modelSlug);
        const family = data.versions.find(version => version.id === choice.category?.modelVersion);
        return { bucket: choice.bucket, id: id(choice.modelSlug),
          label: name && (/^\d/.test(name) ? `GPT-${name}` : name), effort: effortOf(choice),
          familyId, familyLabel: label(family?.displayTextForIntelligence) || label(choice.modelConfig?.title) || (name && (/^\d/.test(name) ? `GPT-${name}` : name)),
          available: choice.availability?.status === 'available' && !denialMaps.some(denials => denials?.[choice.modelSlug]) };
      });
      const allVersions = data.versions.filter(version => version.enabled === true).map(version => ({ id: groupId(version.id), label: label(version.displayTextForIntelligence) }));
      const version = groupId(state.selectedVersionEntry?.id), currentBucket = state.currentBucket;
      // Unreadable unselected entries are skipped, never guessed; the selected ones must read
      // exactly (Chat On Steroids #1907).
      const { versions, choices } = readablePickerEntries(allVersions, allChoices, version, currentBucket);
      if (!versions || !choices) return null;
      const selected = state.currentSelection;
      const chosen = choices.find(c => c.bucket === currentBucket);
      if (selected?.modelSlug !== chosen.id || effortOf(selected) !== chosen.effort) return null;
      return { version, currentBucket, versions, choices };
    }
  }

  /**
   * Account pickers can list dozens of entries, colon ids and efforts this app does not know
   * (Chat On Steroids #1905/#1907, MIT). Bounded; an unreadable *unselected* version or choice is
   * skipped rather than discarding the whole catalog, while the selected version and bucket must
   * each read exactly or nothing is proven. Duplicates among what remains still fail closed.
   */
  const PICKER_MAX_ENTRIES = 64;
  function readablePickerEntries(allVersions, allChoices, version, currentBucket) {
    const none = { versions: null, choices: null };
    const versionOk = v => !!v.id && !!v.label;
    const choiceOk = c => Number.isInteger(c.bucket) && !!c.id && !!c.label && !!c.effort;
    const selectedVersion = allVersions.filter(v => v.id === version);
    const selectedChoice = allChoices.filter(c => c.bucket === currentBucket);
    if (!version || selectedVersion.length !== 1 || !versionOk(selectedVersion[0])) return none;
    if (selectedChoice.length !== 1 || !choiceOk(selectedChoice[0])) return none;
    const versions = allVersions.filter(versionOk), choices = allChoices.filter(choiceOk);
    if (new Set(versions.map(v => v.id)).size !== versions.length || new Set(choices.map(c => c.bucket)).size !== choices.length) return none;
    return { versions, choices };
  }

  /** Alternate ChatGPT shell picker state. It exposes evaluated powers directly on
   * the trigger owner instead of composerIntelligencePickerState/modelsData. */
  function readShellPickerSnapshot(node) {
    for (let fiber = node && fiberOf(node), up = 0; fiber && up < MAX_CLIMB; up++, fiber = fiber.return) {
      const p = fiber.memoizedProps;
      if (!Array.isArray(p?.powerSelections)) continue;
      const selected = p.selectedPowerSelection ?? p.selectedLabelCandidate, options = p.modelListConfig?.options;
      if (!selected || !Array.isArray(options) || options.length > PICKER_MAX_ENTRIES || p.powerSelections.length > PICKER_MAX_ENTRIES) return null;
      const id = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value) ? value : null;
      const group = value => typeof value === 'string' && /^[\p{L}\p{N}._ :-]{1,80}$/u.test(value) && value.trim() === value ? value : null;
      const label = value => typeof value === 'string' && value.trim() && value.length <= 80 ? value.trim() : null;
      const effort = value => ({ none:'none', instant:'none', minimal:'minimal', min:'low', low:'low', standard:'medium', medium:'medium', extended:'high', high:'high', xhigh:'xhigh', 'extra high':'xhigh', max:'max', ultra:'ultra', pro:'pro' })[value] || null;
      // The machine reasoningEffort is a lane's transport setting, not its identity: the
      // Pro and Extra High lanes still report medium/max. The lane's visible label is what
      // the picker offers, matching readPickerSnapshot's modelLane/thinkingEffort mapping.
      // A translated label ("Sehr hoch") falls back to that transport value, where max is Extra High.
      const laneEffort = c => shellProExecutionModel(c?.model) ? 'pro' :
        effort(String(c?.labels?.effort ?? c?.sliderLabel ?? '').trim().toLowerCase()) ??
        ((c?.labels?.effort ?? c?.sliderLabel) ? shellLaneTransportEffort(c?.reasoningEffort) : effort(c?.reasoningEffort));
      const current = options.filter(o => o?.selected === true);
      if (current.length !== 1) return null;
      const version = group(current[0].id);
      const allVersions = options.filter(o => o && o.disabled !== true).map(o => ({ id: group(o.id), label: label(o.label) }));
      // Unreadable unselected versions are skipped; the selected one must read (#1907).
      const versions = allVersions.filter(v => v.id && v.label);
      if (!version || !versions.some(v => v.id === version)) return null;
      // The shell names older models by number alone ("5.6"); the September picker's own rule
      // names them in full, so the list reads GPT-6, GPT-5.6, GPT-5.5 alike.
      const modelName = value => { const name = label(value); return name && /^\d/.test(name) ? `GPT-${name}` : name; };
      // Unreadable lanes are skipped. The selected lane is matched below among readable ones
      // only, so an unreadable selection proves nothing.
      const choices = p.powerSelections.map(c => ({ bucket: c?.powerSettingIndex, id: id(c?.model),
        label: modelName(c?.modelLabel), familyId: id(c?.model), familyLabel: modelName(c?.modelLabel), effort: laneEffort(c),
        available: p.modelSelectionDisabled !== true && c?.disabled !== true &&
          (!c?.availability || c.availability.status === 'available') && !p.modelSwitcherDenialsBySlug?.[c?.model] }))
        .filter(c => Number.isInteger(c.bucket) && c.id && c.label && c.effort);
      if (!choices.length ||
          new Set(versions.map(v => v.id)).size !== versions.length || new Set(choices.map(c => c.bucket)).size !== choices.length || !versions.some(v => v.id === version)) return null;
      // One model's Instant and thinking lanes are separate slugs under one name (gpt-6 and
      // gpt-6-thinking, both "GPT-6"; observed 2026-10-07). They are one family, as the September
      // picker had them, so the effort control offers Instant, Medium and High together. Lanes join
      // only under one name in this version and with distinct efforts: a mixed group never merges.
      // GPT-6's Instant lane is ChatGPT's automatic `gpt-6`, which its server may answer with the
      // thinking lane; the fixed `gpt-6-instant` exists but no native view offers it (2026-10-08).
      for (const name of new Set(choices.map(c => c.label))) {
        const lanes = choices.filter(c => c.label === name);
        if (lanes.length < 2 || new Set(lanes.map(c => c.effort)).size !== lanes.length) continue;
        const shared = lanes.map(c => c.id).reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); })
          .replace(/[-._]+$/, '');
        const family = id(shared) && /\d/.test(shared) ? shared : lanes[0].id;
        for (const lane of lanes) lane.familyId = family;
      }
      const matches = choices.filter(c => c.id === id(selected.model) && c.effort === laneEffort(selected));
      if (matches.length !== 1 || (selected.powerSettingIndex !== undefined && selected.powerSettingIndex !== matches[0].bucket)) return null;
      return { version, currentBucket: matches[0].bucket, versions, choices };
    }
    return null;
  }
  /** Shell execution ids are provider identities, not localized presentation. */
  function shellProExecutionModel(value) {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return /^(?:pro|(?:gpt-?)?\d+(?:[.-]\d+)?-pro)$/.test(normalized);
  }
  /** A shell lane's transport effort when its label is translated. The Extra High lane sends max
   * (English and German pages alike, 2026-10-09), as the September picker's non-Work max did. */
  function shellLaneTransportEffort(value) {
    return ({ none:'none', minimal:'minimal', low:'low', medium:'medium', high:'high', xhigh:'xhigh', max:'xhigh' })[value] ?? null;
  }

  function copySchema(value, budget, depth = 0) {
    if (depth > 32 || --budget.nodes < 0) throw new Error('schema_bound');
    const spend = bytes => { budget.bytes -= bytes; if (budget.bytes < 0) throw new Error('schema_bound'); };
    if (value === null) { spend(4); return null; }
    if (typeof value === 'string') { spend(value.length * 3 + 2); return value; }
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) { spend(32); return value; }
    if (!value || typeof value !== 'object') throw new Error('schema_shape');
    if (Array.isArray(value)) {
      if (value.length > budget.nodes) throw new Error('schema_bound');
      spend(value.length + 2); return value.map(item => copySchema(item, budget, depth + 1));
    }
    const keys = Object.keys(value);
    if (keys.length > budget.nodes) throw new Error('schema_bound');
    const result = Object.create(null);
    for (const key of keys) {
      spend(key.length * 3 + 4);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) throw new Error('schema_accessor');
      result[key] = copySchema(descriptor.value, budget, depth + 1);
    }
    return result;
  }

  /**
   * The newer shell moved plugin management out of the settings dialog onto a full page,
   * `/settings/plugins-settings/plugin_<app>`, and drops the old `#settings/Plugins` hash. The page
   * has no tab panel, no `reportEntity` card and no `actions` prop; the connector object (with its
   * `actions`) sits a few Fibers above each management button, and only the Refresh-tools button's
   * own wrapper carries a `loading` state besides the row's "Actions" menu trigger
   * (`aria-haspopup`). Delete and Uninstall are `danger*` coloured; either marker disqualifies a
   * control in any language. Ported from upstream chat-on-steroids 839716d.
   */
  let pluginProblem = null;
  function missingConnector(buttons, appId) {
    let fibers = 0, other = false;
    for (const button of buttons) {
      let fiber = fiberOf(button);
      if (fiber) fibers += 1;
      for (let up = 0; fiber && up < 40; up++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        if (!props || typeof props !== 'object') continue;
        for (const key of Object.keys(props).slice(0, 60)) {
          const value = props[key];
          if (!value || typeof value !== 'object') continue;
          if (value.id === appId) {
            const actions = Array.isArray(value.actions) ? 'own' : Array.isArray(props.actions) ? 'beside' : 'none';
            return `entry-in-${key.replace(/[^A-Za-z]/g, '').slice(0, 16)}-up${up}-actions-${actions}`;
          }
          if (key === 'connector') other = true;
        }
      }
    }
    return !buttons.length ? 'no-buttons' : !fibers ? 'no-page-data' : other ? 'other-connector' : 'connector-not-found';
  }
  function pagePluginSnapshot(appId) {
    const unreadable = why => { pluginProblem = why; return null; };
    const buttons = [...document.querySelectorAll('main button')].slice(0, 200);
    let connector = null, control = null;
    for (const button of buttons) {
      if (!button.getClientRects().length) continue;
      let fiber = fiberOf(button), loading = false, unsafe = false, owner = null;
      for (let up = 0; fiber && up < 16; up++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        if (!props || typeof props !== 'object') continue;
        if (up <= 2) {
          if (own.call(props, 'loading')) loading = true;
          if (own.call(props, 'aria-haspopup') || (typeof props.color === 'string' && /danger|destructive/i.test(props.color))) unsafe = true;
        }
        if (props.connector && typeof props.connector === 'object') { owner = props.connector; break; }
      }
      if (!owner || owner.id !== appId) continue;
      if (connector && connector !== owner) return unreadable('two-connectors');
      connector = owner;
      // Never a destructive control, whatever its wrapper looks like.
      if (loading && !unsafe && !/\b(?:delete|remove|uninstall|disconnect)\b/i.test(button.textContent || '')) {
        if (control && control !== button) return unreadable('two-refresh-controls');
        control = button;
      }
    }
    if (!connector) return unreadable(missingConnector(buttons, appId));
    if (!Array.isArray(connector.actions) || typeof connector.name !== 'string') return unreadable('no-tool-list');
    const externalPlugins = /Plugins$/.test(connector.name);
    if ((!connector.actions.length && !externalPlugins) || connector.actions.length > (externalPlugins ? 257 : 64)) return unreadable('tool-count');
    const budget = { bytes: 280000, nodes: 20000 };
    const tools = connector.actions.map(action => ({ name: action.name, description: copySchema(action.description_model || action.description, budget), inputSchema: copySchema(action.params, budget) }));
    if (tools.some(tool => !NAME.test(tool.name) || typeof tool.description !== 'string' || !tool.inputSchema || tool.inputSchema.type !== 'object') ||
        new Set(tools.map(tool => tool.name)).size !== tools.length) return unreadable('tool-shape');
    if (control && control.getAttribute('data-clf-plugin-refresh') !== appId) control.setAttribute('data-clf-plugin-refresh', appId);
    return { appId, connectorName: connector.name.slice(0, 100), versionId: str(connector.app_metadata?.version_id), tools, refreshAvailable: !!control };
  }

  function pluginSnapshot() {
    const pageRoute = /^\/(?:settings\/plugins-settings|plugins)\/plugin_(asdk_app_[a-zA-Z0-9_-]+)$/.exec(location.pathname);
    if (pageRoute && !location.hash) return pagePluginSnapshot(pageRoute[1]);
    const route = /^#settings\/Plugins\/plugin_(asdk_app_[a-zA-Z0-9_-]+)$/.exec(location.hash);
    if (!route) return null;
    const panels = [...document.querySelectorAll('[role="tabpanel"]')].filter(panel =>
      panel.getAttribute('aria-labelledby')?.endsWith('-trigger-Plugins') && !panel.hidden);
    if (panels.length !== 1) return null;
    const buttons = [...panels[0].querySelectorAll('button')].slice(0, 100);
    let result = null, control = null, observedActions = null, observedCard = null;
    for (const button of buttons) {
      let fiber = fiberOf(button);
      for (let up = 0; fiber && up < 24; up++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        if (!props) continue;
        if (props.reportEntity?.entityType === 'connector' && props.reportEntity.id === route[1] &&
            Array.isArray(props.details) && props.details.some(detail => detail.value === route[1]) &&
            button.getClientRects().length > 0) {
          if (observedCard && observedCard !== props) return null;
          observedCard = props;
          if (props.headerTrailingContent) {
            if (control && control !== button) return null;
            control = button;
          }
        }
        if (props.connector?.id !== route[1] || !Array.isArray(props.actions) || props.isLoadingActions === true) continue;
        if (props.actions === observedActions) continue;
        if (observedActions) return null;
        observedActions = props.actions;
        const externalPlugins = props.connector.name === 'ParadigmEve Plugins';
        // This bridge is only a bounded transport envelope. The main process validates the
        // exact current surface cardinality/schema before authorizing a click or completion.
        // Core crossed 32 tools when chat_review_plan shipped, so the old bridge cap made the
        // newly refreshed declaration unobservable immediately after the one authorized click.
        const maxActions = 64;
        if ((!props.actions.length && !externalPlugins) || props.actions.length > maxActions || typeof props.connector.name !== 'string') return null;
        const budget = { bytes: 280000, nodes: 20000 };
        const tools = props.actions.map(action => ({ name: action.name, description: copySchema(action.description_model ?? action.description, budget), inputSchema: copySchema(action.params, budget) }));
        if (tools.some(tool => !NAME.test(tool.name) || typeof tool.description !== 'string' || !tool.inputSchema || tool.inputSchema.type !== 'object') ||
            new Set(tools.map(tool => tool.name)).size !== tools.length) return null;
        result = { appId: route[1], connectorName: props.connector.name.slice(0, 100),
          versionId: str(props.connector.app_metadata?.version_id), tools };
      }
    }
    if (!result || !observedCard) return null;
    // Stamp only the native button wired to this connector's header action. Never
    // invoke page callbacks; the isolated world still owns the durable claim and click.
    if (control && control.getAttribute('data-clf-plugin-refresh') !== route[1]) control.setAttribute('data-clf-plugin-refresh', route[1]);
    return { ...result, refreshAvailable: !!control };
  }

  const listener = (event) => {
    // Only this window, only our own request shape. Anything else is not ours to answer.
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || ![ASK, 'clf-picker-ask', 'clf-plugin-ask'].includes(data.source)) return;
    const nonce = typeof data.nonce === 'string' ? data.nonce.slice(0, 64) : '';
    if (!nonce) return;
    if (data.source === 'clf-plugin-ask') {
      let plugin = null;
      pluginProblem = null;
      try { plugin = pluginSnapshot(); } catch (error) { pluginProblem = error?.message?.startsWith('schema_') ? error.message : 'page-error'; }
      post({ source: 'clf-plugin-reply', nonce, v: 1, plugin, problem: plugin ? null : pluginProblem ?? 'unrecognized-page' }, location.origin);
      return;
    }
    if (data.source === 'clf-picker-ask') {
      let picker = null;
      try { picker = pickerSnapshot(); } catch { /* Unknown provider shape fails closed. */ }
      post({ source: 'clf-picker-reply', nonce, v: 1, picker }, location.origin);
      return;
    }
    try {
      scan(nonce, data.debug === true);
    } catch {
      try {
        post({ source: REPLY, nonce, scanToken: nonce, v: VERSION, scanOk: false, rows: [], turns: [] }, location.origin);
      } catch {
        // Nothing further to try. The other side times out and keeps ChatGPT's labels.
      }
    }
  };
  // Re-execution is a repair, not a marker check. A stale primitive marker could survive
  // while its listener did not, so keep the actual listener and always replace it.
  const prior = window[ACTIVE_HELPER];
  if (prior && typeof prior.listener === 'function') {
    try {
      window.removeEventListener('message', prior.listener);
    } catch {
      // Installing the replacement below is still the only useful recovery action.
    }
  }
  window.addEventListener('message', listener);
  window[ACTIVE_HELPER] = { version: VERSION, listener };
})();
