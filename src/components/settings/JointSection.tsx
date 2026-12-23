"use client";

import { useState } from "react";
import Link from "next/link";
import { authApi, jointApi, type CalendarTestResult } from "@/lib/api";
import { JOINT_COLOR_IDS, hueVar, normalizeJointColor, type JointColorId } from "@/lib/jointColors";
import { normalizeTime } from "@/lib/jointDigest";
import type { SessionRole } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useMe } from "@/hooks/useMe";
import { Button } from "@/components/ui/Button";
import { Input, SwitchRow } from "@/components/ui/Field";
import { useConfirm } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";
import { Segmented } from "@/components/ui/Segmented";
import { IconCheck } from "@/components/ui/icons";
import { DraftTimeInput } from "@/components/joint/DraftTimeInput";
import { Divider, SavedInput, SettingsCard, useSettingsPatch, type SectionProps } from "./common";

type PartnerCalKind = "shared" | "icloud" | "google";

/**
 * The shared list: names for the two of you, the partner PIN that opens the
 * joint tab (and nothing else) on the other phone, and how their calendar
 * reaches the joint view.
 */
export function JointSection({ settings, mutate }: SectionProps) {
  const patch = useSettingsPatch(mutate);
  const confirm = useConfirm();
  const toast = useToast();
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [saving, setSaving] = useState(false);
  const [partnerCalKind, setPartnerCalKind] = useState<PartnerCalKind>(
    settings.joint.partnerGoogleId ? "shared" : settings.joint.partnerIcsSet ? "icloud" : "shared",
  );
  const [testing, setTesting] = useState<"owner" | "partner" | null>(null);
  const [testResult, setTestResult] = useState<(CalendarTestResult & { side: string }) | null>(null);
  /** A colour just tapped, shown until the save says what the server kept. */
  const [picking, setPicking] = useState<Partial<Record<SessionRole, JointColorId>>>({});

  const enabled = settings.joint.partnerPinSet;
  const pinValid = /^\d{4,8}$/.test(pin);

  const partnerLabel = settings.joint.partnerName || "your partner";
  const alerts = useMe()?.theirAlerts;

  const runTest = async (side: "owner" | "partner") => {
    setTesting(side);
    setTestResult(null);
    try {
      const res = await jointApi.testCalendar(side);
      setTestResult({ ...res, side: side === "owner" ? "Yours" : partnerLabel });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not test that calendar");
    } finally {
      setTesting(null);
    }
  };

  const pickColor = async (who: SessionRole, id: JointColorId) => {
    setPicking((p) => ({ ...p, [who]: id }));
    await patch({ joint: { [`${who}Color`]: id } }, "Color saved");
    setPicking((p) => (p[who] === id ? { ...p, [who]: undefined } : p));
  };

  const savePin = async () => {
    if (!pinValid) return;
    setSaving(true);
    try {
      await authApi.setPartnerPin(pin);
      await mutate();
      setPin("");
      setPinOpen(false);
      toast.success("Partner PIN set — the shared list is live");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not set the PIN");
    } finally {
      setSaving(false);
    }
  };

  const disable = async () => {
    const ok = await confirm({
      title: "Turn off the shared list?",
      message:
        "Your partner's PIN stops working and their devices are signed out. Joint tasks are kept.",
      confirmLabel: "Turn off",
      destructive: true,
    });
    if (!ok) return;
    try {
      await authApi.setPartnerPin(null);
      await mutate();
      toast.success("Shared list turned off");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not turn it off");
    }
  };

  return (
    <SettingsCard
      id="joint"
      title="Shared list"
      description="A second PIN that opens ONLY the joint tab — nothing else of yours."
    >
      <div className="grid grid-cols-2 gap-2">
        <SavedInput
          label="Your name"
          value={settings.joint.ownerName}
          placeholder="Me"
          maxLength={30}
          onSave={(ownerName) => patch({ joint: { ownerName } }, "Name saved")}
        />
        <SavedInput
          label="Partner's name"
          value={settings.joint.partnerName}
          placeholder="Partner"
          maxLength={30}
          onSave={(partnerName) => patch({ joint: { partnerName } }, "Name saved")}
        />
      </div>

      <div className="space-y-3">
        <ColorRow
          label="Your color"
          value={picking.owner ?? normalizeJointColor(settings.joint.ownerColor, "blue")}
          onPick={(id) => void pickColor("owner", id)}
        />
        <ColorRow
          label={`${settings.joint.partnerName || "Partner"}'s color`}
          value={picking.partner ?? normalizeJointColor(settings.joint.partnerColor, "pink")}
          onPick={(id) => void pickColor("partner", id)}
        />
        <p className="text-[12px] leading-snug text-faint">
          These tint the joint calendar and each task’s “For …” chip, on both your screens.
        </p>
      </div>

      <Divider />

      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] text-ink">Partner PIN</div>
          <div className="mt-0.5 text-[13px] text-muted">
            {enabled
              ? "Set — they sign in with it at your DoneX address."
              : "Not set — the shared list is off until you create one."}
          </div>
        </div>
        <Button size="sm" onClick={() => setPinOpen((o) => !o)}>
          {pinOpen ? "Cancel" : enabled ? "New PIN" : "Set PIN"}
        </Button>
      </div>

      {pinOpen ? (
        <div className="space-y-3 rounded-2xl border border-stroke bg-sunken p-3.5">
          <Input
            label="Partner PIN"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            placeholder="4–8 digits, different from yours"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
          />
          <Button variant="primary" block disabled={!pinValid} loading={saving} onClick={savePin}>
            {enabled ? "Replace PIN" : "Turn on the shared list"}
          </Button>
        </div>
      ) : null}

      {enabled ? (
        <>
          <p className="text-[12px] leading-snug text-faint">
            On their iPhone: open your DoneX address in Safari → Share → Add to Home Screen →
            sign in with the partner PIN. They land on{" "}
            <Link href="/joint" className="font-medium text-accent">
              the shared list
            </Link>{" "}
            and can see nothing else.
          </p>
          {alerts ? (
            <p className={cn("text-[12px] leading-snug", alerts.on && !alerts.missed ? "text-faint" : "text-warn")}>
              Alerts to {partnerLabel}:{" "}
              {!alerts.on
                ? "no device is signed up. Open DoneX there from its Home Screen icon and tap “Turn on alerts” at the bottom."
                : alerts.missed
                  ? `the last one didn’t get through (${alerts.missed}).`
                  : "on."}
            </p>
          ) : null}

          <Divider />

          <div>
            <div className="text-[15px] text-ink">Joint calendar</div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              The Ours tab merges both calendars. Yours uses your Google connection
              automatically{settings.joint.ownerIcsSet ? " (overridden by the link below)" : ""}.
              For {partnerLabel}, pick how their calendar reaches DoneX. Anyone who has one of the
              links can read that calendar, so paste it nowhere else.
            </p>
            <div className="mt-3 space-y-3">
              <Segmented
                size="sm"
                ariaLabel="Partner calendar kind"
                value={partnerCalKind}
                onChange={setPartnerCalKind}
                options={[
                  { value: "shared" as const, label: "Shared with you" },
                  { value: "icloud" as const, label: "iPhone link" },
                  { value: "google" as const, label: "Google link" },
                ]}
              />
              <p className="text-[12px] leading-snug text-faint">
                {partnerCalKind === "shared"
                  ? `Best option, and nothing gets published. On their phone: Google Calendar → ☰ → Settings → their calendar → Share with specific people → add your Google address with “See all event details”. Then put their address below — DoneX reads their calendar through your own Google connection, and they can un-share any time.`
                  : partnerCalKind === "icloud"
                    ? "On their iPhone: Calendar app → Calendars → ⓘ next to their calendar → Public Calendar → Share Link → copy, then paste it below."
                    : "On a computer at calendar.google.com: Settings → their calendar → Integrate calendar → copy the “Secret address in iCal format” (the private one, NOT the public address), then paste it below."}
              </p>

              {partnerCalKind === "shared" ? (
                <SavedInput
                  key="address"
                  label={`${partnerLabel}'s Google address`}
                  placeholder="name@gmail.com"
                  inputMode="email"
                  autoCapitalize="none"
                  value={settings.joint.partnerGoogleId}
                  // An emptied field means stop reading their calendar. An address
                  // replaces a pasted link, which would otherwise keep winning.
                  onSave={(v) =>
                    v
                      ? patch({ joint: { partnerGoogleId: v, partnerIcsUrl: "__clear__" } }, "Saved — now tap Test")
                      : patch({ joint: { partnerGoogleId: "__clear__" } }, "Address removed")
                  }
                />
              ) : (
                <SavedInput
                  key="link"
                  label={`${partnerLabel}'s calendar link`}
                  placeholder={
                    settings.joint.partnerIcsSet ? "Saved — paste to replace" : "webcal://… or https://…ics"
                  }
                  value=""
                  onSave={(v) =>
                    patch({ joint: { partnerIcsUrl: v, partnerGoogleId: "__clear__" } }, "Saved — now tap Test")
                  }
                />
              )}
              {partnerCalKind !== "shared" && settings.joint.partnerIcsSet ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void patch({ joint: { partnerIcsUrl: "__clear__" } }, "Link removed")}
                >
                  Remove {partnerLabel}&apos;s link
                </Button>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" loading={testing === "partner"} onClick={() => void runTest("partner")}>
                  Test {partnerLabel}&apos;s calendar
                </Button>
                <Button size="sm" loading={testing === "owner"} onClick={() => void runTest("owner")}>
                  Test yours
                </Button>
              </div>
              {testResult ? (
                <p
                  className={cn(
                    "rounded-2xl border border-stroke bg-sunken px-3.5 py-2.5 text-[12.5px] leading-snug",
                    testResult.ok ? "text-ok" : "text-warn",
                  )}
                >
                  {testResult.side}: {testResult.message}
                </p>
              ) : null}

              <SavedInput
                label="Your calendar link (optional)"
                placeholder={settings.joint.ownerIcsSet ? "Saved — paste to replace" : "Leave empty to use Google"}
                value=""
                onSave={(v) => patch({ joint: { ownerIcsUrl: v } }, "Your calendar link saved")}
              />
              {settings.joint.ownerIcsSet ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void patch({ joint: { ownerIcsUrl: "__clear__" } }, "Back to your Google calendar")}
                >
                  Remove your link and use Google
                </Button>
              ) : null}
            </div>
          </div>

          <Divider />

          <div>
            <div className="text-[15px] text-ink">Morning digest</div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              A short AI summary of the shared list each morning except Sunday. Each of you
              gets your own — what’s tagged for you plus anything unclaimed, never the other
              person’s tasks. {partnerLabel} can also change their own time from the Ours tab.
            </p>
            <div className="mt-3 space-y-3">
              <DigestControls
                label="Yours"
                what="morning digest"
                enabled={settings.joint.ownerDigestEnabled}
                time={settings.joint.ownerDigestTime}
                onEnabled={(v) => void patch({ joint: { ownerDigestEnabled: v } }, "Digest updated")}
                onTime={(v) => patch({ joint: { ownerDigestTime: v } }, "Digest time saved")}
              />
              <DigestControls
                label={`${partnerLabel}’s`}
                what="morning digest"
                enabled={settings.joint.partnerDigestEnabled}
                time={settings.joint.partnerDigestTime}
                onEnabled={(v) => void patch({ joint: { partnerDigestEnabled: v } }, "Digest updated")}
                onTime={(v) => patch({ joint: { partnerDigestTime: v } }, "Digest time saved")}
              />
            </div>
          </div>

          <Divider />

          <div>
            <div className="text-[15px] text-ink">Week ahead</div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              Sunday evening, a look at the seven days coming — your tagged tasks, the
              unclaimed ones, and both calendars. Same rule: a count of what the other
              one is carrying, never their list.
            </p>
            <div className="mt-3 space-y-3">
              <DigestControls
                label="Yours"
                what="week ahead"
                enabled={settings.joint.ownerWeekAheadEnabled}
                time={settings.joint.ownerWeekAheadTime}
                onEnabled={(v) =>
                  void patch({ joint: { ownerWeekAheadEnabled: v } }, "Week ahead updated")
                }
                onTime={(v) => patch({ joint: { ownerWeekAheadTime: v } }, "Week ahead time saved")}
              />
              <DigestControls
                label={`${partnerLabel}’s`}
                what="week ahead"
                enabled={settings.joint.partnerWeekAheadEnabled}
                time={settings.joint.partnerWeekAheadTime}
                onEnabled={(v) =>
                  void patch({ joint: { partnerWeekAheadEnabled: v } }, "Week ahead updated")
                }
                onTime={(v) =>
                  patch({ joint: { partnerWeekAheadTime: v } }, "Week ahead time saved")
                }
              />
            </div>
          </div>

          <Divider />

          <div>
            <div className="text-[15px] text-ink">Overdue nudges</div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              When one of you tags a shared task for the other and the deadline passes, the
              person it was tagged for gets one gentle reminder — once per deadline, not
              once a day, and all of it in a single notification. Whoever did the asking
              isn’t buzzed at all; they see it as “still waiting on” in their own morning
              digest. This one setting covers both of you.
            </p>
            <div className="mt-3 rounded-2xl border border-stroke bg-sunken p-3">
              <SwitchRow
                label="Send overdue nudges"
                checked={settings.joint.nudgeEnabled}
                onChange={(v) => void patch({ joint: { nudgeEnabled: v } }, "Nudges updated")}
              />
              <div className="mt-2.5 flex items-center justify-between gap-3">
                <span className="text-[13px] text-muted">Checked at</span>
                <DraftTimeInput
                  value={normalizeTime(settings.joint.nudgeTime)}
                  disabled={!settings.joint.nudgeEnabled}
                  onSave={(v) => patch({ joint: { nudgeTime: v } }, "Nudge time saved")}
                  className="min-h-[40px] rounded-xl border border-stroke bg-elev px-3 text-[15px] text-ink outline-none focus:border-stroke-strong disabled:opacity-50"
                />
              </div>
            </div>
          </div>

          <Divider />
          <Button variant="danger" size="sm" onClick={disable}>
            Turn off shared list
          </Button>
        </>
      ) : null}
    </SettingsCard>
  );
}

