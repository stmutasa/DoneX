/**
 * What chrono-node needs help with to read a quick add: forms it knows under
 * another spelling, words it would take for a date that are none, and dates it
 * does not know.
 */
import type { Parser, Refiner } from "chrono-node";
import { COUNT, DAY_WORD, MONTH, NOUN, NOUN_NEXT_RE, PLURAL, WEEKDAY, WHICH, count, weekdayNumber } from "@/lib/quickRepeat";
import { addDaysToDateKey, dayOfMonthKey, weekdayOfKey } from "@/lib/utils";

export const re = (source: string, flags = "iu") => new RegExp(source, flags);
const split = (key: string) => key.split("-").map(Number);

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const monthNumber = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

/** The next such day of a month from `from` on. A month too short for "the 31st" is passed over. */
export function nextDayOfMonth(day: number, from: string): string {
  const [y, m] = split(from);
  const months = [0, 1, 2, 3].map((later) => dayOfMonthKey(y, m + later, day));
  return months.find((key) => key >= from && split(key)[2] === day) ?? from;
}

/** "… by Friday" / "before June 3" / "due monday" → deadline (dueKind "by") */
const DUE_BY = String.raw`(?:(?:is|are)\s+)?due(?:\s+(?:on|by|in))?|between\s+now\s+and|by`;
export const DEADLINE = `${DUE_BY}|before|until|till`;
/** "by the 5th", "before the week of jan 4" */
const leadsIn = (words: string) => re(String.raw`\b(?:${words})\s+(?:the\s+)?(?:week(?:end)?\s+of\s+)?$`);
export const DUE_BY_LEAD_RE = leadsIn(DUE_BY);
export const DEADLINE_LEAD_RE = leadsIn(DEADLINE);

/** What makes the number before it an hour. */
const CLOCK = String.raw`(?:[:.]\d\d|\s?[ap]\.?m\b|[ap]\b|\s*(?:o\W?clock|noon|midnight)\b)`;
/** What makes it a count. */
const UNIT = String.raw`\s?(?:min(?:ute)?s?|h(?:ou)?rs?|hours?|days?|weeks?|months?|years?|mi(?:les?)?|k|km|lbs?|oz|laps?|reps?|sets|pages?|nights?|people|ppl|guests?|friends|kids?|adults?|loads|packs?|bo(?:ttl|x)es|bags|inch(?:es)?|dozen)\b`;
/** What is held at a time. */
export const HELD = String.raw`meetings?|mtg|appts?|appointments?|class(?:es)?|lessons?|practice|games?|sessions?|shows?|shift|service|interview|flights?|train|movie|lunch|dinner`;
/** A measure right after "1/2" makes it an amount: "1/2 gallon milk". Not "in",
 *  which leads into a place far more often: "dinner 11/5 in brooklyn". */
const MEASURE = String.raw`[\s-]*(?:an?\s+|of\s+)*(?:cups?|gal(?:lons?)?|qts?|quarts?|pints?|oz|ounces?|lbs?|pounds?|inch(?:es)?|["”]|ft|feet|foot|yards?|miles?|tsps?|tbsps?|teaspoons?|tablespoons?|dozen|bags?|box(?:es)?|cases?|packs?|racks?|hours?|hrs?|mins?|days?|marathon|off|price|size|sleeves?|length|zip|turn|hp|(?:sheet\s+)?(?:pan|cake)|ham|turkey|less|pills?|tab(?:let)?s?|dose|scoops?|kg|g|ml|l|mm|cm)(?![\p{L}\p{N}])`;
const FRACTION = "(?:1/[2348]|2/3|3/[48]|[57]/8|(?:[13579]|1[135])/16)";
/** Before a thread size: "1/4-20 bolts", but not "3/11-13 in Boston". */
const HARDWARE = String.raw`\s+(?:(?:in|inch)\s+)?(?:bolts?|screws?|nuts?|taps?|threads?|threaded|rods?|studs?|inserts?|nails?|drill|bits?|drywall|plywood|mdf|pipes?|tubing|hose|dowels?|rope|sockets?|wrench|fittings?|rebar|pvc|copper)\b`;
/** What a number counts or names: "read chapter 12 tomorrow", "meeting room 12 friday". */
const COUNT_LEAD_RE =
  /\b(?:of|read|(?:chapter|episode|season|lesson|unit|module|section|part|page|slide|item|task|exercise|verse|problem|question|age|level|grade|room|table|gate|field|court|lane|aisle|row|seat|route|exit|track|step|rep|lap)s?|ch|eps?|pgs?|psalm|ps|troop|highway|hwy|bus|iphone|ipad|pixel|galaxy|windows|version|invoice|order|form|size|apt|suite|number|no\.?)\s+$/i;
/** "of the month", "in january", "of march 2028" */
const OF_MONTH = String.raw`\s+(?:of|in)\s+(?:(?:the|this|(next)|every|each)\s+)?(?:month|(year)|(${MONTH})(?:\s+20\d\d)?)\b`;

/* ------------------------------------------------------------------ */
/* Forms chrono knows under another spelling                           */
/* ------------------------------------------------------------------ */

const UP_TO = String.raw`(?:[-–]|\b(?:to|and|till|until)\b)`;
const EACH_RE = re(
  String.raw`(\b(?:for|of|in)\s+|\d\s+)?\beach(?=\s+(?:other\s+)?(?:day|week|month|year|weekday|weekend|morning|afternoon|evening|night|${WEEKDAY})\b(?!['’]s))`,
  "giu",
);
const TO_NOON_RE = re(
  String.raw`(\d(?:\s?[ap]\.?m\.?)?\s?${UP_TO}\s?)(noon|midnight)\b|\b(noon|midnight)(?=\s?${UP_TO}\s?\d)`,
  "giu",
);
/** The day of a date, "jan 12" or "1/12", which is no hour: "jan 12 noon". */
const DAY_BEFORE_RE = re(String.raw`(?:\b${MONTH}\.?\s+|\d[/-])\d{1,2}$`);
/** What an Nth is one of: "friday 5th grade field trip", "sat 3rd birthday party". */
const NTH_NAMES = String.raw`of|floor|st|street|ave|avenue|grade(?:rs?)?|b(?:irth)?day|anniversary|wedding|communion|try|attempt|time|one|day|week|month|year|quarter|half|round|place|shift|row|page|shelf|level|hole|inning|coat|dose|period|element|trimester|edition|degree|gear|base`;
const WEEKDAY_DATE_RE = re(
  String.raw`\b(${WEEKDAY}),?\s+(?:(?:the\s+)?([12]?\d|3[01])(?:st|nd|rd|th)\b(?!\s+(?:${NTH_NAMES}|${MONTH})\b)|(1[3-9]|2\d|3[01])\b(?![:.]\d\d|${UNIT}|\s?[-–/]\s?\d|\s*${MONTH}))`,
  "giu",
);

const NTH_DAY = String.raw`\d{1,2}(?:st|nd|rd|th)`;
/** "15 cupcakes", "18 invoices", but not "fri 15 drinks" or "fri 15 chris over" */
const COUNTED_NEXT_RE = re(String.raw`^\s+(?:more|people|ppl|(?!(?:this|his|${WEEKDAY})\b)[a-z]+[a-rt-z]s)\b`);
const PLURAL_THING_RE = /^\s+(?:drinks|movies|groceries|taxes|games|classes|lessons|meetings|errands|nails|chris|james|lucas|thomas|carlos|marcus|charles|miles|iris|alexis|nicholas)\b/i;
/** What makes "April" or "June" a person: "text June the 5th". */
const PERSON_LEAD_RE = /(?:\b(?:call|text|email|tell|ask|meet|remind|pay|visit|with|for|from|to|and)|(?:^|\s)w\/?)\s+$/i;

const SHORT_UNITS: Record<string, string> = { wk: "week", mo: "month", yr: "year" };
const SHORT_UNIT_RE =
  /\b((?:in|within|every)\s+\d+)\s?(wk|mo|yr)(s?)\b|\b(\d+)\s?(wk|mo|yr)(s?)(?=\s+(?:from|before|after)\b)|\b((?:every|other|next|this|last|\d(?:st|nd|rd|th)|first|second|third)\s+)(wk|mo|yr)(s?)\b|\bwk(?=\s+of\b)/gi;
