import { test } from "node:test";
import assert from "node:assert/strict";

import type { Candidate } from "../src/matcher.ts";
import { decide, disqualifierFor } from "../src/matcher.ts";
import { recordingKey } from "../src/identity.ts";

const getLucky: Candidate = {
  id: "apple:get-lucky",
  title: "Get Lucky",
  artist: "Daft Punk",
  album: "Random Access Memories",
  isrc: "USUM71300001",
};

test("review §5.1 — four spellings of one song all accept one candidate and share one identity", () => {
  const variants = [
    { title: "Get Lucky", artist: "Daft Punk" },
    { title: "Get Lucky (feat. Pharrell Williams)", artist: "Daft Punk" },
    { title: "Get Lucky - Remastered", artist: "Daft Punk" },
    { title: "get lucky (radio edit)", artist: "daft punk" },
  ];

  const accepted: string[] = [];
  for (const variant of variants) {
    const decision = decide(variant, [getLucky]);
    assert.equal(decision.kind, "accept", `expected accept for ${variant.title}`);
    if (decision.kind === "accept") accepted.push(decision.candidate.id);
    else assert.fail(`expected accept for ${variant.title}`);
  }

  assert.deepEqual(new Set(accepted), new Set([getLucky.id]));
  assert.equal(
    new Set(variants.map((variant) => recordingKey(variant))).size,
    1,
    "the four spellings must be one ledger row, so exactly one write",
  );
});

test("review §5.5 — two candidates within 0.02 go to review, never to a write", () => {
  const decision = decide(
    { title: "Creep", artist: "Radiohead" },
    [
      { id: "a", title: "Creep", artist: "Radiohead", album: "Pablo Honey" },
      { id: "b", title: "Creep", artist: "Radiohead", album: "Creep EP" },
    ],
  );

  assert.equal(decision.kind, "review");
  if (decision.kind !== "review") return;
  assert.equal(decision.reason, "margin");
  assert.ok(decision.runnerUp !== null, "review must show both candidates");
  if (decision.runnerUp === null) return;
  assert.deepEqual([decision.top.candidate.id, decision.runnerUp.candidate.id].sort(), ["a", "b"]);
});

test("a clear winner is accepted and the runner-up is still reported", () => {
  const decision = decide(
    { title: "Creep", artist: "Radiohead" },
    [
      { id: "right", title: "Creep", artist: "Radiohead" },
      { id: "other", title: "High and Dry", artist: "Radiohead" },
    ],
  );

  assert.equal(decision.kind, "accept");
  if (decision.kind !== "accept") return;
  assert.equal(decision.candidate.id, "right");
  assert.equal(decision.byIsrc, false);
  assert.equal(decision.runnerUp?.candidate.id, "other");
});

test("review §5.6 — the karaoke trap is vetoed and the next candidate is considered", () => {
  const decision = decide(
    { title: "Creep", artist: "Radiohead" },
    [
      { id: "karaoke", title: "Creep (Karaoke Version)", artist: "Karaoke Hits" },
      { id: "real", title: "Creep", artist: "Radiohead" },
    ],
  );

  assert.equal(decision.kind, "accept");
  if (decision.kind !== "accept") return;
  assert.equal(decision.candidate.id, "real");
  assert.deepEqual(
    decision.eliminated.map((entry) => [entry.candidate.id, entry.veto]),
    [["karaoke", "karaoke"]],
  );
});

test("the karaoke trap alone is unresolved, never added", () => {
  const decision = decide(
    { title: "Creep", artist: "Radiohead" },
    [{ id: "karaoke", title: "Creep (Karaoke Version)", artist: "Karaoke Hits" }],
  );

  assert.equal(decision.kind, "unresolved");
  if (decision.kind !== "unresolved") return;
  assert.equal(decision.reason, "all_vetoed");
  assert.equal(decision.eliminated[0]?.veto, "karaoke");
});

test("D11 — cover, live, remix, 8-bit, tribute and instrumental are vetoed when the OCR lacks them", () => {
  const ocr = { title: "Song", artist: "Artist" };
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["Song (Cover Version)", "cover"],
    ["Song - Live at Wembley", "live"],
    ["Song (Daft Punk Remix)", "remix"],
    ["Song (8-Bit Version)", "8-bit"],
    ["Song (In the Style of Artist)", "in the style of"],
    ["Song (A Tribute to Artist)", "tribute"],
    ["Song (Instrumental)", "instrumental"],
  ];

  for (const [title, reason] of cases) {
    assert.equal(disqualifierFor(ocr, { id: title, title, artist: "Artist" }), reason, title);
  }
});

test("a marker the OCR also carries is not a veto — the user asked for that version", () => {
  const title = "Song (Daft Punk Remix)";
  const ocr = { title, artist: "Artist" };
  assert.equal(disqualifierFor(ocr, { id: "x", title, artist: "Artist" }), null);

  const decision = decide(ocr, [{ id: "x", title, artist: "Artist" }]);
  assert.equal(decision.kind, "accept");

  // A differently-worded remix is not vetoed either, but its title is still not
  // the OCR's: it reaches the user as a review, never as a silent add.
  const other = decide({ title: "Song (Remix)", artist: "Artist" }, [{ id: "y", title, artist: "Artist" }]);
  assert.equal(other.kind, "review");
});

test("a remaster is not a disqualifier, and 'Live and Let Die' is not a live version", () => {
  assert.equal(
    disqualifierFor({ title: "Song", artist: "A" }, { id: "1", title: "Song - Remastered 2011", artist: "A" }),
    null,
  );
  assert.equal(
    disqualifierFor(
      { title: "Live and Let Die", artist: "Wings" },
      { id: "2", title: "Live and Let Die", artist: "Wings" },
    ),
    null,
  );
});

test("a single weak candidate is review or unresolved, never an accept", () => {
  const decision = decide(
    { title: "Creep", artist: "Radiohead" },
    [{ id: "creepin", title: "Creepin'", artist: "Radiohead" }],
  );

  assert.notEqual(decision.kind, "accept");
});

test("an ISRC match is decisive: the recording is identified, not guessed", () => {
  const decision = decide(
    { title: "Get Lucky", artist: "Daft Punk", isrc: "us-um7-13-00001" },
    [
      { id: "a", title: "Get Lucky", artist: "Daft Punk", isrc: "USUM71300001" },
      { id: "b", title: "Get Lucky", artist: "Daft Punk" },
    ],
  );

  assert.equal(decision.kind, "accept");
  if (decision.kind !== "accept") return;
  assert.equal(decision.byIsrc, true);
  assert.equal(decision.candidate.id, "a");
});

test("deciding twice yields the same answer — no clock, no randomness", () => {
  const candidates = [
    { id: "a", title: "Creep", artist: "Radiohead" },
    { id: "b", title: "Creep", artist: "Radiohead" },
  ];
  assert.deepEqual(decide({ title: "Creep", artist: "Radiohead" }, candidates), decide({ title: "Creep", artist: "Radiohead" }, candidates));
});
