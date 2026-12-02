/**
 * Text normalisation for recording identity.
 *
 * This module is deliberately deterministic and dumb: it produces a stable key,
 * it does not decide whether two recordings are the same. Similarity scores,
 * margins and disqualifier vetoes belong to the matcher (SR-04). Here, the only
 * job is to make OCR noise and provider spellings land on the same string.
 *
 * Rules, in order:
 *   1. NFKD, strip combining marks, fold ligatures the decomposition misses.
 *   2. Lowercase; unify typographic quotes and dashes; fold `&` to `and`.
 *   3. Remove featured credits (`feat.`, `ft.`, `featuring`) from titles and artists.
 *   4. Remove edition qualifiers (`Remastered 2011`, `[Live]`, `- Radio Edit`,
 *      `(Deluxe Edition)`, `(Explicit)`, ...) from titles, repeatedly.
 *   5. Remove apostrophes and dots between letters; treat every other run of
 *      punctuation as a token boundary; collapse whitespace.
 *   6. Strip one leading `the` from **artist** keys only. Titles keep theirs:
 *      "The End" and "End" are different songs.
 *   7. Fold a title's `Pt.` to `part`, so "Song, Pt. 2" and "Song (Part 2)"
 *      are one recording rather than two rows in the ledger.
 *
 * A qualifier is only stripped when it is a bracketed group or a trailing
 * ` - group`, so "Live and Let Die" and "Song (Part 1)" survive intact.
 */

const COMBINING_MARKS = /\p{M}+/gu;
const DOT_BETWEEN_LETTERS = /(?<=\p{L})\.(?=\p{L})/gu;
const APOSTROPHES = /['"`´]/g;
const NON_TOKEN = /[^\p{L}\p{N}\s]+/gu;

/** Ligatures NFKD does not decompose. Applied after lowercasing. */
const LETTER_FOLDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/ß/g, "ss"],
  [/ø/g, "o"],
  [/æ/g, "ae"],
  [/œ/g, "oe"],
  [/ł/g, "l"],
  [/đ/g, "d"],
  [/ð/g, "d"],
  [/þ/g, "th"],
  [/ħ/g, "h"],
  [/ı/g, "i"],
];

const SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B\u2032\u2035\uFF07]/g;
const DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F\u2033\u2036\uFF02]/g;
const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g;

const QUALIFIERS = [
  String.raw`remaster(?:ed)?(?:\s+\d{4})?`,
  String.raw`\d{4}\s+remaster(?:ed)?`,
  String.raw`digital(?:ly)?\s+remaster(?:ed)?`,
  String.raw`live(?:\s+(?:at|from|in)\s+[^)\]]+)?`,
  String.raw`radio\s+edit`,
  String.raw`single\s+(?:edit|version)`,
  String.raw`album\s+version`,
  String.raw`(?:special|collector'?s|anniversary|expanded|deluxe)\s+edition`,
  String.raw`deluxe`,
  String.raw`explicit`,
  String.raw`clean`,
  String.raw`mono`,
  String.raw`stereo`,
  String.raw`bonus\s+track`,
  String.raw`demo(?:\s+version)?`,
  String.raw`re-?issue`,
].join("|");

const FEAT_IN_BRACKETS = /\s*[\(\[]\s*(?:feat|ft|featuring)\.?\s+[^)\]]*[\)\]]/g;
const FEAT_TRAILING = /\s+(?:feat|ft|featuring)\.?\s+.*$/;
const BRACKET_QUALIFIER = new RegExp(String.raw`\s*[\(\[]\s*(?:${QUALIFIERS})\s*[\)\]]`, "g");
const SUFFIX_QUALIFIER = new RegExp(String.raw`\s+-\s+(?:${QUALIFIERS})\s*$`, "g");

export class InvalidIdentityInputError extends Error {
  field: "title" | "artist";

  constructor(field: "title" | "artist") {
    super(`Cannot build a content key: ${field} is empty after normalisation`);
    this.name = "InvalidIdentityInputError";
    this.field = field;
  }
}

function foldText(input: string): string {
  let text = input.normalize("NFKD").replace(COMBINING_MARKS, "");
  text = text.replace(SINGLE_QUOTES, "'").replace(DOUBLE_QUOTES, '"').replace(DASHES, "-");
  text = text.toLowerCase();
  // Fold before punctuation becomes a token boundary, so `R&B` is `r and b`
  // rather than `r b`. `AC/DC` is untouched by this rule.
  text = text.replace(/&/g, " and ");
  for (const [pattern, replacement] of LETTER_FOLDS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

function dropFeaturing(text: string): string {
  return text.replace(FEAT_IN_BRACKETS, " ").replace(FEAT_TRAILING, " ");
}

function finalise(text: string): string {
  return text
    .replace(DOT_BETWEEN_LETTERS, "")
    .replace(APOSTROPHES, "")
    .replace(NON_TOKEN, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PART_ABBREVIATION = /\bpt\b/g;

export function normaliseTitle(raw: string): string {
  let text = dropFeaturing(foldText(raw));
  for (let pass = 0; pass < 4; pass += 1) {
    const before = text;
    text = text.replace(BRACKET_QUALIFIER, " ").replace(SUFFIX_QUALIFIER, " ");
    if (text === before) break;
  }
  return finalise(text).replace(PART_ABBREVIATION, "part");
}

const LEADING_ARTICLE = /^the\s+/;

/**
 * Artists lose exactly one leading "the": "The Beatles" and "Beatles" are one
 * credit. Titles do not — that would merge "The End" with "End". A name that
 * is only the article ("The") keeps it, because an empty artist is not an identity.
 */
export function normaliseArtist(raw: string): string {
  const text = finalise(dropFeaturing(foldText(raw)));
  const withoutArticle = text.replace(LEADING_ARTICLE, "");
  return withoutArticle === "" ? text : withoutArticle;
}

/**
 * The first credit of a comma-separated artist string, normalised: OCR reads
 * "Daft Punk, Pharrell Williams" where the catalogue credits "Daft Punk".
 *
 * Deliberately not part of `normaliseArtist` or `contentKey`: the ledger's key
 * keeps the full credit, so two genuinely different collaborations do not
 * collapse into one row. The ladder (shape 2) uses this to widen the search,
 * which is where a narrower artist string belongs.
 */
export function primaryArtist(raw: string): string {
  const first = raw.split(",")[0] ?? raw;
  const primary = normaliseArtist(first);
  return primary === "" ? normaliseArtist(raw) : primary;
}

/**
 * `normalize(artist) || '|' || normalize(title)`, the ledger's content key.
 * Rejects an empty side rather than emitting a key that can never match again.
 */
export function contentKey(title: string, artist: string): string {
  const safeArtist = normaliseArtist(artist);
  if (safeArtist === "") throw new InvalidIdentityInputError("artist");
  const safeTitle = normaliseTitle(title);
  if (safeTitle === "") throw new InvalidIdentityInputError("title");
  return `${safeArtist}|${safeTitle}`;
}