/** A row of color swatches; the picked one is ringed and checked. */
function ColorRow({
  label,
  value,
  onPick,
}: {
  label: string;
  value: JointColorId;
  onPick: (id: JointColorId) => void;
}) {
  return (
    <div>
      <span className="mb-1.5 block text-[13px] font-medium text-muted">{label}</span>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {JOINT_COLOR_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={id === value}
            aria-label={id}
            title={id}
            onClick={() => onPick(id)}
            className={cn(
              "grid h-8 w-8 place-items-center rounded-full border-2 transition-transform",
              id === value ? "scale-110 border-ink" : "border-transparent",
            )}
            style={{ background: hueVar(id) }}
          >
            {id === value ? (
              <IconCheck className="h-3.5 w-3.5 text-white" strokeWidth={3} />
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** One person's digest switch and time. */
function DigestControls({
  label,
  what,
  enabled,
  time,
  onEnabled,
  onTime,
}: {
  label: string;
  /** what is being scheduled, e.g. "morning digest" */
  what: string;
  enabled: boolean;
  time: string;
  onEnabled: (next: boolean) => void;
  /** Resolves true once the time is saved. */
  onTime: (next: string) => Promise<boolean>;
}) {
  return (
    <div className="rounded-2xl border border-stroke bg-sunken p-3">
      <SwitchRow label={`${label} ${what}`} checked={enabled} onChange={onEnabled} />
      <div className="mt-2.5 flex items-center justify-between gap-3">
        <span className="text-[13px] text-muted">Sent at</span>
        <DraftTimeInput
          value={normalizeTime(time)}
          disabled={!enabled}
          onSave={onTime}
          className="min-h-[40px] rounded-xl border border-stroke bg-elev px-3 text-[15px] text-ink outline-none focus:border-stroke-strong disabled:opacity-50"
        />
      </div>
    </div>
  );
}
