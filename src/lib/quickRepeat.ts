/**
 * The repeats quick add can read: "every friday", "every mon-fri", "every
 * other week", "on tuesdays", "daily", "on the 1st of every month",
 * "quarterly taxes".
 */
import type { RecurrenceRule } from "@/lib/types";
import { clamp } from "@/lib/utils";

/** Regex sources, for building larger patterns. Any usual spelling, whole or short. */
export const WEEKDAY =
  "(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)";
export const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

export const DAY_WORD = `(?:today|tonight|tomorrow|${WEEKDAY})`;
/**
 * Another word follows, and not one that leads into a date or a time: the
 * "report" of "weekly report", the "floor" of "the 2nd floor". For lookaheads.
 */
export const NOUN = String.raw`\s+(?!(?:on|at|by|from|for|with|w|in|until|till|til|thru|through|before|after|due|this|next|starting|beginning|re|regarding|bring|terminal|gate|the|their|his|her|our|my|your|[ap]m|noon|midnight|o['’]?clock|(?:around|about)(?=\s+\d)|${DAY_WORD}|${MONTH})\b)\p{L}`;

export const NOUN_NEXT_RE = new RegExp(`^${NOUN}`, "iu");

/** 0 (Sunday) to 6 for a word WEEKDAY matches, -1 for any other. */
export function weekdayNumber(word: string): number {
  return ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(word.slice(0, 3).toLowerCase());
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  other: 2,
  second: 2,
  two: 2,
  third: 3,
  three: 3,
  fourth: 4,
  four: 4,
  five: 5,
  six: 6,
  eight: 8,
  ten: 10,
  twelve: 12,
};
export const COUNT = String.raw`(?:\d+(?:st|nd|rd|th)?|${Object.keys(NUMBER_WORDS).join("|")})`;

/** The number a word COUNT matches stands for, 1 for "first" or when there is none. */
export function count(word: string | undefined): number {
  return word ? Math.max(1, NUMBER_WORDS[word.toLowerCase()] ?? (parseInt(word, 10) || 1)) : 1;
}

/** Each unit as a frequency and how many of those it spans. */
const UNITS: Record<string, [RecurrenceRule["freq"], number]> = {
  day: ["daily", 1],
  week: ["weekly", 1],
  fortnight: ["weekly", 2],
  month: ["monthly", 1],
  quarter: ["monthly", 3],
  year: ["yearly", 1],
};
const ADVERBS: Record<string, string> = {
  daily: "day",
  nightly: "day",
  weekly: "week",
  "bi-?weekly": "fortnight",
  fortnightly: "fortnight",
  monthly: "month",
  quarterly: "quarter",
  yearly: "year",
  annually: "year",
};

/** A mistyped "every 99999 weeks" would count past the last date there is. */
const LONGEST = 999;

function every(n: number, unit: string): RecurrenceRule {
  const [freq, span] = UNITS[unit.toLowerCase()];
  return { freq, interval: Math.min(n * span, LONGEST) };
}

const onDayOfMonth = (day: string, interval = 1): RecurrenceRule => ({
  freq: "monthly",
  interval: Math.min(interval, LONGEST),
  byMonthDay: clamp(parseInt(day, 10), 1, 31),
});

function onWeekdays(words: string, interval = 1): RecurrenceRule {
  const days = (words.match(/[a-z]+/gi) ?? []).map(weekdayNumber).filter((n) => n >= 0);
  const byWeekday = [...new Set(days)].sort((a, b) => a - b);
  return { freq: "weekly", byWeekday, ...(interval > 1 ? { interval: Math.min(interval, LONGEST) } : {}) };
}

const NTH = String.raw`(\d{1,2})(?:st|nd|rd|th)`;
const AND = String.raw`(?:\s*[,/&+]\s*(?:and\s+)?|\s+and\s+|\s+)`;
const DAYS = `(${WEEKDAY}(?:${AND}${WEEKDAY})*)`;
export const PLURAL = "(?:(?:sun|mon|tues|wednes|thurs|fri|satur)days)";
/**
 * "except sundays", "in two fridays", "a sitter for weekends", "taco tuesdays": not every one of
 * them. "Move piano to mondays", "library closed sundays", "sign up for ballet mondays", "can
 * sara do fridays", "cancel gym mondays" and "text Jen about carpool fridays" are about them.
 */
