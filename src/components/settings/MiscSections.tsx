"use client";

import { useEffect, useRef, useState } from "react";
import { mutate as refresh } from "swr";
import { authApi, dataApi, keys } from "@/lib/api";
import { useInstallPrompt } from "@/hooks/useInstallPrompt";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Segmented } from "@/components/ui/Segmented";
import { useConfirm } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";
import {
  IconDownload,
  IconLogout,
  IconMonitor,
  IconMoon,
  IconSun,
  IconUpload,
} from "@/components/ui/icons";
import { useTheme } from "@/components/shell/ThemeProvider";
import { useSignOut } from "@/components/shell/useSignOut";
import { SettingsCard, Divider, useSettingsPatch, type SectionProps } from "./common";

export function ProfileSection({ settings, mutate }: SectionProps) {
  const patch = useSettingsPatch(mutate);
  const toast = useToast();
  const confirm = useConfirm();
  const [detected, setDetected] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [savingPin, setSavingPin] = useState(false);

  useEffect(() => {
    try {
      setDetected(Intl.DateTimeFormat().resolvedOptions().timeZone || "");
    } catch {
      setDetected("");
    }
  }, []);

  const mismatch = !!detected && detected !== settings.tz;
  // Every all-day date is stored anew for the new zone, and the rest of the
  // app reads them in the one `me` names, so all of it is fetched again.
  const adoptDetected = async () => {
    if (await patch({ tz: detected }, "Time zone updated")) void refresh(() => true);
  };
  const pinValid = /^\d{4,8}$/.test(pin);
  const pinsMatch = pinValid && pin === pinConfirm;

  const savePin = async () => {
    if (!pinsMatch) return;
    setSavingPin(true);
    try {
      await authApi.changePin(pin);
      toast.success("PIN updated — your other devices are signed out");
      // Drops the shell's "same PIN as your partner's" banner, if it showed.
      void refresh(keys.me());
      setPin("");
      setPinConfirm("");
      setPinOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change PIN");
    } finally {
      setSavingPin(false);
    }
  };

  const signOutThisDevice = useSignOut();
  const signOut = async () => {
    const ok = await confirm({
      title: "Sign out?",
      message: "You’ll need your PIN to get back in.",
      confirmLabel: "Sign out",
    });
    if (ok) await signOutThisDevice();
  };

  return (
    <SettingsCard id="profile" title="Profile & security">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] text-ink">Time zone</div>
          <div className="mt-0.5 truncate text-[13px] text-muted">{settings.tz}</div>
          {mismatch ? (
            <div className="mt-1 text-[13px] text-faint">
              Home’s clock, for both of you. On a trip, leave it: times you type already follow your phone.
            </div>
          ) : null}
        </div>
        {mismatch ? (
          <Button size="sm" onClick={() => void adoptDetected()}>
            Use {detected}
          </Button>
        ) : null}
      </div>

      <Divider />

      <div>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[15px] text-ink">PIN</div>
            <div className="mt-0.5 text-[13px] text-muted">
              4–8 digits, used to unlock DoneX on any device.
            </div>
          </div>
          <Button size="sm" onClick={() => setPinOpen((o) => !o)}>
            {pinOpen ? "Cancel" : "Change PIN"}
          </Button>
        </div>

        {pinOpen ? (
          <div className="mt-3 space-y-3 rounded-2xl border border-stroke bg-sunken p-3.5">
            <Input
              label="New PIN"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              placeholder="4–8 digits"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
            />
            <Input
              label="Repeat new PIN"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              placeholder="Same digits again"
              value={pinConfirm}
              hint={
                pinConfirm.length > 0 && !pinsMatch
                  ? pinValid
                    ? "Doesn’t match yet"
                    : "PIN must be 4–8 digits"
                  : undefined
              }
              onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, "").slice(0, 8))}
            />
            <Button
              variant="primary"
              block
              disabled={!pinsMatch}
              loading={savingPin}
              onClick={savePin}
            >
              Save new PIN
            </Button>
          </div>
        ) : null}
      </div>

      <Divider />

      <Button variant="danger" icon={<IconLogout className="h-4 w-4" />} onClick={signOut}>
        Sign out
      </Button>
    </SettingsCard>
  );
}

export function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const install = useInstallPrompt();

  return (
    <SettingsCard id="appearance" title="Appearance">
      <Segmented
        ariaLabel="Theme"
        value={theme}
        onChange={setTheme}
        options={[
          { value: "system", label: "System", icon: <IconMonitor className="h-4 w-4" /> },
          { value: "light", label: "Light", icon: <IconSun className="h-4 w-4" /> },
          { value: "dark", label: "Dark", icon: <IconMoon className="h-4 w-4" /> },
        ]}
      />
      <Divider />
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] text-ink">Install on your home screen</div>
          <div className="mt-0.5 text-[13px] text-muted">
            {install.installed
              ? "Installed — you’re running the app version."
              : install.available
                ? "Runs full-screen, works offline."
                : "Use your browser’s menu → Add to Home screen."}
          </div>
        </div>
        {install.available ? (
          <Button size="sm" variant="primary" onClick={() => void install.promptInstall()}>
            Install
          </Button>
        ) : null}
      </div>
    </SettingsCard>
  );
}

export function DataSection() {
  const toast = useToast();
  const confirm = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    // Clear the picker now, not after the import: a cancelled confirm would
    // otherwise leave it set, and picking the same file again fires nothing.
    if (fileRef.current) fileRef.current.value = "";
    const ok = await confirm({
      title: "Import this file?",
      message: "Existing items with the same ids will be overwritten.",
      confirmLabel: "Import",
    });
    if (!ok) return;
    setImporting(true);
    try {
      const text = await file.text();
      const { imported } = await dataApi.import(text);
      void refresh(() => true);
      toast.success(`Imported ${imported} items`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImporting(false);
    }
  };

  return (
    <SettingsCard
      id="data"
      title="Data"
      description="Your tasks, projects, notes, history and inbox as a file other apps can read."
    >
      <div className="flex flex-wrap gap-2">
        <a
          href={dataApi.exportUrl}
          download
          className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl border border-stroke bg-elev px-4 text-sm font-medium text-ink transition-colors hover:border-stroke-strong"
        >
          <IconDownload className="h-4 w-4 text-accent" />
          Export JSON
        </a>
        <Button
          loading={importing}
          icon={<IconUpload className="h-4 w-4 text-accent" />}
          onClick={() => fileRef.current?.click()}
        >
          Import
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
      </div>
      <p className="text-[12px] text-faint">
        Your data lives in SQLite on this server’s volume — deploys never touch it.
      </p>
    </SettingsCard>
  );
}
