import { openStore, ownerOf } from './store.mjs';

// Use the same owner/kind/status contract as "alien-bot-cli knowledge request".
export function localCardKnowledge(directory, botId, team) {
  return ({ idempotencyKey, question, conclusion, source, actor, signal }) => {
    signal?.throwIfAborted();
    if (!botId || !actor || !source?.resultId || !source.chatId || !source.sessionId ||
        !Array.isArray(source.messageIds) || !source.messageIds.length || !conclusion?.trim()) {
      throw new Error('Incomplete card knowledge source');
    }
    const submitter = ownerOf({ route: { info: { botId, actorId: actor } }, sessionId: source.sessionId });
    const owner = team ? 'knowledge-team:' + team : submitter;
    const id = 'card:' + JSON.stringify([botId, idempotencyKey]);
    const db = openStore(directory);
    try {
      db.insertOnce(id, owner, 'knowledge', {
        text: [question, conclusion].filter(Boolean).join('\n\n'), question, conclusion, source,
        botId, actor, submitter, at: new Date().toISOString(), status: 'requested',
      });
      const row = db.get(id);
      if (row?.kind !== 'knowledge' || row.value.botId !== botId ||
          row.value.source.resultId !== source.resultId || row.value.source.chatId !== source.chatId ||
          row.value.source.sessionId !== source.sessionId || row.value.conclusion !== conclusion) {
        throw new Error('Knowledge record not verified');
      }
      return { id, verified: true };
    } finally {
      db.close();
    }
  };
}
