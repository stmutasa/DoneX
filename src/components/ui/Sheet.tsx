"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { IconButton } from "./Button";
import { IconX } from "./icons";

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  /** desktop max width */
  size?: "md" | "lg" | "full";
  className?: string;
}

const SIZE: Record<NonNullable<SheetProps["size"]>, string> = {
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  full: "sm:max-w-3xl",
};

/** How long the close animation (.sheet-out) is given before the node is torn out. */
const EXIT_MS = 280;

// Reference-counted body scroll lock: several Sheets (e.g. a Confirm dialog
// opened from within a TaskEditor sheet) can be "open" at once, and a naive
// save/restore of body.style.overflow desyncs the moment two stack. A shared
// counter means the lock only lifts once every open sheet has closed.
let lockCount = 0;
function lockScroll() {
  if (lockCount === 0) {
    // The scrollbar goes too: keep its width, or the page jumps sideways.
    const bar = window.innerWidth - document.documentElement.clientWidth;
    if (bar > 0) document.body.style.paddingRight = `${bar}px`;
    document.body.style.overflow = "hidden";
  }
  lockCount += 1;
}
function unlockScroll() {
  lockCount = Math.max(0, lockCount - 1);
  if (lockCount > 0) return;
  document.body.style.overflow = "";
  document.body.style.paddingRight = "";
}

// Escape and Android's back gesture close only the topmost sheet: cancelling
// a Confirm must not also close the TaskEditor beneath it. Open sheets join a
// stack in the order they opened, and one shared listener closes the top one.
// When the top one goes, focus moves to the sheet now on top, or back to what
// had it before the first one opened.
interface StackEntry {
  close: { current: () => void };
  panel: { current: HTMLElement | null };
}
const sheetStack: StackEntry[] = [];
let cameFrom: Element | null = null;
let givingBack: number | undefined;

const closeTop = () => sheetStack[sheetStack.length - 1]?.close.current();
function onEscapeKey(e: KeyboardEvent) {
  if (e.key === "Escape" && !e.defaultPrevented) closeTop();
}

/** Chrome's own "close this" signal: Escape, and on Android the back gesture,
 *  which would otherwise leave the page with the sheet's text in it. */
interface Watcher {
  oncancel: ((e: Event) => void) | null;
  onclose: (() => void) | null;
  destroy(): void;
}
const watcherClass = () => (window as { CloseWatcher?: new () => Watcher }).CloseWatcher;
let watcher: Watcher | null = null;
function watchBack(CloseWatcher: new () => Watcher) {
  watcher = new CloseWatcher();
  // Turned down and answered here: the sheet may ask first and stay open.
  watcher.oncancel = (e) => {
    if (!e.cancelable) return;
    e.preventDefault();
    closeTop();
  };
  // Not always ours to turn down, and spent once it closes: take another.
  watcher.onclose = () => {
    closeTop();
    watchBack(CloseWatcher);
  };
}

function pushSheet(entry: StackEntry) {
  if (sheetStack.length === 0) {
    window.clearTimeout(givingBack);
    // One that takes over from a sheet still closing (Details in quick add)
    // finds the focus nowhere: it goes back to what that one came from.
    if (!cameFrom || document.activeElement !== document.body) cameFrom = document.activeElement;
    const CloseWatcher = watcherClass();
    if (CloseWatcher) watchBack(CloseWatcher);
    else document.addEventListener("keydown", onEscapeKey);
  }
  sheetStack.push(entry);
}
function popSheet(entry: StackEntry) {
  const i = sheetStack.lastIndexOf(entry);
  if (i < 0) return;
  const wasTop = i === sheetStack.length - 1;
  sheetStack.splice(i, 1);
  if (sheetStack.length === 0) {
    watcher?.destroy();
    watcher = null;
    document.removeEventListener("keydown", onEscapeKey);
    // Not before the sheet is gone: a second Enter would press the button that
    // opened it. And not on a touch screen, where it would only draw a focus ring.
    givingBack = window.setTimeout(() => {
      const back = cameFrom;
      cameFrom = null;
      const lost = document.activeElement === document.body;
      if (lost && back instanceof HTMLElement && window.matchMedia("(pointer: fine)").matches) {
        back.focus({ preventScroll: true });
      }
    }, EXIT_MS);
  } else if (wasTop) {
    sheetStack[sheetStack.length - 1].panel.current?.focus({ preventScroll: true });
  }
}

/** A drag on the header closes the sheet past this distance, or this speed (px/s). */
const CLOSE_AFTER_PX = 110;
const CLOSE_AT_SPEED = 700;
/** The speed is taken over this long before letting go; one event is too noisy. */
const SPEED_WINDOW_MS = 100;
/** The sheet trails the finger a little, so a short drag feels held. */
const DRAG_GIVE = 0.6;

