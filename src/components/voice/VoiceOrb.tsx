"use client";

import { cn } from "@/lib/utils";
import type { VoicePhase } from "@/hooks/useVoiceConversation";

const CONIC =
  "conic-gradient(from 0deg, transparent 0deg, var(--grad-a) 110deg, var(--grad-b) 210deg, transparent 320deg)";
const RING_MASK =
  "radial-gradient(farthest-side, transparent calc(100% - 3px), black calc(100% - 3px))";

export function VoiceOrb({
  phase,
  micLevel,
  onTap,
  label,
}: {
  phase: VoicePhase;
  micLevel: number;
  onTap: () => void;
  label: string;
}) {
  const listening = phase === "listening";
  const speaking = phase === "speaking";
  const thinking = phase === "thinking";
  const level = Math.min(1, micLevel);

  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={label}
      className="relative grid h-[248px] w-[248px] shrink-0 place-items-center rounded-full outline-none"
    >
      <span
        aria-hidden="true"
        className="absolute h-[180px] w-[180px] rounded-full bg-sunrise blur-[56px] transition-[opacity,transform] duration-200 ease-out"
        style={{
          opacity: listening ? 0.5 + level * 0.4 : speaking ? 0.7 : thinking ? 0.5 : 0.42,
          transform: `scale(${listening ? 1 + level * 0.3 : speaking ? 1.12 : 1})`,
        }}
      />

      {speaking
        ? [0, 720, 1440].map((delay) => (
            <span
              key={delay}
              aria-hidden="true"
              className="absolute h-[180px] w-[180px] animate-ripple rounded-full border border-accent"
              style={{ animationDelay: `${delay}ms` }}
            />
          ))
        : null}

      {thinking ? (
        <span
          aria-hidden="true"
          className="absolute h-[206px] w-[206px] animate-spin rounded-full opacity-95 [animation-duration:2.6s]"
          style={{ background: CONIC, WebkitMaskImage: RING_MASK, maskImage: RING_MASK }}
        />
      ) : null}

      <span
        aria-hidden="true"
        className={cn(
          "relative h-[180px] w-[180px] rounded-full bg-sunrise",
          listening ? "transition-transform duration-100 ease-out" : "animate-swell",
          speaking && "[--swell:1.035] [animation-duration:1.1s]",
          thinking && "[--swell:1.02] [animation-duration:2s]",
        )}
        style={{
          boxShadow: "0 0 60px var(--accent-glow), inset 0 -18px 40px var(--accent-glow)",
          transform: listening ? `scale(${1 + level * 0.14})` : undefined,
        }}
      />
    </button>
  );
}
