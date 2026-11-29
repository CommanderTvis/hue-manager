import type { Database } from "bun:sqlite";
import type { Adapter, AdapterPayload } from "oidc-provider";

interface Row {
  payload: string;
  consumed_at: number | null;
}

/** oidc-provider persistence in the settings database, so clients and refresh tokens survive redeploys. */
export function oauthAdapter(db: Database): (model: string) => Adapter {
  db.run(`CREATE TABLE IF NOT EXISTS oauth (
    model TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
    grant_id TEXT, uid TEXT, user_code TEXT, expires_at INTEGER, consumed_at INTEGER,
    PRIMARY KEY (model, id))`);
  db.run("CREATE INDEX IF NOT EXISTS oauth_grant ON oauth (grant_id)");
  db.run("CREATE INDEX IF NOT EXISTS oauth_uid ON oauth (model, uid)");

  const now = () => Math.floor(Date.now() / 1000);

  return (model) => {
    const find = (column: "id" | "uid" | "user_code", value: string): AdapterPayload | undefined => {
      const row = db
        .query<Row, [string, string, number]>(
          `SELECT payload, consumed_at FROM oauth WHERE model = ? AND ${column} = ? AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .get(model, value, now());
      if (!row) return undefined;
      const payload = JSON.parse(row.payload) as AdapterPayload;
      return row.consumed_at === null ? payload : { ...payload, consumed: row.consumed_at };
    };
    return {
      async upsert(id, payload, expiresIn) {
        db.query("DELETE FROM oauth WHERE expires_at <= ?").run(now());
        db.query(
          `INSERT INTO oauth (model, id, payload, grant_id, uid, user_code, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (model, id) DO UPDATE SET payload = excluded.payload, grant_id = excluded.grant_id,
             uid = excluded.uid, user_code = excluded.user_code, expires_at = excluded.expires_at`,
        ).run(
          model,
          id,
          JSON.stringify(payload),
          payload.grantId ?? null,
          payload.uid ?? null,
          payload.userCode ?? null,
          expiresIn ? now() + expiresIn : null,
        );
      },
      async find(id) {
        return find("id", id);
      },
      async findByUid(uid) {
        return find("uid", uid);
      },
      async findByUserCode(userCode) {
        return find("user_code", userCode);
      },
      async consume(id) {
        db.query("UPDATE oauth SET consumed_at = ? WHERE model = ? AND id = ?").run(now(), model, id);
      },
      async destroy(id) {
        db.query("DELETE FROM oauth WHERE model = ? AND id = ?").run(model, id);
      },
      async revokeByGrantId(grantId) {
        db.query("DELETE FROM oauth WHERE grant_id = ?").run(grantId);
      },
    };
  };
}