export function Sheet({ open, onClose, size = "md", className, ...content }: SheetProps) {
  // Whoever closes it usually clears what it showed as well, so the last open
  // content stays up while it slides away.
  const shown = useRef(content);
  if (open) shown.current = content;
  const { title, subtitle, actions, footer, children } = shown.current;
  const titleId = useId();
  const [mounted, setMounted] = useState(false);
  const [present, setPresent] = useState(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; trail: { y: number; at: number }[] } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => setMounted(true), []);

  // A plain timer unmounts it, not the end of the closing animation: one that
  // is interrupted would leave this full-screen (but by then invisible)
  // overlay in the DOM swallowing every tap while the page behind it still
  // scrolls. A timer cannot get stuck.
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const t = window.setTimeout(() => setPresent(false), EXIT_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const entry: StackEntry = { close: onCloseRef, panel: panelRef };
    pushSheet(entry);
    lockScroll();
    const t = window.setTimeout(() => {
      // Something inside may have taken the focus already (autoFocus).
      if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus();
    }, 40);
    return () => {
      popSheet(entry);
      unlockScroll();
      window.clearTimeout(t);
    };
  }, [open]);

  // `inert` lets go of the keyboard only a frame or two later, and a second
  // Enter in between would send what the closing sheet still shows again.
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!open && at instanceof HTMLElement && panelRef.current?.contains(at)) at.blur();
  }, [open]);

  if (!mounted || !present) return null;

  const startDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !open) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { from: e.clientY, trail: [{ y: e.clientY, at: e.timeStamp }] };
  };
  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    const panel = panelRef.current;
    if (!d || !panel) return;
    d.trail = d.trail.filter((p) => e.timeStamp - p.at < SPEED_WINDOW_MS);
    d.trail.push({ y: e.clientY, at: e.timeStamp });
    panel.style.transition = "none";
    panel.style.transform = `translateY(${Math.max(0, e.clientY - d.from) * DRAG_GIVE}px)`;
  };
  const endDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    const panel = panelRef.current;
    drag.current = null;
    if (!d || !panel) return;
    // Nothing recent means the finger stopped before it lifted.
    const start = d.trail.find((p) => e.timeStamp - p.at < SPEED_WINDOW_MS);
    const speed = start ? ((e.clientY - start.y) / Math.max(1, e.timeStamp - start.at)) * 1000 : 0;
    const far = e.clientY - d.from > CLOSE_AFTER_PX;
    if (e.type === "pointerup" && (far || speed > CLOSE_AT_SPEED)) onClose();
    // A sheet that stays settles back; one that closes leaves from where the
    // finger let go of it, so its place is only given up afterwards.
    const settle = () => {
      panel.style.transition = "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";
      panel.style.transform = "";
    };
    requestAnimationFrame(() =>
      panel.classList.contains("sheet-out") ? window.setTimeout(settle, EXIT_MS) : settle(),
    );
  };

  return createPortal(
    <div
      inert={!open} // while closing it lingers for the animation alone
      className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-6"
    >
      <div
        className={cn(
          "absolute inset-0 bg-black/50 backdrop-blur-[3px] transition-opacity duration-200",
          open ? "animate-fade-in" : "opacity-0",
        )}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        className={cn(
          open ? "sheet-in" : "sheet-out",
          "relative flex max-h-[92dvh] w-full flex-col overflow-hidden bg-elev shadow-lift outline-none",
          "rounded-t-3xl border border-stroke border-b-0 sm:rounded-3xl sm:border-b",
          SIZE[size],
          className,
        )}
      >
        <div
          className="shrink-0 touch-none select-none"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          style={{ cursor: "grab" }}
        >
          <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-stroke-strong sm:hidden" />
          {title || actions ? (
            <div className="flex items-start gap-3 px-5 pb-3 pt-3 sm:pt-5">
              <div className="min-w-0 flex-1">
                <h2 id={titleId} className="truncate text-lg font-semibold tracking-tight text-ink">{title}</h2>
                {subtitle ? <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p> : null}
              </div>
              <div
                className="flex shrink-0 items-center gap-1"
                onPointerDown={(e) => e.stopPropagation()}
                style={{ cursor: "auto" }}
              >
                {actions}
                <IconButton label="Close" onClick={onClose} size="sm">
                  <IconX />
                </IconButton>
              </div>
            </div>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">{children}</div>
        {footer ? (
          <div className="shrink-0 border-t border-stroke bg-elev px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
            {footer}
          </div>
        ) : (
          <div className="pb-safe" />
        )}
      </div>
    </div>,
    document.body,
  );
}
