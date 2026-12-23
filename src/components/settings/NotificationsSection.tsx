"use client";

import { useEffect, useState } from "react";
import { ApiError, pushApi } from "@/lib/api";
import { WEEKDAY_NAMES } from "@/lib/format";
import { NO_ALERTS_HERE, pushSupported, usePushDevice } from "@/lib/pushClient";
import { DraftTimeInput } from "@/components/joint/DraftTimeInput";
import { Button } from "@/components/ui/Button";
import { Select, SwitchRow } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import { SettingsCard, Divider, useSettingsPatch, type SectionProps } from "./common";

export function NotificationsSection({ settings, mutate }: SectionProps) {
  const patch = useSettingsPatch(mutate);
  const toast = useToast();
  const n = settings.notifications;

  // Re-posts this device's subscription on mount (shared with the shell's,
  // so it happens once), so "Enabled" means the server has it too.
  const push = usePushDevice(true);
  const [supported, setSupported] = useState(true);
  const [testing, setTesting] = useState(false);

  useEffect(() => setSupported(pushSupported()), []);

  const enable = async () => {
    try {
      await push.enable();
      toast.success("Notifications on");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not enable notifications");
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      await pushApi.test();
      toast.success("Test notification sent");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send a test");
      // Nothing arrived (or nothing was signed up), so offer the way to sign
      // this device up again.
      if (err instanceof ApiError && (err.status === 409 || err.status === 502)) {
        push.setSubscribed(false);
      }
    } finally {
      setTesting(false);
    }
  };

  const { subscribed, working } = push;

  return (
    <SettingsCard
      id="notifications"
      title="Notifications"
      description="Nudges for reminders, your morning briefing, and the weekly review."
    >
      {!supported ? (
        <p className="rounded-2xl border border-stroke bg-sunken p-3 text-[13.5px] leading-relaxed text-muted">
          {NO_ALERTS_HERE}
        </p>
      ) : !subscribed ? (
        <div className="space-y-2">
          <Button variant="primary" loading={working} onClick={enable}>
            Enable notifications
          </Button>
          <p className="text-[12.5px] leading-relaxed text-faint">
            On iPhone, install to Home Screen first (Share → Add to Home Screen).
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-ok/15 px-3 py-1.5 text-[13px] font-medium text-ok">
            Enabled on this device
          </span>
          <Button size="sm" loading={testing} onClick={sendTest}>
            Send test
          </Button>
        </div>
      )}

      <Divider />

      <SwitchRow
        label="Task reminders"
        description="A ping when something is due."
        checked={n.remindersEnabled}
        onChange={(v) => void patch({ notifications: { remindersEnabled: v } })}
      />

      <SwitchRow
        label="Morning briefing"
        checked={n.briefingEnabled}
        onChange={(v) => void patch({ notifications: { briefingEnabled: v } })}
      />
      {n.briefingEnabled ? (
        <div className="flex items-center justify-between gap-3 pl-1">
          <span className="text-[13.5px] text-muted">Briefing time</span>
          <DraftTimeInput
            value={n.briefingTime}
            aria-label="Briefing time"
            onSave={(v) => patch({ notifications: { briefingTime: v } })}
            className="h-11 w-[128px] rounded-xl border border-stroke bg-sunken px-3 text-[15px] text-ink outline-none"
          />
        </div>
      ) : null}

      <SwitchRow
        label="Bedtime"
        description="Between these hours email isn’t checked and nothing in your Inbox is sorted, so neither pings you."
        checked={n.quietHoursEnabled}
        onChange={(v) => void patch({ notifications: { quietHoursEnabled: v } })}
      />
      {n.quietHoursEnabled ? (
        <div className="flex items-center gap-3 pl-1">
          <div className="flex-1">
            <div className="mb-1.5 text-[13px] font-medium text-muted">From</div>
            <DraftTimeInput
              value={n.quietStart}
              aria-label="Bedtime start"
              onSave={(v) => patch({ notifications: { quietStart: v } })}
              className="h-11 w-full rounded-xl border border-stroke bg-sunken px-3 text-[15px] text-ink outline-none"
            />
          </div>
          <div className="flex-1">
            <div className="mb-1.5 text-[13px] font-medium text-muted">Until</div>
            <DraftTimeInput
              value={n.quietEnd}
              aria-label="Bedtime end"
              onSave={(v) => patch({ notifications: { quietEnd: v } })}
              className="h-11 w-full rounded-xl border border-stroke bg-sunken px-3 text-[15px] text-ink outline-none"
            />
          </div>
        </div>
      ) : null}

      <SwitchRow
        label="Weekly review"
        checked={n.weeklyReviewEnabled}
        onChange={(v) => void patch({ notifications: { weeklyReviewEnabled: v } })}
      />
      {n.weeklyReviewEnabled ? (
        <div className="flex items-end gap-2 pl-1">
          <Select
            label="Day"
            value={String(n.weeklyDay)}
            onChange={(e) => void patch({ notifications: { weeklyDay: Number(e.target.value) } })}
          >
            {WEEKDAY_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </Select>
          <div className="w-[128px] shrink-0">
            <div className="mb-1.5 text-[13px] font-medium text-muted">Time</div>
            <DraftTimeInput
              value={n.weeklyTime}
              aria-label="Weekly review time"
              onSave={(v) => patch({ notifications: { weeklyTime: v } })}
              className="h-11 w-full rounded-xl border border-stroke bg-sunken px-3 text-[15px] text-ink outline-none"
            />
          </div>
        </div>
      ) : null}
    </SettingsCard>
  );
}
