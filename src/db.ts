import { DatabaseSync } from "node:sqlite";

export type DB = DatabaseSync;

export function openDb(path: string): DB {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free', created_at INTEGER NOT NULL,
      profile TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL, price REAL NOT NULL, cost REAL NOT NULL, units REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      number INTEGER NOT NULL, parent_id INTEGER REFERENCES orders(id), text TEXT NOT NULL,
      status TEXT NOT NULL, understanding TEXT, assumptions TEXT NOT NULL DEFAULT '[]',
      result TEXT, error TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, UNIQUE (account_id, number)
    );
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, manager TEXT NOT NULL, title TEXT NOT NULL, instruction TEXT NOT NULL,
      reason TEXT NOT NULL, depends_on TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'waiting',
      report TEXT, sources TEXT NOT NULL DEFAULT '[]', error TEXT, UNIQUE (order_id, seq)
    );
    CREATE TABLE IF NOT EXISTS actions (
      id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
      title TEXT NOT NULL, how TEXT NOT NULL, who TEXT NOT NULL, bucket TEXT NOT NULL,
      cost TEXT NOT NULL, measure TEXT NOT NULL, manager TEXT NOT NULL, done_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS email_tokens (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      ref TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, provider_id TEXT NOT NULL, amount INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', code TEXT NOT NULL, qr TEXT NOT NULL, link TEXT NOT NULL,
      valid_until INTEGER NOT NULL, created_at INTEGER NOT NULL, paid_at INTEGER, UNIQUE (provider, provider_id)
    );
    CREATE INDEX IF NOT EXISTS idx_menu_account ON menu_items(account_id);
    CREATE INDEX IF NOT EXISTS idx_actions_account ON actions(account_id);
  `);
  // ترقية قواعد أُنشئت بنسخ أقدم
  const columns = db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
  if (!columns.includes("plan_until")) db.exec("ALTER TABLE accounts ADD COLUMN plan_until INTEGER");
  // الحسابات الموجودة قبل ميزة التأكيد تُعتبر مؤكدة حتى لا تتوقف
  if (!columns.includes("verified_at")) transaction(db, () => db.exec("ALTER TABLE accounts ADD COLUMN verified_at INTEGER; UPDATE accounts SET verified_at = created_at;"));
  return db;
}

export function transaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
