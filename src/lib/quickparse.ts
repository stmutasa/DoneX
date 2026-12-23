/**
 * Natural-language quick-add parser.
 *
 * Pulls `#project`, `@tag`, `!priority` and repeats ("every friday") out of
 * free text, then reads a date and time from the rest with chrono-node, helped
 * by quickDates.ts. Whatever is left after that is the task title.
 */
import * as chrono from "chrono-node";
import { tzOffset } from "@date-fns/tz";
import type { Priority, RecurrenceRule, TaskDraft } from "@/lib/types";
import {
  DEADLINE,
  DEADLINE_LEAD_RE,
  DUE_BY_LEAD_RE,
  HAS_MOVED_RE,
  HELD,
  HIDDEN_DAY,
  HOLIDAY,
  ONE_DATE,
  hideNonDates,
  holidayKey,
  moreDates,
  nextDayOfMonth,
  overnight,
  re,
  spellOut,
} from "@/lib/quickDates";
import { COUNT, DAY_WORD, MONTH, NOUN, NOUN_NEXT_RE, PLURAL, WEEKDAY, extractRepeat } from "@/lib/quickRepeat";
import { AT_TIME_RE, PRIORITY_MAP, PRIORITY_RE, PROJECT_RE, TAG_RE, maskWords } from "@/lib/quickTokens";
import { firstOccurrenceKey, nextOccurrence } from "@/lib/recurrence";
import { addDaysToDateKey, dayOfMonthKey, isoFromLocal, localDateKey, localTimeKey, weekdayOfKey } from "@/lib/utils";

export interface QuickAddMatch {
  due?: string;
  project?: string;
  tags: string[];
  priority?: string;
  recurrence?: string;
}

export interface QuickAddResult {
  draft: TaskDraft;
  matchedText: QuickAddMatch;
}

type Found = chrono.ParsedResult;

/* ------------------------------------------------------------------ */
/* The words around a date                                             */
/* ------------------------------------------------------------------ */

const hasDay = (r: Found) => r.start.isCertain("day") || r.start.isCertain("weekday");
const isTimed = (r: Found) => r.start.isCertain("hour");
const isWeekday = ({ start }: Found) => start.isCertain("weekday") && !start.isCertain("day");
const endOf = (r: Found) => r.index + r.text.length;
/** Where its words end: chrono's "sat," takes the comma along. */
const wordsEnd = (r: Found) => r.index + r.text.replace(/[\s,]+$/, "").length;
/** Nothing but closing punctuation is left after a date. */
const CLOSING_RE = /^[\s.,;:!?)]*$/;

/** "stopping by saturday": a visit, not a deadline. */
const VISIT_BY_RE = /\b(?:com(?:e|es|ing)|came|stop(?:s|ping)?|swing(?:s|ing)?|drop(?:s|ping)?|pass(?:es|ing)?)\s+by\s+$/i;
/** The text the lead-in of a date `at` stands in. */
const leadOf = (text: string, at: number) => text.slice(0, at).replace(VISIT_BY_RE, (m) => "\uE002".repeat(m.length));
const isDueBy = (text: string, r: Found) => DUE_BY_LEAD_RE.test(leadOf(text, r.index)) || /\b(?:due|by)\b/i.test(r.text);
const isDeadline = (text: string, r: Found) =>
  isDueBy(text, r) || DEADLINE_LEAD_RE.test(leadOf(text, r.index)) || /^(?:before|until|till|within)\b/i.test(r.text);