const TYPOS: [RegExp, string][] = [
  [/\b(?:tmrw?|tmw|tmr?mrw|tomm?orr?ow|2m(?:o(?:rr?ow|ro)|rw))\b/gi, "tomorrow"],
  [/\b(?:tonite|2nite)\b/gi, "tonight"],
  [/\b2day\b/gi, "today"],
  [/\bwknd\b/gi, "weekend"],
  [/\btomorrows\b/gi, "tomorrow's"],
  [/\btonights\b/gi, "tonight's"],
  [/\btodays\b/gi, "today's"],
  [/\btues\b/gi, "tuesday"],
  [/\b(?:weds|wensday|wendsday|wedn?sday|wedensday|wednsday)\b/gi, "wednesday"],
  [/\b(?:thrusday|thurday|thurdsay|thursady)\b/gi, "thursday"],
  [/\b(?:firday|friady)\b/gi, "friday"],
  [/\b(?:saterday|saturady|satruday)\b/gi, "saturday"],
  [/\bfebuary\b/gi, "february"],
];
/** `word` with the capital its misspelling had. */
const cased = (typo: string, word: string) => (/^\p{Lu}/u.test(typo) ? word[0].toUpperCase() + word.slice(1) : word);
const PART_OF_DAY: Record<string, string> = { am: "morning", pm: "afternoon", aft: "afternoon", eve: "evening" };
const SPELLED: Record<string, number> = Object.fromEntries(
  "one two three four five six seven eight nine ten eleven twelve".split(" ").map((word, i) => [word, i + 1]),
);
const TENS: Record<string, number> = { fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty-five": 45, fifty: 50, ninety: 90 };
const HOUR_WORD = `(${Object.keys(SPELLED).join("|")})`;
const TENS_WORD = String.raw`(fifteen|twenty|thirty|forty(?:[\s-]five)?|fifty|ninety)`;
const numberOf = (word = "one") => SPELLED[word.toLowerCase()] ?? TENS[word.toLowerCase().replace(/\s/, "-")] ?? (Number(word) || 1);
/** "at seven", "by two thirty friday" and "nine pm", but not "look at two houses". */
const HOUR_WORD_RE = re(
  String.raw`\b(?:(at|by|before|after|around|until|till|from)\s+(?!one\s+(?:on|to)\s+one\b)${HOUR_WORD}(?:[\s-]${TENS_WORD})?(?=\s*(?:$|[,.;!?)]|o\W?clock\b|(?:on|and|to|${DAY_WORD})\b))|${HOUR_WORD}(?:[\s-]${TENS_WORD})?(?=\s*[ap]\.?m\b))`,
  "giu",
);
/** "on the twenty eighth" */
const ONES = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(" ");
const NTH_WORD_RE = re(String.raw`\b((?:on|by|before|after|until|till|due)\s+the\s+)(?:(twenty|thirty)[\s-])?(${ONES.join("|")}|thirtieth)\b`);
const nth = (n: number) => `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n > 10 && n < 14 ? 0 : n % 10] ?? "th"}`;
/** "jan 5", "1/5", "january 5th, 2027" */
export const ONE_DATE = String.raw`(?:${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?|(?:1[0-2]|0?[1-9])/\d{1,2})(?:/\d{2,4}|,?\s+20\d\d)?`;
/** One day said twice: "jan 12 (tuesday)", "1/12 tue 2pm", and "sat (jan 9)", "tomorrow (12/23)". */
const DATE_AND_DAY_RE = re(String.raw`\b(${ONE_DATE}),?\s*(?:\((${WEEKDAY})\)|(${WEEKDAY})\b(?=,?\s+(?:at\s+)?\d{1,2}${CLOCK}|\s*$))`);
const DAY_AND_DATE_RE = re(String.raw`\b(${DAY_WORD})\s*\((${ONE_DATE})\)`);

/** The day "jan 12" or "1/12" means, seen from `today`. */
function keyOfDate(date: string, today: string): string {
  const [year] = split(today);
  const [, month, day, name, nth, said] = re(String.raw`^(?:(\d+)/(\d+)|(\p{L}+)\.?\s+(\d+))\D*(\d+)?$`).exec(date) ?? [];
  const inYear = (y: number) => dayOfMonthKey(y, month ? Number(month) : monthNumber(name ?? ""), Number(day ?? nth));
  if (said) return inYear(Number(said) % 100 + 2000);
  return inYear(year) < today ? inYear(year + 1) : inYear(year);
}

/** Hours without am or pm, "1-4", "between 8 and 12", say when only beside a day. "Games 9 and 11" are two. */
const HOUR = "(?:1[0-2]|[1-9])";
const HOURS = String.raw`(?:(?:from\s+)?(${HOUR})(?:\s?[-–]\s?|\s+to\s+)(${HOUR})|between\s+(${HOUR})\s+(?:and|to)\s+(${HOUR}))(?![\d/:.-]|${CLOCK}|${UNIT}|\s*${MONTH})`;
const DATE = String.raw`(?:${DAY_WORD}|\d{1,2}/\d{1,2}(?:/\d{2,4})?|${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:\s?[-–]\s?\d{1,2}|,?\s+20\d\d)?)`;
/** A dash, and a time or a range of them after it. */
const DASH_TIME = String.raw`\s*[-–—]\s*(?=(?:\d{1,2}(?::\d\d)?\s?(?:[-–]|to\b)\s?)?\d{1,2}(?::\d\d|\s?[ap]\.?m\b|\s?o\W?clock\b)|noon\b|midnight\b)`;
const DATE_DASH_RE = re(
  String.raw`\b(${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+20\d\d)?|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}|\d{1,2}/\d{1,2}(?:/\d{2,4})?|20\d\d-\d\d-\d\d|${WEEKDAY}(?:,?\s+(?:(?:the\s+)?\d{1,2}(?:st|nd|rd|th)|1[3-9]|2\d|3[01]))?)${DASH_TIME}`,
);
const DAY_HOURS_RE = re(String.raw`(\b${DATE},?\s+)${HOURS}`);
const HOURS_DAY_RE = re(String.raw`\b${HOURS}(?=\s+(?:on\s+)?${DAY_WORD}\b(?!\s+(?:at\s+)?\d{1,2}(?:${CLOCK}|[\s?!.]*$)))`);
/** The "mon-" of "camp mon-fri 9-3". */
const FROM_DAY_RE = re(String.raw`\b${WEEKDAY}\s?[-–]\s?$`);
/** "practice moved from 5 to 6", "move the appt from 9 to 11", but not "help Jo move from 9 to 12" */
const HAS_MOVED = String.raw`\b(?:moved|changed|rescheduled|pushed|switched|postponed)\s+(?:\S+\s+){0,3}?`;
const MOVED = String.raw`(?:${HAS_MOVED}|\b(?:move|change|reschedule|push|switch|postpone)\s+(?:\S+\s+){1,4}?)`;
const MOVED_RE = re(String.raw`${MOVED}$`);
/** "flight changed from 7am to 9am" makes no sense without its hours. */
export const HAS_MOVED_RE = re(String.raw`${HAS_MOVED}from\s`);
const NTH_MONTHLY_RE = re(
  String.raw`\b(${WHICH}\s+${WEEKDAY})\s+(?:(?:every|each)\s+month|monthly(?!${NOUN}))\b|\b((?:(?:every|each)\s+month|monthly)\s+(?:on\s+)?(?:the\s+)?${WHICH}\s+${WEEKDAY})\b(?!\s+of\b)`,
);
const ONLY_TIME_RE = re(String.raw`^\s*(?:$|at\b|\d{1,2}${CLOCK})`);
/** "next week dentist thursday 3pm", "this month pay card on the 5th" */
const WEEK_THEN_DAY_RE = re(
  String.raw`^\s*(?:(?:early|late|sometime)\s+)?(?:this|(next))\s+(?:week[,:]?\s+(\S.*\s${WEEKDAY})|month,?\s+(\S.*\s)(?:on\s+)?the\s+(\d{1,2}(?:st|nd|rd|th)))\b(?=\s*(?:$|at\b|\d{1,2}${CLOCK}))`,
);
/** "order cake for saturday", "pick up kids monday and tuesday": no one day to do it on. */
const OTHER_DAY_RE = re(String.raw`\b(?:for|about|of|the|from|to)\s+\S+$|\b${WEEKDAY}\b.*\s`);

const SHORT_HALF_LEAD_RE = re(String.raw`(?:^\s*|\b(?:at|by|before|until|till|after|from|to|around|${DAY_WORD}|${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}/\d{1,2}),?\s+|[-–]\s?)$`);
const SHORT_HALF_NEXT_RE = re(String.raw`^(?:\s?[-–]\s?\d|,?\s+(?:on\s+)?(?:${DAY_WORD}|${MONTH}\.?\s+\d{1,2}|\d{1,2}/\d{1,2})\b|[\s?!.]*$)`);

/**
 * The text with the forms chrono does not know, or misreads, written as it does.
 * `tells` says whether the words settle which half of the day a bare hour is in:
 * "gym monday 7" may be either, so its 7 stays a number.
 */
export function spellOut(typed: string, today: string, tells: (hour: number) => boolean): string {
  const text = TYPOS.reduce((s, [typo, word]) => s.replace(typo, (m) => cased(m, word)), typed);
  const justGone = (month: string, day: number) => {
    const key = dayOfMonthKey(split(today)[0], monthNumber(month), day);
    return key < today && key >= addDaysToDateKey(today, -31);
  };
  // The hours of a range. "Basketball thursday 7-9" may be either half of the day, and "1-1 friday" is none.
  const hours = (from: string, to: string) => {
    const [a, b] = [Number(from), Number(to)];
    const first = b === 12 && a > 4 ? Math.max(a, 7) : a;
    return (a === 1 && b === 1) || (a < b && !tells(first)) ? undefined : [`${a}:00`, `${b}:00`];
  };
  return (
    text
      // "in thirty minutes", "in an hour and fifteen minutes", "half past six", "at two thirty"
      .replace(re(String.raw`\bin\s+${TENS_WORD}(?=\s+min)`), (_m, n) => `in ${numberOf(n)}`)
      .replace(re(String.raw`\bin\s+(?:an?|(\d+)|${HOUR_WORD})\s+hours?\s+and\s+(\d+|${TENS_WORD})\s+min(?:ute)?s?\b`), (_m, n, word, more) => `in ${numberOf(n ?? word) * 60 + numberOf(more)} minutes`)
      .replace(re(String.raw`\b((?:half|quarter)\s+(?:past|to|after)\s+)${HOUR_WORD}\b`), (_m, lead, hour) => `${lead}${numberOf(hour)}`)
      .replace(re(String.raw`\bfrom\s+${HOUR_WORD}\s+to\s+${HOUR_WORD}\b(?!${NOUN})`), (_m, from, to) => `from ${numberOf(from)} to ${numberOf(to)}`)
      .replace(HOUR_WORD_RE, (m, lead, hour, min, hour2, min2, at: number, all: string) =>
        // "one by one"
        /\bone\s+$/i.test(all.slice(0, at)) ? m : `${lead ? `${lead} ` : ""}${numberOf(hour ?? hour2)}${min ?? min2 ? `:${numberOf(min ?? min2)}` : ""}`,
      )
      // "saturdays party bring chips" lacks an apostrophe, "saturdays soccer" does not.
      .replace(/^(\s*(?:sun|mon|tues|wednes|thurs|fri|satur)day)s(?=\s+(?:(?:\S+\s+)?(?:party|field\s+trip|quiz|test(?!\s+prep)|exam|recital|play\s?date|holiday|concert|wedding|interview|dentist|doctor|dr|vet|appt|appointment|flight)\b|(?:\S+\s+){1,3}(?:moved|cancell?ed|postponed|rescheduled)\b))/i, "$1's")
      .replace(NTH_WORD_RE, (m, lead, tens, ones: string) => {
        const n = (/^thirtieth$/i.test(ones) ? 30 : ONES.indexOf(ones.toLowerCase()) + 1) + (tens ? TENS[tens.toLowerCase()] : 0);
        return n > 1 && n < 32 ? `${lead}${nth(n)}` : m;
      })
      .replace(DATE_AND_DAY_RE, (m, date, held, day) => (weekdayOfKey(keyOfDate(date, today)) === weekdayNumber(held ?? day) ? date : m))
      .replace(DAY_AND_DATE_RE, (m, day, date) => {
        const key = keyOfDate(date, today);
        if (weekdayNumber(day) >= 0) return weekdayOfKey(key) === weekdayNumber(day) ? date : m;
        return key === dayNamed(day, today) ? day : m;
      })
      // "every 2 wks", "3 mos from now", "next wk", "wk of jan 4", but not "6 mo checkup"
      .replace(SHORT_UNIT_RE, (_m, n, unit, s = "", n2, unit2, s2 = "", lead = "", unit3 = "wk", s3 = "") =>
        unit ? `${n} ${SHORT_UNITS[unit.toLowerCase()]}${s}` : unit2 ? `${n2} ${SHORT_UNITS[unit2.toLowerCase()]}${s2}` : `${lead}${SHORT_UNITS[unit3.toLowerCase()]}${s3}`,
      )
      .replace(re(String.raw`\bb4(?=\s+(?:\d|the\s|next\s|noon\b|midnight\b|${DAY_WORD}\b|${MONTH}\b))`), "before")
      // "mow lawn sat am"
      .replace(re(String.raw`\b(${DAY_WORD})\s+(am|pm|aft|eve)\b`), (_m, day, part: string) => `${day} ${PART_OF_DAY[part.toLowerCase()]}`)
      .replace(/\b(every\s+(?:other\s+)?)(?:(am)(?:(\s+(?:and|&)\s+)pm)?|pm)\b/gi, (_m, lead, am?: string, and?: string) => `${lead}${am ? "morning" : "evening"}${and ? `${and}evening` : ""}`)
      // "7p", "10:30a", but not "apt 4a"
      .replace(/\b(1[0-2]|[1-9])(:\d\d)?([ap])\b(?!['’.])/gi, (m, hour, min: string | undefined, half: string, at: number, all: string) =>
        // "water plants 4a sat" and "get key from 4a" are a neighbour's.
        !COUNT_LEAD_RE.test(all.slice(0, at)) &&
        (min || /p/i.test(half) || (SHORT_HALF_LEAD_RE.test(all.slice(0, at)) && !/\b(?:from|to)\s+$/i.test(all.slice(0, at))) || (Number(hour) > 4 && !/\b(?:from|to|in|for|class)\s+$/i.test(all.slice(0, at)) && SHORT_HALF_NEXT_RE.test(all.slice(at + m.length)))) ? `${m}m` : m,
      )
      // "fri 4ish", "7:30ish"
      .replace(re(String.raw`\b(?:(at|around)\s+|about\s+)?(${HOUR}(:\d\d)?)\s?-?ish\b(${NOUN})?`), (m, lead, time, min, noun = "") => (lead || min || !noun ? `at ${time}${noun}` : m))
      .replace(/\bnoonish\b/gi, "noon")
      .replace(re(String.raw`\beveryday\b(?!${NOUN})`), "every day")
      // "book club 2nd tues every month", "potluck monthly on the last sunday"
      .replace(NTH_MONTHLY_RE, (_m, which, which2) => `${which ?? which2} of every month`)
      .replace(/\bonce\s+(?:an?|every)\s+(?=day\b|week\b|month\b|year\b|\d)/gi, "every ")
      .replace(re(String.raw`(^|\s)['’]?til(?=\s+(?:\d|the\s+\d|noon|midnight|next|${DAY_WORD}\b|${MONTH}\b))`), "$1till")
      .replace(re(String.raw`\b(?:on\s+or\s+before|not?\s+later\s+than)(?=\s+(?:\d|the\s+(?:\d|end)|end\s|eo[dwm]\b|noon|midnight|${DAY_WORD}\b|${MONTH}\b))`), "by")
      .replace(re(String.raw`\bthis\s+coming\s+(?=${WEEKDAY}\b)`), "this ")
      .replace(re(String.raw`\s+at\s+the\s+latest\b(?!${NOUN})`), "")
      // "january the 5th", but not "text June the 5th"
      .replace(re(String.raw`\b(${MONTH})\s+the\s+(?=${NTH_DAY}\b)`), (m, month, at: number, all: string) => (PERSON_LEAD_RE.test(all.slice(0, at)) ? m : `${month} `))
      .replace(/\bin\s+(\d+)\s?(?:[-–]|to|or)\s?\d+\s+(?=(?:day|week|month)s\b)/gi, "in $1 ")
      .replace(re(String.raw`\b(on|by|due|before|until)\s+the\s+first(?=\s*(?:$|[,.;:!?)]|at\b|of\s+(?:next|every|each|the|${MONTH})\b))|\bthe\s+first(?=\s+of\s+${MONTH}\b)`), (_m, lead) => `${lead ? `${lead} ` : ""}the 1st`)
      .replace(/\bin\s+1\/2\s+(?:an?\s+)?(?:hour|hr)\b/gi, "in 30 minutes")
      // "in an hour and a half", "in 2 1/2 weeks"
      .replace(/\bin\s+(?:an?|(\d+))\s+(hour|week)\s+and\s+a\s+half\b|\bin\s+(\d+)\s+(?:and\s+a\s+half|1\/2)\s+(hour|hr|week)s?\b/gi, (_m, n, unit, n2, unit2) => {
        const half = Number(n ?? n2 ?? 1) + 0.5;
        return /^w/i.test(unit ?? unit2) ? `in ${Math.floor(half * 7)} days` : `in ${half * 60} minutes`;
      })
      // "at quarter past 3", "half past 2"
      .replace(/\b(?:(at|by|around|before|after)\s+)?(?:an?\s+)?(quarter|half)\s+(to|past|after)\s+(1[0-2]|[1-9])\b(?!:)/gi, (m, lead = "at", part: string, side: string, hour) => {
        const past = !/^to$/i.test(side);
        if (/^half$/i.test(part)) return past ? `${lead} ${hour}:30` : m;
        return past ? `${lead} ${hour}:15` : `${lead} ${hour === "1" ? 12 : Number(hour) - 1}:45`;
      })
      // "dinner 6:30/7 sat"
      .replace(re(String.raw`(^|[^\d/:])(${HOUR}:[0-5]\d)/(?=${HOUR}\b(?![/\d:]))`), "$1$2 or ")
      // "movie fri 6/6:30", "call jo 5pm/6pm", "movie 5/7pm", but not "1/12/2:30"
      .replace(re(String.raw`(^|[^\d/])(${HOUR})(:\d\d|[ap]m)?/(?=(${HOUR})(:\d\d|[ap]m\b))`), (m, lead, hour, half, next, min) =>
        half || /^:/.test(min) || Number(next) > Number(hour) ? `${lead}${hour}${half ?? ""} or ` : m,
      )
      // "gym at 6 or 6:30am"
      .replace(/\b(\d{1,2}(?::\d\d)?)(?=\s+or\s+\d{1,2}(?::\d\d)?\s?([ap])\.?m\b)/gi, "$1$2m")
      // "dentist 2pm - 5 jan"
      .replace(re(String.raw`(\d${CLOCK}|\bnoon|\bmidnight)\s*[-–—]\s*(?=\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\b(?!\.?\s+\d))`), "$1 ")
      .replace(re(String.raw`\b(${MONTH}\.?\s+)(\d{1,2})/(\d{1,2})\b(?!/)`), (m, month, from, to) =>
        // "Dec 26/27" is no day of 2027, but "brunch with May 1/5" may be a person's.
        Number(from) > 12 && Number(to) > Number(from) ? `${month}${from} - ${to}` : m,
      )
      // "dinner 6 or 6:30", "dinner sat 7 or 8"
      .replace(re(String.raw`\b(?:at\s+)?(?=(${HOUR})(?::\d\d)?\s+or\s+${HOUR}:\d\d\b(\s+${DAY_WORD}\b)?)`), (m, hour, day) => (day || tells(Number(hour)) ? "at " : m))
      .replace(re(String.raw`\b(${DAY_WORD})\s+(?=${HOUR}\s+(?:or\s+${HOUR}(?::\d\d)?|and\s+${HOUR}:\d\d)\b(?!${NOUN}))`), "$1 at ")
      // "dr patel tuesday 1-12 2pm", but not "work friday 9-5 7pm dinner"
      .replace(re(String.raw`\b(${WEEKDAY})(,?\s+)(1[0-2]|[1-9])-(3[01]|[12]\d|[1-9])(?=\s+(?:at\s+)?\d{1,2}(?::\d\d)?\s?[ap]\.?m\b)`), (m, day, gap, month, date) =>
        weekdayOfKey(keyOfDate(`${month}/${date}`, today)) === weekdayNumber(day) ? `${day}${gap}${month}/${date}` : m,
      )
      // "hvac guy monday 1-4", "zoom 10-11 tomorrow", but not "read pages 5-7 monday"
      .replace(DAY_HOURS_RE, (m, day, a, b, c, d, at: number, all: string) => {
        const after = all.slice(at + m.length);
        const span = COUNTED_NEXT_RE.test(after) && !PLURAL_THING_RE.test(after) ? undefined : hours(a ?? c, b ?? d);
        // chrono reads "mon-fri 9:00", but takes "mon-fri 9:00-3:00" apart.
        return span ? `${day}${FROM_DAY_RE.test(all.slice(0, at)) ? span[0] : span.join("-")}` : m;
      })
      .replace(HOURS_DAY_RE, (m, a, b, c, d, at: number, all: string) => (COUNT_LEAD_RE.test(all.slice(0, at)) || (/^from/i.test(m) && MOVED_RE.test(all.slice(0, at))) ? m : (hours(a ?? c, b ?? d)?.join("-") ?? m)))
      // "taxes every april by the 15th", "every october flu shot on the 3rd", "pay taxes in april by the 15th"
      .replace(re(String.raw`\bevery\s+(${MONTH})(\s+(?:.*\s)?)(on|due|(?:due\s+)?by|before)\s+the\s+(${NTH_DAY})\b`), "every year$2$3 $1 $4")
      .replace(re(String.raw`(\b\S+\s+)?\b(?:in\s+)?(${MONTH})\s+(on|due|(?:due\s+)?by|before)\s+the\s+(${NTH_DAY})\b`), (m, before = "", month, lead, day) =>
        // "reconcile december by the 10th", typed on the 22nd, is about the month.
        PERSON_LEAD_RE.test(before) || justGone(month, parseInt(day, 10)) ? m : `${before}${lead} ${month} ${day}`,
      )
      .replace(re(String.raw`\bevery\s+(${MONTH})\b(?!\.?\s*\d)`), "every year in $1")
      // "gym each friday", but not "a snack for each day"
      .replace(EACH_RE, (m, lead) => (lead ? m : "every"))
      // "12 noon" is one time, not a 12 and a time.
      .replace(/\b12\s?(?=(?:noon|midnight)\b)/gi, (n, at: number, all: string) => (COUNT_LEAD_RE.test(all.slice(0, at)) || DAY_BEFORE_RE.test(all.slice(0, at + 2)) ? n : ""))
      // "9am to noon saturday" gives chrono's Saturday to the noon alone, and "noon-1" its zone, UTC-1.
      .replace(TO_NOON_RE, (m, from = "", end, start, at: number, all: string) =>
        from && DAY_BEFORE_RE.test(all.slice(0, at + 1)) ? m : `${from}12${/^n/i.test(end ?? start) ? "p" : "a"}m`,
      )
      // "plumber between 1 and 5pm"
      .replace(re(String.raw`\bbetween\s+(?=\d{1,2}(?:${CLOCK}|\s+and\s+\d{1,2}${CLOCK}))(\d{1,2}(?::\d\d)?(?:\s?[ap]\.?m)?)\s+and\s+(?=\d)`), "$1-")
      // "recital jan 23 - 4pm", which chrono takes for 11 pm to 4 pm
      .replace(DATE_DASH_RE, (m, day, at: number, all: string) =>
        // In "5 jan 5-6pm" the dash is between two hours.
        /\d(?:st|nd|rd|th)?\s+(?:of\s+)?$/i.test(all.slice(0, at)) ? m : `${day} at `,
      )
      // "dentist friday 3", "dinner tonight 8", "piano wednesdays 4"
      .replace(re(String.raw`\b((?:${DAY_WORD}|${PLURAL})(?:\s+(?:morning|afternoon|evening|night)s?)?)\s+(1[0-2]|[1-9])(?=[\s?!.]*$)`), (m, day, hour) => (tells(Number(hour)) ? `${day} at ${hour}` : m))
      .replace(re(String.raw`\bin\s+the\s+(morning|afternoon|evening)\s+(?:on\s+)?(${DAY_WORD})\b`), "$2 $1")
      // "3pm EST" in July means Eastern time, not an hour later.
      .replace(/((?::\d\d|\d\s?[ap]\.?m\.?|\bat\s+\d{1,2})\s?)([ecmp])st\b/gi, "$1$2T")
      // "zoom 2pm pacific with jo", but not "dinner 7pm central park"
      .replace(re(String.raw`((?::\d\d|\d\s?[ap]\.?m\.?)\s)(?:(e)astern|(c)entral|(m)ountain|(p)acific)(?:\s+time\b|(?=\s*(?:$|[,.;!?)]|(?:w|with|on|for|and|${DAY_WORD})\b)))`), (_m, time, ...zones: (string | undefined)[]) => `${time}${zones.slice(0, 4).find(Boolean)}T`)
      // "mon 28 dentist": a date when that is a Monday this month or next, or
      // when only a time follows it: "wed 30 2pm".
      .replace(WEEKDAY_DATE_RE, (m, weekday: string, nth: string | undefined, bare: string, at: number, all: string) => {
        // "every wednesday 30 squats"
        if (!nth && /\bevery\s+(?:other\s+)?$/i.test(all.slice(0, at))) return m;
        const day = Number(nth ?? bare);
        const first = nextDayOfMonth(day, today);
        const keys = [first, nextDayOfMonth(day, addDaysToDateKey(first, 1))];
        const after = all.slice(at + m.length);
        // "monday 18 invoices", and "monday 1st piano lesson" when the 1st is weeks away.
        if (nth ? day < 5 && NOUN_NEXT_RE.test(after) && first > addDaysToDateKey(today, 14) : COUNTED_NEXT_RE.test(after) && !PLURAL_THING_RE.test(after)) return m;
        const key = keys.find((k) => weekdayOfKey(k) === weekdayNumber(weekday));
        if (key) return `${weekday} ${MONTHS[split(key)[1] - 1]} ${day}`;
        return !nth && ONLY_TIME_RE.test(after) ? `${weekday} ${day}th` : m;
      })
      // "next week by friday", "next week thurs or fri", "this week thursday"
      .replace(
        re(String.raw`\b((?:this|next)\s+week),?\s+(?:((?:due(?:\s+(?:by|on))?|by|before)\s+)|on\s+)?(?!(?:sun|sat)${NOUN})(${WEEKDAY})\b(?:(\s*(?:[-–/&]|\b(?:or|and|to|thru|through)\b)\s*)(${WEEKDAY})\b)?`),
        (_m, week, lead = "", day, and, day2) => `${lead}${day} ${week}${and ? `${and}${day2} ${week}` : ""}`,
      )
      .replace(WEEK_THEN_DAY_RE, (m, next?: string, byWeekday?: string, byDate?: string, nth?: string) => {
        if (byDate) return `${byDate}the ${nth}${next ? " of next month" : ""}`;
        return OTHER_DAY_RE.test(byWeekday ?? "") ? m : `${byWeekday}${next ? " next week" : ""}`;
      })
      // "next month on the 5th", "next month by the 5th", "5th next month"
      .replace(/\bnext\s+month\s+(?:((?:by|before|due)\s+)|on\s+)?(?:the\s+)?(\d{1,2}(?:st|nd|rd|th))\b/gi, (_m, lead = "", day) => `${lead}the ${day} of next month`)
      .replace(/\b(\d{1,2}(?:st|nd|rd|th))\s+(?=next\s+month\b)/gi, "$1 of ")
      // Ranges chrono takes apart: "trip 12/26-12/30", "trip 12/26-30", "trip jan 3 through 10".
      .replace(/\b(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s?[-–]\s?(?=\d{1,2}\/\d)/g, "$1 - ")
      .replace(re(String.raw`\b(\d{1,2})/(\d{1,2})[-–](\d{1,2})(?![\d/]|${MEASURE}|${HARDWARE})`, "gu"), (m, month, from, to) =>
        Number(to) > Number(from) ? `${month}/${from} - ${month}/${to}` : m,
      )
      .replace(re(String.raw`\b(${MONTH}\.?\s+\d{1,2})\s+(?:through|thru|until|till)\s+(\d{1,2})\b(?!${CLOCK}|\s*${MONTH})`), "$1 - $2")
      .replace(re(String.raw`\b(${MONTH}\.?\s+\d{1,2})(?:st|nd|rd|th)?\s*(?:[-–]|\b(?:to|through|thru|until|till)\b)\s*(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b`), "$1 - $2")
      .replace(re(String.raw`(\d(?:st|nd|rd|th)?\s+)thru(?=\s+(?:\d|${MONTH}))`), "$1through")
      .replace(re(String.raw`\b(${WEEKDAY}\s+)thru(?=\s+${WEEKDAY}\b)`), "$1through")
  );
}

/* ------------------------------------------------------------------ */
/* What is not a date                                                  */
/* ------------------------------------------------------------------ */

/** "july fourth" */
const ORDINAL = String.raw`(?:(?:twenty|thirty)[\s-])?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|tenth|eleventh|twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|twentieth|thirtieth`;
const DAY_NUM = String.raw`(?:3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)?\b`;
/**
 * chrono reads "5 jan 8" as Jan 5, "5:30 dec 30" as the 30th of 2030, "jan 6
 * 10-11am" as Jan 6, 2010 and "jan 5 in the morning" as 5 am. But a number
 * before a month and its day is an hour or a count, and a short one after them
 * is no year. "∙" keeps the two apart: chrono allows it between a day and a
 * time, but not inside a date.
 */
const ASKED_TIME = String.raw`\d{1,2}(?::\d\d|\s?[ap]\.?m\.?)`;
const APART = [
  String.raw`(\b\d{1,2}(?::\d\d|st|nd|rd|th)?)\s(?=\s*${MONTH}\.?\s+${DAY_NUM}(?!(?:\s*(?:[-–]|to)\s*\d{1,2})?${CLOCK}|${UNIT}))`,
  String.raw`(\b(?:${MONTH}\.?\s+${DAY_NUM}|${DAY_NUM}\s+(?:of\s+)?${MONTH}\b\.?))(?:,(?=\s)|\s)(?=\s*(?:\d{1,2}(?!\d)|\d{3,4}\s?[ap]\.?m\b))`,
  String.raw`(\b(?:${MONTH}\.?\s+|\d{1,2}/)\d{1,2})\s(?=\s*(?:in\s+the\s+(?:morning|afternoon|evening)|at\s+night)\b)`,
  // "2:30 day after tomorrow" is not 30 days on, nor "2:30 a week from friday" 2:30 a.m.
  String.raw`(:\d\d|\bat\s+\d{1,2})\s(?=\s*(?:an?\s+)?(?:day|week|month)\s+(?:after|from|before)\b)`,
  // "pay rent friday, due on the 1st" is two days.
  String.raw`(\b${WEEKDAY})(?:,(?=\s)|\s)(?=\s*(?:due|by)\b(?!\s+(?:by\s+)?(?:the\s+)?(?:end|close|eod|[ce]ob)\b))`,
  // "wed next week to sat next week" begins on the wednesday.
  String.raw`(\b${WEEKDAY}\s+next\s+week)\s(?=\s*(?:[-–]|to|thru|through)\s*${WEEKDAY})`,
  // "2pm friday works": a whole date, not only a day that is asked about.
  String.raw`(\b(?:${ASKED_TIME}\s+(?:on\s+)?${DAY_WORD}|${DAY_WORD}\s+(?:at\s+)?${ASKED_TIME}))\s(?=\s*(?:works|instead|is)\b)`,
  // "work dec 24 until noon"
  String.raw`(\b(?:${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}/\d{1,2}))\s(?=\s*(?:to|until|till)\s+(?:\d{1,2}${CLOCK}|noon|midnight))`,
].map((source) => re(source, "giu"));

/** How the names of holidays start, for lookaheads. */
export const HOLIDAY = String.raw`christmas|xmas|new\s+year|nye|easter|halloween|thanksgiving|(?:st\.?\s+pat|valentine|mother|father|memorial|labor)\S*\s+day`;
const PLACE_WORD = String.raw`(?!(?:the|an?|to|on|in|at|for|and|with|${DAY_WORD})\s)[\p{L}.]+\s+`;
/** What makes the number before it a house's: "14 Oak St", "10 E 53rd St", "5 W 86th", and most often "1 world trade center". */
const STREET = String.raw`(?:(?:${PLACE_WORD}){0,2}(?:\d{1,3}(?:st|nd|rd|th)\s+)?(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|pkwy|hwy)\b(?!\.?${NOUN})|(?:[nsew]|north|south|east|west)\.?\s+\d{1,3}(?:st|nd|rd|th)\b)`;
const PLAZA = String.raw`(?:${PLACE_WORD}){1,2}(?:plaza|center|centre|square|tower|building)\b`;

const ASKED_ONE = String.raw`(?:${DAY_WORD}|${MONTH}\.?\s+\d{1,2}|\d{1,2}(?::\d\d|\s?[ap]\.?m\.?))`;
const ASKED = String.raw`${ASKED_ONE}(?:\s+(?:or|and|&)\s+${ASKED_ONE})?`;

const ANY_DAY = String.raw`(?:${DAY_WORD}|${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}/\d{1,2})`;

/** Group 1 stays and group 2 is hidden from chrono, which would take it for a date. */
const NOT_DATES = [
  // "venmo Sam $20 friday", "cable guy between 8 and 12 tomorrow"
  String.raw`()([$£€]\d[\d,.]*|\bbetween\s+\d{1,2}\s+and\s+\d{1,2}\b(?!${CLOCK}))`,
  // "1/2 gallon milk", "1/2-3/4 inch pipe", "1/4-20 bolts", "size 7 1/2 boots", "9/11 museum",
  // but not "1/8 turn in taxes", "1/4 pack for trip", "jo 1/4 day off" or "dinner for 4 1/4 7pm"
  String.raw`()(\b1/2\s*(?:&|and|n)\s*1/2\b|\b(?!(?!1/2)\S+\s+day\s+off\b)${FRACTION}(?!\s+(?:turn\s+(?:in|on|off|up|down)|(?:pack|case)\s+(?!of\b)\p{L}))(?=(?:\s?-\s?\d{1,2}(?:/\d{1,2})?)?${MEASURE}|${HARDWARE})|\b(?:\d|1[0-5])\s+(?:1/[24]|3/4)(?!\d|\s+(?:at\s+)?\d{1,2}${CLOCK})|\b\d{1,2}/\d{1,2}-\d{1,2}(?=${HARDWARE})|\b24/7\b|\b9/11(?=\s+(?:museum|memorial)\b))`,
  // "kids pjs size 10/12", "locker combo 12-24-36"
  String.raw`(\bsizes?\s+)((?:\d{1,2}\s)?\d{1,2}/\d{1,2}\b)`,
  String.raw`(\b(?:combo|combination|code|lock(?:er)?|pin)\s+(?:is\s+)?)(\d{1,2}([\s-])\d{1,2}\3\d{1,2}\b)`,
  // "buy 1/4 round trim", "patch hall with 1/2 drywall"
  // but not "gift for the 1/3 party"
  String.raw`(\b(?:buy|need|get|grab|order|return|exchange|install|cut|sand|stain|paint|patch|drill|use|add|take|give|make|eat|drink|with|an?|the)\s+)(${FRACTION}(?=${NOUN}|\s+(?:in|the|my|our)\s)(?!\s+(?:\p{L}+\s+)?(?:${HELD}|party|trip|tix|tickets|slip|visit|conference|hike|wedding|recital|deadline|bill|invoice|statement|payment|report|slides|notes|agenda|deck|memo|draft|exam|test|homework|hw|essay|presentation)\b))`,
  // "stop at 7/11 for ice", "7/11 run"
  String.raw`(\b(?:at|near|(?:go|run|walk|stop|swing|drop|drive|head)\s+(?:over\s+|in\s+)?(?:to|by|in|into))\s+(?:the\s+)?)(7/11\b)`,
  String.raw`(\b\p{L}+\s+from\s+)(7[/-]11\s*$)`,
  String.raw`()(\b7[/-]11(?=\s+(?:run|coffee|slurpees?|gas|hot\s+dogs?|snacks|ice)\b)|\b7[\s-]?eleven\b)`,
  String.raw`(\b(?:at|by|near)\s+(?:the\s+)?)(7-11\b(?!\s?[ap]\.?m\b))`,
  // "k cups 12 ct", but not "call Jo at 3 ct"
  String.raw`(^|\b(?!(?:at|by)\s)[\p{L}\p{N}]+[\s/]+|[^\p{L}\p{N}\s]\s*)(\d{1,3}\s?(?:ct|pk|pcs?)\b(?!\s+scan))`,
  // "vitamin d 2 a day", but not "at 2 a week from friday"
  String.raw`(^|[^:\p{N}])(\d{1,3}(?=\s+an?\s+(?:day|week|month|night|piece|person|pop)\b(?!\s+(?:from|before|after)\b)))`,
  // "8am ct scan", "4pm pt session", "dinner 7pm mt kisco", and "friday 2pm pt with marcus", but not "zoom friday 2pm pt with jo"
  String.raw`()(\bct(?=\s+scan)|\bpt(?=\s+(?:appts?|appointments?|sessions?|evals?|exercises?|homework|visits?|consult))|\bmt(?=${NOUN}))`,
  String.raw`(^\s*(?:(?:${DAY_WORD}|at|\d{1,2}(?::\d\d)?\s?(?:[ap]\.?m\.?)?)\s+)*)(pt(?=\s+w(?:ith)?\b))`,
  // "for the next 7 days" and "for 20 minutes" are how long, not when.
  String.raw`()(\bfor\s+(?:the\s+next\s+(?:(?:${COUNT}|few|couple\s+of)\s+)?|next\s+${COUNT}\s+)(?:minute|hour|day|week|month|year)s?\b)`,
  String.raw`()(\bfor\b)`,
  // "coffee 7th and 16th tomorrow" is a street corner.
  String.raw`()(\b\d{1,2}(?:st|nd|rd|th)\s+(?:and|&)\s+\d{1,2}(?:st|nd|rd|th)\b(?=\s.*\b${DAY_WORD}\b)(?!\s+${WEEKDAY}))`,
  // "reconcile december by the 10th", on the 22nd, and "call april by the 5th"
  String.raw`()(\b${MONTH}(?=\s+(?:on|due|(?:due\s+)?by|before)\s+the\s+${NTH_DAY}\b))`,
  // "bins 2nd and 4th tuesday" are two days, and one task holds one.
  String.raw`()(\b(?:every\s+)?(?:\d(?:st|nd|rd|th)|first|second|third)\s+(?:and|&)\s+(?:\d(?:st|nd|rd|th)|second|third|fourth|last)\s+${WEEKDAY}s?\b(?:${OF_MONTH})?)`,
  // "flight changed from 7am to 9am friday" is at 9 now,
  String.raw`(${HAS_MOVED})(from\s+\d{1,2}(?::\d\d)?(?:\s?[ap]\.?m\.?)?\s+to(?=\s+\d{1,2}${CLOCK}))`,
  // but "practice moved from 5 to 6 tonight" and "call jo to change our reservation from 7 to 8" don't say which half.
  String.raw`(${MOVED})(from\s+\d{1,2}(?::\d\d)?(?:\s?[ap]\.?m\.?)?\s+to\s+\d{1,2}(?::\d\d)?(?:\s?[ap]\.?m\b\.?)?(?![\d:/]))`,
  // "dentist moved from tues to thurs"
  String.raw`(\b(?:moved|changed|rescheduled|pushed|switched|postponed)\s+(?:\S+\s+){0,2}?from\s+)((?:(?!to\s)\S+\s+){0,3}(?!to\s)\S+)(?=\s+to\s)`,
  // "gym every day at 6 except sunday"
  String.raw`(\b(?:except|excluding|not)\s+(?:(?:for|on)\s+)?)(${ANY_DAY}(?:(?:\s*[,/&]\s*|\s+(?:and|or)\s+)${ANY_DAY})*)\b`,
  // "last week's email", "last minute gifts", "last day to return", "waiting since monday", "2 weeks before christmas"
  String.raw`()(\b(?:last|past|since)\s+(?:(?:day|week(?:end)?|${WEEKDAY})\b(?!${OF_MONTH})|(?:(?:${COUNT}|few|couple\s+of)\s+)?(?:second|minute|hour|month|quarter|year)s?\b|(?:${COUNT}|few|couple\s+of)\s+(?:day|week|weekend)s?\b(?:${OF_MONTH})?|(?:night|today|tonight|tomorrow|${MONTH}(?:\s+\d{1,2})?)\b)|\b(?:yesterday|ago)\b)`,
  // "check in 24 hrs before flight"
  String.raw`()(\bin\s+(?:${COUNT})\s?(?:min(?:ute)?s?|hours?|hrs?|days?|weeks?)(?=\s+before\b(?!\s+(?:\d|noon|midnight))))`,
  String.raw`(\b(?:min(?:ute)?|hour|hr|day|week|month|year)s?\s+)((?:before|after)\b)(?!\s+(?:next|noon|midnight)\b|\s+(?:the\s+)?(?:\d|${DAY_WORD}\b|${MONTH}\b))`,
  // "pack weekday lunches"
  String.raw`(^|\b(?!(?:every|each|next)\s)\p{L}+\s+)(weekday(?=${NOUN}))`,
  // "the weekend of jan 9" is read from its date. "Friday after next" may be either of two.
  String.raw`()(\bweekend(?=\s+of\s+(?:(?:the\s+)?\d|${MONTH}\.?\s+\d))|\b(?:${WEEKDAY}|weekend)\s+after\s+next\b(?!\s+\p{L}))`,
  String.raw`(\babout\s+(?:the|our|my|your)\s+)(\d{1,2}(?::\d{2})?\s?(?:[ap]m)?\b(?!/))`,
  // "order #4521", where chrono would find the year 4521
  String.raw`()(#\d+|\b(?!20\d\d\b)\d{4,}\b(?!\s[ap]\.?m\b))`,
  // "monday 18 month checkup 3pm", "thursday 14 lb turkey"
  String.raw`(^|\b(?!(?:in|within|every|next|last|past)\s)\S+\s+)(\d{1,3}(?=[\s-](?:min(?:ute)?|hour|hr|day|week|wk|month|mo|year|yr|lb)${NOUN}))`,
  // "prep for 1-1 friday", "notes after 1 on 1"
  String.raw`()(\b1(?:-|\s+on\s+)1\b(?![-/]))`,
  // "sun-dried", "sun screen", "invite 5 to 6 people", "pick up at 14 Oak St"
  String.raw`()(\b(?:sun|mon|wed|fri|sat)(?=-(?!${WEEKDAY}\b)\p{L})|\bsun(?=\s+(?:screen|block|cream|glasses|hats?|dress|shirts?|shades?|umbrella|visors?|stuff|protection|room|porch|deck|roof|lamp|tea|chips|butter|dried|maid|bum|gold|lotion|tan)\b))`,
  // "fly home the wednesday before thanksgiving"
  String.raw`()(\b${WEEKDAY}(?=\s+(?:before|after)\s+(?:${HOLIDAY}|spring\s+break|winter\s+break)))`,
  // "sunday school snacks", but not "sunday school at 9:30" or "sunday school pageant 10am"
  String.raw`(\S\s+)(sunday(?=\s+school\b(?!\s+(?:at\s+)?\d)))`,
  String.raw`(^\s*)(sunday(?=\s+school\b(?!.*(?:\d${CLOCK}|\s(?:at\s+)?\d{1,2}\b))))`,
  // "sunday times", "tonight show tickets", "midnight blue polish"
  String.raw`()(\bsunday(?=\s+times\b)|\btonight(?=\s+show\s+(?:tickets|tix|taping)\b)|\bmidnight(?=\s+(?:blue|black|snacks?|oil)\b))`,
  // "submit eob", "call aetna about the eob", but not "send report eob"
  String.raw`(^\s*\S+\s+|\b(?:the|an?|my|our|this|per|about|find|get|dental|medical|insurance)\s+)(eob\b)`,
  // "corn on the cob"
  String.raw`(\b(?:corn|the)\s+)(cob\b)`,
  // "dry january", "high noon 8 pk"
  String.raw`(\b(?:dry|sober|no\s+spend)\s+)((?:january|jan|october|oct|november|nov)\b(?!\s*\d))`,
  String.raw`(^|[^t]\s+)(high\s+noon\b)`,
  // and the days that come once a year: "good friday no school", "black friday sale".
  String.raw`()(\b(?:(?:ruby|giving|fat|shrove)\s+tue|(?:tgi|good|black)\s+fri|cyber\s+mon|ash\s+wed|(?:palm|easter|super\s?bowl)\s+sun|easter\s+mon)\p{L}*)`,
  // "12 pt cardstock", but not "at 3 pt" or "call acme friday 10 pt"
  String.raw`(\b(?!(?:at|by|${DAY_WORD})\s)[\p{L}\p{N}]+\s+\d{1,3}\s?|^\s*\d{1,3}\s?|\b\d{1,3}\s?)(pt\b(?=\s+(?:font|type|card\w*|paper|text|lead|bold)\b))`,
  String.raw`(^\s*|\b(?!(?:from|${MONTH}\.?)\s)\S+\s+|[^\p{L}\p{N}\s:]\s*)(\d{1,2}\s+to\s+\d{1,2}(?=${NOUN}))`,
  String.raw`(\b(?:at|by|near)\s+|(?:^|[^\d\s])\s+to\s+)(\d{1,2}(?!\s+[ap]\.?m\b)(?=\s+${STREET}))`,
  // "wedding at 1 bryant park plaza saturday 5pm", but not "meet sarah at 6 union square"
  String.raw`(\b(?:at|by|near|to)\s+)((?:[12]|1[3-9]|[2-9]\d)(?!\s+[ap]\.?m\b)(?=\s+${PLAZA})|\d{1,2}(?=\s+${PLAZA}.*\d${CLOCK}))`,
  // "storytime ages 3 to 5 saturday"
  String.raw`(\b(?:read|(?:age|page|chapter|slide|item|problem|question|lesson|unit|module|section|exercise|verse|grade)s?)\s+)(\d{1,2}\s+(?:to|and|or)\s+\d{1,2}\b)`,
  // Words that are also time zones: "3pm get haircut" was read as Georgia's 3pm.
  String.raw`()(\b(?:act|art|cast|cat|cot|east|eat|get|gilt|hap|hat|hay|lint|mart|nut|pet|pont|vet|west|wet|wit)\b)`,
].map((source) => re(source, "giu"));

/** The same for days that something else in the line has: an hour after them is that thing's too. */
const NOT_ITS_DAY = [
  // "does sat work for dinner?", "ask mom if 2pm is ok", "is mon a holiday" ask about the day itself,
  // and so does "can we do friday instead", but not "gym friday instead".
  String.raw`(\b(?:does|do|would|will)\s+)(${ASKED})(?=\s+work\b)`,
  String.raw`()(\b${ASKED})(?=\s+(?:works\b|is\s+(?:ok|okay|good|fine|better|too)\b))`,
  String.raw`(\b(?:can|could|ask|see|check|if|maybe|how\s+about)\s(?:.*\s)?)(${ASKED})(?=\s+instead\b(?!\s+of))`,
  String.raw`(\b(?:is|are|would)\s+)(${ASKED})(?=\s+(?:(?:be\s+)?(?:ok|okay|good|fine|better|too\s+(?:late|early|soon))|an?\s+(?:holiday|half\s+day|snow\s+day|day\s+off))\b)`,
  // "call Sam about friday", "email Mark about the march budget", but not "remind me about friday's game"
  String.raw`(\bme\s+about\s+)(${DAY_WORD}(?=[\s.!?]*$))`,
  String.raw`((?:^|\s)(?!me\s)\S+\s+(?:about|re|regarding):?\s+(?:(?:the|our|my|your|his|her|their)\s+)?|^\s*(?:about|re|regarding):?\s+(?:the\s+)?)((?:(?:this|next)\s+)?(?:week(?:end)?|month|${DAY_WORD}|${MONTH}(?:\s+\d{1,2}(?:st|nd|rd|th)?)?|\d{1,2}/\d{1,2})\b(?:\s+(?:morning|afternoon|evening|night)\b)?(?:[\s∙]+(?:at\s+)?\d{1,2}(?:${CLOCK}|(?!\S)))?)`,
  // "sat prep book"
  String.raw`()(\bsat(?=\s+(?:prep|(?:practice\s+)?tests?|exams?|tutor(?:ing)?|scores?|registration|words|study\s+guide)\b))`,
].map((source) => re(source, "giu"));
/** What a hidden letter is replaced with, and one of a day that something else has. */
const HIDDEN = "\uE002";
export const HIDDEN_DAY = "\uE003";

const WEEKEND_LEAD_RE = /\b(?:the|this|next|on|over|during|by|before|after|of)\s+$/i;
const MONTH_LEAD_RE = /(?:\d(?:st|nd|rd|th)?|\b(?:in|of|by|before|until|till|after|from|since|due|this|next|early|late|mid|starting|beginning))[\s-]+$/i;
/** What counts as a date only after such a word. */
const NEEDS_LEAD: [word: RegExp, lead: RegExp][] = [
  // "sitter 6-10 sat": hours without am or pm, which chrono starts reading at the 10.
  [
    re(String.raw`\b\d{1,2}\s?[-–]\s?\d{1,2}(?![\d/-]|${CLOCK}|\s*${MONTH})`, "giu"),
    re(String.raw`(?:\b(?:at|from|${MONTH}\.?)\s*|[\d/:.∙-]\s?)$`),
  ],
  // Months that are also names or words: "in april", "may 5", "june third", but not "call april".
  [
    re(String.raw`\b(?:jan|march|april|may|june|august)\b(?!(?:\.?\s*|-)\d{1,2}(?:st|nd|rd|th)?\b(?!/|:\d|\s?[ap]m|\s+times\b)|,?\s+20\d\d\b(?!-)|\s+(?:${ORDINAL})\b)`, "giu"),
    MONTH_LEAD_RE,
  ],
  // Any month right before a noun: "send november invoice", "file march 2026 receipts".
  [
    re(String.raw`\b(?:january|feb(?:ruary)?|july|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|${MONTH}\.?\s+20\d\d)\b(?=${NOUN})(?!\s+(?:sometime|or|and|maybe|${ORDINAL})\b)`, "giu"),
    MONTH_LEAD_RE,
  ],
  // "pack weekend bag", "plan long weekend", but not "weekend brunch at 11"
  [re(String.raw`\bweekend(?!\s+of\b)(?=${NOUN})(?!\s.*(?:\d${CLOCK}|\bat\s+\d))|\blong\s+weekend\b`, "giu"), WEEKEND_LEAD_RE],
  [re(String.raw`\bweekend(?!\s+of\b)(?=${NOUN})(?=\s.*(?:\d${CLOCK}|\bat\s+\d))`, "giu"), re(`^\\s*$|${WEEKEND_LEAD_RE.source}`)],
  // "at 10.30", but not "milk 3.49 friday"
  [/\b\d{1,3}\.\d\d\b(?!\s?[ap]\.?m\b|\s?[-–.]\s?\d)/gi, re(String.raw`\b(?:at|by|before|until|till|after|around|from|to|${DAY_WORD})\s+$|\d\s?[-–.]\s?$`)],
  // "3 weeks from now", but not "good for now" or "buy now pay later"
  [/\bnow\b/gi, /\b(?:minute|min|hour|hr|day|week|month|year)s?\s+from\s+$/i],
  // "the night before jan 9", but not "movie night before friday"
  [re(String.raw`\bnight(?=\s+before\s+(?:${DAY_WORD}|${MONTH})\b)`, "giu"), /\bthe\s+$/i],
  // "in the morning", "friday night", but not "movie night"
  [
    re(String.raw`\b(?:morning|afternoon|evening|night(?!\s+before\s+(?:${DAY_WORD}|${MONTH})\b))\b`, "giu"),
    // "Leave the light on at night" is every night.
    re(String.raw`(?:\d(?:st|nd|rd|th)?|\b(?:this|in(?:\s+the)?|by|before|until|till|(?:${DAY_WORD}|${HOUR}(?:${CLOCK})?)\s+at|${DAY_WORD}))\s+$`),
  ],
];

/** A bare 10 to 24, which chrono takes for the hour: "meeting 10 friday". */
const BARE_HOUR_RE = re(
  String.raw`\b(?:1\d|2[0-4])\b(?!\s?[-–/]\s?\d|${CLOCK}|\s+(?:of\s+)?${MONTH}|\s*(?:hours?|hrs?|days?|weeks?|months?|years?|min(?:ute)?s?\s+(?:from|later|before|after))\b)`,
  "giu",
);
const HOUR_LEAD_RE = re(String.raw`(?:\b(?:at|by|before|until|till|after|around|about|from|to|in|within|every|next|the|on|hours?|hrs?|${MONTH}\.?)\s*|[/:.–-]\s?)$`);
const TIME_RE = re(String.raw`\d${CLOCK}|\bat\s+(?:1[0-2]|[1-9])\b`);
const UNIT_NEXT_RE = re(`^${UNIT}`);
const RANGE_NEXT_RE = re(String.raw`^\s*(?:${UP_TO}|or\b)\s*\d`);
/** "cook for 12 saturday", "book a table for 10 friday 7pm", but not "set an alarm for 10 tomorrow". */
const COUNTED_RE = /^\s*(?:bring|buy|send|read|watch|run|pay|venmo|zelle|owe|give|pack|bake|print)(?:\s+\S+)?\s+$/i;
const isHeadCount = (before: string, after: string) =>
  /\bfor\s+$/i.test(before) &&
  (TIME_RE.test(after) || !/\b(?:set|alarm|remind(?:er)?|(?:re)?schedule|call|meeting|appointment|appt|book|move)\b(?!.*\btable\b)/i.test(before));

function isHour(n: string, before: string, after: string): boolean {
  if (HOUR_LEAD_RE.test(before)) return true;
  // Nobody writes 8pm as a bare "20", and "field 11 saturday 9am" gives its hour elsewhere.
  if (Number(n) > 12 || COUNT_LEAD_RE.test(before) || COUNTED_RE.test(before)) return false;
  if (isHeadCount(before, after) || UNIT_NEXT_RE.test(after)) return false;
  return RANGE_NEXT_RE.test(after) || !(TIME_RE.test(before) || TIME_RE.test(after));
}

/** `text` with what only looks like a date blanked out, at the same length. */
export function hideNonDates(text: string): string {
  const hide = (s: string) => HIDDEN.repeat(s.length);
  let seen = text;
  for (const pattern of APART) seen = seen.replace(pattern, "$1∙");
  for (const pattern of NOT_ITS_DAY) seen = seen.replace(pattern, (_m, stays: string, s: string) => stays + HIDDEN_DAY.repeat(s.length));
  for (const pattern of NOT_DATES) seen = seen.replace(pattern, (_m, stays: string, s: string) => stays + hide(s));
  seen = seen.replace(BARE_HOUR_RE, (n, at: number) => (isHour(n, text.slice(0, at), text.slice(at + n.length)) ? n : hide(n)));
  for (const [word, lead] of NEEDS_LEAD) {
    seen = seen.replace(word, (s: string, at: number, all: string) => (lead.test(all.slice(0, at)) ? s : hide(s)));
  }
  // chrono can take minutes over "couple days couple days …", pasted a dozen times.
  let couples = 0;
  return seen.replace(/couple/gi, (s) => (++couples > 2 ? hide(s) : s));
}

/* ------------------------------------------------------------------ */
/* Dates chrono does not know                                          */
/* ------------------------------------------------------------------ */

/** Nothing yet but a time: the "9pm" of "9pm new year's eve party". */
const TIME_FIRST_RE = re(
  String.raw`^\s*(?:(?:(?:at|from|around|about)\s+)?(?:\d{1,2}(?::\d\d)?\s?(?:[ap]\.?m\.?|o\W?clock)?(?:\s?(?:[-–]|to\b)\s?\d{1,2}(?::\d\d)?\s?(?:[ap]\.?m\.?)?)?(?:\s?[ecmp]s?t)?|noon|midnight)[\s,–-]+)?$`,
);
const END_OF_DAY = String.raw`(?:(?:at\s+)?(?:the\s+)?end\s+of\s+(?:the\s+)?(?:work\s?)?day|(?:close|end)\s+of\s+business|eod|[ce]ob)`;
/** "a week from friday", "90 days from dec 25", "the night before jan 9", "2 days before the 26th" */
const LATER_RE = re(
  String.raw`\b(?:(?:(?:an?|one|1|the)\s+|(?=(?:week|month)\s+from\b|(?:day|week)\s+(?:before|after)\b))(day|night|week|month)|(${COUNT})\s+(day|week|month)s)\s+(from|after|before)\s+(?:(${DAY_WORD})|(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?|the\s+(\d{1,2})(?:st|nd|rd|th))\b`,
);
const DAY_END_RE = re(String.raw`\b(?:(${DAY_WORD}),?\s+(?:due\s+)?(?:by\s+|at\s+)?)?${END_OF_DAY}(?:\s+(?:(?:on|this)\s+)?(${DAY_WORD})(?!,?\s+(?:${MONTH}\.?\s+\d|\d{1,2}/\d)))?\b`);
const SPAN_END_RE = re(
  // "The end of week 3" and "year 1" are a course's.
  String.raw`\b(?:(?:at\s+)?(?:the\s+)?end\s+of\s+(?:(?:the|this|(next))\s+)?(?:(week|weekend|month|year)(?!\s+\d{1,2}(?:$|[\s,.;!?)])(?!\s*(?:[ap]\.?m|o\W?clock)\b))|(${MONTH})(?:\s+(20\d\d))?)|(eow|eom|eoy))\b`,
);
/**
 * "Buy end of year gifts" and "end of year party" name something by it. "By end
 * of year send gifts" and "end of month pay rent" say when.
 */
const PERIOD_END_RE = /\b(?:end|close)\s+of\s+(?:(?:the|this|next)\s+)?(?:work\s?)?(?:day|week|month|year|business)\b|\beo[dwmy]\b|\b[ce]ob\b/i;
const PERIOD_NAME_RE = /^\s+(?:party|gifts?|cards?|sale|bonus|reports?|reviews?|summary|recap|meeting|statements?|tax(?:es)?|inventory|close|checklist|concert|show|picnic|banquet|exams?|tests?|donations?|letter)\b/i;
/** "early next week", "the start of next month", "early next year" */
const NEXT_PART_RE = /\b(?:(early|first\s+thing|mid|late)[\s-]+|(?:the\s+)?(start|beginning|middle)\s+of\s+)next\s+(week|month|year)\b/i;
/**
 * "first monday of the month", "last weekend in january", "the 5th of next
 * month", "mid june", "first friday", "2nd friday", "every third friday", but not "jan 2nd friday".
 * But "leave early dec 24" is about the 24th, and "running late may need ride"
 * about no month.
 */
const IN_MONTH_RE = re(
  String.raw`\b(?:(?:on|in|at)\s+)?(?:(early|mid|late)[\s-]+(?!may\s+(?:need|be|have|skip|not|want|take|miss|come|go|get|arrive|leave|rain|snow)\b)(${MONTH})\b(?:\s+20\d\d\b)?(?!\.?\s*${DAY_NUM}(?!:\d|${CLOCK}|${UNIT}))|(?:every\s+)?(?:the\s+)?(?:(beginning|start|middle)(?=\s+of)|(first|second|third|fourth|last|\d{1,2}(?:st|nd|rd|th))(?:\s+(day|week(?:end)?|${WEEKDAY})|(?=\s+of\s+(?!${MONTH}\b))))${OF_MONTH}|(?:every\s+(?=[flt1345])|(?:on\s+(?:the\s+)?)?(?=[1-4]|first|second|third|fourth))(first|second|third|fourth|last|[1-5](?:st|nd|rd|th))\s+(${WEEKDAY})\b)`,
);
/** What "2nd" ends or "2nd friday" goes on from: "jan 2nd friday", "every 2nd friday". */
const NAMES_DAY_RE = re(String.raw`(?:\b${MONTH}\.?|\bevery|\d)\s+$`);
/** "by the weekend", "after the weekend call mom". "The weekend party" is none. */
const WEEKEND_RE = re(
  String.raw`(?:^\s*(?:after|before|by|over|during)\s+the\s+weekend\b|\bthe\s+weekend\b(?!(?!\s+(?:or|and|then|so|but|if)\b)${NOUN}))(?!\s+(?:of|after)\b)`,
);
const BEFORE_NTH = String.raw`(?:(?:due\s+)?(?:on|by)|due|before|until|till|after)`;
const NTH = String.raw`([12]?\d|3[01])(?:st|nd|rd|th)\b`;
/** "the 26th to the 30th": the first of them is the day. */
const TO_NTH = String.raw`\s*(?:[-–]|to|through|thru|until|till)\s*(?:the\s+)?\d{1,2}(?:st|nd|rd|th)\b`;
/** "the 5th", "by 15th", "friday the 30th", "3rd at 4", "vet 14th 3pm". */
const NTH_RE = re(
  String.raw`\b(?:(?:${BEFORE_NTH}|${WEEKDAY},?)\s+(?:the\s+)?|the\s+|(?=\d+\p{L}+(?:\s+at\s+\d|\s+\d{1,2}${CLOCK}|${TO_NTH})))${NTH}(?:${TO_NTH})?`,
);
const NTH_NAME_RE = re(String.raw`^\s+(?:${NTH_NAMES})\b`);
/** "after the 2nd interview", but "the 15th interview with Acme" is on that day. */
const NTH_FEW_RE = /^\s+(?:class|game|child|kid|appointment|appt|interview|payment|cup|batch|notice|exit|cousin|car)\b/i;
/** "lunch on 5th & main", "turn right on 5th" */
const CORNER_RE = re(String.raw`^\s*[&/]\s*(?!${DAY_WORD}|${MONTH})\p{L}|^\s+and\s+(?:main|oak|pine|elm|maple|cedar|park|broadway|market|madison|washington|lincoln|jefferson|state|lake|spring|vine)\b`);
const TURN_RE = /\b(?:left|right)\s+$/i;
/** "meet dana 86th and 3rd 4pm", but not "bins 1st and 15th": no month has that many days, or counts them down. */
const isCorner = (nth: string, before: string) => {
  const first = Number(/\b(\d+)(?:st|nd|rd|th)\s*(?:and|&|\/)\s*$/i.exec(before)?.[1]);
  return first > 31 || first > Number(nth);
};
const WEEKDAY_FIRST_RE = re(String.raw`^${WEEKDAY}\b`);
/** "saturday 12th june" */
const MONTH_NEXT_RE = re(String.raw`^\s+${MONTH}\b`);
/**
 * Whether "the Nth" before another word says when: "on the 14th dr lee 2pm",
 * "the 30th drop off rental", "by 5th send form". "The 2nd draft" is none.
 */
function saysNth(m: RegExpMatchArray, before: string, after: string): boolean {
  if (CORNER_RE.test(after) || isCorner(m[1], before) || TURN_RE.test(before) || MONTH_NEXT_RE.test(after)) return false;
  if (!NOUN_NEXT_RE.test(after)) return true;
  // "sat 1st swim lesson": no Saturday in sight is the 1st, or it would be a date by now.
  if (Number(m[1]) < 5 && WEEKDAY_FIRST_RE.test(m[0])) return false;
  if (NTH_NAME_RE.test(after) || (Number(m[1]) < 5 && NTH_FEW_RE.test(after))) return false;
  const starts = TIME_FIRST_RE.test(before);
  if (starts && !/^the\b/i.test(m[0])) return true;
  return (starts || /^on\b/i.test(m[0])) && (Number(m[1]) > 4 || TIME_RE.test(after));
}
/** "home by 6", "by 6 call mom", "home by 4 for the delivery" (its "for" is hidden): chrono needs an "at", or minutes. */
const BY_HOUR = String.raw`(?:by|before|until|till|after|around)\s+(1[0-2]|[1-9])`;
const BY_HOUR_RE = re(
  String.raw`\b${BY_HOUR}(?=\s*(?:$|∙|[-–,.;:!?)](?!\d)|(?:\uE002{3}|(?:on|or|and|then|so|${DAY_WORD})\b)))|^\s*${BY_HOUR}(?=\s+\S)`,
);
/** "cut sugar by 3", "turn heat down by 3", "a 2 by 4", "invite around 10", "stop after 2", and "by 2 more chairs". */
const AMOUNT_LEAD_RE = /^\s*(?:cut|reduce|lower|raise|increase|divide|multiply|scale|extend|bump|turn\s+(?:up|down)|drop\s+(?:\S+\s+)?(?:price|rate|rent|dose))\b|\b(?:win|lose|lead|down|short|extra)\s+$|^\s*off\s+$/i;
const AROUND_LEAD_RE = /\b(?:invite|order|buy|need|bring|make|bake|print)\s+$/i;
const STOP_LEAD_RE = /\b(?:stop|quit|limit)\s+$/i;
function isAmount(m: RegExpMatchArray, text: string): boolean {
  const before = text.slice(0, m.index);
  const [by, around, after] = [/^\s*by\b/i, /^\s*around\b/i, /^\s*after\b/i].map((word) => word.test(m[0]));
  // "No coffee after 2" is a rule for every day.
  if (after && (STOP_LEAD_RE.test(before) || /^\s*no\s/i.test(before))) return true;
  // "finish chapter 3 by 5" and "dinner for 2 by 7" (its "for" is hidden) say when.
  const sized = /(?:^|[^\s\uE002]\s+)(?:1[0-2]|[1-9])\s+$/.test(before) && !COUNT_LEAD_RE.test(before.replace(/\d+\s+$/, ""));
  return (by && (sized || AMOUNT_LEAD_RE.test(before))) || (around && AROUND_LEAD_RE.test(before)) || COUNTED_NEXT_RE.test(text.slice(before.length + m[0].length));
}

/** The day a DAY_WORD stands for, today without one. */
function dayNamed(word: string | undefined, today: string): string {
  if (!word || /^to(?:day|night)$/i.test(word)) return today;
  if (/^tomorrow$/i.test(word)) return addDaysToDateKey(today, 1);
  return addDaysToDateKey(today, (weekdayNumber(word) - weekdayOfKey(today) + 7) % 7);
}

/** The last day of this or the next week, weekend, month or year, or of a named month. */
function spanEnd(unit: string, next: boolean, today: string): string {
  const [y, m] = split(today);
  const weekday = weekdayOfKey(today);
  const plus = next ? 1 : 0;
  if (/^(?:week|eow)$/i.test(unit)) {
    // A work week ends on Friday. On a Saturday, that leaves today.
    const friday = addDaysToDateKey(today, 5 - weekday + 7 * plus);
    return friday < today ? today : friday;
  }
  if (/^weekend$/i.test(unit)) return addDaysToDateKey(today, ((7 - weekday) % 7) + 7 * plus);
  if (/^(?:month|eom)$/i.test(unit)) return dayOfMonthKey(y, m + plus, 31);
  if (/^(?:year|eoy)$/i.test(unit)) return `${y + plus}-12-31`;
  const month = monthNumber(unit);
  return dayOfMonthKey(month < m ? y + 1 : y, month, 31);
}

/**
 * The first day of the early, middle or late part NEXT_PART_RE found: Monday,
 * Wednesday or Thursday; the 1st, 15th or 21st; January, July or October.
 */
function partOfNext(m: RegExpMatchArray, today: string): string {
  const [y, month] = split(today);
  const part = /^mid/i.test(m[1] ?? m[2]) ? 1 : /^late$/i.test(m[1] ?? "") ? 2 : 0;
  if (/^week$/i.test(m[3])) return addDaysToDateKey(today, 1 + ((7 - weekdayOfKey(today)) % 7) + [0, 2, 3][part]);
  if (/^month$/i.test(m[3])) return dayOfMonthKey(y, month + 1, [1, 15, 21][part]);
  return dayOfMonthKey(y + 1, [1, 7, 10][part], 1);
}

/** The first such weekday from `from` on. */
const weekdayFrom = (from: string, weekday: number) => addDaysToDateKey(from, (weekday - weekdayOfKey(from) + 7) % 7);
const nthWeekday = (year: number, month: number, nth: number, weekday: number) => weekdayFrom(dayOfMonthKey(year, month, 7 * nth - 6), weekday);

/** The day IN_MONTH_RE found. A part of a month counts from its first day, as a month does. */
function dayInMonth(m: RegExpMatchArray, today: string): string | null {
  const [, part = m[3], ofPart, , nth = m[9], unit = m[10], next, ofYear, ofMonth] = m;
  // "the 1st and 15th of every month"; the middle of a year is no day of January.
  if ((!unit && /\b(?:every|each)\b/i.test(m[0])) || (ofYear && /^mid/i.test(part ?? ""))) return null;
  const last = /^last$/i.test(nth ?? "");
  const late = /^late$/i.test(part ?? "");
  const dayIn = (year: number, month: number): string => {
    if (part) return dayOfMonthKey(year, month, /^mid/i.test(part) ? 15 : late ? 21 : 1);
    if (!unit || /^day$/i.test(unit)) return dayOfMonthKey(year, month, last ? 31 : count(nth));
    const from = last ? addDaysToDateKey(dayOfMonthKey(year, month, 31), -6) : dayOfMonthKey(year, month, 7 * count(nth) - 6);
    if (/^week$/i.test(unit)) return from;
    return weekdayFrom(from, /^weekend$/i.test(unit) ? 6 : weekdayNumber(unit));
  };
  const [thisYear, thisMonth] = split(today);
  const said = Number(/\b20\d\d$/.exec(m[0])?.[0]);
  const year = said || thisYear + (next && ofYear ? 1 : 0);
  const name = ofPart ?? ofMonth ?? (ofYear && (last ? "dec" : "jan"));
  const month = name ? monthNumber(name) : thisMonth + (next ? 1 : 0);
  const key = dayIn(year, month);
  if (said || key >= today) return key;
  // "Late december" and "the first week of january" go on for a while.
  const lasts = part ? (name ? 9 : 0) : /^week$/i.test(unit ?? "") ? 6 : /^weekend$/i.test(unit ?? "") ? 1 : 0;
  if ((late ? dayOfMonthKey(year, month, 31) : addDaysToDateKey(key, lasts)) >= today) return today;
  return name ? dayIn(year + 1, month) : dayIn(year, month + 1);
}

/** The day LATER_RE found. */
function dayLater(m: RegExpMatchArray, today: string): string | null {
  const [, unit = m[3], n, , which, word, month, day, nth] = m;
  const by = count(n) * (/^before$/i.test(which) ? -1 : 1);
  const move = (key: string) => {
    if (!/^month$/i.test(unit)) return addDaysToDateKey(key, by * (/^week$/i.test(unit) ? 7 : 1));
    const [y, m2, d] = split(key);
    return dayOfMonthKey(y, m2 + by, d);
  };
  // The days it may count from. A date can be the one just gone.
  const [year] = split(today);
  const coming = nth && nextDayOfMonth(Number(nth), today);
  const bases = coming
    ? [coming, nextDayOfMonth(Number(nth), addDaysToDateKey(coming, 1))]
    : month
      ? [year - 1, year, year + 1].map((y) => dayOfMonthKey(y, monthNumber(month), Number(day)))
      : [0, 7].map((later) => addDaysToDateKey(dayNamed(word, today), later));
  return bases.map(move).find((key) => key >= today) ?? null;
}

/** `parser` for whole words only: after a miss chrono looks again from the next letter on. */
const whole = (parser: Parser): Parser => ({
  ...parser,
  extract: (context, m) => (/[\p{L}\p{N}]$/u.test(context.text.slice(0, m.index)) ? null : parser.extract(context, m)),
});

/** "home by 10" may be the evening's. */
const HOME_RE = /\bhome\s+$/i;

/**
 * Parsers for the dates chrono does not know, typed on `today`. `vague` says
 * whether a bare hour beside a day could be in either half of it.
 */
export function moreDates(today: string, vague: (hour: number) => boolean): Parser[] {
  const date = (pattern: RegExp, keyOf: (m: RegExpMatchArray, before: string) => string | null): Parser => ({
    pattern: () => pattern,
    extract: (context, m) => {
      const before = context.text.slice(0, m.index);
      const names = (/\S/.test(before) ? NOUN_NEXT_RE : PERIOD_NAME_RE).test(context.text.slice(before.length + m[0].length));
      if (names && PERIOD_END_RE.test(m[0]) && !DEADLINE_LEAD_RE.test(before)) return null;
      const key = keyOf(m, before);
      if (!key) return null;
      const [year, month, day] = split(key);
      return { year, month, day };
    },
  });
  const parsers: Parser[] = [
    date(/\b(?:the\s+)?day after tomorrow\b/i, () => addDaysToDateKey(today, 2)),
    date(/\b(?:the\s+)?week after next\b/i, () => addDaysToDateKey(today, 14)),
    date(WEEKEND_RE, () => addDaysToDateKey(today, (6 - weekdayOfKey(today)) % 6)),
    date(LATER_RE, (m) => dayLater(m, today)),
    date(DAY_END_RE, (m, before) => (m[1] && /\bnext\s+$/i.test(before) ? null : dayNamed(m[1] ?? m[2], today))),
    date(SPAN_END_RE, (m) => (m[4] ? dayOfMonthKey(Number(m[4]), monthNumber(m[3]), 31) : spanEnd(m[2] ?? m[3] ?? m[5], !!m[1], today))),
    date(IN_MONTH_RE, (m, before) => (/^\d/.test(m[0]) && (NAMES_DAY_RE.test(before) || isCorner(String(parseInt(m[0], 10)), before)) ? null : dayInMonth(m, today))),
    date(NEXT_PART_RE, (m) => partOfNext(m, today)),
    {
      pattern: () => NTH_RE,
      // Only the day was said, so the month stays open and can still move on.
      extract: (context, m) => {
        const before = context.text.slice(0, m.index);
        const after = context.text.slice(before.length + m[0].length);
        if (!saysNth(m, before, after)) return null;
        const [year, month, day] = split(nextDayOfMonth(Number(m[1]), today));
        return context.createParsingComponents({ day }).imply("month", month).imply("year", year);
      },
    },
    {
      pattern: () => BY_HOUR_RE,
      extract: (context, m) => {
        const hour = Number(m[1] ?? m[2]);
        // "Be home by 8 saturday" keeps its 8, as "gym monday 7" does its 7.
        const either = !/^\s*(?:until|till)\b/i.test(m[0]) && vague(hour);
        const home = hour > 8 && hour < 12 && HOME_RE.test(context.text.slice(0, m.index)) && !/\b(?:morning|evening|(?:to)?night)\b/i.test(context.text);
        return either || home || isAmount(m, context.text) ? null : { hour, minute: 0 };
      },
    },
  ];
  return parsers.map(whole);
}

/**
 * chrono ends "party 8pm-1am" on the day after by adding one to the day, and on
 * the last of a month finds no such date and drops the party.
 */
export const overnight: Refiner = {
  refine: (_context, results) => {
    for (const { end } of results) {
      if (!end || end.isCertain("day") || end.isValidDate()) continue;
      const [year, month] = split(dayOfMonthKey(end.get("year") ?? 0, (end.get("month") ?? 0) + 1, 1));
      end.imply("day", 1).imply("month", month).imply("year", year);
    }
    return results;
  },
};

/* ------------------------------------------------------------------ */
/* Holidays                                                            */
/* ------------------------------------------------------------------ */

/** Easter Sunday, by the usual sum. */
function easter(year: number): string {
  const [a, b, c] = [year % 19, Math.floor(year / 100), year % 100];
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return dayOfMonthKey(year, Math.floor(n / 31), (n % 31) + 1);
}
const on = (day: string) => (year: number) => `${year}-${day}`;
/** Days a clock time goes with when no other day is given. The first that matches counts. */
const HOLIDAYS: [RegExp, (year: number) => string][] = [
  [/\bday\s+after\s+(?:christmas|xmas)\b/i, on("12-26")],
  [/\b(?:christmas|xmas)\s+eve\b/i, on("12-24")],
  [/\b(?:christmas|xmas)(?:\s+(?:day|morning))?\b/i, on("12-25")],
  [/\bnew\s+years?['’]?s?\s+(?:eve|party)\b|\bnye\b/i, on("12-31")],
  [/\bnew\s+years?['’]?s?(?:\s+day)?\b/i, on("01-01")],
  [/\bsuper\s?bowl(?:\s+sunday)?\b/i, (year) => nthWeekday(year, 2, 2, 0)],
  [/\bvalentine['’]?s?(?:\s+day)?\b/i, on("02-14")],
  [/\bst\.?\s+pat(?:rick|ty)['’]?s\s+day\b/i, on("03-17")],
  [/\bhalloween\b/i, on("10-31")],
  [/\bgood\s+friday\b/i, (year) => addDaysToDateKey(easter(year), -2)],
  [/\beaster(?:\s+sunday)?\b/i, easter],
  [/\bmother['’]?s['’]?\s+day\b/i, (year) => nthWeekday(year, 5, 2, 0)],
  [/\bmemorial\s+day\b/i, (year) => addDaysToDateKey(nthWeekday(year, 6, 1, 1), -7)],
  [/\bfather['’]?s['’]?\s+day\b/i, (year) => nthWeekday(year, 6, 3, 0)],
  [/\blabor\s+day\b/i, (year) => nthWeekday(year, 9, 1, 1)],
  [/\bblack\s+friday\b/i, (year) => addDaysToDateKey(nthWeekday(year, 11, 4, 4), 1)],
  [/\bthanksgiving(?:\s+day)?\b/i, (year) => nthWeekday(year, 11, 4, 4)],
];
/** What is held on such a day, where "easter candy" is only for it. The office has its christmas party before. */
const HELD_RE = /^\s+(?:breakfast|brunch|lunch|dinner|service|mass)\b/i;
const HELD_TOO_RE = /^\s+(?:part(?:y|ies)|parade|egg\s+hunt|bbq|cookout|potluck|picnic|concert|show)\b/i;

/**
 * The holiday that starts the text or stands right by its time: "christmas eve
 * dinner 6pm", "party new year's eve 9pm". "Order christmas dinner at 5" and
 * "wrap gifts for christmas at 8" are errands, and may be for today.
 */
export function holidayKey(text: string, today: string): string | undefined {
  for (const [name, dayIn] of HOLIDAYS) {
    const m = name.exec(text);
    if (!m) continue;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    const names = NOUN_NEXT_RE.test(after) || /^['’]s/i.test(after);
    const held = /\b(?:day|eve|nye|morning|sunday|friday)\b/i.test(m[0]) || HELD_RE.test(after) || (!/mas$/i.test(m[0]) && HELD_TOO_RE.test(after));
    // "9pm new year's eve party" starts with it too.
    const errand = TIME_FIRST_RE.test(before) ? names && !held : names || /\b(?:for|before|by|after|until|till)\s+$/i.test(before);
    if (errand) return undefined;
    const [year] = split(today);
    return [year, year + 1].map(dayIn).find((key) => key >= today);
  }
}
