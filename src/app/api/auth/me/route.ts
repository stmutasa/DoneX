/** Who am I: role, names and features, so the shell can shape itself. */
import { NextResponse } from "next/server";
import { describeSession, rememberOwnerDevice, sessionRole } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const role = await sessionRole();
  if (!role) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // The shell asks this on every load, so an owner device becomes (and stays)
  // one the login limiter recognises.
  if (role === "owner") await rememberOwnerDevice();
  return NextResponse.json(describeSession(role));
}
