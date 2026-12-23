import type { ReactNode } from "react";
import { GeistMono } from "geist/font/mono";

/** Only the settings pages show code and keys, so only they load the font for it. */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <div className={GeistMono.variable}>{children}</div>;
}
