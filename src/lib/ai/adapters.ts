import { settingsRepo } from "@/lib/db/repos";
import { localDateKey, nowIso } from "@/lib/utils";
import type { AiFallbackEvent, AIProviderKind, ModelInfo } from "@/lib/types";
import { resolveAiPatch } from "@/lib/aiModels";
import { anthropicAdapter } from "@/lib/ai/anthropic";
import { openaiAdapter } from "@/lib/ai/openai";
import {
  NOT_CONFIGURED,
  NO_MODEL,
  OUT_OF_TOKENS,
  configReady,
  describeCallError,
  resolveConfig,
  type ProviderAdapter,
  type ProviderConfig,
} from "@/lib/ai/provider";

export function adapterFor(kind: AIProviderKind): ProviderAdapter {
  return kind === "anthropic" ? anthropicAdapter : openaiAdapter;
}

/** Active-provider config guaranteed to carry both a key and a model id. */
export async function readyConfig(): Promise<ProviderConfig> {
  const cfg = resolveConfig();
  if (!configReady(cfg)) throw new Error(NOT_CONFIGURED);
  if (cfg.model) return cfg;
  await pickModel(); // throws what the provider said: a dead key isn't "no model"
  const next = resolveConfig();
  if (!next.model) throw new Error(NO_MODEL);
  return next;
}

/**
 * Give the active provider its newest model when it has none, and stay on it.
 * Auto picks once: a later release, often a dearer one, never moves in by
 * itself.
 */
async function pickModel(): Promise<void> {
  const { provider } = settingsRepo.getApp().ai;
  const cfg = resolveConfig(provider);
  if (!configReady(cfg) || cfg.model) return;
  const newest = (await adapterFor(cfg.kind).models(cfg))[0]?.id;
  if (!newest) return;
  // The list takes a moment. Its answer must not land on another provider, or
  // over a model, chosen meanwhile.
  const now = settingsRepo.getApp().ai;
  if (now.provider !== provider || resolveConfig(provider).model) return;
  settingsRepo.updateApp({ ai: resolveAiPatch(now, { model: newest }) });
}

/** The same for a save, which a provider that can't be reached must not fail. */
export async function autoPickModelIfNeeded(): Promise<void> {
  await pickModel().catch(() => undefined);
}

/**
 * Whether any provider can take a call — the active one, or the backup
 * standing in for it. The backup counts: it exists for exactly the moment the
 * active provider can't run, and that includes the active key going missing.
 */
export function aiConfigured(): boolean {
  return configReady(resolveConfig()) || backupUsable();
}

function backupUsable(): boolean {
  const ai = settingsRepo.getApp().ai;
  const kind = ai.fallbackProvider;
  return !!kind && kind !== ai.provider && configReady(resolveConfig(kind));
}

const PROVIDER_NAME: Record<AIProviderKind, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  custom: "Your custom provider",
};

/**
 * The provider that can actually take this call: the active one, or — when it
 * has no key or no model — the backup, along with the plain reason it had to
 * step in. Throws only when neither can run.
 */
export async function workingConfig(): Promise<{ cfg: ProviderConfig; standIn: string | null }> {
  try {
    return { cfg: await readyConfig(), standIn: null };
  } catch (err) {
    const backup = await fallbackConfig();
    if (!backup) throw err;
    const active = PROVIDER_NAME[settingsRepo.getApp().ai.provider];
    const said = describeCallError(err);
    const why =
      said === NO_MODEL
        ? `${active} has no model selected`
        : said === NOT_CONFIGURED
          ? `${active} has no API key set`
          : `${active}: ${said}`;
    return { cfg: backup, standIn: why };
  }
}

// ── Failover ───────────────────────────────────────────────────────────────

const FALLBACK_KEY = "ai.lastFallback";

/**
 * Ask the standby provider what it offers and remember the newest one. Both
 * adapters return their lists newest-first, so the head of the list is the
 * current flagship — no model id for the user to pick or keep up to date.
 * Never throws: on failure the previously stored choice stands.
 */
