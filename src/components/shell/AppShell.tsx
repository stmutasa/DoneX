"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import useSWR from "swr";
import { fetcher, keys } from "@/lib/api";
import { setDisplayTimeZone } from "@/lib/format";
import { loadParser } from "@/lib/offline";
import { usePushDevice } from "@/lib/pushClient";
import type { FeatureSettings, Me, StatsSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { CountBadge, SkeletonRows } from "@/components/ui/Misc";
import { Sheet } from "@/components/ui/Sheet";
import { Segmented } from "@/components/ui/Segmented";
import { useToast } from "@/components/ui/Toast";
import {
  IconBell,
  IconChat,
  IconLogout,
  IconMonitor,
  IconMoon,
  IconMore,
  IconPlus,
  IconSun,
} from "@/components/ui/icons";
import { QuickAddSheet } from "@/components/tasks/QuickAdd";
import {
  MORE_ITEMS,
  NAV_ITEMS,
  TAB_ITEMS,
  Wordmark,
  isActive,
  isDisabledPath,
  visibleItems,
} from "./nav";
import { OfflineBanner } from "./OfflineBanner";
import { Page } from "./Page";
import { setInstallPromptOwner } from "@/hooks/useInstallPrompt";
import { useTheme } from "./ThemeProvider";
import { useSignOut } from "./useSignOut";

/**
 * The page, in a component of its own. While the app starts, React waits here
 * for the page's scripts; waiting directly inside <main> it can lose its place
 * and draw the whole page a second time.
 */
function PageSlot({ children }: { children: ReactNode }) {
  return children;
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const [moreOpen, setMoreOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);

  // The page brings the answer along (Providers), so the first paint is already
  // the right person's app; asking again here keeps it current.
  const { data: me } = useSWR<Me>(keys.me(), fetcher);
  // All-day dates are stored at midnight in the app's zone. Set it here, during
  // render, so the pages rendered below already read their dates in it. Not on
  // the server, where the setting would outlive this render.
  if (me?.tz && typeof window !== "undefined") setDisplayTimeZone(me.tz);
  const partner = me?.role === "partner";
  const owner = me?.role === "owner";
  const features = me?.features;
  // Only the owner has an in-app Install button (Settings → Appearance), so
  // only the owner's session holds back the browser's own install prompt.
  useEffect(() => {
    if (me?.role) setInstallPromptOwner(me.role === "owner");
  }, [me?.role]);

  // Re-posts this device's push subscription once the role is known, so the
  // server sends it what belongs to whoever is signed in here now.
  const push = usePushDevice(!!me?.role);

  // Ahead of its first use, which may be offline.
  useEffect(() => {
    const later = window.setTimeout(() => void loadParser().catch(() => undefined), 5_000);
    return () => window.clearTimeout(later);
  }, []);

  // The streak and the inbox badge; mail can land while the app sits open.
  const { data: stats } = useSWR<StatsSummary>(owner ? keys.stats() : null, fetcher, {
    refreshInterval: 180_000,
  });

  // A partner session lives on the joint tab; everything else redirects there.
  useEffect(() => {
    if (partner && !pathname.startsWith("/joint")) router.replace("/joint");
  }, [partner, pathname, router]);

  // A switched-off page is still a route — a bookmark or an old link would
  // otherwise land on something the app no longer offers a way back from.
  useEffect(() => {
    if (isDisabledPath(pathname, features)) router.replace("/today");
  }, [features, pathname, router]);

  const newCount = stats?.inboxNew ?? 0;
  const streak = stats?.streakDays ?? 0;
  // Quick add writes to your own list, so it stays out of the way where that
  // would be misread — Ours has its own add box for the shared list.
  const hideFab =
    partner ||
    pathname.startsWith("/joint") ||
    pathname.startsWith("/assistant") ||
    pathname.startsWith("/voice");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("quick") === "1") {
      setQuickOpen(true);
      params.delete("quick");
      const q = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${q ? `?${q}` : ""}`);
    }
  }, []);

  useEffect(() => setMoreOpen(false), [pathname]);

  // Asks before losing unsynced changes; a failed logout stays signed in and
  // says so rather than showing a lock screen over a live session.
  const signOut = useSignOut();

  if (partner) {
    // Settings is the owner's, so the partner turns pings on from their bar.
    const enablePush =
      push.known && !push.subscribed
        ? async () => {
            try {
              await push.enable();
              toast.success("Alerts are on for this device");
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Could not turn on alerts");
            }
          }
        : undefined;
    return (
      <div className="min-h-dvh bg-bg">
        {/* On an iPhone's home screen the page runs under the clock, which is
            white there whatever the theme: keep that strip clear and dark. */}
        <div aria-hidden className="pt-safe sticky top-0 z-30 bg-[#0b0e13]" />
        <OfflineBanner />
        <PartnerTopBar onSignOut={signOut} onEnablePush={enablePush} pushWorking={push.working} />
        <main className="pb-24 lg:pb-0">
          {/* Any other page is the owner's: don't load it just to leave it. */}
          {pathname.startsWith("/joint") ? (
            <PageSlot>{children}</PageSlot>
          ) : (
            <Page>
              <SkeletonRows rows={5} />
            </Page>
          )}
        </main>
        <PartnerBar onSignOut={signOut} onEnablePush={enablePush} pushWorking={push.working} />
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-bg">
      <OfflineBanner />
      {me?.pinCollision ? (
        <Link
          href="/settings/profile"
          className="block border-b border-stroke bg-elev px-4 py-2 text-center text-[13px] font-medium text-warn lg:pl-[264px]"
        >
          Your PIN is the same as your partner’s — change it in Settings → Profile.
        </Link>
      ) : null}
      <DesktopSidebar
        pathname={pathname}
        features={features}
        newCount={newCount}
        streak={streak}
        onQuickAdd={() => setQuickOpen(true)}
        onSignOut={signOut}
      />

      <main className="lg:pl-[248px]">
        <PageSlot>{children}</PageSlot>
      </main>

      <MobileTabBar
        pathname={pathname}
        features={features}
        onMore={() => setMoreOpen(true)}
        inboxBadge={newCount}
      />

      {!hideFab ? (
        <button
          type="button"
          onClick={() => setQuickOpen(true)}
          aria-label="Quick add task"
          className="fixed right-4 z-40 grid h-14 w-14 place-items-center rounded-full bg-sunrise text-on-accent shadow-lift transition-transform active:scale-95 bottom-[calc(env(safe-area-inset-bottom,0px)+84px)] lg:hidden"
        >
          <IconPlus className="h-6 w-6" strokeWidth={2.2} />
        </button>
      ) : null}

      <MoreSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        pathname={pathname}
        features={features}
      />
      <QuickAddSheet open={quickOpen} onClose={() => setQuickOpen(false)} />
    </div>
  );
}

function DesktopSidebar({
  pathname,
  features,
  newCount,
  streak,
  onQuickAdd,
  onSignOut,
}: {
  pathname: string;
  features?: FeatureSettings;
  newCount: number;
  streak: number;
  onQuickAdd: () => void;
  onSignOut: () => void;
}) {
  const { theme, setTheme } = useTheme();
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-stroke bg-elev px-3 py-5 lg:flex">
      <div className="flex items-center justify-between px-2 pb-5">
        <Link href="/today" className="rounded-lg">
          <Wordmark className="text-[22px]" />
        </Link>
        {streak >= 2 ? (
          <span className="rounded-full bg-accent-soft px-2 py-1 text-[12px] font-medium text-accent">
            🔥 {streak}
          </span>
        ) : null}
      </div>

      <Button variant="primary" size="md" className="mb-4" block icon={<IconPlus className="h-[18px] w-[18px]" />} onClick={onQuickAdd}>
        New task
      </Button>

      <nav className="flex-1 space-y-0.5 overflow-y-auto">
        {visibleItems(NAV_ITEMS, features).map(({ href, label, Icon }) => {
          const active = isActive(pathname, href);
          return (
            <Link
              key={href}
              href={href}
              prefetch
              className={cn(
                "relative flex min-h-[44px] items-center gap-3 rounded-2xl px-3 text-[15px] transition-colors",
                active ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken hover:text-ink",
              )}
            >
              {active ? (
                <span className="absolute left-0 h-6 w-[3px] animate-fade-in rounded-full bg-sunrise" />
              ) : null}
              <Icon className="h-[19px] w-[19px]" />
              <span className="flex-1">{label}</span>
              {href === "/inbox" ? <CountBadge count={newCount} /> : null}
            </Link>
          );
        })}
      </nav>

      {features?.walkMode ? (
        <Link
          href="/voice"
          className="mt-3 flex min-h-[44px] items-center gap-3 rounded-2xl border border-stroke px-3 text-[14px] text-muted transition-colors hover:text-ink"
        >
          <span className="grid h-6 w-6 place-items-center rounded-full bg-sunrise text-on-accent">
            <IconChat className="h-3.5 w-3.5" />
          </span>
          Walk mode
        </Link>
      ) : null}

      {/* On a desktop the sidebar is where you'd go looking for these. */}
      <div className="mt-3 flex items-center gap-1 border-t border-stroke pt-3">
        <ThemeCycleButton theme={theme} setTheme={setTheme} />
        <span className="flex-1" />
        <button
          type="button"
          onClick={onSignOut}
          className="flex min-h-[36px] items-center gap-2 rounded-xl px-2.5 text-[13px] text-muted transition-colors hover:bg-sunken hover:text-ink"
        >
          <IconLogout className="h-4 w-4" />
          Sign out
        </button>
      </div>
    </aside>
  );
}

function MobileTabBar({
  pathname,
  features,
  onMore,
  inboxBadge,
}: {
  pathname: string;
  features?: FeatureSettings;
  onMore: () => void;
  inboxBadge: number;
}) {
  const moreActive = visibleItems(MORE_ITEMS, features).some((i) => isActive(pathname, i.href));
  const tab = TAB_ITEMS.findIndex((i) => isActive(pathname, i.href));
  const at = tab < 0 && moreActive ? TAB_ITEMS.length : tab;

  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-stroke bg-elev/95 backdrop-blur-xl lg:hidden">
      <div className="relative mx-auto flex max-w-md items-stretch px-1 pb-safe">
        {at >= 0 ? (
          // As wide as one tab, so moving it by its own width lands on the next.
          <span
            aria-hidden="true"
            className="absolute left-1 top-0 flex justify-center transition-transform duration-300 ease-out"
            style={{
              width: `calc((100% - 8px) / ${TAB_ITEMS.length + 1})`,
              transform: `translateX(${at * 100}%)`,
            }}
          >
            <span className="h-[3px] w-8 rounded-full bg-sunrise" />
          </span>
        ) : null}
        {TAB_ITEMS.map((item) => (
          <Tab
            key={item.href}
            item={item}
            pathname={pathname}
            badge={item.href === "/inbox" ? inboxBadge : 0}
          />
        ))}

        <button
          type="button"
          onClick={onMore}
          aria-label="More"
          className={cn(
            "flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 pt-2 text-[10.5px] font-medium transition-colors",
            moreActive ? "text-accent" : "text-faint",
          )}
        >
          <IconMore className="h-[21px] w-[21px]" />
          More
        </button>
      </div>
    </nav>
  );
}

function Tab({
  item,
  pathname,
  badge = 0,
}: {
  item: (typeof NAV_ITEMS)[number];
  pathname: string;
  badge?: number;
}) {
  const active = isActive(pathname, item.href);
  const { Icon } = item;
  return (
    <Link
      href={item.href}
      // The whole page, so the first tap needs no trip to the server.
      prefetch
      className={cn(
        "flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 pt-2 text-[10.5px] font-medium transition-colors",
        active ? "text-accent" : "text-faint",
      )}
    >
      <span className="relative">
        <Icon className="h-[21px] w-[21px]" />
        {badge > 0 ? (
          <span className="absolute -right-2 -top-1.5 grid min-w-[16px] place-items-center rounded-full bg-sunrise px-1 text-[10px] font-semibold leading-[16px] text-on-accent">
            {badge > 9 ? "9+" : badge}
          </span>
        ) : null}
      </span>
      {item.label}
    </Link>
  );
}

function MoreSheet({
  open,
  onClose,
  pathname,
  features,
}: {
  open: boolean;
  onClose: () => void;
  pathname: string;
  features?: FeatureSettings;
}) {
  const { theme, setTheme } = useTheme();
  return (
    <Sheet open={open} onClose={onClose} title="More">
      <div className="space-y-1 pb-2">
        {visibleItems(MORE_ITEMS, features).map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            prefetch
            onClick={onClose}
            className={cn(
              "flex min-h-[52px] items-center gap-3 rounded-2xl px-3 text-[15px] transition-colors",
              isActive(pathname, href) ? "bg-accent-soft text-accent" : "text-ink hover:bg-sunken",
            )}
          >
            <Icon className="h-5 w-5" />
            <span className="flex-1">{label}</span>
          </Link>
        ))}
        {features?.walkMode ? (
          <Link
            href="/voice"
            onClick={onClose}
            className="flex min-h-[52px] items-center gap-3 rounded-2xl px-3 text-[15px] text-ink transition-colors hover:bg-sunken"
          >
            <span className="grid h-5 w-5 place-items-center rounded-full bg-sunrise text-on-accent">
              <IconChat className="h-3 w-3" />
            </span>
            <span className="flex-1">Walk mode</span>
          </Link>
        ) : null}
      </div>

      <div className="mt-3 border-t border-stroke pt-4">
        <p className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">
          Appearance
        </p>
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
      </div>
    </Sheet>
  );
}

function PartnerBar({
  onSignOut,
  onEnablePush,
  pushWorking,
}: {
  onSignOut: () => void;
  /** Set while this device gets no alerts, also where it can't: a tap then says why. */
  onEnablePush?: () => void;
  pushWorking: boolean;
}) {
  // `resolved`, not `theme`: on "system" the page may already be dark.
  const { resolved, setTheme } = useTheme();
  const next = resolved === "dark" ? "light" : "dark";
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-stroke bg-elev/95 backdrop-blur-xl lg:hidden">
      <div className="mx-auto flex max-w-md items-center justify-between px-6 py-2.5 pb-safe">
        <span className="text-[13px] font-semibold tracking-tight text-ink">
          Done<span className="text-sunrise">X</span>
          {onEnablePush ? null : <span className="ml-2 font-normal text-muted">shared list</span>}
        </span>
        <div className="flex items-center gap-1">
          {onEnablePush ? (
            <button
              type="button"
              onClick={onEnablePush}
              disabled={pushWorking}
              className="flex min-h-[40px] items-center gap-1.5 rounded-full px-2 text-[13px] font-medium text-muted transition-colors hover:text-ink disabled:opacity-50"
            >
              <IconBell className="h-5 w-5" />
              Turn on alerts
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setTheme(next)}
            aria-label="Switch theme"
            className="grid h-10 w-10 place-items-center rounded-full text-muted transition-colors hover:text-ink"
          >
            {resolved === "dark" ? <IconSun className="h-5 w-5" /> : <IconMoon className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[40px] rounded-full px-3 text-[13px] font-medium text-muted transition-colors hover:text-ink"
          >
            Sign out
          </button>
        </div>
      </div>
    </nav>
  );
}

/** Cycles system → light → dark, labelled for whichever is active. */
function ThemeCycleButton({
  theme,
  setTheme,
}: {
  theme: "system" | "light" | "dark";
  setTheme: (t: "system" | "light" | "dark") => void;
}) {
  const next = theme === "system" ? "light" : theme === "light" ? "dark" : "system";
  const Icon = theme === "light" ? IconSun : theme === "dark" ? IconMoon : IconMonitor;
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={`Theme: ${theme}. Switch to ${next}`}
      title={`Theme: ${theme}`}
      className="flex min-h-[36px] items-center gap-2 rounded-xl px-2.5 text-[13px] capitalize text-muted transition-colors hover:bg-sunken hover:text-ink"
    >
      <Icon className="h-4 w-4" />
      {theme}
    </button>
  );
}

/** The partner's desktop chrome: one destination, so a top bar rather than a
 *  sidebar — the phone keeps its bottom bar. */
function PartnerTopBar({
  onSignOut,
  onEnablePush,
  pushWorking,
}: {
  onSignOut: () => void;
  onEnablePush?: () => void;
  pushWorking: boolean;
}) {
  const { theme, setTheme } = useTheme();
  return (
    <header className="sticky top-0 z-30 hidden border-b border-stroke bg-elev/95 backdrop-blur-xl lg:block">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-6">
        <Wordmark className="text-[19px]" />
        <span className="text-[14px] text-muted">shared list</span>
        <span className="flex-1" />
        {onEnablePush ? (
          <button
            type="button"
            onClick={onEnablePush}
            disabled={pushWorking}
            className="flex min-h-[36px] items-center gap-2 rounded-xl px-2.5 text-[13px] text-muted transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50"
          >
            <IconBell className="h-4 w-4" />
            Turn on alerts
          </button>
        ) : null}
        <ThemeCycleButton theme={theme} setTheme={setTheme} />
        <button
          type="button"
          onClick={onSignOut}
          className="flex min-h-[36px] items-center gap-2 rounded-xl px-2.5 text-[13px] text-muted transition-colors hover:bg-sunken hover:text-ink"
        >
          <IconLogout className="h-4 w-4" />
          Sign out
        </button>
      </div>
    </header>
  );
}
