/**
 * Everyday phrases and what quick add must save for them, typed on Monday
 * Oct 26 2026 at 10:00 in New York unless a row says otherwise. The process
 * runs in UTC, as the server does.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseQuickAdd } from "@/lib/quickparse";
import { localDateKey, localTimeKey } from "@/lib/utils";

const TZ = "America/New_York";
const MONDAY = "2026-10-26T14:00:00Z";
const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "UTC"; });
afterAll(() => { process.env.TZ = zone; });

/** 'title | 2026-10-30 15:00 by | weekly 1,3,5 | @tag | #project', blank parts left out. */
function saved(phrase: string, ref: string): string {
  const { draft: d, matchedText } = parseQuickAdd(phrase, TZ, new Date(ref));
  const r = d.recurrence;
  return [
    d.title,
    d.dueAt && `${localDateKey(d.dueAt, TZ)}${d.allDay ? "" : ` ${localTimeKey(d.dueAt, TZ)}`}${d.dueKind ? " by" : ""}`,
    r && `${(r.interval ?? 1) > 1 ? `${r.interval} ` : ""}${r.freq}${r.byWeekday ? ` ${r.byWeekday.join(",")}` : ""}${r.byMonthDay ? ` ${r.byMonthDay}` : ""}`,
    d.tags?.map((t) => `@${t}`).join(" "),
    matchedText.project && `#${matchedText.project}`,
  ].filter(Boolean).join(" | ");
}