export async function refreshFallbackModel(): Promise<string> {
  const ai = settingsRepo.getApp().ai;
  const stored = ai.fallbackModel.trim();
  const kind = ai.fallbackProvider;
  if (!kind || kind === ai.provider) return stored;

  // A model you picked yourself is not something to keep moving off. Only an
  // unpinned backup follows the provider's newest.
  const pinned = ai.fallbackModelPinned.trim();
  if (pinned) {
    if (pinned !== stored) settingsRepo.updateApp({ ai: { fallbackModel: pinned } });
    return pinned;
  }

  const cfg = resolveConfig(kind);
  if (!configReady(cfg)) return stored;

  // The custom provider has a model id of its own. Its list is the host's
  // whole catalogue, unfiltered, so the head may not even be a chat model.
  if (cfg.kind === "custom" && cfg.model) {
    if (cfg.model !== stored) settingsRepo.updateApp({ ai: { fallbackModel: cfg.model } });
    return cfg.model;
  }

  try {
    const models = await adapterFor(cfg.kind).models(cfg);
    const newest = models[0]?.id ?? "";
    if (!newest) return stored;
    // The listing takes a moment. If the backup was changed or pinned in the
    // meantime, the answer is not saved over a choice that no longer stands —
    // but what comes back still belongs to `kind`, since a caller may already
    // hold that provider's config.
    const now = settingsRepo.getApp().ai;
    if (now.fallbackProvider !== kind) return newest;
    const pinnedNow = now.fallbackModelPinned.trim();
    if (pinnedNow) return pinnedNow;
    if (newest !== now.fallbackModel.trim()) settingsRepo.updateApp({ ai: { fallbackModel: newest } });
    return newest;
  } catch {
    return stored;
  }
}

/** The standby provider, or null when none is usable. */
export async function fallbackConfig(): Promise<ProviderConfig | null> {
  const ai = settingsRepo.getApp().ai;
  const kind = ai.fallbackProvider;
  if (!kind || kind === ai.provider) return null;
  const cfg = resolveConfig(kind);
  if (!configReady(cfg)) return null;
  // A model you pinned wins outright, so failover can never drift onto the
  // resolved-newest value even if that were left stale. Custom's own model id
  // comes next, ahead of anything resolved from its host's list. The rest
  // covers a key added after the provider was chosen, so the first failover
  // finds a model.
  const model =
    ai.fallbackModelPinned.trim() ||
    (cfg.kind === "custom" ? cfg.model : "") ||
    ai.fallbackModel.trim() ||
    cfg.model ||
    (await refreshFallbackModel());
  if (!model) return null;
  return { ...cfg, model };
}

export function recordFallback(from: AIProviderKind, to: ProviderConfig, reason: string): void {
  const event: AiFallbackEvent = {
    at: nowIso(),
    from,
    to: to.kind,
    model: to.model,
    reason: reason.slice(0, 300),
  };
  try {
    settingsRepo.setKV(FALLBACK_KEY, JSON.stringify(event));
  } catch {
    // Telling the user is a bonus; never fail the call over it.
  }
  void alertIfNeedsYou(from, `Your backup (${to.model}) is covering until you fix it`, reason);
}

/** A backup that failed as well: why it was covering, then what went wrong. */
export function backupFailed(why: string, backup: ProviderConfig, err: unknown): Error {
  return new Error(
    `${why} — and the ${backup.kind} backup (${backup.model}) also failed: ${describeCallError(err)}`,
  );
}

/** Nothing could answer: the case that most needs saying out loud. */
function alertStopped(
  from: AIProviderKind,
  reason: string,
  backup?: { kind: AIProviderKind; reason: string },
): void {
  // Name whichever of the two only the owner can fix; the other may pass by itself.
  const broken = backup && !needsOwner(reason) ? backup : { kind: from, reason };
  const cover = backup
    ? "The other one didn't answer either, so AI is off for now"
    : "No backup can take over, so AI is off until you fix it";
  void alertIfNeedsYou(broken.kind, cover, broken.reason, true);
}

const OWNER_FIX =
  /no API key (saved|set)|no model selected|rejected the API key|Incorrect API key|invalid[_ ]api[_ ]key|x-api-key|authentication_error|API key not valid|API key expired|permission_error|does not have permission|permission denied|insufficient permissions|Missing scopes|account_deactivated|has been deactivated|credit balance|reached your specified API usage limits|HTTP 40[13]\b/i;

/**
 * OpenAI's words for an account out of credit. Gemini uses the same words for
 * an ordinary per-minute limit, but points at its rate-limit docs and says
 * when to retry — and that passes on its own.
 */
const OUT_OF_CREDIT = /exceeded your current quota|insufficient_quota/i;
const RATE_LIMITED = /rate[- ]?limit|retry in|per minute|free_tier|RESOURCE_EXHAUSTED/i;

/** A model the provider no longer serves, or never let this account use. */
const MODEL_GONE =
  /\bmodels?\b.{0,80}(?:does not exist|not found|no longer available|has been deprecated|may have been retired|decommissioned)/i;

/**
 * Failures a retry won't cure: the key, the model or the account has to be
 * fixed by hand. Matched on the provider's own wording, since only the message
 * gets here (callers rethrow it as a plain Error), and when the provider sends
 * a body the HTTP status is not in it.
 */
export function needsOwner(reason: string): boolean {
  return (
    OWNER_FIX.test(reason) ||
    MODEL_GONE.test(reason) ||
    (OUT_OF_CREDIT.test(reason) && !RATE_LIMITED.test(reason))
  );
}

const KV_KEY_ALERT_DAY = "ai.lastKeyAlertDay";

