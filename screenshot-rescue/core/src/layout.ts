/**
 * The layout pass: OCR geometry in, one title/artist proposal out.
 *
 * This file is deliberately family-agnostic. Everything that is specific to a
 * screenshot family — the band the hero sits in, the anchor line that marks it, the
 * gaps and alignments, the words that can never be a title, and the weights that turn
 * evidence into a score — is data in a `LayoutProfile`. Adding a family means adding a
 * profile and a fixture, not editing the algorithm.
 *
 * Coordinates are normalised so that a profile is resolution-independent: `top` is the
 * distance from the image's *bottom* edge as a fraction of image height, so `top` grows
 * upwards, the status bar is near 1 and a line occupies `[top - height, top]`. `left` is
 * a fraction of width. Bottom-up is the direction the algorithm reasons in — it walks
 * from the anchor towards the top of the page — and a recogniser that measures y from
 * the top has to be converted once, in its adapter.
 *
 * The algorithm is bottom-up, and that is the load-bearing idea: every recognisable
 * layout has a structural anchor under the recording (Shazam's play count). The artist
 * is the nearest real text line above the anchor, the title is the run of aligned lines
 * above the artist, and everything below the anchor — action labels, "Top Songs" rows,
 * dates — is never even considered. Picking the visually largest text instead does not
 * work: cover-art wordmarks outrank the title.
 */

export interface OcrLine {
  /** The line as the recogniser returned it. */
  readonly text: string;
  /** The line's top edge as a fraction of image height, measured from the bottom (1 is the top of the image). */
  readonly top: number;
  /** Line height as a fraction of image height; every threshold is tuned on this. */
  readonly height: number;
  /** Left edge as a fraction of image width. */
  readonly left: number;
}

/** A structural line that marks the bottom of the recording block. */
export interface LayoutAnchor {
  readonly id: string;
  /** Tested against the line's trimmed text as recognised. */
  readonly matches: RegExp;
}

export interface LayoutProfile {
  readonly id: string;
  /** Above this, text is status bar and share chrome, never content. */
  readonly chromeTop: number;
  /** The recording block is laid out inside this band, measured on each line's `top`. */
  readonly band: { readonly min: number; readonly max: number };
  /** Tried in order; the first that yields an artist line decides the page. */
  readonly anchors: readonly LayoutAnchor[];
  /** Flattened substrings that can never be a title or an artist. */
  readonly deny: readonly string[];
  /** Wrapped title lines join while the vertical gap between their boxes is at most this. */
  readonly titleGap: number;
  /** The title block may not extend further than this above the artist line. */
  readonly titleSpan: number;
  /** A title line joins only if its left edge is within this of the artist's. */
  readonly align: number;
  /** The artist is at most this far above the anchor. */
  readonly artistReach: number;
  /** Lines shorter than this are metadata (counts, taglines), never the recording. */
  readonly minHeight: number;
  /** Weights turning layout evidence into a 0..1 score. See `extractCandidate`. */
  readonly weights: { readonly anchor: number; readonly artist: number; readonly aligned: number };
}

export type LayoutFailure = "no_anchor" | "no_artist" | "no_title";

export interface LayoutEvidence {
  readonly anchor: OcrLine;
  readonly artistLine: OcrLine;
  /** Reading order, topmost first. */
  readonly titleLines: readonly OcrLine[];
}

export interface LayoutProposal {
  readonly title: string;
  readonly artist: string;
  /** Structural fit only, never a match quality: the matcher's margin decides that. */
  readonly score: number;
  readonly evidence: LayoutEvidence;
}

export type LayoutResult =
  | { readonly ok: true; readonly profileId: string; readonly proposal: LayoutProposal }
  | { readonly ok: false; readonly profileId: string; readonly reason: LayoutFailure };

const EPSILON = 1e-9;

/** Lowercase, punctuation to single spaces: the form denylist entries are compared in. */
export function flattenText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** A bare number: counts, dates and percentages are metadata, never a recording. */
function isNumeric(text: string): boolean {
  return /^[\d.,\s]+$/.test(text.trim());
}

function isDenied(text: string, deny: readonly string[]): boolean {
  const flat = flattenText(text);
  return deny.some((entry) => flat.includes(flattenText(entry)));
}

/** Text that could be the recording: not a bare number and not a known label. */
function isHeroText(text: string, profile: LayoutProfile): boolean {
  return !isNumeric(text) && !isDenied(text, profile.deny);
}

function byTopDescending(a: OcrLine, b: OcrLine): number {
  return b.top - a.top;
}

function byTopAscending(a: OcrLine, b: OcrLine): number {
  return a.top - b.top;
}

