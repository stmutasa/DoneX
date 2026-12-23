/**
 * Snapshots of everything, kept on the data volume and restorable in a tap.
 *
 * The app lives on one volume, so the point of this is twofold: undo a bad
 * import or a regretted bulk change, and give you something concrete to pull
 * off the box each week. A snapshot is only reported as good once it has been
 * read back and parsed — a backup nobody has verified is a rumour.
 */
import "server-only";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";
import { dropStoredKeys, getDb, mendTasks } from "@/lib/db";
import { settingsRepo, tableColumns, tasksRepo } from "@/lib/db/repos";
import type { AppSettings } from "@/lib/types";
import { localDateKey, nowIso } from "@/lib/utils";

/** Everything worth carrying forward. Sessions and push subscriptions are
 *  deliberately left out: they belong to devices, not to your data. */
const TABLES = [
  "settings",
  "projects",
  "tasks",
  "completions",
  "notes",
  "inbox_items",
  "briefings",
  "reviews",
  "conversations",
  "messages",
  "triage_feedback",
  "google_tokens",
  "ai_usage",
] as const;

/** Tables a "data only" restore touches — settings and tokens stay put. */
const DATA_TABLES = TABLES.filter(
  (t) => t !== "settings" && t !== "google_tokens",
);

export interface SnapshotManifest {
  app: "DoneX";
  version: 2;
  createdAt: string;
  /** "weekly" | "manual" | "pre-restore" | "uploaded" */
  kind: string;
  counts: Record<string, number>;
}

export interface SnapshotFile {
  name: string;
  createdAt: string;
  kind: string;
  bytes: number;
  counts: Record<string, number>;
}

export interface BackupStatus {
  lastAt: string | null;
  lastOk: boolean;
  lastError: string | null;
  lastBytes: number;
}

const KV_STATUS = "backup.status";
const KEEP_PER_KIND: Record<string, number> = { weekly: 8, manual: 3, "pre-restore": 3 };

export function backupDir(): string {
  const dir = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "backups");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function buildSnapshot(kind: string): { manifest: SnapshotManifest; body: string } {
  const data: Record<string, unknown> = {};
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    let rows: unknown[];
    try {
      rows = getDb().prepare(`SELECT * FROM ${table}`).all();
    } catch (err) {
      // Opening the database makes every one of these tables, so this is
      // damage. A backup must fail over it, not save an empty table. The copy
      // made before a restore leaves it out: the restore is what mends it.
      if (kind !== "pre-restore") throw err;
      continue;
    }
    data[table] = rows;
    counts[table] = rows.length;
  }
  const manifest: SnapshotManifest = {
    app: "DoneX",
    version: 2,
    createdAt: nowIso(),
    kind,
    counts,
  };
  return { manifest, body: JSON.stringify({ ...manifest, data }) };
}

/**
 * Date and time both on the owner's clock (the server's is UTC), down to the
 * second, plus a random tag: two snapshots in the same second still get
 * different names.
 */
function fileNameFor(kind: string, at: Date, tz: string): string {
  const date = localDateKey(at, tz);
  const time = format(new TZDate(at, tz), "HHmmss");
  const tag = crypto.randomBytes(2).toString("hex");
  return `donex-${date}-${time}-${tag}-${kind}.json.gz`;
}

/**
 * Write a snapshot, read it back, and only then call it done. A new file
 * never replaces an existing one. `prune: false` leaves the retention window
 * alone, for a caller that prunes once its own work has succeeded.
 */
export function writeSnapshot(kind: string, opts: { prune?: boolean } = {}): SnapshotFile {
  return saveSnapshot(buildSnapshot(kind), opts);
}

/** A file that was given to us is not a backup. */
export class SnapshotError extends Error {}
/** Unzipped, a year of daily use is a few megabytes; more than this isn't ours. */
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;

/**
 * Take a downloaded backup back in, zipped or not, so it can be restored like
 * the ones made here: after losing the server, that copy is all there is.
 */
