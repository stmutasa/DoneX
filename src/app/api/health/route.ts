import { NextResponse } from "next/server";
import { settingsRepo } from "@/lib/db/repos";

export const dynamic = "force-dynamic";

/**
 * Railway asks this before it trusts a new deploy, and open apps ask it to
 * notice one. Every page starts by reading the settings, so when that read
 * fails (the database won't open or upgrade) the app is down: say so.
 */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    settingsRepo.getApp();
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers });
  }
  return NextResponse.json({ ok: true, version: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev" }, { headers });
}
