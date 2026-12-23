/**
 * The quick-add token grammar, for quickparse.ts.
 *
 * These are global regexes: use them with String.replace only, which resets
 * their position, never with test() or exec().
 */
import type { Priority } from "@/lib/types";

// A token only starts a word, so "bob@acme.com" and "site/page#setup" stay in
// the title, and names may use any script, combining marks included ("#café",
// "#किताब"); callers NFC-normalise the text first. A quoted project may use
// straight or curly quotes, since phones type “smart” ones. Group 1 is the
// leading whitespace, so replace it with a space to keep the words apart.
export const TAG_RE = /(^|\s)@([\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*)/gu;
export const PROJECT_RE =
  /(^|\s)#(?:["“]([^"“”]+)["”]|(?=[\p{M}\p{N}_-]*\p{L})(?!\d+\p{L}?(?![\p{L}\p{M}\p{N}_-]))([\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*))/gu;
/** "@5pm", "@ 7:30", "tmrw@2", "@noon", "@5-6pm": a time, not a tag as "@7-11" is,
 *  or a price as "@ 3.19". Replace with "$1 at " before TAG_RE. */
export const AT_TIME_RE =
  /(^|[\s(\p{L}])@\s?(?=(?:\d{1,2}(?::\d{2})?(?:\s?[ap](?:\.?m\.?)?)?(?:\s?[-–]\s?\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)?|noon|midnight)(?=$|[\s,;:!?)]|\.(?!\d)))/giu;
export const PRIORITY_RE = /(^|\s)!(p?[123]|high|med(?:ium)?|low)(?![\p{L}\p{N}_])/giu;

// Web addresses and email addresses are hidden before anything is read, so
// no tag, project or date is found inside one ("…/2026/10/26/story.html",
// "sat@domain.com"), then put back in the title as typed. Links are
// "http(s)://…", "www.…", or a bare "domain.tld/path" or "monday.com".
const LINK = [
  String.raw`\bhttps?:\/\/\S+`,
  String.raw`\bwww\.\S+`,
  // No longer than names may be, or a long text without spaces takes seconds.
  String.raw`[\p{L}\p{M}\p{N}._%+-]{1,64}@[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)+`,
  String.raw`[\p{L}\p{M}\p{N}-]{1,63}(?:\.[\p{L}\p{M}\p{N}-]{1,63})*\.(?:\p{L}{2,}\/\S*|(?:com|org|net)\b)`,
].join("|");
const LINK_RE = new RegExp(LINK, "gu");
/** Where nothing is filed into projects, a "#word" is kept whole as well ("call #tomorrow"). */
const LINK_OR_HASH_RE = new RegExp(String.raw`${LINK}|#[^\s#]*`, "gu");
// Private-use characters, with no letters or digits in them. Two, so that two
// hidden words side by side stay apart.
const MASKS = ["\uE001", "\uE003"];
const MASK_RUN = /\uE001+|\uE003+/g;

/**
 * `text` with each link swapped for a same-length run of placeholders, and
 * `unmask`, which puts the links back (in order) into any string made from it.
 */
export function maskWords(text: string, hashes: boolean): { masked: string; unmask: (s: string) => string } {
  const words: string[] = [];
  const masked = text.replace(hashes ? LINK_OR_HASH_RE : LINK_RE, (word) =>
    MASKS[words.push(word) % 2].repeat(word.length),
  );
  return {
    masked,
    unmask: (s) => {
      let i = 0;
      return s.replace(MASK_RUN, () => words[i++] ?? "");
    },
  };
}

/** Lower-cased priority token → priority. "1" / "p1" is the most urgent. */
export const PRIORITY_MAP: Record<string, Priority> = {
  p1: 3,
  p2: 2,
  p3: 1,
  "1": 3,
  "2": 2,
  "3": 1,
  high: 3,
  med: 2,
  medium: 2,
  low: 1,
};
