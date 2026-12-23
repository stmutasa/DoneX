import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { autoPickModelIfNeeded, lastFallbackEvent, refreshFallbackModel } from "@/lib/ai";
import { requireOwner } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { settingsRepo, tasksRepo } from "@/lib/db/repos";
import { JOINT_COLOR_IDS } from "@/lib/jointColors";
import { classifyCalendarLink } from "@/lib/calendarLinks";
import { resolveAiPatch } from "@/lib/aiModels";
import { KEY_ENV, keyFor } from "@/lib/ai/provider";
import type { AIProviderKind, AppSettings, MaskedSettings, SecretMark } from "@/lib/types";

export const dynamic = "force-dynamic";

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> | T[K] : T[K] };

function last4(secret: string): string {
  return secret ? secret.slice(-4) : "";
}

/** Whether a provider has a key and where it comes from — never the key itself. */
function keyMark(kind: AIProviderKind): SecretMark {
  const key = keyFor(kind);
  return { set: !!key, last4: last4(key), envVar: KEY_ENV[kind] };
}

function maskSettings(settings: AppSettings): MaskedSettings {
  // vapid is named here to keep the private push key out of `rest`.
  const { ai, google, vapid: _vapid, pinHash, joint, ...rest } = settings;
  return {
    ...rest,
    hasPin: !!pinHash,
    joint: {
      ownerName: joint.ownerName,
      partnerName: joint.partnerName,
      ownerColor: joint.ownerColor,
      partnerColor: joint.partnerColor,
      partnerGoogleId: joint.partnerGoogleId,
      ownerDigestEnabled: joint.ownerDigestEnabled,
      ownerDigestTime: joint.ownerDigestTime,
      partnerDigestEnabled: joint.partnerDigestEnabled,
      partnerDigestTime: joint.partnerDigestTime,
      ownerWeekAheadEnabled: joint.ownerWeekAheadEnabled,
      ownerWeekAheadTime: joint.ownerWeekAheadTime,
      partnerWeekAheadEnabled: joint.partnerWeekAheadEnabled,
      partnerWeekAheadTime: joint.partnerWeekAheadTime,
      nudgeEnabled: joint.nudgeEnabled,
      nudgeTime: joint.nudgeTime,
      partnerPinSet: !!joint.partnerPinHash,
      ownerIcsSet: !!joint.ownerIcsUrl,
      partnerIcsSet: !!joint.partnerIcsUrl,
    },
    ai: {
      provider: ai.provider,
      model: ai.model,
      openaiModel: ai.openaiModel,
      anthropicModel: ai.anthropicModel,
      geminiModel: ai.geminiModel ?? "",
      customBaseUrl: ai.customBaseUrl,
      customModel: ai.customModel,
      fallbackProvider: ai.fallbackProvider,
      fallbackModel: ai.fallbackModel,
      fallbackModelPinned: ai.fallbackModelPinned,
      openaiKey: keyMark("openai"),
      anthropicKey: keyMark("anthropic"),
      geminiKey: keyMark("gemini"),
      customKey: keyMark("custom"),
    },
    google: {
      clientId: google.clientId,
      gmailScanEnabled: google.gmailScanEnabled,
      gmailQuery: google.gmailQuery,
      clientSecret: { set: !!google.clientSecret, last4: last4(google.clientSecret) },
      mapsApiKey: { set: !!google.mapsApiKey, last4: last4(google.mapsApiKey) },
    },
    aiFallback: lastFallbackEvent(),
  };
}

// Strict, so that a pasted AI key is refused rather than dropped without a
// word: those are set in Railway.
const aiPatchSchema = z.strictObject({
  provider: z.enum(["openai", "anthropic", "gemini", "custom"]).optional(),
  model: z.string().optional(),
  customBaseUrl: z.string().optional(),
  customModel: z.string().optional(),
  // fallbackModel is the resolved one — set fallbackModelPinned to choose it.
  fallbackModelPinned: z.string().max(200).optional(),
  fallbackProvider: z.enum(["", "openai", "anthropic", "gemini", "custom"]).optional(),
});

const voicePatchSchema = z.object({
  voiceURI: z.string().optional(),
  rate: z.number().min(0.5).max(2).optional(),
  autoListen: z.boolean().optional(),
});

const timeString = z.string().regex(/^\d{1,2}:\d{2}$/, "Expected HH:mm");

const notificationsPatchSchema = z.object({
  remindersEnabled: z.boolean().optional(),
  briefingEnabled: z.boolean().optional(),
  briefingTime: timeString.optional(),
  weeklyReviewEnabled: z.boolean().optional(),
  weeklyDay: z.number().int().min(0).max(6).optional(),
  weeklyTime: timeString.optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStart: timeString.optional(),
  quietEnd: timeString.optional(),
});