export function addSnapshot(file: Buffer): SnapshotFile {
  let parsed: { app?: unknown; version?: unknown; createdAt?: unknown; data?: unknown };
  try {
    const zipped = file[0] === 0x1f && file[1] === 0x8b;
    parsed = JSON.parse((zipped ? zlib.gunzipSync(file, { maxOutputLength: MAX_UPLOAD_BYTES }) : file).toString("utf8")) ?? {};
  } catch {
    throw new SnapshotError("That file is damaged, or not a DoneX backup.");
  }
  const { data } = parsed;
  if (parsed.app !== "DoneX" || parsed.version !== 2 || !data || typeof data !== "object") {
    throw new SnapshotError(
      parsed.version === 1
        ? "That is an export, not a backup. Use Import under Data."
        : "That file is not a DoneX backup.",
    );
  }
  const rows = Object.entries(data).filter((e): e is [string, unknown[]] => Array.isArray(e[1]));
  const manifest: SnapshotManifest = {
    app: "DoneX",
    version: 2,
    createdAt: Number.isNaN(Date.parse(String(parsed.createdAt))) ? nowIso() : String(parsed.createdAt),
    kind: "uploaded",
    counts: Object.fromEntries(rows.map(([table, list]) => [table, list.length])),
  };
  return saveSnapshot({ manifest, body: JSON.stringify({ ...manifest, data: Object.fromEntries(rows) }) });
}

