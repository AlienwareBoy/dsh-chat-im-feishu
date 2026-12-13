// Feishu conversation keys → proactive-delivery routes.
const CHANNELS = new Set([
  'feishu',
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function opaqueId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 512
    && value.trim() === value
    && !/[\s:\u0000-\u001f\u007f]/u.test(value);
}

function afterPrefix(key, prefix) {
  const marker = `${prefix}:`;
  if (!key.startsWith(marker)) return null;
  const value = key.slice(marker.length);
  return opaqueId(value) ? value : null;
}

function simpleSuggestion(key, definitions) {
  for (const [prefix, kind, field] of definitions) {
    const value = afterPrefix(key, prefix);
    if (value) return { kind, route: { [field]: value } };
  }
  return null;
}

function feishuSuggestion(key) {
  const openId = afterPrefix(key, 'p2p');
  if (openId?.startsWith('ou_')) {
    return { kind: 'user', route: { openId } };
  }
  return simpleSuggestion(key, [['group', 'group', 'chatId']]);
}

/** Convert one persisted conversation key into a stable proactive-delivery route. */
export function deliverySuggestionFromConversationKey(channel, key) {
  if (!CHANNELS.has(channel) || typeof key !== 'string') return null;
  if (channel === 'feishu') return feishuSuggestion(key);
  return null;
}

/** Convert only a persisted private-chat key into its stable delivery route. */
export function privateDeliverySuggestionFromConversationKey(channel, key) {
  const separator = typeof key === 'string' ? key.indexOf(':') : -1;
  const prefix = separator > 0 ? key.slice(0, separator) : '';
  if (channel !== 'feishu' || prefix !== 'p2p') return null;
  return deliverySuggestionFromConversationKey(channel, key);
}

function routeIdentity(value) {
  if (!isRecord(value?.route) || typeof value.kind !== 'string') return null;
  return JSON.stringify([
    value.kind,
    Object.keys(value.route).sort().map((key) => [key, value.route[key]]),
  ]);
}

/** Check that one saved private conversation key still identifies this target route. */
export function privateConversationKeyMatchesTarget(channel, key, target) {
  const suggestion = privateDeliverySuggestionFromConversationKey(channel, key);
  const suggestionIdentity = routeIdentity(suggestion);
  return suggestionIdentity !== null && suggestionIdentity === routeIdentity(target);
}

/** Resolve exactly one current private conversation for a normalized delivery target. */
export function resolvePrivateConversationKey(channel, sessions, target) {
  if (!CHANNELS.has(channel) || !isRecord(sessions)) return null;
  const matches = [];
  for (const [key, sessionId] of Object.entries(sessions)) {
    if (typeof sessionId !== 'string' || !sessionId) continue;
    if (privateConversationKeyMatchesTarget(channel, key, target)) matches.push(key);
    if (matches.length > 1) return null;
  }
  return matches[0] ?? null;
}

/**
 * Check that one saved conversation key still identifies this target route.
 *
 * Unlike the private variant this accepts every Feishu route the channel can
 * persist (DM / group / topic). Questions and approvals keep the private gate:
 * they are resolved through `privateConversationKeyMatchesTarget` instead.
 */
export function conversationKeyMatchesTarget(channel, key, target) {
  const suggestionIdentity = routeIdentity(deliverySuggestionFromConversationKey(channel, key));
  return suggestionIdentity !== null && suggestionIdentity === routeIdentity(target);
}

/** Resolve exactly one current conversation of any route kind for a normalized delivery target. */
export function resolveConversationKey(channel, sessions, target) {
  if (!CHANNELS.has(channel) || !isRecord(sessions)) return null;
  const matches = [];
  for (const [key, sessionId] of Object.entries(sessions)) {
    if (typeof sessionId !== 'string' || !sessionId) continue;
    if (conversationKeyMatchesTarget(channel, key, target)) matches.push(key);
    if (matches.length > 1) return null;
  }
  return matches[0] ?? null;
}

/**
 * Extract and de-duplicate stable delivery routes from a persisted sessions map,
 * keeping the conversation key each route was learned from. The key lets a
 * caller attach conversation-scoped context (for example the recorded last
 * author) to the suggestion it produced.
 * Session ids and every other state field are intentionally ignored.
 */
export function deliverySuggestionEntriesFromSessions(channel, sessions) {
  if (!CHANNELS.has(channel) || !isRecord(sessions)) return [];
  const entries = [];
  const seen = new Set();
  for (const key of Object.keys(sessions)) {
    const suggestion = deliverySuggestionFromConversationKey(channel, key);
    if (!suggestion) continue;
    const identity = JSON.stringify(suggestion);
    if (seen.has(identity)) continue;
    seen.add(identity);
    entries.push({ suggestion, conversationKey: key });
  }
  return entries;
}

/**
 * Extract and de-duplicate stable delivery routes from a persisted sessions map.
 * Session ids and every other state field are intentionally ignored.
 */
export function deliverySuggestionsFromSessions(channel, sessions) {
  return deliverySuggestionEntriesFromSessions(channel, sessions)
    .map((entry) => entry.suggestion);
}
