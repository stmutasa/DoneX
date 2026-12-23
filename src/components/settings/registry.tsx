"use client";

/**
 * Single source of truth for the Settings information architecture: slug →
 * section. The hub page renders these as grouped menu rows; the [section]
 * sub-page renders one entry. Slugs double as the legacy #hash deep-link ids,
 * so /settings#ai from old links keeps landing in the right place.
 */
import type { ComponentType, ReactNode } from "react";
import type { KeyedMutator } from "swr";
import type { GoogleStatus, MaskedSettings } from "@/lib/types";
import { APP_VERSION } from "@/lib/version";
import {
  IconBell,
  IconCalendar,
  IconChart,
  IconDownload,
  IconInbox,
  IconKeyboard,
  IconLink,
  IconList,
  IconSliders,
  IconSparkles,
  IconSun,
  IconVolume,
  IconWand,
} from "@/components/ui/icons";
import { AboutSection } from "./AboutSection";
import { BackupsSection } from "./BackupsSection";
import { UsageSection } from "./UsageSection";
import { JointSection } from "./JointSection";
import { AiSection } from "./AiSection";
import { CaptureSection } from "./CaptureSection";
import { ShareSection } from "./ShareSection";
import { FeaturesSection } from "./FeaturesSection";
import { GoogleSection } from "./GoogleSection";
import { NotificationsSection } from "./NotificationsSection";
import { TriageLessonsSection } from "./TriageLessonsSection";
import { VoiceSection } from "./VoiceSection";
import { AppearanceSection, DataSection, ProfileSection } from "./MiscSections";

export interface SectionDef {
  slug: string;
  title: string;
  icon: ComponentType<{ className?: string }>;
  /** one-line live status under the row title */
  subtitle: (settings: MaskedSettings, google: GoogleStatus | undefined) => string;
  render: (settings: MaskedSettings, mutate: KeyedMutator<MaskedSettings>) => ReactNode;
}

export interface SectionGroup {
  label: string;
  sections: SectionDef[];
}