const NOT = String.raw`((?:except|but|not|no|only|for|about|to|from|closed|open|(?:not|only)\s+in|excluding|alternate|alternating|first|second|third|last|most|some|two|three|four|few|couple(?:\s+of)?|(?:in|next|last|past|for|book|work)\s+\d{1,2}|long|works|hours|tgi|ruby|summer|meatless|casual|taco|wine|thirsty)\s+(?:for\s+|on\s+)?|^\s*(?:no|sign\s+(?:\S+\s+)?up|register|enroll|find|look(?:ing)?\s+for|ask|see\s+if|check\s+(?:if|whether)|can|could|does|is|are|cancel|need(?!\s+to\b)|hire|schedule|quit|research|drop(?!\s+(?:off|(?:the\s+)?kids)\b)|(?:call|text|email|message)\s(?:.*\s)?(?:about|re|regarding)(?!.*\bon\s+${PLURAL})|\S+\s+(?:wants?|can['’]?t|cannot|won['’]?t))\s.*)?`;
/** "every tuesday night": the time, if any, settles the hour. */
const PART = String.raw`(?:\s+(?:morning|afternoon|evening|night)s?)?`;

const LAST_DAY = String.raw`(?:last\s+day|end)`;
export const WHICH = "(?:first|second|third|fourth|last|[1-5](?:st|nd|rd|th))";
const BOTH = String.raw`${NTH}\s*(?:and|&|,)\s*(?:the\s+)?${NTH}`;
/**
 * Repeats no rule can hold: "last friday of every month", "every third friday",
 * "every 1st and 15th". Quick add dates the first one, and leaves the words in
 * the title. "Every second friday" is every other one, which a rule can hold.
 */
const NO_RULE_RE = new RegExp(
  String.raw`\b(?:(?:${WHICH}\s+and\s+)?${WHICH}\s+${WEEKDAY}\s+of\s+(?:every|each)\s+month|every\s+(?!(?:second|2nd)\s+${WEEKDAY}\b(?!\s+of\b))(?:${WHICH}\s+and\s+)?${WHICH}\s+${WEEKDAY}|(?:every|monthly)\s+(?:month\s+)?(?:on\s+)?(?:the\s+)?${BOTH}|${BOTH}\s+of\s+(?:every|each)\s+month)\b`,
  "iu",
);

/** "Mondays trash out" and "every 15th pay rent" say when, "finish mondays homework" and "sand every 2nd board" do not. */
const names = (m: RegExpExecArray) => m.index > 0 && NOUN_NEXT_RE.test(m.input.slice(m.index + m[0].length));