/**
 * A backup quietly carrying the load is good; doing it for weeks because a key
 * is gone is not. When the cause is one only the owner can fix, say so on
 * their phone, at most once a day, and once more should the backup fail as well
 * (`off`). `cover` says what is happening meanwhile.
 */
async function alertIfNeedsYou(from: AIProviderKind, cover: string, reason: string, off = false): Promise<void> {
  try {
    if (!needsOwner(reason)) return;
    // Your day, not UTC's — which turns over at 20:00 in New York.
    const today = localDateKey(new Date(), settingsRepo.getApp().tz);
    const told = settingsRepo.getKV(KV_KEY_ALERT_DAY);
    if (told === `${today} off` || (told === today && !off)) return;
    settingsRepo.setKV(KV_KEY_ALERT_DAY, off ? `${today} off` : today);
    const { sendPushToAll } = await import("@/lib/push");
    await sendPushToAll(
      {
        title: `${PROVIDER_NAME[from]} needs attention`,
        body: `${reason.replace(/[.\s]+$/, "")}. ${cover} — ${
          reason === NO_MODEL || MODEL_GONE.test(reason) ? "pick another model in Settings" : "keys are set in Railway → Variables"
        }.`,
        url: "/settings/ai",
        tag: "ai-key-alert",
      },
      ["owner"],
      { retry: true },
    );
  } catch {
    // never let an alert break the call it is about
  }
}

export function lastFallbackEvent(): AiFallbackEvent | null {
  try {
    const raw = settingsRepo.getKV(FALLBACK_KEY);
    return raw ? (JSON.parse(raw) as AiFallbackEvent) : null;
  } catch {
    return null;
  }
}

/**
 * Run an AI call against the active provider, and if it fails for any reason,
 * a missing or rejected key included, run it again on the backup. Keeps the
 * app working through an expired key, a rate limit or a provider outage.
 */
export async function callWithFailover<T>(
  run: (cfg: ProviderConfig, adapter: ProviderAdapter) => Promise<T>,
): Promise<T> {
  const { provider } = settingsRepo.getApp().ai;
  let backup: ProviderConfig | null = null;
  let why: string;
  try {
    const start = await workingConfig();
    if (!start.standIn) return await run(start.cfg, adapterFor(start.cfg.kind));
    // The active provider can't run at all, so the backup does the work.
    backup = start.cfg;
    why = start.standIn;
  } catch (err) {
    why = describeCallError(err);
    backup = await fallbackConfig();
    if (!backup) {
      alertStopped(provider, why);
      throw err;
    }
  }
  try {
    const value = await run(backup, adapterFor(backup.kind));
    recordFallback(provider, backup, why);
    return value;
  } catch (err) {
    alertStopped(provider, why, { kind: backup.kind, reason: describeCallError(err) });
    throw backupFailed(why, backup, err);
  }
}

export async function listModels(provider: AIProviderKind): Promise<ModelInfo[]> {
  const cfg = resolveConfig(provider);
  if (!configReady(cfg)) throw new Error(NOT_CONFIGURED);
  return adapterFor(cfg.kind).models(cfg);
}

/**
 * Probe a provider with a real call.
 *
 * `modelOverride` matters for the standby: resolveConfig only carries a model
 * for the *active* provider, so without it a backup test would quietly probe
 * that provider's newest model rather than the one failover would actually
 * reach for — and report a pass for a model you never chose. An empty one is
 * "Auto": the newest, not the one saved before.
 */
export async function testProvider(
  provider: AIProviderKind,
  modelOverride?: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const cfg = resolveConfig(provider);
    if (!configReady(cfg)) return { ok: false, message: NOT_CONFIGURED };

    let model = modelOverride === undefined ? cfg.model : modelOverride.trim();
    if (!model) {
      const models = await adapterFor(cfg.kind).models(cfg);
      model = models[0]?.id ?? "";
      if (!model) return { ok: false, message: "The provider returned no usable models." };
    }

    let text: string;
    try {
      text = await adapterFor(cfg.kind).complete({
        cfg: { ...cfg, model },
        system: "You are a connectivity probe. Answer with one word.",
        prompt: "Reply with the single word: ok",
        // Enough for a model that thinks before it speaks to get a word out.
        maxTokens: 256,
        feature: "test",
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      // The key and the model both work, but a probe this small running dry
      // means real calls may too — say so rather than show a plain pass.
      if (err instanceof Error && err.message === OUT_OF_TOKENS) {
        return {
          ok: true,
          message: `${model} responded, but used its whole token budget thinking — replies may come back empty`,
        };
      }
      throw err;
    }
    if (!text.trim()) return { ok: false, message: `${model} returned an empty reply.` };
    return { ok: true, message: `${model} responded` };
  } catch (err) {
    return { ok: false, message: describeCallError(err) };
  }
}