/**
 * Shazam's song page, measured on `fixtures/shazam/*.jpg` (5 Dec 2026).
 *
 * The numbers are the measured normalized geometry of the five reference screenshots;
 * they are the tuning surface, and `test/layout.test.ts` re-measures every one of them.
 */
export const shazamV1: LayoutProfile = {
  id: "shazam-v1",
  chromeTop: 0.9,
  band: { min: 0.22, max: 0.62 },
  anchors: [
    // The play count, e.g. "59,913" / "18.834" / "10,975,968".
    { id: "count", matches: /^[\d.,\s]+$/ },
    // Fallback when a page carries no count: the action label under the recording.
    { id: "action", matches: /\bplay full song\b/i },
  ],
  deny: [
    "play full song",
    "top songs",
    "upcoming concerts",
    "concerts in",
    "shazam",
    "listen on",
    "apple music",
  ],
  titleGap: 0.02,
  titleSpan: 0.14,
  align: 0.03,
  artistReach: 0.14,
  minHeight: 0.008,
  weights: { anchor: 0.55, artist: 0.3, aligned: 0.15 },
};

/** Registered profiles, so a caller can select one by name (and later, from data). */
export const layoutProfiles: Readonly<Record<string, LayoutProfile>> = {
  [shazamV1.id]: shazamV1,
};

/**
 * One proposal per screenshot, or a typed refusal. Never a best guess: a page whose
 * structure is not recognised goes to the unresolved bucket with its reason.
 */
export function extractCandidate(
  lines: readonly OcrLine[],
  profile: LayoutProfile = shazamV1,
): LayoutResult {
  const usable = lines
    .map((line) => ({ ...line, text: line.text.trim() }))
    .filter(
      (line) =>
        line.text.length > 0 && line.top <= profile.chromeTop && line.height >= profile.minHeight,
    );

  const band = usable.filter((line) => line.top >= profile.band.min && line.top <= profile.band.max);

  let sawAnchor = false;

  for (const anchor of profile.anchors) {
    // The anchor is searched over the whole page, not the band: it is a structural
    // marker and may sit under the recording. The highest match wins, which is what
    // keeps a number inside a lower section from anchoring the hero.
    const anchorLine = usable
      .filter((line) => anchor.matches.test(line.text))
      .sort(byTopDescending)[0];
    if (anchorLine === undefined) continue;
    sawAnchor = true;

    // The artist is the nearest real text line above the anchor. Skipping denied and
    // numeric lines is what makes the action-label anchor work when there is no count.
    const artistLine = band
      .filter((line) => line.top > anchorLine.top + EPSILON && isHeroText(line.text, profile))
      .sort(byTopAscending)
      .find((line) => line.top - anchorLine.top <= profile.artistReach);
    if (artistLine === undefined) continue;

    // Walk upwards from the artist, joining only contiguous aligned lines. The gap is
    // measured between boxes, so boxes that touch or overlap by a hair still join.
    // Alignment is checked against the title run itself, not against the artist: a
    // recogniser's box for an indented title ("Only She Knows" starts 0.04 further
    // right than its artist) would otherwise reject a correct single-line title.
    const titleLines: OcrLine[] = [];
    let previous = artistLine;
    for (;;) {
      const above = band
        .filter((line) => line.top > previous.top + EPSILON && isHeroText(line.text, profile))
        .sort(byTopAscending)[0];
      if (above === undefined) break;
      if (above.top - above.height - previous.top > profile.titleGap) break;
      const first = titleLines[0];
      if (first !== undefined && Math.abs(above.left - first.left) > profile.align) break;
      if (above.top - artistLine.top > profile.titleSpan) break;
      titleLines.push(above);
      previous = above;
    }

    if (titleLines.length === 0) continue;

    // Reported, never enforced: a title indented against its artist is a real layout
    // difference worth lowering the score for, not a reason to refuse the page.
    const aligned = titleLines.every(
      (line) => Math.abs(line.left - artistLine.left) <= profile.align,
    );
    const score =
      profile.weights.anchor +
      profile.weights.artist +
      (aligned ? profile.weights.aligned : 0);

    return {
      ok: true,
      profileId: profile.id,
      proposal: {
        title: titleLines
          .slice()
          .sort(byTopDescending)
          .map((line) => line.text)
          .join(" "),
        artist: artistLine.text,
        score,
        evidence: { anchor: anchorLine, artistLine, titleLines: titleLines.slice() },
      },
    };
  }

  return { ok: false, profileId: profile.id, reason: sawAnchor ? "no_artist" : "no_anchor" };
}
