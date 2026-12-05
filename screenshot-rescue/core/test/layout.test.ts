/**
 * The layout pass against the five reference Shazam pages in `../fixtures/shazam/`.
 *
 * Line geometry below is normalised exactly as `OcrLine` defines it, measured on the
 * reference screenshots. When the SR-07 probe has run, `<file>.mlkit.json` holds the
 * recogniser's own output for the same image and the last test asserts against that
 * instead — that file is the real tuning loop.
 */

import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { extractCandidate, shazamV1, type LayoutProfile, type OcrLine } from "../src/layout.ts";

const FIXTURES = new URL("../../fixtures/shazam/", import.meta.url);

function line(text: string, top: number, height: number, left = 0.038): OcrLine {
  return { text, top, height, left };
}

/** The status bar and share chrome every screenshot carries. */
const chrome = (): OcrLine[] => [
  line("9:41", 0.978, 0.019, 0.09),
  line("••I LTE 48", 0.977, 0.019, 0.72),
  line("...", 0.923, 0.01, 0.87),
];

/** 01-level-42.jpg — the wordmark on the cover art is the largest text on the page. */
const level42: OcrLine[] = [
  ...chrome(),
  line("level 42'' ?", 0.979, 0.046, 0.258),
  line("LEVEL", 0.557, 0.014, 0.3),
  line("BEST", 0.557, 0.014, 0.546),
  line("a collection of their greatest hits", 0.52, 0.014, 0.246),
  line("Children Say (Remix)", 0.416, 0.046),
  line("Level 42", 0.369, 0.021, 0.037),
  line("59,913", 0.328, 0.014, 0.104),
  line("J Play Full Song", 0.254, 0.021, 0.333),
  line("Upcoming Concerts", 0.083, 0.026),
  line("November 13, 2026", 0.016, 0.014, 0.121),
];

/** 02-rockwell.jpg — the title wraps, and a Top Songs row repeats both fields. */
const rockwell: OcrLine[] = [
  ...chrome(),
  line("Somebody's", 0.575, 0.043, 0.033),
  line("Watching Me", 0.531, 0.037, 0.037),
  line("Rockwell", 0.484, 0.02, 0.037),
  line("10,975,968", 0.444, 0.016, 0.096),
  line("(g Play Full Song", 0.372, 0.023, 0.333),
  line("Top Songs", 0.199, 0.026),
  line("Somebody's Watching Me", 0.137, 0.023, 0.304),
  line("Rockwell", 0.106, 0.018, 0.304),
];

/** 03-tame-impala.jpg — title and artist are within 15% of each other's height. */
const tameImpala: OcrLine[] = [
  ...chrome(),
  line("Patience", 0.414, 0.029),
  line("Tame Impala", 0.369, 0.025, 0.037),
  line("509,328", 0.328, 0.014, 0.104),
  line("J Play Full Song", 0.254, 0.021, 0.333),
  line("Concerts In Canada", 0.083, 0.021),
  line("September 5, 2026", 0.016, 0.014, 0.075),
];

/** 04-loving.jpg — the artist line is 82% of the title's height. */
const loving: OcrLine[] = [
  ...chrome(),
  line("Only She Knows", 0.414, 0.033, 0.037),
  line("Loving", 0.372, 0.027),
  line("18.834", 0.328, 0.012, 0.096),
  line("g Play Full Song", 0.254, 0.021, 0.333),
  line("Top Songs", 0.083, 0.026),
  line("Only She Knows", 0.019, 0.018, 0.304),
];

/** 05-caroline-polachek.jpg — the longest title, three lines. */
const caroline: OcrLine[] = [
  ...chrome(),
  line("Spring Is Coming", 0.495, 0.035),
  line("With A Strawberry In", 0.455, 0.037, 0.033),
  line("The Mouth", 0.412, 0.027),
  line("Caroline Polachek", 0.368, 0.021, 0.037),
  line("65,402", 0.328, 0.014, 0.104),
  line("J Play Full Song", 0.254, 0.021, 0.333),
  line("Top Songs", 0.084, 0.026),
  line("So Hot You're Hurting My Fe...", 0.019, 0.018, 0.304),
];

const PAGES = [
  { name: "01-level-42", lines: level42, title: "Children Say (Remix)", artist: "Level 42" },
  { name: "02-rockwell", lines: rockwell, title: "Somebody's Watching Me", artist: "Rockwell" },
  { name: "03-tame-impala", lines: tameImpala, title: "Patience", artist: "Tame Impala" },
  { name: "04-loving", lines: loving, title: "Only She Knows", artist: "Loving" },
  {
    name: "05-caroline-polachek",
    lines: caroline,
    title: "Spring Is Coming With A Strawberry In The Mouth",
    artist: "Caroline Polachek",
  },
];