const GROUPS: Record<string, [phrase: string, expected: string, ref?: string][]> = {
  "an hour without am or pm": [
    ["pick up kids at 3", "pick up kids | 2026-10-26 15:00"],
    ["call mom tomorrow at 5", "call mom | 2026-10-27 17:00"],
    ["dentist nov 5 at 2:15", "dentist | 2026-11-05 14:15"],
    ["dinner friday at 7", "dinner | 2026-10-30 19:00"],
    ["call mom every sunday at 5", "call mom | 2026-11-01 17:00 | weekly 0"],
    ["party saturday from 2 to 4", "party | 2026-10-31 14:00"],
    ["wake up at 6 tomorrow", "wake up | 2026-10-27 06:00"],
    ["gym at 06:30 tomorrow", "gym | 2026-10-27 06:30"],
    ["dentist friday at 9", "dentist | 2026-10-30 09:00"],
    ["take vitamins every morning at 6", "take vitamins | 2026-10-27 06:00 | daily"],
    ["get up at 5:30 tomorrow for the flight", "get up for the flight | 2026-10-27 05:30"],
    ["take pill nightly at 9", "take pill | 2026-10-26 21:00 | daily"],
    ["call restaurant tomorrow at 10 for dinner reservation", "call restaurant for dinner reservation | 2026-10-27 10:00"],
    ["buy dinner rolls saturday at 10", "buy dinner rolls | 2026-10-31 10:00"],
    ["leave for dinner friday at 8", "leave for dinner | 2026-10-30 20:00"],
    ["dinner friday at 10", "dinner | 2026-10-30 22:00"],
    // A project, tag or link says nothing of the hour.
    ["call florist tomorrow at 9 #party", "call florist | 2026-10-27 09:00 | #party"],
    ["read https://example.com/dinner-party tomorrow at 10", "read https://example.com/dinner-party | 2026-10-27 10:00"],
    ["take meds at 9", "take meds | 2026-10-26 21:00"],
    // Both nines have gone, so it is tomorrow's first one.
    ["standup at 9", "standup | 2026-10-27 09:00", "2026-10-27T01:30:00Z"],
    ["today at 9 call Bob", "call Bob | 2026-10-26 21:00"],
    ["brunch at 9", "brunch | 2026-10-27 09:00", "2026-10-26T17:00:00Z"],
    ["school concert thursday at 7", "school concert | 2026-10-29 19:00"],
    ["party supplies thursday at 9", "party supplies | 2026-10-29 09:00"],
    ["dentist 01/05 at 3", "dentist | 2027-01-05 15:00"],
    ["call Jo at 3 ET", "call Jo | 2026-10-26 15:00"],
    ["call Jo at 3pm EST", "call Jo | 2026-10-26 15:00"],
  ],
  "one day said twice, and numbers in words": [
    ["dentist nov 10 (tuesday) 2:30pm", "dentist | 2026-11-10 14:30"],
    ["dentist 11/10 tue 2:30pm", "dentist | 2026-11-10 14:30"],
    ["dentist nov 10, tuesday, 2:30pm", "dentist | 2026-11-10 14:30"],
    ["dentist nov 10 (wed) 2:30pm", "dentist (wed) 2:30pm | 2026-11-10"],
    ["party sat (nov 14) 2pm", "party | 2026-11-14 14:00"],
    ["party sat (nov 15) 2pm", "party (nov 15) 2pm | 2026-10-31"],
    ["your haircut is tomorrow (10/27) at 11:30 AM", "your haircut | 2026-10-27 11:30"],
    ["remind me in thirty minutes to flip the chicken", "remind me to flip the chicken | 2026-10-26 10:30"],
    ["call jo in an hour and fifteen minutes", "call jo | 2026-10-26 11:15"],
    ["check oven in forty five minutes", "check oven | 2026-10-26 10:45"],
    // With ten in the morning gone, the evening's is still ahead.
    ["movie at 10", "movie | 2026-10-26 22:00", "2026-10-26T20:00:00Z"],
    ["call mom at 10", "call mom | 2026-10-27 10:00", "2026-10-26T20:00:00Z"],
  ],
  "a deadline by the hour": [
    ["home by 6", "home | 2026-10-26 18:00 by"],
    ["finish by 5 tomorrow", "finish | 2026-10-27 17:00 by"],
    ["by 5 call mom", "call mom | 2026-10-26 17:00 by"],
    ["call mom after 5", "call mom | 2026-10-26 17:00"],
    ["cut spending by 10", "cut spending by 10"],
    ["stop by 5 Elm street", "stop by 5 Elm street"],
  ],
  "a day and a time apart": [
    ["3pm dentist friday", "dentist | 2026-10-30 15:00"],
    ["9am standup monday", "standup | 2026-11-02 09:00"],
    ["3pm dentist nov 5", "dentist | 2026-11-05 15:00"],
    ["8pm dinner with Sam saturday", "dinner with Sam | 2026-10-31 20:00"],
    ["tomorrow call the bank at 9am", "call the bank | 2026-10-27 09:00"],
    ["friday pick up cake at 2pm", "pick up cake | 2026-10-30 14:00"],
    ["book flights for nov 20 by friday", "book flights for nov 20 | 2026-10-30 by"],
    ["5pm pack for saturday trip", "pack for saturday trip | 2026-10-26 17:00"],
    ["call Sam friday about the 3pm meeting", "call Sam about the 3pm meeting | 2026-10-30"],
    ["remind Jo tomorrow that the meeting is at 3pm", "remind Jo that the meeting is at 3pm | 2026-10-27"],
    ["3pm call, 5pm gym", "3pm call, 5pm gym | 2026-10-26 15:00"],
    ["gym mon-fri 7am", "gym | 2026-11-02 07:00"],
    ["call plumber in the afternoon tomorrow", "call plumber | 2026-10-27"],
    ["sunday brunch 11am with Kim then movie at 3pm", "sunday brunch 11am with Kim then movie at 3pm | 2026-11-01 11:00"],
    ["tomorrow print the 3pm slides", "print the 3pm slides | 2026-10-27"],
    ["tomorrow re-send invoice at 3pm", "re-send invoice | 2026-10-27 15:00"],
  ],
  "several days": [
    ["buy gift friday before saturday party", "buy gift before saturday party | 2026-10-30"],
    ["call mom tomorrow before friday", "call mom before friday | 2026-10-27"],
    ["finish report before friday", "finish report | 2026-10-30 by"],
    ["reply within a week", "reply | 2026-11-02 by"],
  ],
  "an end": [
    ["report due end of month", "report | 2026-10-31 by"],
    ["report by the end of next month", "report | 2026-11-30 by"],
    ["report by end of week", "report | 2026-10-30 by"],
    ["report by end of week", "report | 2026-10-31 by", "2026-10-31T13:00:00Z"],
    ["report by eow", "report | 2026-11-06 by", "2026-11-01T15:00:00Z"],
    ["submit timesheet by eod friday", "submit timesheet | 2026-10-30 by"],
    ["submit timesheet end of day tomorrow", "submit timesheet | 2026-10-27"],
    ["sell bikes by the end of june", "sell bikes | 2027-06-30 by"],
    ["taxes by end of year", "taxes | 2026-12-31 by"],
    ["by end of month pay rent", "pay rent | 2026-10-31 by"],
    ["eod call bob", "call bob | 2026-10-26"],
    // … and one that is part of the name.
    ["end of year party friday 6pm", "end of year party | 2026-10-30 18:00"],
    ["buy end of year gifts for teachers", "buy end of year gifts for teachers"],
    ["send eod report to Bob", "send eod report to Bob"],
    ["buy corn on the cob", "buy corn on the cob"],
  ],
  "a span already under way": [
    ["clean garage this week", "clean garage | 2026-10-29", "2026-10-29T13:00:00Z"],
    ["finish report this month", "finish report | 2026-10-26"],
    ["finish taxes this year", "finish taxes | 2026-10-26"],
    ["back to school shopping september", "back to school shopping | 2027-09-01"],
    ["renew passport by october", "renew passport | 2027-10-01 by", "2026-12-22T20:30:00Z"],
    ["take out trash in the morning", "take out trash | 2026-10-28", "2026-10-28T01:00:00Z"],
    ["take out trash in the morning", "take out trash | 2026-10-26"],
    ["clean garage this weekend", "clean garage | 2026-11-01", "2026-11-01T15:00:00Z"],
    ["clean garage next weekend", "clean garage | 2026-11-07", "2026-11-01T15:00:00Z"],
    ["finish essay this morning", "finish essay | 2026-10-26", "2026-10-27T01:00:00Z"],
  ],
  "repeats": [
    ["Gym every mon wed fri 6am", "Gym | 2026-10-28 06:00 | weekly 1,3,5"],
    ["gym every mon/wed/fri", "gym | 2026-10-26 | weekly 1,3,5"],
    ["gym every mon, wed, and fri", "gym | 2026-10-26 | weekly 1,3,5"],
    ["gym every mon-fri 7am", "gym | 2026-10-27 07:00 | weekly 1,2,3,4,5"],
    ["standup every weekday at 9am", "standup | 2026-10-27 09:00 | weekly 1,2,3,4,5"],
    ["clean every weekend", "clean | 2026-10-31 | weekly 6"],
    ["clean every other weekend", "clean | 2026-10-31 | 2 weekly 6"],
    ["take meds every night at 9", "take meds | 2026-10-26 21:00 | daily"],
    ["trash every other friday", "trash | 2026-10-30 | 2 weekly 5"],
    ["water plants every other day", "water plants | 2026-10-26 | 2 daily"],
    ["pay rent on the 1st of every month", "pay rent | 2026-11-01 | monthly 1"],
    ["pay rent every month on the 1st", "pay rent | 2026-11-01 | monthly 1"],
    ["pay rent every month on the 15", "pay rent | 2026-11-15 | monthly 15"],
    ["read quarterly report", "read quarterly report"],
    ["pay quarterly taxes jan 15", "pay quarterly taxes | 2027-01-15 | 3 monthly"],
    ["file taxes quarterly", "file taxes | 2026-10-26 | 3 monthly"],
    ["pay rent every month jan 28", "pay rent | 2027-01-28 | monthly"],
    ["water plants daily", "water plants | 2026-10-26 | daily"],
    ["daily standup 9am", "daily standup | 2026-10-27 09:00"],
    ["stretch twice daily", "stretch twice daily"],
    ["payroll biweekly", "payroll | 2026-10-26 | 2 weekly"],
    ["payroll every two weeks on friday", "payroll | 2026-10-30 | 2 weekly 5"],
    ["water plants every third day", "water plants | 2026-10-26 | 3 daily"],
    ["rent every 1st", "rent | 2026-11-01 | monthly 1"],
    ["yoga mondays and thursdays at 6", "yoga | 2026-10-26 18:00 | weekly 1,4"],
    ["bins on tuesdays", "bins | 2026-10-27 | weekly 2"],
    ["bins every tuesday night at 9", "bins | 2026-10-27 21:00 | weekly 2"],
    ["card for Ann every june 3", "card for Ann | 2027-06-03 | yearly"],
    ["oil change every 6 months starting march 1", "oil change | 2027-03-01 | 6 monthly"],
    ["standup every monday until june 1", "standup until june 1 | 2026-10-26 | weekly 1"],
    ["file taxes every april", "file taxes | 2027-04-01 | yearly"],
    ["file taxes every april 15", "file taxes | 2027-04-15 | yearly"],
    ["run every day except sundays", "run except sundays | 2026-10-26 | daily"],
    ["yoga alternate mondays", "yoga alternate mondays"],
    ["trash every 2 weeks on tuesdays", "trash | 2026-10-27 | 2 weekly 2"],
    ["payroll fridays every 2 weeks", "payroll | 2026-10-30 | 2 weekly 5"],
    ["payroll biweekly on fridays", "payroll | 2026-10-30 | 2 weekly 5"],
    ["yoga every week on tuesdays", "yoga | 2026-10-27 | weekly 2"],
    ["pay estimated quarterly taxes jan 15", "pay estimated quarterly taxes | 2027-01-15 | 3 monthly"],
    ["clean garage every 2nd weekend", "clean garage every 2nd | 2026-10-31"],
    ["rent every 1st of the month", "rent | 2026-11-01 | monthly 1"],
    ["pay insurance semi-annually", "pay insurance semi-annually"],
    ["run every weekday morning at 7", "run | 2026-10-27 07:00 | weekly 1,2,3,4,5"],
    ["swim every mon-fri morning at 6", "swim | 2026-10-27 06:00 | weekly 1,2,3,4,5"],
  ],
  "a length of time": [
    ["workout for 45 minutes tomorrow", "workout for 45 minutes | 2026-10-27"],
    ["walk for 30 minutes tomorrow at 7am", "walk for 30 minutes | 2026-10-27 07:00"],
    ["practice piano for 30 minutes every day", "practice piano for 30 minutes | 2026-10-26 | daily"],
    ["take antibiotics for 7 days", "take antibiotics for 7 days"],
    ["take antibiotics for the next 7 days", "take antibiotics for the next 7 days"],
    ["call Jo in 20 minutes", "call Jo | 2026-10-26 10:20"],
    ["haircut a week from friday", "haircut | 2026-11-06"],
    ["pack 3 days before friday", "pack | 2026-10-27"],
    ["call vet after 2 weeks", "call vet | 2026-11-09"],
  ],
  "words that only look like a date": [
    ["movie night friday", "movie night | 2026-10-30"],
    ["date night saturday at 7", "date night | 2026-10-31 19:00"],
    ["morning run tomorrow", "morning run | 2026-10-27"],
    ["night cream", "night cream"],
    ["call April", "call April"],
    ["text June friday", "text June | 2026-10-30"],
    ["march to the store", "march to the store"],
    ["buy sun screen", "buy sun screen"],
    ["follow up on last week's email", "follow up on last week's email"],
    ["waiting since monday", "waiting since monday"],
    ["start cards 2 weeks before christmas", "start cards 2 weeks before christmas"],
    ["invite 5 to 6 people", "invite 5 to 6 people"],
    ["return order #4521 nov 5", "return order #4521 | 2026-11-05"],
    ["pick up couch at 14 Oak St friday", "pick up couch at 14 Oak St | 2026-10-30"],
    ["apartment viewing saturday at 2 pm Grand Street", "apartment viewing Grand Street | 2026-10-31 14:00"],
    ["party nov 7 Bleecker Street", "party Bleecker Street | 2026-11-07"],
    // Words that are also time zones.
    ["3pm get haircut", "get haircut | 2026-10-26 15:00"],
    ["5pm pet food pickup", "pet food pickup | 2026-10-26 17:00"],
  ],
  "what a task is about": [
    ["ask Sam about friday", "ask Sam about friday"],
    ["email Mark about march budget", "email Mark about march budget"],
    ["call mom about dinner friday", "call mom about dinner | 2026-10-30"],
    ["prep for the friday meeting", "prep for the friday meeting | 2026-10-30"],
  ],
  "@ and # with numbers": [
    ["call mom @5pm", "call mom | 2026-10-26 17:00"],
    ["call mom (@ 5)", "call mom | 2026-10-26 17:00"],
    ["dinner @7:30pm sat", "dinner | 2026-10-31 19:30"],
    ["lunch @noon friday", "lunch | 2026-10-30 12:00"],
    ["buy bread @5thave", "buy bread | @5thave"],
    ["milk @7-11", "milk | @7-11"],
    ["gym @5-6pm", "gym | 2026-10-26 17:00"],
    ["return order #4521", "return order #4521"],
    ["fix the fence #Home @weekend", "fix the fence | @weekend | #Home"],
    ["plan #2026goals", "plan | #2026goals"],
  ],
  "amounts": [
    ["buy 1/2 gallon milk", "buy 1/2 gallon milk"],
    ["3/4 inch plywood friday", "3/4 inch plywood | 2026-10-30"],
    ["12/26 pack for florida", "pack for florida | 2026-12-26"],
    ["11/7 yard sale", "yard sale | 2026-11-07"],
    ["buy 1/2 & 1/2", "buy 1/2 & 1/2"],
    ["dinner 11/5 in brooklyn at 7pm", "dinner in brooklyn | 2026-11-05 19:00"],
    ["24/7 gym signup", "24/7 gym signup"],
    ["dentist 11/5", "dentist | 2026-11-05"],
    ["sun-dried tomatoes", "sun-dried tomatoes"],
  ],
  "day words": [
    ["dentist tues 3pm", "dentist | 2026-10-27 15:00"],
    ["call jo weds", "call jo | 2026-10-28"],
    ["dentist day after tomorrow at 3pm", "dentist | 2026-10-28 15:00"],
    ["dentist on the 5th at 2pm", "dentist | 2026-11-05 14:00"],
    ["on the 5th call mom", "call mom | 2026-11-05"],
    ["dentist friday the 30th", "dentist | 2026-10-30"],
    ["party on the 30th", "party | 2027-03-30", "2027-02-05T15:00:00Z"],
    ["pay rent on 1st", "pay rent | 2026-11-01"],
    ["report due friday", "report | 2026-10-30 by"],
    ["call plumber after friday", "call plumber | 2026-10-31"],
    ["pay card by the 15th", "pay card | 2026-11-15 by"],
    ["before the 1st of june renew passport", "renew passport | 2027-06-01 by"],
    ["renew passport before the 1st of june", "renew passport | 2027-06-01 by"],
    ["prep before the 4th of july party", "prep before the 4th of july party | 2027-07-04 by"],
    ["dentist tuesday jan. 12 at 10:15 am", "dentist | 2027-01-12 10:15"],
    ["wedding june 2027", "wedding | 2027-06-01"],
    ["gym tmrw morning", "gym | 2026-10-27"],
    ["clean the 2nd floor at 3pm", "clean the 2nd floor | 2026-10-26 15:00"],
    ["call friday about rent due on the 1st", "call about rent due on the 1st | 2026-10-30"],
  ],
  "titles": [
    ["prep tomorrow's lunch", "prep tomorrow's lunch | 2026-10-27"],
    ["make today’s list", "make today’s list | 2026-10-26"],
    ["meet on nov 5", "meet | 2026-11-05"],
    ["hotel check in dec 23", "hotel check in | 2026-12-23"],
    ["haircut saturday 31", "haircut | 2026-10-31"],
    ["sat 31 haircut", "haircut | 2026-10-31"],
    ["quote 500 est", "quote 500 est"],
    ["plan trip in march", "plan trip | 2027-03-01"],
    ["meds at noon", "meds | 2026-10-26 12:00"],
    ["buy snacks for tomorrow", "buy snacks | 2026-10-27"],
    ["for tomorrow, print tickets", "print tickets | 2026-10-27"],
    ["friday - submit form", "submit form | 2026-10-30"],
    ["call mom (5pm)", "call mom | 2026-10-26 17:00"],
    ["call mom (friday at 5) re rent", "call mom re rent | 2026-10-30 17:00"],
    ["starting monday no sugar", "no sugar | 2026-10-26"],
    ["friday: by 5pm call jo", "call jo | 2026-10-30 17:00 by"],
    ["friday - by 5pm call jo", "call jo | 2026-10-30 17:00 by"],
    ["tomorrow: finish deck by noon", "finish deck | 2026-10-27 12:00 by"],
    ["nov 5 by noon lunch with mom", "lunch with mom | 2026-11-05 12:00 by"],
  ],
  "a weekday beside numbers, and a night that has begun": [
    ["plumber tues 9-12 1pm lunch", "plumber tues 9-12 1pm lunch | 2026-12-29 09:00", "2026-12-22T15:20:00Z"],
    ["dr patel tuesday 1-12 2pm", "dr patel | 2027-01-12 14:00", "2026-12-22T15:20:00Z"],
    ["order sunday's food by friday", "order sunday's food | 2026-12-25 by", "2026-12-22T15:20:00Z"],
    ["free jan 5 or 6th", "free jan 5 or 6th | 2027-01-05", "2026-12-22T15:20:00Z"],
    ["flight tonight at 1am", "flight | 2026-12-23 01:00", "2026-12-23T05:30:00Z"],
    ["feed baby tonight at 3", "feed baby | 2026-12-23 03:00", "2026-12-23T05:30:00Z"],
    ["party tonight at 12", "party | 2026-12-23 23:59", "2026-12-23T05:30:00Z"],
  ],
  "one day said twice, or in both ways": [
    ["dentist tues 3:45pm 4/6", "dentist | 2027-04-06 15:45", "2026-12-22T15:20:00Z"],
    ["emma recital sat 2pm apr 10", "emma recital | 2027-04-10 14:00", "2026-12-22T15:20:00Z"],
    ["apr 9 school play friday 7pm", "school play | 2027-04-09 19:00", "2026-12-22T15:20:00Z"],
    ["sat 2pm recital emma apr 10", "recital emma | 2027-04-10 14:00", "2026-12-22T15:20:00Z"],
    ["tues 3:45 dentist 4/6", "dentist | 2027-04-06 15:45", "2026-12-22T15:20:00Z"],
    ["swim lessons sat 10:30 starting apr 10", "swim lessons | 2027-04-10 10:30", "2026-12-22T15:20:00Z"],
    ["apr 9 half day fri", "half day | 2027-04-09", "2026-12-22T15:20:00Z"],
    ["trip 4/10 weekend", "trip | 2027-04-10", "2026-12-22T15:20:00Z"],
    ["swim mon weds apr 5 - may 24", "swim mon weds apr 5 - may 24 | 2027-04-05", "2026-12-22T15:20:00Z"],
    ["training tues-thurs apr 6-8", "training tues-thurs apr 6-8 | 2027-04-06", "2026-12-22T15:20:00Z"],
    ["rent november", "rent november", "2026-12-22T15:20:00Z"],
    ["get gift for the 1/3 party", "get gift for the 1/3 party | 2027-01-03", "2026-12-22T15:20:00Z"],
  ],
};

