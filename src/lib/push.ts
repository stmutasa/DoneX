/**
 * Web push. VAPID keys are generated on demand and persisted in settings, so
 * there is nothing to configure — subscriptions that 404/410 are pruned.
 */
import "server-only";
import webpush, { type PushSubscription } from "web-push";
import { pushRepo, settingsRepo } from "@/lib/db/repos";
import type { SessionRole } from "@/lib/types";

/**
 * Who runs this server: the push services ask for a real https or mailto
 * address and may refuse one that can't exist. Anything else makes web-push
 * throw, which would stop every alert, so an unusable address is passed over.
 * Not part of the key pair: a device stays signed up when this changes.
 */
function contact(): string {
  for (const address of [process.env.APP_URL, settingsRepo.getKV(KV_APP_ORIGIN)]) {
    try {
      const url = new URL(address?.trim() ?? "");
      if (url.protocol === "https:" && url.hostname.includes(".")) return url.origin;
    } catch {
      /* not set, or not an address */
    }
  }
  return "mailto:donex@example.com";
}

// "sched." keys describe this server, so a restore leaves them alone.
export const KV_APP_ORIGIN = "sched.appOrigin";

/** The push service's own word for a refusal, e.g. "403 BadJwtToken" from Apple. */
function reasonOf(err: unknown): string {
  const { statusCode, body } = err as { statusCode?: number; body?: unknown };
  const word = /"reason"\s*:\s*"(\w+)"/.exec(typeof body === "string" ? body : "")?.[1] ?? "";
  return `${statusCode ?? "no answer"} ${word}`.trim();
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** worth waking a sleeping phone for: a reminder, not a summary */
  urgent?: boolean;
  /** a reminder's moment: the phone writes the time in `body` on its own clock */
  dueAt?: string | null;
}

/** An alert nobody could be shown within a day is no longer worth showing. */
const TTL_SECONDS = 24 * 60 * 60;

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** Returns the stored VAPID pair, generating + persisting one on first use. */
export function ensureVapid(): VapidKeys {
  const stored = settingsRepo.getApp().vapid;
  if (stored?.publicKey && stored.privateKey) return stored;
  const generated = webpush.generateVAPIDKeys();
  const keys: VapidKeys = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
  };
  settingsRepo.updateApp({ vapid: keys });
  return keys;
}

export function hasPushSubscriptions(roles?: SessionRole[]): boolean {
  return pushRepo.list(roles).length > 0;
}

/** What to tell someone who asked for one now. */
export function sentMessage(sent: number, role: SessionRole): string {
  if (sent > 0) return "Sent to your phone.";
  return hasPushSubscriptions([role])
    ? "Built it, but the alert didn’t get through to your phone."
    : "Built it, but no device is signed up for alerts yet.";
}

function toSubscription(raw: Record<string, unknown>): PushSubscription | null {
  const endpoint = typeof raw.endpoint === "string" ? raw.endpoint : "";
  const keys = raw.keys as { p256dh?: unknown; auth?: unknown } | undefined;
  if (!endpoint || typeof keys?.p256dh !== "string" || typeof keys.auth !== "string") {
    return null;
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/**
 * How long after each try that failed the next one comes. Few, and soon over: a
 * push that did arrive but whose answer timed out counts as failed too, and
 * every copy buzzes (renotify in sw.js).
 */
const TRY_AGAIN_MS = [30_000, 60_000, 2 * 60_000, 4 * 60_000];

/**
 * Fan-out to stored subscriptions (optionally one role's). Never throws;
 * returns how many devices it reached. With `retry`, a device whose push
 * service is down or too busy is tried again over the next minutes; given as a
 * function, for as long as that says the alert still holds.
 */
export async function sendPushToAll(
  payload: PushPayload,
  roles?: SessionRole[],
  { retry }: { retry?: boolean | (() => boolean) } = {},
): Promise<number> {
  const { sent, later } = await deliver(payload, roles);
  if (retry) tryAgain(payload, roles, retry === true ? () => true : retry, later);
  return sent;
}

function tryAgain(
  payload: PushPayload,
  roles: SessionRole[] | undefined,
  still: () => boolean,
  endpoints: string[],
  [wait, ...waits] = TRY_AGAIN_MS,
): void {
  if (endpoints.length === 0 || wait === undefined) return;
  const again = async () => {
    if (!still()) return;
    // Looked up afresh: a device that changed hands meanwhile is left out.
    const { later } = await deliver(payload, roles, endpoints);
    tryAgain(payload, roles, still, later, waits);
  };
  setTimeout(() => void again().catch((err) => console.error("[push] retry failed", err)), wait).unref();
}

/** One try. `later` names the devices worth another. */
async function deliver(
  payload: PushPayload,
  roles?: SessionRole[],
  only?: string[],
): Promise<{ sent: number; later: string[] }> {
  let sent = 0;
  const later: string[] = [];
  try {
    const rows = pushRepo.list(roles).filter((row) => !only || only.includes(row.endpoint));
    if (rows.length === 0) return { sent, later };

    const { publicKey, privateKey } = ensureVapid();
    webpush.setVapidDetails(contact(), publicKey, privateKey);
    const { urgent, ...shown } = payload;
    const json = JSON.stringify(shown);

    /** Per person: "" once one of their devices has it, or why none does. */
    const missed = new Map<SessionRole, string>();
    await Promise.all(
      rows.map(async (row) => {
        const subscription = toSubscription(row.subscription);
        if (!subscription) {
          pushRepo.remove(row.endpoint);
          return;
        }
        try {
          await webpush.sendNotification(subscription, json, {
            timeout: 10_000,
            TTL: TTL_SECONDS,
            urgency: urgent ? "high" : "normal",
          });
          sent++;
          missed.set(row.role, "");
        } catch (err) {
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410) {
            pushRepo.remove(row.endpoint);
            return;
          }
          console.error("[push] delivery failed", statusCode ?? "", err);
          if (missed.get(row.role) !== "") missed.set(row.role, reasonOf(err));
          if (!statusCode || statusCode === 429 || statusCode >= 500) later.push(row.endpoint);
        }
      })
    );
    for (const [role, why] of missed) pushRepo.noteMissed(role, why);
  } catch (err) {
    console.error("[push] send failed", err);
  }
  return { sent, later };
}
