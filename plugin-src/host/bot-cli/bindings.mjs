// A session id alone never confers authority. Match the exact queued IM input.
const pending = new Map();
export function registerInput(rpcId, sessionId, route) {
  if (!route) return () => {};
  const entry = { sessionId, route };
  pending.set(rpcId, entry);
  return () => {
    if (pending.get(rpcId) === entry) pending.delete(rpcId);
  };
}
export function matchInput(sessionId, message) {
  const rpcId = message?.source?.rpcId;
  const entry = message?.source?.kind === 'user' && pending.get(rpcId);
  return entry && entry.sessionId === sessionId
    ? { route: entry.route, valid: () => pending.get(rpcId) === entry }
    : null;
}
