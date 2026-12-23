/**
 * Save the model choices, then actually try them and say what happened.
 *
 * The picker used to save on every change, which made it impossible to tell a
 * saved setting from one that had quietly gone somewhere else. This is the
 * explicit version: one button, one write, and a straight answer about what is
 * now in force and whether it works.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/auth";
import { autoPickModelIfNeeded, refreshFallbackModel, testProvider } from "@/lib/ai";
import { settingsRepo } from "@/lib/db/repos";
import { backupCollides, resolveAiPatch } from "@/lib/aiModels";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  /** the main provider the choices were made next to */
  expectedProvider: z.enum(["openai", "anthropic", "gemini", "custom"]).optional(),
  /** the one to use, which `model` belongs to */
  provider: z.enum(["openai", "anthropic", "gemini", "custom"]).optional(),
  model: z.string().max(200).optional(),
  fallbackProvider: z.enum(["", "openai", "anthropic", "gemini", "custom"]).optional(),
  /** "" follows the backup provider's newest; anything else pins that model */
  fallbackModelPinned: z.string().max(200).optional(),
  /** skip the live calls and just save */
  test: z.boolean().optional(),
});

export interface SaveModelsResult {
  saved: {
    provider: string;
    model: string;
    fallbackProvider: string;
    fallbackModel: string;
    /** true when the backup follows the provider's newest rather than a pick */
    fallbackAuto: boolean;
  };
  /** null when the caller asked not to test */
  primary: { ok: boolean; message: string } | null;
  backup: { ok: boolean; message: string } | null;
  /** set when the backup was dropped because it matched the active provider */
  note: string | null;
}

export async function POST(req: NextRequest) {
  const gate = await requireOwner();
  if (gate) return gate;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid model selection" }, { status: 400 });
  }
  const { expectedProvider, provider, model, fallbackProvider, fallbackModelPinned, test = true } =
    parsed.data;

  const before = settingsRepo.getApp().ai;
  // Switched on another device since: a screen still showing the old provider
  // must not switch it back.
  if (expectedProvider && expectedProvider !== before.provider) {
    return NextResponse.json(
      { error: "The provider was changed in the meantime. Check your choices, then save again." },
      { status: 409 },
    );
  }
  const wanted = {
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model: model.trim() } : {}),
    ...(fallbackProvider !== undefined ? { fallbackProvider } : {}),
    ...(fallbackModelPinned !== undefined
      ? { fallbackModelPinned: fallbackModelPinned.trim() }
      : {}),
  };
  const dropped = backupCollides(before, wanted);

  settingsRepo.updateApp({ ai: resolveAiPatch(before, wanted) });

  // Settle on real models now: Auto becomes the newest, and the standby's
  // newest is looked up, so what we report is what calls will use. Neither
  // throws; the save itself has already happened.
  await Promise.all([autoPickModelIfNeeded(), refreshFallbackModel()]);

  const ai = settingsRepo.getApp().ai;
  const result: SaveModelsResult = {
    saved: {
      provider: ai.provider,
      model: ai.model,
      fallbackProvider: ai.fallbackProvider,
      fallbackModel: ai.fallbackModel,
      fallbackAuto: !ai.fallbackModelPinned,
    },
    primary: null,
    backup: null,
    note: dropped
      ? "A backup on the same provider can't stand in for it, so the backup was turned off."
      : null,
  };

  if (test) {
    const [primary, backup] = await Promise.all([
      testProvider(ai.provider),
      // Probe the model failover will really use, pinned or resolved — not
      // whatever that provider happens to call newest today.
      ai.fallbackProvider
        ? testProvider(ai.fallbackProvider, ai.fallbackModel || undefined)
        : Promise.resolve(null),
    ]);
    result.primary = primary;
    result.backup = backup;
  }

  return NextResponse.json(result);
}