function saveSnapshot(
  { manifest, body }: { manifest: SnapshotManifest; body: string },
  opts: { prune?: boolean } = {},
): SnapshotFile {
  const tz = settingsRepo.getApp().tz;
  const { kind } = manifest;
  const gz = zlib.gzipSync(Buffer.from(body, "utf8"));

  let name = "";
  let full = "";
  for (let attempt = 0; ; attempt++) {
    name = fileNameFor(kind, new Date(), tz);
    full = path.join(backupDir(), name);
    try {
      fs.writeFileSync(full, gz, { flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST" && attempt < 4) continue;
      // A full disk can leave half a file, which would only be in the way.
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") fs.rmSync(full, { force: true });
      throw err;
    }
  }

  // Verify: unzip, parse, and check the row counts survived the round trip.
  try {
    const roundTrip = JSON.parse(zlib.gunzipSync(fs.readFileSync(full)).toString("utf8")) as {
      data?: Record<string, unknown[]>;
    };
    for (const [table, count] of Object.entries(manifest.counts)) {
      const got = roundTrip.data?.[table]?.length ?? -1;
      if (got !== count) throw new Error(`Snapshot failed its own check on ${table} (${got} of ${count} rows)`);
    }
  } catch (err) {
    fs.rmSync(full, { force: true });
    throw err;
  }

  const bytes = fs.statSync(full).size;
  // Never the file just written, even if a clock step makes it sort as old.
  if (opts.prune !== false) pruneSnapshots({ protect: [name] });
  return {
    name,
    createdAt: manifest.createdAt,
    kind,
    bytes,
    counts: manifest.counts,
  };
}

/**
 * What a snapshot says about itself. Unzipping all of it is what finds a
 * damaged file, but only the front is parsed: with a year of data in each of
 * a dozen files, parsing everything held up the whole app for seconds.
 */
function readManifest(full: string): Partial<SnapshotManifest> {
  const json = zlib.gunzipSync(fs.readFileSync(full));
  const front = json.subarray(0, 8192).toString("utf8");
  const end = front.indexOf(',"data":');
  return JSON.parse(end > 0 ? `${front.slice(0, end)}}` : json.toString("utf8"));
}

/** Newest first. Unreadable files are listed rather than hidden. */
export function listSnapshots(): SnapshotFile[] {
  const dir = backupDir();
  const out: SnapshotFile[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json.gz")) continue;
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      const parsed = readManifest(full);
      out.push({
        name,
        createdAt: parsed.createdAt ?? stat.mtime.toISOString(),
        kind: parsed.kind ?? "manual",
        bytes: stat.size,
        counts: parsed.counts ?? {},
      });
    } catch {
      out.push({
        name,
        createdAt: fs.statSync(full).mtime.toISOString(),
        kind: "unreadable",
        bytes: fs.statSync(full).size,
        counts: {},
      });
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Keep a useful window of each kind rather than a fixed total. Names in
 * `protect` are never removed, whatever their age.
 */
export function pruneSnapshots(opts: { protect?: string[] } = {}): number {
  const protect = new Set(opts.protect ?? []);
  const byKind = new Map<string, SnapshotFile[]>();
  for (const snap of listSnapshots()) {
    byKind.set(snap.kind, [...(byKind.get(snap.kind) ?? []), snap]);
  }
  // An added file keeps the date it was made, so go by when it was put here:
  // the one just added is the one about to be restored.
  const addedAt = (s: SnapshotFile) => fs.statSync(path.join(backupDir(), s.name)).mtimeMs;
  byKind.get("uploaded")?.sort((a, b) => addedAt(b) - addedAt(a));
  let removed = 0;
  for (const [kind, snaps] of byKind) {
    const keep = KEEP_PER_KIND[kind] ?? 3;
    for (const snap of snaps.slice(keep)) {
      if (protect.has(snap.name)) continue;
      try {
        fs.unlinkSync(path.join(backupDir(), snap.name));
        removed++;
      } catch {
        // a file that has already gone is not a problem
      }
    }
  }
  return removed;
}

export function readSnapshot(name: string): Buffer {
  // Names come from the listing; refuse anything that tries to leave the dir.
  if (!/^[A-Za-z0-9._-]+\.json\.gz$/.test(name)) throw new Error("Unknown snapshot");
  const full = path.join(backupDir(), name);
  if (!fs.existsSync(full)) throw new Error("Unknown snapshot");
  return fs.readFileSync(full);
}

export function deleteSnapshot(name: string): void {
  if (!/^[A-Za-z0-9._-]+\.json\.gz$/.test(name)) throw new Error("Unknown snapshot");
  const full = path.join(backupDir(), name);
  if (fs.existsSync(full)) fs.unlinkSync(full);
}

export interface RestoreResult {
  restored: Record<string, number>;
  safetyCopy: string;
}

/**
 * Settings rows that describe this box rather than your data: what the
 * scheduler has already sent, how the last backup went, and the secret that
 * signs the owner's device cookies. A restore puts this box's own values back
 * over the snapshot's, key by key, so an older "last sent" can't make a job
 * that is still inside its catch-up window fire a second time, and an older
 * snapshot (or one taken before there was a device secret) can't sign every
 * owner device out. A key this box has never written keeps the snapshot's
 * value.
 */
const LOCAL_STATE = "key LIKE 'sched.%' OR key LIKE 'backup.%' OR key LIKE 'auth.%'";

/**
 * Put a snapshot back. Everything is replaced table by table inside one
 * transaction, and a "pre-restore" snapshot is taken first so a restore is
 * itself undoable. `includeSettings` also brings back your configuration and
 * Google connection — powerful, and not what you want when you are only
 * undoing a bad import.
 *
 * The target is read into memory before the safety copy is written, and the
 * retention window is only applied once the restore has gone through — so
 * restoring an earlier safety copy, even the oldest one kept, can't lose it.
 */
export function restoreSnapshot(name: string, includeSettings: boolean): RestoreResult {
  const parsed = JSON.parse(zlib.gunzipSync(readSnapshot(name)).toString("utf8")) as {
    version?: number;
    data?: Record<string, Record<string, unknown>[]>;
  };
  if (!parsed.data) throw new Error("That file is not a DoneX snapshot");

  const safety = writeSnapshot("pre-restore", { prune: false });

  // The push key pair belongs to this box's subscriptions, which a restore
  // keeps; bringing back an older pair (or none) would leave every push
  // signed with a key those subscriptions weren't made for.
  const vapid = includeSettings ? settingsRepo.getApp().vapid : null;

  const db = getDb();
  const tables = includeSettings ? [...TABLES] : [...DATA_TABLES];
  const restored: Record<string, number> = {};
  // All-day dates are midnight in the time zone the snapshot was taken in.
  const { tz } = settingsRepo.getApp();
  const theirApp = parsed.data.settings?.find((row) => row.key === "app")?.value;
  const theirTz = theirApp ? (JSON.parse(String(theirApp)) as Partial<AppSettings>).tz : undefined;

  const run = db.transaction(() => {
    for (const table of tables) {
      const rows = parsed.data?.[table];
      if (!Array.isArray(rows)) continue;
      try {
        const local =
          table === "settings"
            ? (db.prepare(`SELECT key, value FROM settings WHERE ${LOCAL_STATE}`).all() as {
                key: string;
                value: string;
              }[])
            : [];
        // Only this build's real columns, quoted: names from a file never
        // reach SQL unchecked, and a newer snapshot's extra columns are dropped.
        const allowed = tableColumns(table);
        // What the AI has cost since then was still spent, so that record is
        // added to rather than put back.
        if (table !== "ai_usage") db.prepare(`DELETE FROM ${table}`).run();
        for (const row of rows) {
          const cols = Object.keys(row).filter((c) => allowed.has(c));
          if (cols.length === 0) continue;
          const names = cols.map((c) => `"${c}"`).join(",");
          db.prepare(
            `INSERT OR REPLACE INTO ${table}(${names}) VALUES(${cols.map(() => "?").join(",")})`,
          ).run(...cols.map((c) => row[c] as never));
        }
        if (table === "settings") {
          const put = db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)");
          for (const row of local) put.run(row.key, row.value);
          if (vapid) {
            const app = db.prepare("SELECT value FROM settings WHERE key='app'").get() as
              | { value: string }
              | undefined;
            const restoredApp = app ? (JSON.parse(app.value) as Record<string, unknown>) : {};
            put.run("app", JSON.stringify({ ...restoredApp, vapid }));
          }
        }
        restored[table] = rows.length;
      } catch (err) {
        throw new Error(`Could not restore ${table}: ${(err as Error).message}`);
      }
    }
    mendTasks(db);
    if (!includeSettings && theirTz && theirTz !== tz) tasksRepo.rezone(theirTz, tz);
    dropStoredKeys(db);
  });
  try {
    run();
  } catch (err) {
    // Nothing changed, so the safety copy is a duplicate of what is live.
    // Dropping it keeps a failed retry from pushing a real undo point out.
    try {
      fs.unlinkSync(path.join(backupDir(), safety.name));
    } catch {
      // already gone
    }
    throw err;
  }

  pruneSnapshots({ protect: [name, safety.name] });
  return { restored, safetyCopy: safety.name };
}

export function readStatus(): BackupStatus {
  try {
    const raw = settingsRepo.getKV(KV_STATUS);
    if (raw) return JSON.parse(raw) as BackupStatus;
  } catch {
    // fall through to the empty status
  }
  return { lastAt: null, lastOk: false, lastError: null, lastBytes: 0 };
}

export function writeStatus(status: BackupStatus): void {
  try {
    settingsRepo.setKV(KV_STATUS, JSON.stringify(status));
  } catch {
    // status is a nicety; never fail a backup over it
  }
}

/** Take a snapshot and remember how it went, for the Settings screen. */
export function runBackup(kind: string): SnapshotFile {
  try {
    const snap = writeSnapshot(kind);
    writeStatus({ lastAt: snap.createdAt, lastOk: true, lastError: null, lastBytes: snap.bytes });
    return snap;
  } catch (err) {
    writeStatus({
      lastAt: nowIso(),
      lastOk: false,
      lastError: (err as Error).message.slice(0, 300),
      lastBytes: 0,
    });
    throw err;
  }
}

/** Days since the last good backup, or null when there has never been one. */
export function daysSinceBackup(status: BackupStatus, now = new Date()): number | null {
  if (!status.lastAt || !status.lastOk) return null;
  const ms = now.getTime() - Date.parse(status.lastAt);
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
}
