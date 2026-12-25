import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fail } from '../../../cli/catalog.mjs';
export function profileKnowledgeDir(ctx, config = {}) {
  return join(ctx?.get?.('profileContext')?.dir ??
    join(config.dshHome ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', 'desktop'), 'feishu-im-cli');
}
// One private DB per profile. WAL and the unique delivery key coordinate retries across processes.
export function openStore(dir) {
  const Sql = process.getBuiltinModule('node:sqlite')?.DatabaseSync;
  if (!Sql) fail('SQLITE_UNAVAILABLE');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'cli.sqlite'),
    db = new Sql(path);
  chmodSync(path, 0o600);
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_owner ON records(owner,kind);
    CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,created INTEGER NOT NULL,status TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_created ON deliveries(created);`);
  function decode(r) {
    return r && { ...r, value: JSON.parse(r.value) };
  }
  return {
    close: () => db.close(),
    insertOnce: (id, owner, kind, value) => db.prepare(
      'INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING'
    ).run(id, owner, kind, JSON.stringify(value)),
    get: (id) => decode(db.prepare('SELECT * FROM records WHERE id=?').get(id)),
    replaceRevision(id,owner,kind,value,revision) {
      const raw=JSON.stringify(value);
      if(revision===null)return Boolean(db.prepare('INSERT INTO records VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
        .run(id,owner,kind,raw).changes);
      return Boolean(db.prepare("UPDATE records SET value=? WHERE id=? AND owner=? AND kind=? AND json_extract(value,'$.revision')=?")
        .run(raw,id,owner,kind,revision).changes);
    },
    list: (who, kind) =>
      db
        .prepare(
          'SELECT * FROM records WHERE owner=? AND kind=? ORDER BY rowid DESC LIMIT 500',
        )
        .all(who, kind)
        .map(decode),
    set: (id, who, kind, v) =>
      db
        .prepare(
          'INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE owner=excluded.owner AND kind=excluded.kind',
        )
        .run(id, who, kind, JSON.stringify(v)),
    remove: (id, who) =>
      db.prepare('DELETE FROM records WHERE id=? AND owner=?').run(id, who),
    claim(id) {
      const now = Date.now();
      db.prepare('DELETE FROM deliveries WHERE created<?').run(
        now - 7 * 86400000,
      );
      return Boolean(
        db
          .prepare('INSERT OR IGNORE INTO deliveries VALUES(?,?,?)')
          .run(id, now, 'pending').changes,
      );
    },
    status: (id) =>
      db.prepare('SELECT status FROM deliveries WHERE id=?').get(id)?.status,
    finish: (id, status) =>
      db.prepare('UPDATE deliveries SET status=? WHERE id=?').run(status, id),
  };
}
export const ownerOf = ({ route: { info }, sessionId }) =>
  JSON.stringify([info.botId, info.actorId, sessionId]);