const PROVIDER_LABEL: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  custom: "Custom",
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function clock(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? `:${String(m).padStart(2, "0")}` : ""} ${suffix}`;
}

export const SETTINGS_GROUPS: SectionGroup[] = [
  {
    label: "You",
    sections: [
      {
        slug: "profile",
        title: "Profile & security",
        icon: IconKeyboard,
        subtitle: (s) => `${s.tz}${s.hasPin ? " · PIN set" : ""}`,
        render: (s, m) => <ProfileSection settings={s} mutate={m} />,
      },
      {
        slug: "appearance",
        title: "Appearance",
        icon: IconSun,
        subtitle: () => "Theme · install app",
        render: () => <AppearanceSection />,
      },
    ],
  },
  {
    label: "Intelligence",
    sections: [
      {
        slug: "ai",
        title: "AI models",
        icon: IconSparkles,
        subtitle: (s) => {
          const model = (s.ai.provider === "custom" ? s.ai.customModel : s.ai.model) || "auto";
          const base = `${PROVIDER_LABEL[s.ai.provider] ?? s.ai.provider} · ${model}`;
          return s.ai.fallbackProvider
            ? `${base} · backup ${PROVIDER_LABEL[s.ai.fallbackProvider] ?? s.ai.fallbackProvider}`
            : base;
        },
        render: (s, m) => <AiSection settings={s} mutate={m} />,
      },
      {
        slug: "usage",
        title: "Token usage",
        icon: IconChart,
        subtitle: () => "What the AI has spent, by model and company",
        render: () => <UsageSection />,
      },
      {
        slug: "voice",
        title: "Voice",
        icon: IconVolume,
        subtitle: (s) =>
          `${s.voice.voiceURI ? "Custom voice" : "System voice"} · ${s.voice.autoListen ? "hands-free on" : "hands-free off"}`,
        render: (s, m) => <VoiceSection settings={s} mutate={m} />,
      },
    ],
  },
  {
    label: "Connections",
    sections: [
      {
        slug: "google",
        title: "Google Calendar & Gmail",
        icon: IconCalendar,
        subtitle: (s, g) =>
          g?.connected
            ? s.google.gmailScanEnabled && g.gmailScan.error
              ? "Last Gmail scan failed — tap to see why"
              : `${g.email ?? "Connected"}${s.google.gmailScanEnabled ? " · scanning hourly" : ""}`
            : g?.expired
              ? "Connection expired — tap to reconnect"
              : "Not connected",
        render: (s, m) => <GoogleSection settings={s} mutate={m} />,
      },
      {
        slug: "joint",
        title: "Shared list",
        icon: IconLink,
        subtitle: (s) =>
          s.joint.partnerPinSet
            ? `On — ${s.joint.ownerName || "you"} + ${s.joint.partnerName || "partner"}`
            : "Off — set a partner PIN to start",
        render: (s, m) => <JointSection settings={s} mutate={m} />,
      },
      {
        slug: "capture",
        title: "SMS capture",
        icon: IconInbox,
        subtitle: (s) => (s.smsCaptureEnabled ? "Accepting forwarded texts" : "Off"),
        render: (s, m) => <CaptureSection settings={s} mutate={m} />,
      },
      {
        slug: "share",
        title: "Share link",
        icon: IconLink,
        subtitle: (s) =>
          s.shareToken ? "On — a read-only link to your open tasks" : "Off — no link exists",
        render: (s, m) => <ShareSection settings={s} mutate={m} />,
      },
    ],
  },
  {
    label: "Alerts & triage",
    sections: [
      {
        slug: "notifications",
        title: "Notifications",
        icon: IconBell,
        subtitle: (s) => {
          const n = s.notifications;
          const bits = [
            n.briefingEnabled ? `briefing ${clock(n.briefingTime)}` : "briefing off",
            n.weeklyReviewEnabled ? `review ${WEEKDAYS[n.weeklyDay] ?? "Sun"}` : "review off",
          ];
          if (n.quietHoursEnabled) bits.push(`quiet ${clock(n.quietStart)}–${clock(n.quietEnd)}`);
          return bits.join(" · ");
        },
        render: (s, m) => <NotificationsSection settings={s} mutate={m} />,
      },
      {
        slug: "lessons",
        title: "Triage lessons",
        icon: IconWand,
        subtitle: () => "Your corrections that tune the inbox AI",
        render: () => <TriageLessonsSection />,
      },
    ],
  },
  {
    label: "App",
    sections: [
      {
        slug: "features",
        title: "Features",
        icon: IconSliders,
        subtitle: (s) => {
          const on = [
            s.features.assistant && "Assistant",
            s.features.nearby && "Nearby",
            s.features.walkMode && "Walk mode",
          ].filter(Boolean) as string[];
          return on.length === 0 ? "All three switched off" : `On: ${on.join(", ")}`;
        },
        render: (s, m) => <FeaturesSection settings={s} mutate={m} />,
      },
      {
        slug: "data",
        title: "Data",
        icon: IconDownload,
        subtitle: () => "Export or import your lists as a file",
        render: () => <DataSection />,
      },
      {
        slug: "backups",
        title: "Backups",
        icon: IconDownload,
        subtitle: () => "Weekly snapshots you can restore or download",
        render: () => <BackupsSection />,
      },
      {
        slug: "about",
        title: "About",
        icon: IconList,
        subtitle: () => `Version ${APP_VERSION}`,
        render: (s, m) => <AboutSection settings={s} mutate={m} />,
      },
    ],
  },
];

export const SETTINGS_SECTIONS: SectionDef[] = SETTINGS_GROUPS.flatMap((g) => g.sections);

/** Sections belonging to a switched-off feature, so they vanish with it. */
const SECTION_NEEDS: Record<string, keyof MaskedSettings["features"]> = {
  voice: "walkMode",
};

/** The menu as it should look for these settings — minus what is switched off. */
export function groupsFor(settings: MaskedSettings): SectionGroup[] {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: group.sections.filter((s) => {
      const needs = SECTION_NEEDS[s.slug];
      return needs === undefined || settings.features[needs];
    }),
  })).filter((group) => group.sections.length > 0);
}

export function findSection(slug: string): SectionDef | null {
  return SETTINGS_SECTIONS.find((s) => s.slug === slug) ?? null;
}