for (const [group, rows] of Object.entries(GROUPS)) {
  describe(group, () => {
    for (const [phrase, expected, ref] of rows)
      it(phrase, () => expect(saved(phrase, ref ?? MONDAY)).toBe(expected));
  });
}

// However a date is written into the text, it has to come out the same, with
// exactly the rest left as the title.
describe("a date written anywhere", () => {
  const titles = ["call mom", "buy 3 apples", "review PR 42", "email Bob about rent", "movie night with kids", "text June"];
  const dates = [
    "today", "tomorrow at 9am", "friday", "on friday", "by friday", "2pm friday", "next week", "this weekend",
    "nov 5", "nov 5 at 2pm", "11/5", "on the 5th", "the 5th at 2pm", "in 3 days", "in 2 hours", "at 5", "by 5", "@5pm",
    "at noon", "eod", "by end of week", "in the morning", "friday night", "day after tomorrow", "a week from friday",
    "every friday", "daily", "every mon-fri", "every 1st", "on tuesdays", "every june 3", "every morning at 7am",
  ];
  const ways: ((title: string, date: string) => string)[] = [
    (t, d) => `${t} ${d}`,
    (t, d) => `${d}: ${t}`,
    (t, d) => `${d}, ${t}`,
    (t, d) => `${d} - ${t}`,
    (t, d) => `${t} (${d})`,
    (t, d) => `${t}, ${d}!`,
    (t, d) => `${t} ${d[0].toUpperCase()}${d.slice(1)} #Home @x !p1`,
  ];
  for (const date of dates)
    it(date, () => {
      const alone = saved(`zzz ${date}`, MONDAY);
      expect(alone).toMatch(/^zzz \| 202\d/);
      for (const title of titles)
        for (const way of ways) {
          const text = way(title, date);
          expect(`${text} => ${saved(text, MONDAY).replace(" | @x | #Home", "")}`).toBe(
            `${text} => ${alone.replace("zzz", title)}`,
          );
        }
    });
});