const US_ZONES: Record<string, string> = { e: "America/New_York", c: "America/Chicago", m: "America/Denver", p: "America/Los_Angeles" };
/** The zone of "3pm PT". chrono only knows today's offset there. */
const usZone = (matched: string): string | undefined => US_ZONES[/(?:\d|[ap]\.?m\.?|noon|midnight)\s?\(?([ecmp])t\b/i.exec(matched)?.[1].toLowerCase() ?? ""];

/** What is done ahead of the day it is for: "print boarding pass 7pm for flight tomorrow". */
const AHEAD_RE = /^\s*(?:order|print|iron|marinate|wrap|pack|buy|bake|study|finish|clean|prep(?:are)?|defrost|thaw|charge)\b/i;
const LATER_ON_RE = /\bto\s+(?:arrive|be\s+(?:here|there|ready|delivered))\s|\bto\s+(?:arrive|book|confirm|reserve|(?:re)?schedule|set\s+up|plan|discuss|ask\s+about|cancel|cover)\s+$|\p{L}\s+(?:is|are)\s+$/iu;
/** Whether the day after `between` is another thing's than the hour before it. */
const isForLater = (text: string, between: string) => LATER_ON_RE.test(between) || (AHEAD_RE.test(text) && /\bfor\s+\S/i.test(between));

/** Whether `b`, later in the text, gives the time or the day that `a` left out. */
function completes(text: string, a: Found, b: Found): boolean {
  if ([a, b].some((r) => r.start.isCertain("timezoneOffset") && !usZone(r.text))) return false;
  const time = isTimed(b);
  if (time === isTimed(a) || hasDay(a) === hasDay(b)) return false;
  // "today for the show at 8pm": that time is the show's, not the task's.
  // So are those of "tomorrow, cvs closes at 9", "friday, no food after midnight",
  // "tomorrow they open at 8", "tomorrow, meeting is at 3" and "tomorrow field trip until 3".
  const between = text.slice(wordsEnd(a), b.index);
  // "Tomorrow send deck for the board by 5pm" is due then.
  const others = between.replace(isDueBy(text, b) ? /\bfor\b/gi : OWN_HOUR_RE, "");
  if (time ? OTHERS_HOUR_RE.test(others) : /\b(?:for|of)\s+$/i.test(between)) return false;
  // "buy flowers saturday, dinner at the Kims at 7", but not "vet friday, appointment at 3"
  if (time && NEXT_HELD_RE.test(between) && /\S/.test(text.slice(0, a.index)) && !HELD_RE.test(text.slice(0, a.index))) return false;
  if (time && /\p{L}\s+(?:until|till)\b/iu.test(between + b.text.replace(/\d.*/s, ""))) return false;
  if (time && /\p{L}\s+(?:is|are)\s+$/iu.test(between) && !EVENT_RE.test(text.slice(0, a.index))) return false;
  if (!time && isForLater(text, between)) return false;
  // "text jo at 5 report due friday"
  if (!time && isDueBy(text, b) && /\p{L}/u.test(between.slice(0, between.length - leadIn(text, b).length))) return false;
  const after = text.slice(endOf(b));
  // "jan 5 around 2pm call Jo", "tomorrow by noon call bank"
  if (!NOUN_NEXT_RE.test(after) || (time && /^[\s,:–-]*(?:(?:around|about|by)\s+)?$/i.test(between))) return true;
  // "3pm dentist friday bring insurance card", but not "5pm prep friday lunch"
  if (!time) return /^\s*$/.test(text.slice(0, a.index)) && HELD_RE.test(between) && !NAMED_BY_RE.test(after);
  // "tomorrow print the 3pm slides" and "friday prep 2pm meeting" name something
  // by it, "wed vet 9am bring stool sample" does not.
  return /^at\b/i.test(b.text) || !(NAMED_BY_LEAD_RE.test(between) || NAMED_BY_RE.test(after));
}
const HELD_TOO = String.raw`(?:${HELD}|dentist|orthodontist|doctor|dr|vet|pediatrician|checkup|haircut|recital|party|playdate|concert|breakfast|brunch)`;
const HELD_RE = re(String.raw`\b${HELD_TOO}\s+$`);
const NEXT_HELD_RE = re(String.raw`^\s*,\s*(?:(?:the|my|our|his|her)\s+)?${HELD_TOO}\b`);
/** An hour after "for the show", "they open", "before the party" and ", mom comes" is that thing's. */
const OTHERS_HOUR_RE =
  /\bfor\b|\b(?:clos|open)(?:es?|s|ing)?\s+$|\b(?:no|not|nothing|they|s?he)\b|\bbefore\s+(?:the|my|our|his|her|their)\s|\bon\s+(?:the|my)\s+way\s+to\b|,\s*(?!(?:starts?|begins?|leaves?|lands?|arrives?|gets?)\s)\S.*\b(?:com(?:es?|ing)|arriv(?:es?|ing)|lands?|gets?\s+(?:here|in)|leaves?|starts?|begins?)\s+$/i;
/** "tomorrow dentist for noah at 2pm", "friday leave for the airport at 6" */
const OWN_HOUR_RE = re(String.raw`\b(?:${HELD_TOO}|leav(?:e|ing)|head(?:ing)?(?:\s+out)?|depart(?:ing)?)\s+for\s+(?!(?:(?:the|an?|my|our|his|her)\s+)?(?:\S+\s+)?${HELD_TOO}\b)`);
const NAMED_BY_LEAD_RE = /(?:\b(?:the|an?|my|our|your|his|her|their|this|that|to|of)|['’]s)\s+$/i;
const NAMED_BY_RE = re(
  String.raw`^\s+(?:${HELD}|calls?|slides?|deck|showing|bus|reservations?|res|slot|stand-?up|emails?|news|showtime|deadline|delivery|pickup|tour|workshop|webinar|zoom|mass|start|time|agenda|notes)\b`,
);

/**
 * The day said after another time, which goes for both: "leave at 5am for 8am
 * flight friday", "dinner at 6 or 6:30 friday". In "friday at 3" the day has a
 * time of its own.
 */
const laterDay = (text: string, later: Found[], from: number) =>
  later.find(
    (r) =>
      hasDay(r) &&
      (isTimed(r) || !isForLater(text, text.slice(from, r.index))) &&
      (!isTimed(r) || /^(?:at\s+)?\d{1,2}(?![\d/]|(?:st|nd|rd|th)\b)/i.test(r.text)) &&
      !isDueBy(text, r) &&
      !/\b(?:for|of|from|since|until|till|before|after)\s+(?:the\s+)?$/i.test(text.slice(0, r.index)) &&
      !NOUN_NEXT_RE.test(text.slice(endOf(r))),
  );

/** The words that only lead into a date, and go with it: "meet on nov 5", "meds at noon". */
function leadIn(text: string, r: Found): string {
  const [before, after] = [leadOf(text, r.index), text.slice(endOf(r))];
  const names = NOUN_NEXT_RE.test(after);
  const leads = [
    DEADLINE,
    String.raw`(?:starting|beginning|from|as\s+of)(?:\s+(?:on|in))?|(?:(?:for|anytime|sometime)\s+)?after|later|anytime|sometime(?:\s+in)?|first\s+thing|(?:(?:for|by)\s+)?(?:the\s+)?(?:week(?:end)?|month|day|morning|afternoon|evening|night)\s+of(?:\s+the)?`,
  ];
  if (/^(?:morning|afternoon|evening|night|noon|midnight)\b/i.test(r.text)) leads.push(String.raw`(?:first\s+thing\s+)?in\s+the|(?:at\s+)?(?:about|around)|at`);
  else if (/^(?:the\s+)?weekend\b/i.test(r.text)) leads.push(String.raw`(?:on|over|during)(?:\s+the)?`);
  // "around 5pm", "around 2pm jan 5", but not "ask about 5pm slot"
  else if (isTimed(r) && (!hasDay(r) || /^\d{1,2}(?::\d\d|\s?[ap]\.?m)/i.test(r.text))) leads.push(String.raw`(?:at\s+)?(?:${names ? "" : "about|"}around)`);
  else if (re(String.raw`^(?:\d|${MONTH}\b)`).test(r.text)) {
    leads.push(String.raw`on(?:\s+the)?`);
    // "Plan trip in march", but "check in dec 23".
    if (r.start.isCertain("month") && !r.start.isCertain("day")) leads.push("in");
    // "Before the 1st of june call Jo", but "prep before the 4th of july party".
    if (!names || /^\s*\p{L}+\s+the\s+$/iu.test(before)) leads.push(String.raw`(?:${DEADLINE})\s+the`);
  }
  // "order the third saturday", "the 1st of march call Jo"
  if (!names || (/^\s*the\s+$/i.test(before) && /^\d/.test(r.text))) leads.push(String.raw`(?:on\s+)?the`);
  // "set a reminder for 7am to take pills"
  if (CLOSING_RE.test(after) || /^\s+to\s+\p{L}/iu.test(after) || /^\s*for\s+$/i.test(before)) leads.push("for");
  // "the party is friday"
  if (CLOSING_RE.test(after) && /\S\s+(?:is|are)\s+$/i.test(before)) leads.push("is|are");
  return re(String.raw`\b(?:${leads.join("|")})\s+$`).exec(before)?.[0] ?? "";
}

/** `text` without the words from `start` to `end`, or what only held them: "(friday at 5)". */
function cut(text: string, start: number, end: number): string {
  let before = text.slice(0, start);
  let after = text.slice(end);
  // "movie sat night?" still asks.
  if (CLOSING_RE.test(after)) return after.includes("?") ? `${before.trimEnd()}?` : before;
  if (/^\s*\)/.test(after) && (text[start] === "(" || /\(\s*$/.test(before))) {
    before = before.replace(/\(\s*$/, "");
    after = after.replace(/^\s*\)/, "");
  }
  return `${before} ${after}`;
}

/** "after thursday class text Jen" */
const EVENT_NEXT_RE = re(String.raw`^\s+(?:${HELD}|party|rehearsal|exam|test|trip)\b`);
/** "taco tuesday" */
const NAMED_DAY_RE = /\btaco\s+$/i;
/** The day before the hour of "friday by 5pm call jo", which is cut from the title as well. */
const DAY_ALONE_RE = re(String.raw`^\s*(?:(?:on|by|due)\s+)?(?:(?:(?:this|next)\s+)?${DAY_WORD}(?:,?\s+${ONE_DATE})?|${ONE_DATE}|the\s+\d{1,2}(?:st|nd|rd|th))\s*[,:–-]?\s*$`);
/** "farmers market sat/sun", "free jan 5 or 6", "on sale thru sat": half of it would make no sense. */
const PAIRED_RE = re(String.raw`^\s*(?:[/&+]|(?:and|or|thru|through|to)\b)\s*(?:${WEEKDAY}\b|\d{1,2}(?:st|nd|rd|th)?\b(?!\s*(?!${DAY_WORD}\b)\p{L}))`);

function cutDate(text: string, r: Found): string {
  const lead = leadIn(text, r);
  const start = r.index - lead.length;
  const after = text.slice(endOf(r));
  const before = text.slice(0, start);
  // "Tomorrow's lunch", "the friday meeting", "taco tuesday" and "before
  // saturday party" are names, so their words stay. So do those of a repeat no
  // rule can hold: "last friday of every month".
  const leadsOn = /\bthe\s+$/i.test(before) || (/\S/.test(before) && !DAY_ALONE_RE.test(before) && /^(?:by|before|after)\b/i.test(lead)) || (/^after\b/i.test(lead) && EVENT_NEXT_RE.test(after));
  const paired = PAIRED_RE.test(after) || /\b(?:thru|through)\s+$/i.test(before);
  const named = /^['’]s\b/i.test(after) || NAMED_DAY_RE.test(before) || (/^sunday$/i.test(r.text) && /^\s+school\b/i.test(after)) || (leadsOn && NOUN_NEXT_RE.test(after));
  return named || paired || /\bevery\b/i.test(r.text) ? text : cut(text, start, endOf(r));
}

/** How many words `a` and `b` each go on from `i` and `j` until they are alike again. */
function apart(a: string[], i: number, b: string[], j: number): [number, number] {
  for (let span = 1; span < 12; span++) {
    for (let n = 0; n <= span; n++) {
      if (a[i + n] !== undefined && a[i + n] === b[j + span - n]) return [n, span - n];
    }
  }
  return [a.length - i, b.length - j];
}

/**
 * `title` with its words as they were `typed`, where the reader's spelling is
 * left in it: "work fri 9-5 and sat 10-2" was read as "9:00-5:00".
 */
function asTyped(title: string, typed: string, spelled: string): string {
  if (title === cleanTitle(spelled)) return cleanTitle(typed);
  const [from, to] = [typed.split(" "), spelled.split(" ")];
  let kept = ` ${title} `;
  let [i, j] = [0, 0];
  for (; i < from.length && j < to.length; i++, j++) {
    if (from[i] === to[j]) continue;
    const [was, is] = apart(from, i, to, j);
    // With the next word too, which is alike again.
    const [old, now] = [from.slice(i, i + was + 1).join(" "), to.slice(j, j + is + 1).join(" ")];
    if (old && now && !` ${typed} `.includes(` ${now} `)) kept = kept.replace(` ${now} `, () => ` ${old} `);
    i += was;
    j += is;
  }
  // What is only in the spelling: "monthly on the 2nd tuesday of every month".
  const added = ` ${to.slice(j).join(" ")} `;
  if (j < to.length && kept.endsWith(added)) kept = kept.slice(0, -added.length);
  return kept.trim();
}

function cleanTitle(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/(?:\s+[-–—])?\s*,(?:\s*,)*/g, ",")
    // What held the date: "friday: …", "… - 5pm", "… (5pm)".
    .replace(/^[,:\s]+/, "")
    .replace(/^[-–—]\s+/, "")
    .replace(/[,:\s]+$/, "")
    .replace(/\s+[-–—@(]$/, "");
}

/* ------------------------------------------------------------------ */
/* Which day and hour the words mean                                   */
/* ------------------------------------------------------------------ */

/** Words for the part of the day that say when. */
const PART_RE = /\b(?:(mornings?)|(afternoons?)|(?:to)?ni(?:ght|te)s?|evenings?|nightly)\b/i;
const MORNING_RE = /\b(?:mornings?|breakfast|sunrise|(?:before|b4)\s+(?:work|school))\b/i;
/** "early flight fri at 6", but not "leave work early at 4" */
const EARLY_RE = /\bearly\s+(?:flight|train|bus|ferry|shift|start|call|meeting|mtg|class|practice|workout|gym|run|swim|yoga|tee)\b|\bopening\s+shift\b/i;
const LATE_RE = /\blate\s+(?:flight|train|shift|call|meeting|mtg|show|movie|dinner|game)\b|\bclosing\s+shift\b/i;
/** "Leave at 5 for our 7am flight" and "yoga at 6 then 8am mtg" go on to a later hour of the same morning. */
const AM_NEXT_RE = /\b(?:for|then|lands|arrives)\b[^,;]*?\b(\d{1,2})(?::\d\d)?\s?a\.?m\b/i;
const DAYS_RE = re(String.raw`\b${DAY_WORD}\b`, "giu");
function goesOnInMorning(text: string, hour: number): boolean {
  const next = Number(AM_NEXT_RE.exec(text)?.[1]);
  return next > hour && next <= hour + 4 && (text.match(DAYS_RE) ?? []).length < 2;
}
/** Words that go on about an event, where any other makes a name of it: "movie night every friday", "party is saturday". */
const GOES_ON = String.raw`\s+(?:every|each|first|second|third|fourth|last|downtown|uptown|daily|nightly|(?:bi-?)?weekly|monthly|is|are|was|starts?|begins?|moved|(?:sun|mon|tues|wednes|thurs|fri|satur)days|${HOLIDAY})`;
/** "dinner rolls" are no dinner, and "night cream" is for no night. */
const EVENT_RE = re(
  String.raw`\b(?:dinner|supper|drinks|party|concert|movies?|gala|prom|theat(?:er|re)|cocktails|poker|trivia|karaoke|jazz|gig|book\s+club|comedy(?:\s+(?:show|club|cellar))?|(?:broadway|magic|talent)\s+show|opera|pizza(?:\s+delivery)?|sushi|take-?out|happy\s+hour|fireworks|(?:ni(?:ght|te)s?|evenings?)(?:\s+(?:shift|class|out|service|walk|run))?)\b(?!(?!${GOES_ON})${NOUN})|\b(?:date|hang(?:ing)?(?:\s?out)?|bars?)\s+w(?:ith)?\b|^\s*show\b(?!${NOUN})`,
);
/** A school's are in the morning from 8 on, and a child's from 9: "class party friday 9:30". */
const SCHOOL_RE = /\b(?:school|field\s+trip|kindergarten|pre-?k|preschool|day\s?care|class(?:room)?|grade|publishing)\b/i;
const KIDS_RE = /\b(?:kids?|b(?:irth)?day\s+party|trampoline|(?:winter|spring|fall|holiday|christmas)\s+concert)\b/i;
/** "date night saturday at 10" */
const NIGHT_RE = re(String.raw`\b(?:ni(?:ght|te)s?|evenings?)\b(?!(?!${GOES_ON})${NOUN})`);
/** "call theater", "defrost chicken for dinner", "order cake for party": done by day, whatever they are for. */
const ERRAND_RE =
  /^\s*(?:(?:remind\s+me|remember|need|have|don['’]?t\s+forget)\s+to\s+)?(?:(?:call|text|email|ask|rsvp|pay|groceries|haircut|buy|return|cancel|clean|put|defrost|thaw|marinate|(?:start\s+)?prep(?:ping)?|pack|plan|set\s+up|book(?!\s+club)|find|shop|print|hair|nails|makeup|take\s+(?:chicken|turkey|meat|steaks?|roast|ham|beef|pork|fish))\b|bring\s+drinks\s+for\b(?!.*\b(?:party|dinner|concert)\b)|(?:get|grab|make|bring|bake|order|start|take\s+out|vacuum|mow|sweep|costco|tickets|(?:turkey|chicken|roast|ham|brisket)\s+in|pick\s+up|drop\s+off|wrap|decorate|iron|wash|finish|practice|rehearse)\s+(?!(?:dinner|supper|drinks|pizza|sushi|take-?out)\b)(?:.*\b(?:for|about|before|after|from(?!\s+(?:(?:the|a|an|her|his|their)\s+)?(?:party(?!\s+city)|dinner|movies?|concert|prom|recital|dance)\b))\s)|(?:get|grab|order|pick\s+up)\s+morning\b)/i;
const isEvent = (text: string) => EVENT_RE.test(text) && !ERRAND_RE.test(text);
/** At 7 these are the evening's too. At 8 a game or a recital may be the morning's. */
const SEVEN_RE =
  /\b(?:games?|sitter|babysit\w*|rehearsal|pt[ao]|hoa|scouts?|troop|choir|bbq|cookout|potluck|bingo|musical|recital|ballet|wedding|open\s+house|school\s+(?:play|dance|board|auction))\b/i;
/** Who is only there by day, so "call dentist at 8" is no call for tonight. */
const BY_DAY_RE =
  /\b(?:sync|sprint|scrum|stand-?up|retro|webinar|1[:-]1|phone\s+screen|clients?|accountant|lawyer|attorney|landlord|realtor|jury\s+duty|(?:call|email|meet(?:ing)?|with|w\/?)\s+hr|drop(?:\s+off)?\s+(?:the\s+)?car|clock\s+in|slow\s+cooker|crock\s?pot|cable\s+guy|gas\s+man|handyman|painters?|movers?|exterminator|(?:sofa|couch|fridge|furniture|mattress|washer|dryer|appliance)\s+delivery|(?:yard|garage|bake|estate|rummage)\s+sale|farmers?\s+market|(?:swim|track)\s+meet|train|ferry|shuttle|flight|dentist|orthodontist|doctor|dr|vet|pediatrician|clinic|hospital|labs?|blood\s?work|bank|dmv|post\s+office|day\s?care|preschool|camp|principal|insurance|bus|court|appt|appointment|interview|haircut|barber|salon|mass|plumber|electrician|contractor|cleaners?|mechanic|oil\s+change|hvac|drop\s(?:.*\bschool|(?:off\s+)?(?:the\s+)?kids))\b|\bwork\b(?!\s?-?out)/i;
/** Who may be there on some evenings: "meeting monday 7" doesn't say which half it is. */
const MOSTLY_BY_DAY_RE = /\b(?:training|school|teacher|office|meeting|mtg|church|soccer|t-?ball|gymnastics|swim|lessons?|cleaning\s+lady|delivery|groomer|mammogram|test|exam|check-?up|inspection|brunch)\b/i;
const ALARM_RE = /\b(?:wake|awake|get\s+up|(?:set|my)\s+(?:(?:an?|the|my)\s+)?alarms?)\b|(?:^\s*|\bbe\s+|,\s*)up\s+(?:by|at)\b|(?:^|,)\s*alarm\b(?!\s+(?:company|guy|system|clock|code)\b)/i;
const BED_RE = /\b(?:(?:in|to|kids)\s+bed(?!\s+bath)|lights\s+out|bedtime|asleep)\b|^\s*bed\s+(?:by|at|before)\b/i;
/** What a title that is about a dinner starts with. "Call about a dinner reservation" is an errand. */
const DINNER_RE = /^\s*(?:dinner|supper)\b(?!\s+(?:rolls?|napkins?|plates?|dishes|ideas?|menu|recipes?|table|ingredients|groceries|shopping|prep|jacket|kits?|boxe?s?)\b)/i;
const TABLE_RE = re(
  // "Make dinner res tomorrow at 9" is when to call, "make reservation for friday at 8" is not.
  String.raw`^\s*(?:(?:make|book|get|reserve)(?=.*\sfor\s)\s+(?:an?\s+)?)?(?:\S+\s+)?(?:(?:reservations?|res|rez|resy)\b(?!${NOUN})|table\s+for\s+${COUNT}\b)(?!.*\b(?:opens?|courts?|golf|tee|camp\w*)\b)|^\s*(?!(?:make|book|get|reserve|call|cancel|change|confirm|check|move|ask|text|email|find|look|need|see|update)\b)(?:\S+\s+){2,4}(?:reservations?|res|rez|resy)\b(?!${NOUN})(?!.*\b(?:opens?|courts?|golf|tee|camp\w*)\b)`,
);
/** "store open until 9", "sitter till 11", but not "nanny can't come until 9:30" */
const UNTIL_RE = /\b(?:until|till)\s+(?:[7-9]|1[01])\b/i;
const NOT_UNTIL_RE = /\b(?:not?|nothing|never|can['’]?t|cannot|(?:do|does|is|are|wo)n['’]?t|delay(?:ed)?|sleep(?:ing)?|closed|fast(?:ing)?|free|wait)\b/i;

/** "book dinner for saturday at 7" */
const BOOKED_RE = re(String.raw`^\s*(?:(?:make|book|get|reserve)\s+(?:an?\s+)?)?(?:table|dinner|supper)\s+for\s+(?:(?:this|next)\s+)?${DAY_WORD}\b`);

/**
 * chrono reads a bare "at 3" as 3 in the morning, which nobody means: 1 to 6
 * is the afternoon. A later hour is the morning, unless the words say
 * otherwise, or 7 to 9 is gone and the evening's is still ahead (`tonight`).
 * `said` is what was read as the date and the repeat, `title` the input without.
 */
function isAfternoon(input: string, title: string, said: string, hour: number, tonight: boolean): boolean {
  const part = PART_RE.exec(said) ?? /\b(?:in\s+the|at)\s+(?:(morning)|afternoon|evening|night)\b/i.exec(input);
  if (part) return !part[1];
  const errand = ERRAND_RE.test(input);
  const event = isEvent(input);
  if (tonight && event) return true;
  if ((hour >= 4 && (ALARM_RE.test(input) || EARLY_RE.test(input) || (!event && goesOnInMorning(input, hour)))) || (hour >= 5 && MORNING_RE.test(input) && !errand)) return false;
  if (LATE_RE.test(input)) return true;
  if (hour >= 9 && /\b(?:lunch|brunch)\b/i.test(input)) return false;
  if (hour <= 6 || DINNER_RE.test(title) || BED_RE.test(input) || (NIGHT_RE.test(input) && !errand)) return true;
  if (hour === 7 && SEVEN_RE.test(input)) return true;
  if (UNTIL_RE.test(input)) return !NOT_UNTIL_RE.test(input) && (hour <= 9 || event || /\b(?:open|dance)\b|sit(?:ter|ting)\b/i.test(input));
  tonight &&= !BY_DAY_RE.test(input) && !MOSTLY_BY_DAY_RE.test(input);
  // "call jo today at 10", said in the afternoon
  if (tonight && /\btoday\b/i.test(said)) return true;
  return hour <= 9 && (tonight || (event && !(hour >= 8 && SCHOOL_RE.test(input)) && !(hour === 9 && KIDS_RE.test(input))) || TABLE_RE.test(title) || BOOKED_RE.test(input));
}

/** Whether `text` says which `hour` a bare one is: "movie friday 7" does, "gym monday 7" doesn't. */
const tellsHalf = (text: string, hour: number) =>
  hour < 7 || hour > 8 || (hour === 7 && SEVEN_RE.test(text)) || isEvent(text) ||
  [PART_RE, MORNING_RE, EARLY_RE, LATE_RE, BY_DAY_RE, ALARM_RE, BED_RE, DINNER_RE, TABLE_RE, BOOKED_RE].some((r) => r.test(text));

/** The next day the words can mean once `key` has gone, or `key` when they left no room. `by` is for a deadline. */
function comingDay(s: chrono.ParsedComponents, key: string, today: string, timed: boolean, by = false): string {
  const tomorrow = addDaysToDateKey(today, 1);
  if (s.isCertain("weekday") && !s.isCertain("day")) return addDaysToDateKey(key, 7);
  if (s.isCertain("day") && !s.isCertain("month")) {
    return nextDayOfMonth(s.get("day") ?? 1, tomorrow);
  }
  // "this month", or "in october" typed in October: already under way, and
  // chrono dates it from its first day.
  const underWay = s.isCertain("year") || !s.isCertain("month") || key.slice(0, 7) === today.slice(0, 7);
  // "Save 5k by december", typed in December, has until its end.
  if (!timed && !s.isCertain("day") && underWay) return by && s.isCertain("month") ? dayOfMonthKey(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 31) : today;
  if (s.isCertain("month") && !s.isCertain("year")) return `${Number(key.slice(0, 4)) + 1}${key.slice(4)}`;
  return s.isCertain("day") ? key : tomorrow;
}

const SPAN_RE = re(String.raw`\b(?:${COUNT}|few|couple\s+of)\s+(?:day|week|month|year)s?$`);

interface Due {
  dueAt: string;
  allDay: boolean;
  dueKind?: "by";
  /** the words it was read from */
  matched: string;
  /** the text without them */
  rest: string;
}

const keyOf = (s: chrono.ParsedComponents) =>
  [s.get("year"), s.get("month"), s.get("day")].map((n) => String(n).padStart(2, "0")).join("-");

/** "move", "ask Jo to switch": the verb, not "oil change" or "push-ups". */
const MOVE_RE = re(
  String.raw`(?:^|\b(?:to|and|then|or|please|week(?:end)?|month|${DAY_WORD})\s|[,;:])\s*(?:move|reschedule|change|switch|push|postpone|bump|extend)\b(?!\s?-?\s?ups?\b)`,
);

/** The days of what repeats, where they are not the task's: "sign up for ballet mondays at 4", "register for soccer sat mornings". */
const HABIT_RE = re(String.raw`(?:^|\b(?!ruby\s)\S+\s+)(?:${PLURAL}|${WEEKDAY}\s+(?:mornings|afternoons|evenings|nights))(?:\s+(?:at|from|around))?\b`);

/** "about …", "that the meeting is at 3pm", but not "at that new bar". */
const SUBJECT_RE = /\b(?:about|re(?!-)|regarding|whether|that(?=\s+(?:the|we|our|my|his|her|their|s?he|they|it|i|you|there)\b|.*\s(?:is|are|will|has|have|starts?)\b))\b/i;
/** "sweater bought 12/10", "the email from dec 15" */
const PAST_LEAD_RE = /\b(?:from|for|ending|ended|(?:bought|purchased|ordered|sent|shipped|mailed|returned|received|delivered|paid|placed|submitted|filed|dated)(?:\s+on)?)\s+$/i;

/** "Expense report november" and "close out november", said in December, are about the month. */
const BOOKS_RE = /\b(?:reports?|expenses?|reconcile|close\s+out|books|bookkeeping|payroll|invoices?|statements?|timesheets?|receipts|bills?|rent)\b/i;

/** What says nothing more beside a date: "report jan 8 eod". */
const END_ONLY_RE = /^(?:(?:at\s+)?(?:the\s+)?end\s+of\s+(?:the\s+)?(?:(?:work\s?)?day|week|month)|(?:close|end)\s+of\s+business|eo[dwm]|[ce]ob)$/i;
const DAY_END_ONLY_RE = /\b(?:day|business|eod|[ce]ob)$/i;

/** A day, but not today. */
const OTHER_DAY_RE = re(String.raw`\b(?:(?!today\b|tonight\b)${DAY_WORD}s?|${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}/\d{1,2})\b`);

/** The dates in the text that can say when the task is due, in order. `input` is the text with its repeat. */
function readDates(text: string, input: string, tz: string, now: Date, repeats: boolean): Found[] {
  const today = localDateKey(now, tz);
  const reader = chrono.casual.clone();
  reader.parsers.push(...moreDates(today, (hour) => OTHER_DAY_RE.test(input) && !tellsHalf(input, hour)));
  reader.refiners.unshift(overnight);
  // chrono's own forwardDate compares against a clock shifted into tz, so in a
  // process running in UTC a time a few hours gone stayed "today". Dates are
  // moved forward by comingDay instead, on the real instant.
  // "Gym every day but sunday" leaves out a day.
  const seen = hideNonDates(repeats ? text.replace(/\bbut\b/gi, "not") : text);
  let dates: Found[] = reader.parse(seen, { instant: now, timezone: tzOffset(tz, now) }, { forwardDate: false });
  // chrono puts the friday of "friday night until 1am" on a saturday.
  for (const { start } of dates.filter(isWeekday)) {
    const off = (weekdayOfKey(keyOf(start)) - (start.get("weekday") ?? 0) + 7) % 7;
    const [year, month, day] = addDaysToDateKey(keyOf(start), -off).split("-").map(Number);
    if (off) (start as chrono.ParsingComponents).imply("day", day).imply("month", month).imply("year", year);
  }
  // "email team re thurs mtg at 2": a lone hour after a day that isn't the task's isn't either.
  if (!dates.some(hasDay)) dates = dates.filter((r) => !seen.slice(0, r.index).includes(HIDDEN_DAY));
  const before = (r: Found) => text.slice(0, r.index);
  // "report friday eow" is due that day.
  const touch = (a: Found | undefined, b: Found | undefined) => !!a && !!b && /^\s*(?:,|on|by|at)?\s*$/i.test(text.slice(endOf(a), b.index));
  dates = dates.filter((r, i) => {
    const beside = [touch(dates[i - 1], r) && dates[i - 1], touch(r, dates[i + 1]) && dates[i + 1]];
    return !END_ONLY_RE.test(r.text) || DAY_END_ONLY_RE.test(r.text) || !beside.some((d) => d && (d.start.isCertain("day") || (hasDay(d) && keyOf(d.start) === keyOf(r.start))));
  });
  // "every monday until june 1": when it stops, which a rule cannot hold.
  if (repeats) dates = dates.filter((r) => !/\b(?:until|till|through|thru)\s+(?:the\s+)?$/i.test(before(r)) && !/^(?:until|till)/i.test(r.text));
  const habit = !repeats && HABIT_RE.exec(text);
  if (habit) dates = dates.filter((r) => r.index < habit.index || r.index > habit.index + habit[0].length + 1);
  // "remind Jo tomorrow that the meeting is at 3pm": what comes after is the
  // subject's own date.
  const subject = text.search(SUBJECT_RE);
  const early = dates.filter((r) => r.index < subject);
  if (early.length) dates = early;
  // "reschedule dentist from friday to monday", "move friday dentist to monday":
  // those days are the dentist's, not the task's. "By friday" still is.
  const verb = MOVE_RE.exec(text);
  const from = verb ? verb.index + verb[0].length : text.length;
  if (dates.some((r) => r.index >= from && /\b(?:to|from)\s+$/i.test(before(r)))) dates = dates.filter((r) => r.index < from || isDueBy(text, r));
  // "pay daycare for january tomorrow"
  const isMonth = ({ start }: Found) => start.isCertain("month") && !start.isCertain("day");
  if (dates.some((r) => hasDay(r))) dates = dates.filter((r) => !isMonth(r) || !/\b(?:for|of)\s+$/i.test(before(r)));
  // "reply to the email from dec 15", "pay dec 1 invoice", "send invoice for
  // november": a day or month just gone is what the task is about, not when.
  return dates.filter((r) => {
    const key = keyOf(r.start);
    if (!r.start.isCertain("month") || key >= today) return true;
    const justGone = r.start.isCertain("year") ? !r.start.isCertain("day") : key >= addDaysToDateKey(today, -92);
    const names = !/^\s*(?:on\s+)?$|\bin\s+$/i.test(before(r)) && NOUN_NEXT_RE.test(text.slice(endOf(r)));
    // "expense report dec 14-18" and "timesheet 12/14-12/27" name what is over or under way,
    // "swim tuesdays jan 5 - feb 23" says how long to repeat it.
    const over = !!r.end?.isCertain("day") && keyOf(r.end) !== key && (!repeats || keyOf(r.end) < today);
    const period = r.start.isCertain("day") ? over : BOOKS_RE.test(text) && re(String.raw`\b${MONTH}\b`).test(r.text);
    return !justGone || !(names || period || PAST_LEAD_RE.test(before(r)));
  });
}

/** Something else to do begins before the last "by": ", submit timesheet by ". */
const newClause = (between: string) =>
  /[,;.!?]\s+\S*\p{L}.*\p{L}/u.test(between.slice(0, Math.max(0, between.lastIndexOf(" by "), between.lastIndexOf(" due "))));

/** The "eod" of "friday submit timesheet by eod", which is that day's end and not today's. */
const endOfOther = (text: string, dates: Found[]) =>
  dates.find(
    (end, i) =>
      END_ONLY_RE.test(end.text) && DAY_END_ONLY_RE.test(end.text) &&
      dates.some((day, j) => {
        const between = j < i ? text.slice(wordsEnd(day), end.index) : text.slice(endOf(end), day.index);
        if (i === j || !hasDay(day) || isTimed(day) || END_ONLY_RE.test(day.text)) return false;
        if (j > i) return /^[\s,]*(?:on\s+)?$/i.test(between);
        const starts = /^\s*(?:on\s+)?$/i.test(text.slice(0, day.index));
        return starts || (!newClause(between) && !OTHERS_DAY_RE.test(text.slice(0, day.index)) && !NOUN_NEXT_RE.test(text.slice(endOf(day))));
      }),
  );

/** The day a date without a year means, seen from today. */
const dayAhead = ({ start }: Found, today: string) =>
  keyOf(start) < today ? comingDay(start, keyOf(start), today, false) : keyOf(start);

const OTHERS_DAY_RE = /\b(?:for|by|due|before|until|till|from|to|of|about|re|since|last)\s+(?:the\s+)?$/i;
/** Between two days that are not one: "buy gift saturday for party on jan 9", "half friday half jan 8". */
const TWO_DAYS_RE = re(String.raw`[,;.!?](?=\s)|\bhalf\b|\bfor\s+(?:\S+\s+){0,3}?(?:${HELD_TOO}|trip|wedding|exam|test|rehearsal)\b`);
/**
 * "Sat party at joes jan 16", "dentist tues 3:45pm 1/5" and "swim tues thurs jan 5" say one day
 * twice: as the first of `days`, which may have the hour, and as a date.
 */
function saidTwice(text: string, dates: Found[], today: string): { days: Found[]; date: Found } | undefined {
  const free = dates.filter((r) => !OTHERS_DAY_RE.test(text.slice(0, r.index)));
  for (const date of free.filter((r) => r.start.isCertain("day") && re(String.raw`\d/\d|\b${MONTH}\b`).test(r.text))) {
    const day = weekdayOfKey(dayAhead(date, today));
    const weekday = free.find((r) => {
      if (!isWeekday(r) || r.start.get("weekday") !== day || (isTimed(r) && isTimed(date))) return false;
      const [a, b] = r.index < date.index ? [r, date] : [date, r];
      const between = text.slice(wordsEnd(a), b.index);
      if (/^[\s,]*(?:(?:starting|beginning)(?:\s+on)?\s+)?$/i.test(between)) return true;
      // "sat prep for" and "jan 16 party" may name something by its day.
      if (NOUN_NEXT_RE.test(text.slice(endOf(b)))) return false;
      return a === r ? !TWO_DAYS_RE.test(between) && !NEXT_LEG_RE.test(between) : /^\s*(?:on\s+)?$/i.test(text.slice(0, a.index)) && !/[,;.!?](?=\s)/.test(between);
    });
    const days = weekday && dates.map((_, i) => listFrom(text, dates.slice(i))).find((list) => list.includes(weekday));
    if (days) return { days: days.filter((r) => r !== date), date };
  }
  return undefined;
}

/** "pack tonight, uber at 5am", "email Jo tomorrow morning, meeting at 3": an `hour` outside the part of the day that was said. */
function isOutside(text: string, day: Found, hour: Found): boolean {
  const part = PART_RE.exec(day.text);
  if (!part || !hasDay(day) || isTimed(day) || isForLater(text, text.slice(endOf(hour), day.index))) return false;
  const h = hour.start.get("hour") ?? 0;
  const between = text.slice(endOf(day), hour.index);
  const bare = /\d/.test(hour.text) && !hour.start.isCertain("meridiem") && !hour.end?.isCertain("meridiem");
  // "clean tomorrow morning, guests come at 5"
  if (part[1]) return bare ? h < (between.includes(",") ? 7 : 5) || h > 11 || isEvent(between) : h > 11;
  if (part[2]) return bare ? h > 6 && h < 12 : h < 12 || h > 18;
  // "pack tonight, flight at 7", but not "tonight flight at 7" or "meet jo tonight at the train at 7"
  const next = /\S/.test(text.slice(0, day.index)) ? /^[\s,]*(?:(?:the|my|our|his|her)\s+)?(\S+(?:\s+\S+)?)/i.exec(between)?.[1] : undefined;
  const byDay = !!next && (BY_DAY_RE.test(next) || /\b(?:school|test|quiz|exam|uber|lyft|cab)\b/i.test(next));
  return bare ? h < 4 || (h < 12 && byDay) || ALARM_RE.test(`${between}${hour.text}`) : h > 0 && h < 16;
}

/** The dates that can be the task's, so without an hour that belongs to something else in the line. */
const ownDates = (text: string, dates: Found[]) =>
  dates.filter((r, i) => {
    if (hasDay(r) || !isTimed(r)) return true;
    // "recital saturday 2pm be there by 1:30" is on the way to the recital.
    if (isDueBy(text, r) && dates.some((d, j) => isTimed(d) && (j < i || (j > i && hasDay(d))))) return false;
    return ![dates[i - 1], dates[i + 1]].some((d) => d && isOutside(text, d, r));
  });

/** "start report monday due friday", and not "rsvp for saturday party by thursday": the first date is when to act. */
function comesBefore(text: string, first: Found, due: Found, today: string): boolean {
  const before = text.slice(0, first.index);
  const after = text.slice(endOf(first));
  if (/\b(?:for|of|from|about|re|to|the|my|our|your|his|her|their)\s+$/i.test(before) || /^['’]s\b/i.test(after)) return false;
  // "pay jan 5 invoice by jan 10", but not "at noon call vet by friday"
  if (/^\s*\S+\s+$/.test(before.slice(0, before.length - leadIn(text, first).length)) && NOUN_NEXT_RE.test(after) && !/^\s+to\b/i.test(after) && !/^to(?:day|night|morrow)\b/i.test(first.text)) return false;
  if (dayAhead(first, today) <= dayAhead(due, today)) return true;
  // Typed on a Tuesday, "monday … due friday" is next week's Friday too, and
  // on a Sunday "pay amex friday, it's due monday" a week from that Monday.
  const [from, to] = [first, due].map(({ start }) => (start.isCertain("weekday") && !start.isCertain("day") ? ((start.get("weekday") ?? 0) + 6) % 7 : 7));
  const clause = text.slice(endOf(first), due.index - leadIn(text, due).length);
  return from < 7 && to < 7 && (from < to || /,.*\p{L}|\bit['’]?s\b/iu.test(clause) || (/^[\s,]*$/.test(clause) && /^due\b/i.test(leadIn(text, due))));
}

/** What comes after the day before it: "fly out friday home tuesday", "check in sunday check out friday". */
const NEXT_LEG_RE =
  /^\s*(?:(?:and|then)\s+)?(?:(?:back|home|out|until|till|no|not|leaves|leaving|returns|returning|departs|departing|ends)\b|(?:leave|return|depart|end|done|finish|pick\s?up|drop\s?off|check\s?-?out|(?:fly|come|go|get|drive|head)\s+(?:home|back)|(?:pick|drop|get)\s+\S+\s+(?:up|off))\s+(?:(?:on|by|at)\s+)?$)/i;

/** Of several dates, the one the task is due on. */
function mainDate(text: string, dates: Found[], today: string): Found | undefined {
  const [first] = dates;
  const last = dates[dates.length - 1];
  if (first === last) return first;
  // The one with "by". "Before" only names what comes next: "buy gift friday
  // before saturday party".
  const due = dates.find((r) => isDueBy(text, r));
  // "Pick up rx after 10 and milk by 5 friday": only the deadline has both.
  const whole = !!due && hasDay(due) && isTimed(due) && !hasDay(first);
  // "Dinner at Lilia fri jan 8 7:30pm, cancel by jan 7" is about the dinner.
  if (hasDay(first) && isTimed(first) && /[.!;]\s+(?!rsvp\b)\S|\bcancel/i.test(text.slice(endOf(first), (due ?? last).index))) return first;
  if (due) return !whole && comesBefore(text, first, due, today) ? first : due;
  // "confirm jan 5 reservation tomorrow": the first date names what follows it
  // when the text ends on one no later. "Next week pick up kids monday and
  // tuesday" starts with when.
  const ends = hasDay(last) && CLOSING_RE.test(text.slice(endOf(last))) && !/\b(?:from|of|for|since|not|than)\s+$/i.test(text.slice(0, last.index));
  const after = text.slice(endOf(first)).replace(/^['’]s\b/i, "");
  // Nothing stands between the two of "cabin jan 15 weekend" to be named, and
  // "mom arrives sunday leaves thursday" goes on from the first.
  const between = text.slice(endOf(first), last.index);
  const names =
    /\p{L}/u.test(between) && !NEXT_LEG_RE.test(between) && NOUN_NEXT_RE.test(after) && !/^\s+(?:to|or|and|then|so|but|if)\b/i.test(after) && !/^\s*(?:(?:this|next)\s+(?:week|month)|today|tomorrow)$/i.test(text.slice(0, endOf(first)));
  return ends && names && dayAhead(last, today) <= dayAhead(first, today) ? last : first;
}

/** The days listed from the first of `dates` on: "gym mon wed fri 6am", with the hour on the last. */
function listFrom(text: string, dates: Found[]): Found[] {
  const listed = dates.slice(0, 1);
  for (const r of dates.slice(1)) {
    const last = listed[listed.length - 1];
    const between = text.slice(endOf(last), r.index);
    const goesOn = /^\s*(?:[/&+]|,?\s*(?:and|or)\b)\s*$/i.test(between) || (isWeekday(last) && isWeekday(r) && /^[\s,]*$/.test(between));
    if (isTimed(last) || !hasDay(last) || !goesOn) break;
    listed.push(r);
  }
  return listed;
}
/** Whether they are one stretch of days, "off thursday and friday", and not two of a kind, "trash mon and thurs". */
const inARow = (listed: Found[]) =>
  listed.every(({ start }, i) => i === 0 || ((start.get("weekday") ?? 0) - (listed[i - 1].start.get("weekday") ?? 0) + 7) % 7 === 1);
/** Whether they are weekdays from monday to sunday, or from sunday to saturday. */
const inWeekOrder = (listed: Found[]) =>
  listed.every(isWeekday) &&
  [0, 6].some((shift) => listed.every(({ start }, i) => i === 0 || ((start.get("weekday") ?? 0) + shift) % 7 > ((listed[i - 1].start.get("weekday") ?? 0) + shift) % 7));

/**
 * When `text` says the task is due. `input` is the text with the words of its
 * repeat, `repeat`, still in it.
 */
function extractDue(text: string, input: string, home: string, phone: string, now: Date, rule?: RecurrenceRule, repeat = ""): Due | null {
  const repeats = !!rule;
  // A repeat keeps its hour and weekdays on the home clock, so it is read there.
  const tz = repeats ? home : phone;
  const today = localDateKey(now, tz);
  const read = readDates(text, input, tz, now, repeats);
  const end = endOfOther(text, read);
  const all = read.filter((r) => r !== end);
  const twice = saidTwice(text, all, today);
  let dates = ownDates(text, all.filter((r) => !twice?.days.includes(r)));
  let main = mainDate(text, dates, today);
  // Another day is the task's, so nothing is said twice about it.
  const twins = twice && main === twice.date ? twice.days : [];
  if (main && twice && !twins.length && !isDueBy(text, main)) main = mainDate(text, (dates = ownDates(text, all)), today);
  if (!main) return null;
  // chrono reads a day and a time apart when words sit between them: "3pm
  // dentist friday", "friday pick up cake at 2pm".
  const i = dates.indexOf(main);
  const [prev, next] = [dates[i - 1], dates[i + 1]];
  const other =
    twins.find(isTimed) ??
    (next && completes(text, main, next)
      ? next
      : prev && completes(text, prev, main)
        ? prev
        : isTimed(main) && !hasDay(main)
          ? laterDay(text, dates.slice(i + 1), endOf(main))
          : undefined);
  const parts = [main, ...(other ? [other] : [])].sort((a, b) => a.index - b.index);
  const matched = parts.map((r) => leadIn(text, r) + r.text).join(" ").trim();
  const said = `${repeat} ${matched}`;
  // With two times, "doors at 6 show at 7 friday", the title keeps them all.
  const cuts = [...parts, ...twins.filter((r) => r !== other), ...(end ? [end] : [])].sort((a, b) => a.index - b.index);
  const manyHours = all.filter(isTimed).length > 1;
  // chrono takes the "weds" of "mon weds jan 4" for the date's.
  const listed = twins.length > 1 || (twins.length && re(String.raw`^${WEEKDAY}\b`).test(main.text)) ? [...twins, main] : other ? [] : listFrom(text, dates.slice(i));
  // "Check in sunday check out friday" and "mom here sunday thru thursday" keep both their days as well.
  const both =
    (isWeekday(main) && /\bthrough\b/i.test(main.text)) || (next !== other && hasDay(main) && !!next && hasDay(next) && NEXT_LEG_RE.test(text.slice(endOf(main), next.index)));
  // "Party friday night until 1am" and "out friday night till 1" are over in the small hours after it.
  const overAt = (main.end ?? main.start).get("hour") ?? 0;
  const untilMorning = /\b(?:to)?ni(?:ght|te)\b.*\b(?:until|till)\b/i.test(main.text) && (main.end ? overAt < 12 : overAt >= 12 && overAt < 17);
  const rest = manyHours || both || untilMorning || listed.length > 1 || HAS_MOVED_RE.test(text) ? text : cuts.reduceRight(cutDate, text);
  const by = [...parts, ...(end ? [end] : [])].some((r) => isDeadline(text, r));
  const s = other && !twins.includes(other) && hasDay(other) ? other.start : main.start;
  // "mon-fri 7am" carries its time on the last day, and "tues/thurs 5pm" on the
  // other one. "Friday until sunday 5pm" ends then.
  const lastDay = main.end?.isCertain("weekday") && /\b(?:until|till)\b/i.test(main.text) ? undefined : main.end;
  const clock = [main.start, other?.start, lastDay, ...listed.map((r) => r.start)].find((c) => c?.isCertain("hour")) ?? main.start;

  const timed = !untilMorning && clock.isCertain("hour");
  const pad = (n: number | null) => String(n ?? 0).padStart(2, "0");
  const holiday = timed && !parts.some(hasDay) ? holidayKey(text, today) : undefined;
  let hour = clock.get("hour") ?? 0;
  let half = 0;
  const span = parts.find((r) => r.start === clock);
  const until = span?.end;
  const bare = !clock.isCertain("meridiem");
  // "Flight tonight at 1am" and "feed baby tonight at 3" are in the small hours
  // after it, unless those have begun. chrono makes 3 p.m. and noon of a bare 3 and 12.
  const night = timed && /\b(?:to)?ni(?:ght|te)\b/i.test(matched);
  if (night && bare && hour >= 12 && hour < 16) hour -= 12;
  const small = night && hour < (bare ? 4 : 5);
  const twelve = small && hour === 0 && !clock.get("minute") && !until;
  const begun = /\btonight\b/i.test(matched) && localTimeKey(now, tz) < "05:00";
  const key = holiday ?? (small && !twelve && !begun ? addDaysToDateKey(keyOf(s), 1) : keyOf(s));
  // "Due friday at midnight", or midnight on what is today, is the end of that
  // day, not its first minute. "Party tonight at 12" ends it too.
  const nightEnd =
    twelve ||
    (timed && /\bmidnight\b/i.test(matched) &&
      (holiday
        ? /\b(?:eve|nye)\b/i.test(text)
        : parts.some(hasDay) && (key === today || key.endsWith("12-31") || by || /\b(?:ends?|expires?|closes?|deadline)\b/i.test(text))));
  const time = () => (nightEnd ? "23:59" : `${pad(hour)}:${pad(clock.get("minute"))}`);
  const minutes = (c: chrono.ParsedComponents) => (c.get("hour") ?? 0) * 60 + (c.get("minute") ?? 0);
  // "Work friday 9-5 then dinner": those hours are the work's, by day.
  const holder = span ? text.slice(0, span.index - leadIn(text, span).length) : "";
  const byDay =
    !!until && minutes(until) < minutes(clock) && hour > 6 && !/\bni(?:ght|te)s?\b/i.test(input) &&
    (minutes(until) >= 180 || (/\p{L}/u.test(holder) && !isAfternoon(holder, holder, said, hour, false)));
  // chrono gives both ends of "10-2pm" and "9-1am" the am or pm typed after the
  // second. A range runs forward, so there the first is in the other half of the
  // day. "Party 9-12pm" means midnight, and "tonight 10-2am" starts in the evening.
  // "06:30" and "6am" stay as written. A bare "12" is noon to chrono, so "party
  // saturday 8-12" goes by what it is.
  const to12 = !!span && until?.get("hour") === 12 && /\b12(?::\d\d)?(?!\d|\s?[ap]\.?m\b)/i.test(span.text);
  if (timed && until?.isCertain("meridiem") && bare && !to12) {
    const midnight = minutes(until) === 720 && isAfternoon(input, rest, said, hour - 12, false);
    const copied = hour >= 12 === (until.get("hour") ?? 0) >= 12;
    if (copied && minutes(clock) >= minutes(until) && !midnight) half = hour >= 12 ? -12 : 12;
    hour += half;
  } else if (timed && hour >= 1 && hour < 12 && bare && !small && !byDay && !/\b0\d:/.test(matched)) {
    const clockNow = localTimeKey(now, tz);
    const eveningTime = `${hour + 12}${time().slice(2)}`;
    // "8-12" may still be under way.
    const ends = until ? minutes(until) + (minutes(until) <= minutes(clock) ? 720 : 0) : minutes(clock);
    const over = ends < Number(clockNow.slice(0, 2)) * 60 + Number(clockNow.slice(3));
    // "Drop kids at 8 pick up at 3" starts in the morning.
    const goesOn = all.some(({ index, start }) => {
      const h = start.isCertain("hour") && index > main.index ? (start.get("hour") ?? 0) : 24;
      return (h < 7 && !start.isCertain("meridiem") ? h + 12 : h) < hour + 12 && (h < 7 || start.isCertain("meridiem"));
    });
    const tonight = key === today && !s.isCertain("weekday") && !repeats && !goesOn && over && eveningTime >= clockNow;
    // "Due sunday 11:59" is the last minute of that day.
    if (minutes(clock) === 719 || isAfternoon(input, rest, said, to12 && hour > 4 ? Math.max(hour, 7) : hour, tonight)) half = 12;
    hour += half;
  }

  // chrono turns what it read into an instant with today's UTC offset, which
  // is an hour out on the far side of a DST change. So the instant is rebuilt
  // from the wall-clock date and time in tz, or in the zone of "3pm PT", unless
  // the text gave a real one itself: "3pm GMT", or a span ("in 2 hours").
  const zone = clock.isCertain("timezoneOffset") ? usZone(matched) : undefined;
  const exact = timed && !zone && clock.isCertain("timezoneOffset") ? main.date().getTime() + half * 3_600_000 : null;
  const at = (day: string) =>
    exact === null
      ? isoFromLocal(day, timed ? time() : "00:00", timed ? (zone ?? tz) : home)
      : new Date(exact + Date.parse(day) - Date.parse(keyOf(s))).toISOString();

  // A date that has gone, when the text left room for a later one, means the
  // next one: "3pm" once 3pm has passed is tomorrow, "friday 2pm" late on a
  // Friday is next week, "march 3" in April is next year. A whole day only
  // counts as gone once it is over, and a time once its minute is.
  const isGone = (d: string) => (timed ? Date.parse(at(d)) < Math.floor(now.getTime() / 60_000) * 60_000 : d < today);
  const gone = isGone(key);
  let day = gone && !holiday ? comingDay(s, key, today, timed, by) : key;
  // "gym tues/thurs 6pm", typed on a wednesday, is thursday's first. "Off thursday and friday" starts on the thursday.
  if (!twins.length && listed.length > 1 && inWeekOrder(listed) && (timed || !inARow(listed))) {
    for (const { start } of listed) {
      const ahead = isGone(keyOf(start)) ? addDaysToDateKey(keyOf(start), 7) : keyOf(start);
      if (ahead < day) day = ahead;
    }
  }
  // "every monday starting dec 21", typed on the 22nd: under way, not a year off.
  if (gone && rule && rule.freq !== "yearly" && s.isCertain("month") && !s.isCertain("year") && key >= addDaysToDateKey(today, -92)) {
    // Counted from noon, so that each step is a later day whatever zone the hour is in.
    const following = (d: string) => localDateKey(nextOccurrence(rule, new Date(isoFromLocal(d, "12:00", tz)), tz), tz);
    for (day = firstOccurrenceKey(rule, key); isGone(day); ) day = following(day);
  }
  // So does "the week of jan 4": on the 6th it is not over.
  const week = /\bweek(end)?\s+of\s+(?:the\s+)?$/i.exec(text.slice(0, main.index));
  if (week && key < today && addDaysToDateKey(key, week[1] ? 1 : 6) >= today) day = today;
  const words = main.text.toLowerCase();
  // "This weekend" on a Sunday is today. "In the morning", said once this one
  // is over, is tomorrow's, and "sat morning" next Saturday's.
  if (/\bweekend\b/.test(words) && !/\b(?:next|of|in)\b/.test(words) && weekdayOfKey(today) === 0) day = today;
  const named = main.start.isCertain("weekday") && !main.start.isCertain("day");
  const part = !timed && (named ? day === today : !hasDay(main)) ? /^(?!this\b).*\b(?:morning|(afternoon))$/.exec(words) : null;
  const over = part?.[1] ? "18" : /\bfirst\s+thing\b/i.test(text) ? "09" : "12";
  if (part && localTimeKey(now, tz) >= over) day = addDaysToDateKey(today, named ? 7 : 1);
  // "After friday" is Saturday, and after a week or its end Monday. "Send recap
  // after thursday meeting" is still that day.
  const after = /^(.*\b)?after\s+(?:the\s+)?$/i.exec(/^after\b/i.test(main.text) ? `${text.slice(0, main.index)}after ` : text.slice(0, main.index));
  const event = text.slice(endOf(main)).replace(/^['’]s\b/i, "");
  if (after && hasDay(main) && !SPAN_RE.test(words) && !(NOUN_NEXT_RE.test(event) && (after[1]?.trim() || EVENT_NEXT_RE.test(event)))) {
    if (/\b(?:(?:this|next)\s+week|weekend)$/.test(words)) day = addDaysToDateKey(day, (8 - weekdayOfKey(day)) % 7 || 7);
    else if (!timed) day = addDaysToDateKey(day, 1);
  }
  // Late in the evening west of home, home is on the next day already: today's
  // date there would be overdue at once.
  const homeToday = localDateKey(now, home);
  if (!timed && day === today && day < homeToday) day = homeToday;

  // Nobody plans for a day already gone, or more than a year off, without saying
  // so. What still comes out as one was misread, so it stays in the title, and so
  // does a day years ago: "10-10-10 fertilizer".
  const year = /\b(?:19|20)\d\d\b|\d([/.-])\d{1,2}\1\d\d/.test(matched);
  const far = day > addDaysToDateKey(today, 366) && !/\b(?:day|week|month|year)s?\b/i.test(matched);
  if ((!year && (day < today || far)) || day < addDaysToDateKey(today, -1100)) return null;

  return {
    dueAt: at(day),
    allDay: !timed,
    dueKind: by ? "by" : undefined,
    matched,
    rest,
  };
}

/**
 * `ref` is when the words were typed, now unless given. Only the owner's own
 * list has projects: without `projects`, a "#word" is just part of the title.
 * A time is on the clock of the `phone` it was typed on; whole days and repeats
 * stay on home's (`tz`), where every list reads them.
 */
export function parseQuickAdd(input: string, tz: string, ref?: Date, projects = true, phone = tz): QuickAddResult {
  // One form for accented text, so "café" typed either way reads the same.
  const { masked, unmask } = maskWords(input.normalize("NFC").trim(), !projects);
  const matchedText: QuickAddMatch = { tags: [] };
  const draft: TaskDraft = { title: "" };

  let text = masked
    .replace(AT_TIME_RE, "$1 at ")
    .replace(TAG_RE, (_m, _lead: string, tag: string) => {
      matchedText.tags.push(tag);
      return " ";
    })
    .replace(PROJECT_RE, (_m, _lead: string, quoted: string | undefined, word: string | undefined) => {
      const name = unmask((quoted ?? word ?? "").trim());
      if (name) matchedText.project ??= name;
      return " ";
    })
    .replace(PRIORITY_RE, (_m, _lead: string, token: string) => {
      matchedText.priority ??= token.toLowerCase();
      return " ";
    })
    // chrono can take minutes over "1   day   1   day   1   day …".
    .replace(/\s+/g, " ")
    .trim();
  // Offline captures sync later; anchoring "tomorrow" to when the words were
  // typed (not when the sync happens) keeps the date honest.
  const now = ref && !Number.isNaN(ref.getTime()) ? ref : new Date();
  const typed = text;
  text = spellOut(text, localDateKey(now, phone), (hour) => tellsHalf(masked, hour));
  // What was typed, without the links, tags and project: they say nothing of the hour.
  const words = text;
  if (matchedText.tags.length) draft.tags = [...matchedText.tags];
  if (matchedText.priority) draft.priority = PRIORITY_MAP[matchedText.priority] as Priority;

  let recurrence: RecurrenceRule | undefined;
  const repeat = extractRepeat(text);
  if (repeat) {
    recurrence = repeat.rule;
    matchedText.recurrence = repeat.match.trim();
    if (!repeat.stays) {
      const end = repeat.index + repeat.match.length;
      const start = repeat.index - (DEADLINE_LEAD_RE.exec(leadOf(text, repeat.index))?.[0].length ?? 0);
      // "rent by the 1st of every month", but "prep before every friday meeting"
      // and "taxes due every jan 15" need the word.
      const leads = start < repeat.index && !/^every$/i.test(repeat.match) && !(NOUN_NEXT_RE.test(text.slice(end)) && /\S/.test(text.slice(0, start)));
      if (leads) draft.dueKind = "by";
      text = cut(text, leads ? start : repeat.index, end);
    }
  }

  const due = extractDue(text, words, tz, phone, now, recurrence, matchedText.recurrence);
  if (due) {
    draft.dueAt = due.dueAt;
    draft.allDay = due.allDay;
    if (due.dueKind) draft.dueKind = due.dueKind;
    matchedText.due = due.matched;
    text = due.rest;
  }
  if (recurrence) {
    // Repeats roll forward from their due date, so one without a date would
    // be done for good the first time it was ticked off.
    const from = localDateKey(due?.dueAt ?? now, tz);
    const first = firstOccurrenceKey(recurrence, from);
    if (!due || first !== from) {
      draft.dueAt = isoFromLocal(first, due && !due.allDay ? localTimeKey(due.dueAt, tz) : "00:00", tz);
      draft.allDay = due?.allDay ?? true;
    }
    draft.recurrence = recurrence;
  }
  draft.title = unmask(asTyped(cleanTitle(text), typed, words));
  return { draft, matchedText };
}
