import { TZDate } from "@date-fns/tz";
import { TodayView } from "@/components/today/TodayView";
import { settingsRepo } from "@/lib/db/repos";
import { greeting, longDateLine } from "@/lib/format";

/**
 * The top of the page as it reads right now, for the first paint: only the
 * server knows the time before the page's code runs. In the morning the
 * briefing leads, and placed late it would land above a list already on screen.
 */
export default function TodayPage() {
  const now = new TZDate(Date.now(), settingsRepo.getApp().tz);
  return (
    <TodayView
      opening={{ greeting: greeting(now), date: longDateLine(now), morning: now.getHours() < 12 }}
    />
  );
}