/** Tried in order; a reader that answers null passes to the next one. */
const PATTERNS: [string, (m: RegExpExecArray) => RecurrenceRule | null][] = [
  [
    // After "on", the bare number is a day too: "every month on the 15".
    String.raw`(?:every\s+(?:(${COUNT})\s+)?months?|monthly)[\s,–-]+(?:(?:the\s+)?${NTH}|on\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th|(?!\d|:\d|/|\s?[ap]m)))`,
    (m) => onDayOfMonth(m[2] ?? m[3], count(m[1])),
  ],
  [
    String.raw`(?:on\s+)?(?:the\s+)?(?:${NTH}|first(?:\s+day)?)(?:(?:\s+of)?\s+(?:every|each)\s+month|\s+monthly(?!${NOUN}))|(?:every\s+month|monthly)\s+on\s+the\s+first|every\s+(?:first|1st)(?:\s+day)?\s+of\s+(?:(?:the|every|each)\s+)?month`,
    (m) => onDayOfMonth(m[1] ?? "1"),
  ],
  [
    // The 31st falls on the last day of a shorter month.
    String.raw`(?:(?:on|at)\s+)?(?:the\s+)?${LAST_DAY}\s+(?:of\s+)?(?:every|each)\s+month|every\s+(?:${LAST_DAY}\s+of\s+(?:the\s+)?month|month\s+(?:(?:on|at)\s+the\s+)?${LAST_DAY})|monthly\s+(?:on|at)\s+the\s+${LAST_DAY}`,
    () => onDayOfMonth("31"),
  ],
  [
    String.raw`every\s+${NTH}(?:\s+of\s+the\s+month)?(?!\s+(?:of|day|week|month|year|weekend|weekday|morning|afternoon|evening|night|${WEEKDAY})s?\b)`,
    (m) => (names(m) ? null : onDayOfMonth(m[1])),
  ],
  [
    String.raw`every\s+(?:weekday|(other\s+)?(weekend))s?${PART}|${NOT}(?:on\s+)?(?:weekday|(weekend))(?=(s))s(?!\s+are\b)`,
    // Once a weekend, not on both of its days.
    (m) => (m[3] || (m[5] && names(m)) ? null : onWeekdays(m[2] ?? m[4] ? "sat" : "mon tue wed thu fri", m[1] ? 2 : 1)),
  ],
  [
    String.raw`every\s+(${WEEKDAY})(?:\s*[-–]\s*|\s+(?:to|thru|through)\s+)(${WEEKDAY})${PART}`,
    (m) => {
      const from = weekdayNumber(m[1]);
      const span = (weekdayNumber(m[2]) - from + 7) % 7;
      const days = Array.from({ length: span + 1 }, (_, i) => (from + i) % 7);
      return { freq: "weekly", byWeekday: days.sort((a, b) => a - b) };
    },
  ],
  [String.raw`every\s+((?:other|second|2nd)\s+)?${DAYS}${PART}`, (m) => onWeekdays(m[2], m[1] ? 2 : 1)],
  [
    String.raw`(?:every\s+(?:(${COUNT})\s+)?weeks?|(bi-?weekly|fortnightly)|weekly)\s+(?:on\s+(${WEEKDAY}s?(?:${AND}${WEEKDAY}s?)*)|(${PLURAL}(?:${AND}${PLURAL})*))`,
    (m) => onWeekdays(m[3] ?? m[4], m[2] ? 2 : count(m[1])),
  ],
  [String.raw`(?:on\s+)?(${PLURAL}(?:${AND}${PLURAL})*)\s+(?:every\s+(${COUNT})\s+weeks?|(bi-?weekly|fortnightly))`, (m) => onWeekdays(m[1], m[3] ? 2 : count(m[2]))],
  [
    String.raw`${NOT}(?:on\s+)?(?:(${PLURAL}(?:${AND}${PLURAL})*)${PART}|${DAYS}\s+(?:mornings|afternoons|evenings|nights))(?!\s+(?:are|from\s+now)\b)`,
    // "biweekly sync with Omar wednesdays"
    (m) => (m[1] || names(m) ? null : onWeekdays(m[2] ?? m[3], /\bbi-?weekly\b/i.test(m.input) ? 2 : 1)),
  ],
  [
    // "Every day of the trip" is only that long.
    String.raw`every\s+(?:(${COUNT})\s+)?(${Object.keys(UNITS).join("|")})s?(?:\s+of\s+the\s+(?:week|month|year)|(?!\s+of\b))`,
    (m) => every(count(m[1]), m[2]),
  ],
  // "every june 3": only "every" goes, the date is read with the other dates.
  [String.raw`every(?=\s+${MONTH}\b)`, () => every(1, "year")],
  [
    // "Twice daily" and "2x daily" say more than a rule can hold, "the daily" is a name, and "switch
    // to monthly" and "is it weekly or monthly" are about one. A weekly report is a name too, so no
    // noun may follow.
    String.raw`((?:the|a|twice|times|\d+x|semi|bi(?!-weekly)|to|or|vs|versus|is|are|than|from|paid|us|entertainment)[\s.-]+)?(${Object.keys(ADVERBS).join("|")})(?!${NOUN}|\s+(?:1[:-]1\b|[$£€]\d))`,
    (m) => {
      const unit = Object.entries(ADVERBS).find(([word]) => new RegExp(`^${word}$`, "i").test(m[2]))?.[1];
      return m[1] || !unit ? null : every(1, unit);
    },
  ],
  // A part of the day comes last, so "every monday morning" stays weekly.
  [String.raw`every\s+((?:other|second)\s+)?(?:morning|afternoon|evening|night)`, (m) => every(m[1] ? 2 : 1, "day")],
];
const READERS = PATTERNS.map(([source, read]) => ({ re: new RegExp(String.raw`\b(?:${source})\b(?!['’]s\b)`, "iu"), read }));

/** Before a noun, only "quarterly" says when: "pay quarterly taxes", but not "read quarterly report". */
const QUARTERLY_RE = new RegExp(String.raw`(?:\b(?:pay|file|do|send|submit)\s+|\b(?!quarterly\s+(?:report|review|result|earning|meeting|number|update|statement|call)s?\b))(quarterly)(?=${NOUN})`, "iu");

/** Twice a day, which no rule can hold, so the title says it too: "meds every morning and night". */
const TWICE_RE = /\bevery\s+morning\s+(?:and|&)\s+(?:every\s+)?(?:evening|night)\b/i;

export interface RepeatMatch {
  rule: RecurrenceRule;
  /** the words that gave it, and where they start */
  match: string;
  index: number;
  /** they are part of the task's name too, so they stay in the title */
  stays?: boolean;
}

export function extractRepeat(text: string): RepeatMatch | null {
  if (NO_RULE_RE.test(text)) return null;
  const twice = TWICE_RE.exec(text);
  if (twice) return { rule: every(1, "day"), match: twice[0], index: twice.index, stays: true };
  for (const { re, read } of READERS) {
    const m = re.exec(text);
    const rule = m && read(m);
    if (rule) return { rule, match: m[0], index: m.index };
  }
  const named = QUARTERLY_RE.exec(text);
  return named && { rule: every(1, "quarter"), match: named[1], index: named.index, stays: true };
}
