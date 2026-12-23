import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { describeSession, getAuthState, sessionRole } from "@/lib/auth";
import { Providers } from "@/components/shell/Providers";
import { AppShell } from "@/components/shell/AppShell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  if ((await getAuthState()) === "setup") redirect("/setup");
  const role = await sessionRole();
  if (!role) redirect("/login");

  return (
    <Providers me={describeSession(role)}>
      <AppShell>{children}</AppShell>
    </Providers>
  );
}
