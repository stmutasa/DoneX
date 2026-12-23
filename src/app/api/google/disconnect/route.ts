import { NextResponse } from "next/server";
import { requireOwner } from "@/lib/auth";
import { googleRepo, settingsRepo } from "@/lib/db/repos";
import { KV_EXPIRED } from "@/lib/google/oauth";

export const dynamic = "force-dynamic";

export async function POST() {
  const gate = await requireOwner();
  if (gate) return gate;

  googleRepo.clear();
  settingsRepo.setKV(KV_EXPIRED, "");
  return NextResponse.json({ ok: true });
}
