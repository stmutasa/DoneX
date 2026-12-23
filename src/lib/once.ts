/** Task changes carry an id of their own. One whose answer got lost is sent again
 *  under the same id, maybe hours later: it must not undo what happened since. */
import { getDb } from "@/lib/db";
import { OP_HEADER } from "@/lib/utils";

const KEEP_MS = 60 * 24 * 60 * 60 * 1000;

/** Makes the change, or gives null when it was made before. */
export function once<T>(req: Request, change: () => T): T | null {
  const id = req.headers.get(OP_HEADER);
  if (!id) return change();
  const db = getDb();
  // Together: a change that fails leaves no note, so sending it again still works.
  return db.transaction(() => {
    db.prepare("DELETE FROM applied_ops WHERE at < ?").run(new Date(Date.now() - KEEP_MS).toISOString());
    const noted = db.prepare("INSERT OR IGNORE INTO applied_ops(id, at) VALUES(?, ?)").run(id, new Date().toISOString());
    return noted.changes ? change() : null;
  })();
}