for (const page of PAGES) {
  test(`shazam-v1 reads ${page.name} as one title/artist pair`, () => {
    const result = extractCandidate(page.lines, shazamV1);
    assert.equal(result.ok, true, `${page.name} did not resolve`);
    if (!result.ok) return;
    assert.equal(result.proposal.title, page.title);
    assert.equal(result.proposal.artist, page.artist);
    assert.equal(result.profileId, "shazam-v1");
    // Structural fit is fully earned on a clean page; the matcher's margin is what
    // decides whether a match is safe, not this number.
    assert.equal(result.proposal.score, 1);
  });
}

test("a marker the OCR carries is preserved, so D11 does not veto its own title", () => {
  const result = extractCandidate(level42, shazamV1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.match(result.proposal.title, /\(Remix\)/);
});

test("the largest text on the page is not the title", () => {
  // The cover-art wordmark (0.046 high) outsizes the title (0.046) and sits above it;
  // neither "largest" nor "topmost" may win.
  const result = extractCandidate(level42, shazamV1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.doesNotMatch(result.proposal.title, /level 42/i);
  assert.doesNotMatch(result.proposal.title, /collection/i);
});

test("a section row below the anchor never becomes a second candidate", () => {
  const result = extractCandidate(rockwell, shazamV1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.proposal.evidence.titleLines.length, 2);
  assert.equal(result.proposal.evidence.artistLine.text, "Rockwell");
});

test("no anchor is a typed refusal, not a guess", () => {
  const withoutCount = rockwell.filter(
    (entry) => entry.text !== "10,975,968" && entry.text !== "(g Play Full Song",
  );
  const result = extractCandidate(withoutCount, shazamV1);
  assert.deepEqual(result, { ok: false, profileId: "shazam-v1", reason: "no_anchor" });
});

test("the action label is the fallback anchor when a page carries no count", () => {
  const withoutCount = rockwell.filter((entry) => entry.text !== "10,975,968");
  const result = extractCandidate(withoutCount, shazamV1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.proposal.title, "Somebody's Watching Me");
  assert.equal(result.proposal.artist, "Rockwell");
});

test("tuning is data: another family is another profile, not another parser", () => {
  // A deliberately different layout: a player page with the title above a centred
  // artist, no count, and its own chrome. Only the profile changes.
  const player: OcrLine[] = [
    line("NOW PLAYING", 0.94, 0.02, 0.4),
    line("Blue Monday", 0.62, 0.05, 0.15),
    line("New Order", 0.56, 0.03, 0.15),
    line("Pause", 0.3, 0.02, 0.45),
    line("Up next", 0.18, 0.02, 0.1),
  ];
  const profile: LayoutProfile = {
    ...shazamV1,
    id: "player-test",
    band: { min: 0.4, max: 0.7 },
    anchors: [{ id: "transport", matches: /^pause$/i }],
    // The transport bar sits further from the recording than Shazam's count does.
    artistReach: 0.35,
    minHeight: 0.018,
  };

  const result = extractCandidate(player, profile);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.proposal.title, "Blue Monday");
  assert.equal(result.proposal.artist, "New Order");
  assert.equal(result.profileId, "player-test");
  // The same page refuses under the Shazam profile: the tuning surface is the profile.
  assert.equal(extractCandidate(player, shazamV1).ok, false);
});

test("a title box indented against its artist still joins as one line", () => {
  // Measured on 04-loving.jpg: ML Kit puts "Only She Knows" at 0.081 while "Loving"
  // sits at 0.042, so alignment against the artist would refuse a correct page.
  const indented = loving.map((entry) =>
    entry.text === "Only She Knows" ? { ...entry, left: 0.081 } : entry,
  );
  const result = extractCandidate(indented, shazamV1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.proposal.title, "Only She Knows");
  // The indent is reported in the score rather than used as a veto.
  assert.equal(result.proposal.score.toFixed(2), "0.85");
});

test("the recogniser's own output for the reference screenshots, once captured", () => {
  // `<file>.mlkit.json` is written by the SR-07 probe: { file, lines: OcrLine[] }.
  // Absent until that probe has run; the case file is the ground truth it is checked
  // against, so this is the loop that tuning happens in.
  const cases = JSON.parse(
    readFileSync(fileURLToPath(new URL("cases.json", FIXTURES)), "utf8"),
  ) as {
    cases: {
      file: string;
      title: string;
      artist: string;
      /** What the recogniser actually read, when it differs from the song. */
      recognised?: { title?: string; artist?: string };
    }[];
  };

  for (const entry of cases.cases) {
    const captured = new URL(`${entry.file}.mlkit.json`, FIXTURES);
    if (!existsSync(captured)) continue;
    const page = JSON.parse(readFileSync(fileURLToPath(captured), "utf8")) as {
      lines: OcrLine[];
    };
    const result = extractCandidate(page.lines, shazamV1);
    assert.equal(result.ok, true, `${entry.file} did not resolve from ML Kit output`);
    if (!result.ok) continue;
    assert.equal(result.proposal.title, entry.recognised?.title ?? entry.title, entry.file);
    assert.equal(result.proposal.artist, entry.recognised?.artist ?? entry.artist, entry.file);
  }
});