const googlePatchSchema = z.object({
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  gmailScanEnabled: z.boolean().optional(),
  gmailQuery: z.string().max(300).optional(),
  mapsApiKey: z.string().optional(),
});

const featuresPatchSchema = z.object({
  assistant: z.boolean().optional(),
  nearby: z.boolean().optional(),
  walkMode: z.boolean().optional(),
});

/** A zone this server can compute dates in. Saving any other breaks every date in the app. */
function knownTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const patchSchema = z.object({
  tz: z.string().refine(knownTimeZone).optional(),
  features: featuresPatchSchema.optional(),
  ai: aiPatchSchema.optional(),
  voice: voicePatchSchema.optional(),
  notifications: notificationsPatchSchema.optional(),
  google: googlePatchSchema.optional(),
  smsCaptureEnabled: z.boolean().optional(),
  joint: z
    .object({
      ownerName: z.string().max(30).optional(),
      partnerName: z.string().max(30).optional(),
      ownerIcsUrl: z.string().max(2000).optional(),
      partnerIcsUrl: z.string().max(2000).optional(),
      ownerColor: z.enum(JOINT_COLOR_IDS).optional(),
      partnerColor: z.enum(JOINT_COLOR_IDS).optional(),
      partnerGoogleId: z.string().max(200).optional(),
      ownerDigestEnabled: z.boolean().optional(),
      ownerDigestTime: timeString.optional(),
      partnerDigestEnabled: z.boolean().optional(),
      partnerDigestTime: timeString.optional(),
      ownerWeekAheadEnabled: z.boolean().optional(),
      ownerWeekAheadTime: timeString.optional(),
      partnerWeekAheadEnabled: z.boolean().optional(),
      partnerWeekAheadTime: timeString.optional(),
      nudgeEnabled: z.boolean().optional(),
      nudgeTime: timeString.optional(),
    })
    .optional(),
});

export async function GET() {
  const gate = await requireOwner();
  if (gate) return gate;

  return NextResponse.json(maskSettings(settingsRepo.getApp()));
}

export async function PATCH(req: NextRequest) {
  const gate = await requireOwner();
  if (gate) return gate;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const badZone = parsed.error.issues.some((issue) => issue.path[0] === "tz");
    return NextResponse.json({ error: badZone ? "Unknown time zone" : "Invalid settings" }, { status: 400 });
  }
  const data = parsed.data;
  const patch: DeepPartial<AppSettings> = { ...data };

  if (data.ai) {
    patch.ai = resolveAiPatch(settingsRepo.getApp().ai, data.ai);
  }
  // Secret fields: "" means "leave unchanged" (drop from patch), the literal
  // "__clear__" means "wipe it" (store as real empty string).
  if (data.joint) {
    const joint = { ...data.joint };
    for (const key of ["ownerIcsUrl", "partnerIcsUrl"] as const) {
      if (joint[key] === "") delete joint[key];
      else if (joint[key] === "__clear__") joint[key] = "";
      else if (joint[key]) {
        // Say why a Google view/public link can't work now, rather than saving
        // it and surfacing "feed unreachable" on the calendar later.
        const verdict = classifyCalendarLink(joint[key] as string);
        if (verdict.problem) return NextResponse.json({ error: verdict.problem }, { status: 400 });
      }
    }
    if (joint.partnerGoogleId !== undefined) {
      joint.partnerGoogleId = joint.partnerGoogleId === "__clear__" ? "" : joint.partnerGoogleId.trim();
    }
    patch.joint = joint;
  }
  if (data.google) {
    const google = { ...data.google };
    for (const key of ["clientSecret", "mapsApiKey"] as const) {
      if (google[key] === "") delete google[key];
      else if (google[key] === "__clear__") google[key] = "";
    }
    patch.google = google;
  }

  const { tz } = settingsRepo.getApp();
  getDb().transaction(() => {
    settingsRepo.updateApp(patch);
    if (data.tz && data.tz !== tz) tasksRepo.rezone(tz, data.tz);
  })();

  if (data.ai) {
    // Settle on real models now, so the answer already carries what the screen
    // should show. Neither throws when a provider can't be reached. A backup on
    // Custom runs on that provider's own two boxes.
    const { fallbackProvider, fallbackModelPinned, customModel, customBaseUrl } = data.ai;
    const backupMoved = [fallbackProvider, fallbackModelPinned, customModel, customBaseUrl].some((v) => v !== undefined);
    await Promise.all([autoPickModelIfNeeded(), backupMoved ? refreshFallbackModel() : null]);
  }

  return NextResponse.json(maskSettings(settingsRepo.getApp()));
}