// The same day and hour must come out in whatever order they are typed, and
// however they are set apart.
describe("a day and an hour in any order", () => {
  const typed = "2026-12-22T15:20:00Z";
  const titles = ["dentist", "call Jo", "meeting", "pick up kids", "dinner"];
  const days: Record<string, string> = {
    "jan 5": "2027-01-05", "5 jan": "2027-01-05", "1/5": "2027-01-05", "jan 5, 2027": "2027-01-05", "2027-01-05": "2027-01-05",
    "tue jan 5": "2027-01-05", "the 5th": "2027-01-05", "wed 30": "2026-12-30", "monday the 28th": "2026-12-28", "friday": "2026-12-25",
    "next friday": "2027-01-01", "tomorrow": "2026-12-23", "in 3 days": "2026-12-25", "a week from friday": "2027-01-01", "day after tomorrow": "2026-12-24",
  };
  const hours: Record<string, string> = {
    "2pm": "14:00", "2:30": "14:30", "2p": "14:00", "noon": "12:00", "2-3pm": "14:00", "11am to noon": "11:00", "between 2 and 3pm": "14:00", "around 2pm": "14:00", "2pm ET": "14:00",
  };
  const orders: [name: string, apart: string[], (title: string, day: string, apart: string, hour: string) => string][] = [
    ["title, day, hour", [" ", ", ", " - ", " at ", " @"], (t, d, j, h) => `${t} ${d}${j}${h}`],
    ["day, hour, title", [" ", ", ", " - ", " at ", " @"], (t, d, j, h) => `${d}${j}${h} ${t}`],
    ["day, title, hour", [" ", ", ", " - ", " at ", " @"], (t, d, j, h) => `${d} ${t}${j}${h}`],
    ["title, hour, day", [" ", ", ", " - "], (t, d, j, h) => `${t} ${h}${j}${d}`],
    ["hour, day, title", [" ", ", ", " - "], (t, d, j, h) => `${h}${j}${d} ${t}`],
    ["hour, title, day", [" ", ", ", " - "], (t, d, j, h) => `${h} ${t}${j}${d}`],
  ];
  it.each(orders)("%s", (_name, joins, write) => {
    const wrong: string[] = [];
    let n = 0;
    for (const [day, key] of Object.entries(days))
      for (const [hour, time] of Object.entries(hours))
        for (const apart of joins) {
          if (/at|@/.test(apart) && /^[ab]/.test(hour)) continue;
          const title = titles[n++ % titles.length];
          const text = write(title, day, apart, hour);
          const got = saved(text, typed);
          if (got !== `${title} | ${key} ${time}`) wrong.push(`${text} => ${got}`);
        }
    expect(wrong).toEqual([]);
  });
});
