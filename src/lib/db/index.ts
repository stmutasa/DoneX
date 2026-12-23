import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL, -- sign-in time; no longer updated
  user_agent TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'owner'
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT DEFAULT '#FFA94D',
  icon TEXT DEFAULT '📁',
  sort REAL DEFAULT 0,
  archived INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  priority INTEGER DEFAULT 0,
  due_at TEXT,
  due_kind TEXT NOT NULL DEFAULT 'on',
  space TEXT NOT NULL DEFAULT 'personal',
  created_by TEXT NOT NULL DEFAULT 'owner',
  assigned_to TEXT,
  assigned_by TEXT,
  nudged_due_at TEXT,
  all_day INTEGER DEFAULT 0,
  project_id TEXT,
  tags TEXT DEFAULT '[]',
  parent_id TEXT,
  recurrence TEXT,
  location TEXT,
  sort REAL DEFAULT 0,
  notified_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_at);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
CREATE TABLE IF NOT EXISTS ai_usage (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  date_local TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  feature TEXT NOT NULL DEFAULT 'other',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_date ON ai_usage(date_local);
CREATE TABLE IF NOT EXISTS completions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  title TEXT DEFAULT '',
  completed_at TEXT NOT NULL,
  date_local TEXT NOT NULL,
  completed_by TEXT NOT NULL DEFAULT 'owner'
);
CREATE INDEX IF NOT EXISTS idx_completions_date ON completions(date_local);
CREATE INDEX IF NOT EXISTS idx_completions_task ON completions(task_id);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  title TEXT DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'note',
  content TEXT DEFAULT '',
  items TEXT DEFAULT '[]',
  color TEXT,
  pinned INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox_items (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_id TEXT,
  from_label TEXT DEFAULT '',
  content TEXT NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  suggestion TEXT,
  resolved_task_id TEXT,
  settled_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_external
  ON inbox_items(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbox_status ON inbox_items(status, received_at);
CREATE TABLE IF NOT EXISTS applied_ops (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS briefings (
  date_local TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  generated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  week_key TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  generated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT DEFAULT 'Conversation',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT DEFAULT '',
  activity TEXT DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  subscription TEXT NOT NULL,
  created_at TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner'
);
CREATE TABLE IF NOT EXISTS triage_feedback (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  content TEXT DEFAULT '',
  from_label TEXT DEFAULT '',
  source TEXT DEFAULT 'gmail',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS google_tokens (
  id TEXT PRIMARY KEY,
  access_token TEXT DEFAULT '',
  refresh_token TEXT DEFAULT '',
  expiry TEXT DEFAULT '',
  email TEXT DEFAULT '',
  scopes TEXT DEFAULT ''
);
`;

export function dataDir(): string {
  return process.env.DATA_DIR || path.join(process.cwd(), "data");
}

/** Additive column migrations for databases created by older builds. */
function migrate(db: Database.Database): void {
  const taskCols = new Set(
    (db.pragma("table_info(tasks)") as { name: string }[]).map((c) => c.name)
  );
  if (!taskCols.has("location")) {
    db.exec("ALTER TABLE tasks ADD COLUMN location TEXT");
  }
  if (!taskCols.has("due_kind")) {
    db.exec("ALTER TABLE tasks ADD COLUMN due_kind TEXT NOT NULL DEFAULT 'on'");
  }
  if (!taskCols.has("space")) {
    db.exec("ALTER TABLE tasks ADD COLUMN space TEXT NOT NULL DEFAULT 'personal'");
    db.exec("ALTER TABLE tasks ADD COLUMN created_by TEXT NOT NULL DEFAULT 'owner'");
  }
  if (!taskCols.has("assigned_to")) {
    db.exec("ALTER TABLE tasks ADD COLUMN assigned_to TEXT");
  }
  if (!taskCols.has("assigned_by")) {
    // Who tagged it; null on older rows, where whoever added it is assumed.
    db.exec("ALTER TABLE tasks ADD COLUMN assigned_by TEXT");
  }
  if (!taskCols.has("nudged_due_at")) {
    // Which deadline this task was last nudged about, so moving the date is
    // what earns a second word rather than another day passing.
    db.exec("ALTER TABLE tasks ADD COLUMN nudged_due_at TEXT");
  }
  const usageCols = new Set(
    (db.pragma("table_info(ai_usage)") as { name: string }[]).map((c) => c.name)
  );
  if (usageCols.size > 0 && !usageCols.has("cached_input_tokens")) {
    // How much of each call's prompt came out of the provider's cache.
    db.exec("ALTER TABLE ai_usage ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0");
    db.exec("ALTER TABLE ai_usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0");
  }
  const sessionCols = new Set(
    (db.pragma("table_info(sessions)") as { name: string }[]).map((c) => c.name)
  );
  if (!sessionCols.has("role")) {
    db.exec("ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'owner'");
  }
  const pushCols = new Set(
    (db.pragma("table_info(push_subscriptions)") as { name: string }[]).map((c) => c.name)
  );
  if (!pushCols.has("role")) {
    db.exec("ALTER TABLE push_subscriptions ADD COLUMN role TEXT NOT NULL DEFAULT 'owner'");
  }
  const completionCols = new Set(
    (db.pragma("table_info(completions)") as { name: string }[]).map((c) => c.name)
  );
  if (!completionCols.has("completed_by")) {
    // Who ticked it, so the owner's stats leave the partner's joint ticks out.
    // Older rows can't say, and count as the owner's.
    db.exec("ALTER TABLE completions ADD COLUMN completed_by TEXT NOT NULL DEFAULT 'owner'");
  }
  const inboxCols = new Set(
    (db.pragma("table_info(inbox_items)") as { name: string }[]).map((c) => c.name)
  );
  if (!inboxCols.has("settled_at")) {
    // When it left the inbox; unknown for older rows.
    db.exec("ALTER TABLE inbox_items ADD COLUMN settled_at TEXT");
  }
  // Older builds could file tasks where no list shows them. Looked for on
  // every open rather than marked done once, because a rollback to an older
  // build can bring the mistakes back; the probe only reads, so an open with
  // nothing to mend takes no write lock.
  const misfiled = db
    .prepare(
      `SELECT 1 FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id
       WHERE t.space <> p.space OR t.parent_id = '' OR (t.space = 'joint' AND t.project_id IS NOT NULL) LIMIT 1`
    )
    .get();
  if (misfiled) db.transaction(() => mendTasks(db))();
  dropStoredKeys(db);
}

/**
 * Remove API keys an older version saved in the app's settings. Keys come only
 * from Railway's variables now, and a stored copy would ride along in every
 * backup. Restores call it too, since an older snapshot can carry one back in.
 */
export function dropStoredKeys(db: Database.Database = getDb()): void {
  const holdingKeys = `key = 'app' AND json_valid(value) AND COALESCE(
    json_type(value, '$.ai.openaiKey'), json_type(value, '$.ai.anthropicKey'), json_type(value, '$.ai.customKey')
  ) IS NOT NULL`;
  // Looked up first: this runs on every open, and an UPDATE that changes
  // nothing still waits for whoever is writing.
  if (!db.prepare(`SELECT 1 FROM settings WHERE ${holdingKeys}`).get()) return;
  db.exec(
    `UPDATE settings SET value = json_remove(value, '$.ai.openaiKey', '$.ai.anthropicKey', '$.ai.customKey')
     WHERE ${holdingKeys}`,
  );
}

/**
 * Put right what older builds filed wrongly: an empty parent id, which hides a
 * task from every list, means no parent; a subtask belongs on its parent's
 * list, without a hand-off if that is the personal one; and shared tasks have
 * no project. Imports and restores call it too, since an older file can carry
 * the mistakes back in.
 */
export function mendTasks(db: Database.Database = getDb()): void {
  db.exec("UPDATE tasks SET parent_id = NULL WHERE parent_id = ''");
  const parentSpace = "(SELECT p.space FROM tasks p WHERE p.id = tasks.parent_id)";
  const stmt = db.prepare(
    `UPDATE tasks SET space = ${parentSpace},
       assigned_to = CASE WHEN ${parentSpace} = 'personal' THEN NULL ELSE assigned_to END
     WHERE parent_id IS NOT NULL AND space <> ${parentSpace}`
  );
  // One level per pass; deeper chains only exist in old or imported data.
  for (let pass = 0; pass < 5 && stmt.run().changes > 0; pass++);
  db.exec("UPDATE tasks SET project_id = NULL WHERE space = 'joint' AND project_id IS NOT NULL");
}

function open(): Database.Database {
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  const db = new Database(path.join(dir, "donex.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

const globalForDb = globalThis as unknown as { __donexDb?: Database.Database };

export function getDb(): Database.Database {
  if (!globalForDb.__donexDb) {
    globalForDb.__donexDb = open();
  }
  return globalForDb.__donexDb;
}
