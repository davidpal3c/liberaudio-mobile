import { test } from "node:test";
import assert from "node:assert/strict";

import type { Candidate } from "../src/matcher.ts";
import type { LadderQuery } from "../src/query.ts";
import { queryLadder, resolve } from "../src/query.ts";

function fixture(table: Partial<Record<1 | 2 | 3 | 4, Candidate[]>>): {
  search: (query: LadderQuery) => Candidate[];
  seen: LadderQuery[];
} {
  const seen: LadderQuery[] = [];
  const search = (query: LadderQuery): Candidate[] => {
    seen.push(query);
    return table[query.shape] ?? [];
  };
  return { search, seen };
}

test("the ladder is four shapes, in escalation order", () => {
  const shapes = queryLadder({ title: "Get Lucky (Remastered)", artist: "Daft Punk, Pharrell Williams" });

  assert.deepEqual(shapes.map((query) => query.shape), [1, 2, 3, 4]);
  assert.deepEqual(shapes.map((query) => query.kind), [
    "title_artist",
    "title_artist",
    "title_only",
    "artist_top_tracks",
  ]);
  assert.equal(shapes[0]?.text, "Daft Punk, Pharrell Williams Get Lucky (Remastered)");
  assert.equal(shapes[1]?.title, "get lucky");
  assert.equal(shapes[1]?.artist, "daft punk");
  assert.equal(shapes[2]?.text, "get lucky");
  assert.equal(shapes[3]?.text, "daft punk");
});

test("review §5.7 — shapes 1 and 2 return nothing, shape 3 finds it, nothing is unresolved", async () => {
  const { search, seen } = fixture({
    1: [],
    2: [],
    3: [{ id: "apple:9", title: "Get Lucky", artist: "Daft Punk" }],
  });

  const result = await resolve({ title: "Get Lucky", artist: "Daft Punk" }, search);

  assert.equal(result.decision.kind, "accept");
  if (result.decision.kind !== "accept") return;
  assert.equal(result.decision.candidate.id, "apple:9");
  assert.deepEqual(result.attempts.map((attempt) => attempt.query.shape), [1, 2, 3]);
  assert.deepEqual(result.attempts.map((attempt) => attempt.outcome), [
    "no_candidates",
    "no_candidates",
    "accepted",
  ]);
  assert.deepEqual(seen.map((query) => query.shape), [1, 2, 3], "the ladder stops at the first accept");
});

test("review §5.8 — a genuinely absent song is unresolved after four shapes, with every query recorded", async () => {
  const { search } = fixture({});
  const result = await resolve({ title: "Nonexistent Song", artist: "Nobody" }, search);

  assert.equal(result.decision.kind, "unresolved");
  if (result.decision.kind !== "unresolved") return;
  assert.equal(result.decision.reason, "no_candidates");
  assert.deepEqual(result.attempts.map((attempt) => attempt.query.shape), [1, 2, 3, 4]);
  for (const attempt of result.attempts) {
    assert.ok(attempt.query.text.length > 0, "an empty query proves nothing");
  }
  assert.equal(result.attempts[3]?.query.kind, "artist_top_tracks");
});

test("shape 3 never accepts a title hit whose artist does not carry it", async () => {
  const { search } = fixture({
    3: [{ id: "wrong", title: "Get Lucky", artist: "Daft Punks" }],
  });

  const result = await resolve({ title: "Get Lucky", artist: "Daft Punk" }, search);

  assert.equal(result.decision.kind, "review", "a weak artist must not be auto-written");
  assert.equal(result.attempts[2]?.outcome, "artist_floor_failed");
});

test("shape 4 searches the artist's own tracks and can accept", async () => {
  const { search, seen } = fixture({
    4: [{ id: "apple:7", title: "Get Lucky (feat. Pharrell Williams)", artist: "Daft Punk" }],
  });

  const result = await resolve({ title: "Get Lucky", artist: "Daft Punk" }, search);

  assert.equal(result.decision.kind, "accept");
  assert.equal(result.attempts[3]?.outcome, "accepted");
  assert.equal(seen[3]?.kind, "artist_top_tracks");
  assert.equal(seen[3]?.text, "daft punk");
});

test("an ambiguous pair stays in review through the whole ladder", async () => {
  const tie: Candidate[] = [
    { id: "a", title: "Creep", artist: "Radiohead" },
    { id: "b", title: "Creep", artist: "Radiohead" },
  ];
  const { search } = fixture({ 1: tie, 2: tie, 3: tie, 4: tie });

  const result = await resolve({ title: "Creep", artist: "Radiohead" }, search);

  assert.equal(result.decision.kind, "review");
  if (result.decision.kind !== "review") return;
  assert.equal(result.decision.runnerUp?.candidate.id, "b");
  assert.deepEqual(result.attempts.map((attempt) => attempt.outcome), ["review", "review", "review", "review"]);
});

test("everything vetoed is unresolved, never accepted, and the veto survives the ladder", async () => {
  const { search } = fixture({
    1: [{ id: "karaoke", title: "Creep (Karaoke Version)", artist: "Karaoke Hits" }],
  });

  const result = await resolve({ title: "Creep", artist: "Radiohead" }, search);

  assert.equal(result.decision.kind, "unresolved");
  if (result.decision.kind !== "unresolved") return;
  assert.equal(result.decision.reason, "all_vetoed");
  assert.ok(result.attempts.every((attempt) => attempt.outcome === "all_vetoed" || attempt.outcome === "no_candidates"));
  assert.deepEqual(
    result.decision.eliminated.map((entry) => [entry.candidate.id, entry.veto]),
    [["karaoke", "karaoke"]],
    "a vetoed skip stays inspectable, not just counted",
  );
});

test("resolving twice yields the same decision — no clock, no randomness, no writes", async () => {
  const { search } = fixture({
    3: [{ id: "apple:9", title: "Get Lucky", artist: "Daft Punk" }],
  });
  const ocr = { title: "Get Lucky", artist: "Daft Punk" };

  const first = await resolve(ocr, search);
  const second = await resolve(ocr, search);

  assert.deepEqual(second.decision, first.decision);
  assert.deepEqual(second.attempts, first.attempts);
});

test("a later shape cannot turn an earlier tie into an auto-write", async () => {
  const tie: Candidate[] = [
    { id: "a", title: "Creep", artist: "Radiohead" },
    { id: "b", title: "Creep", artist: "Radiohead" },
  ];
  const { search } = fixture({
    1: tie,
    // The narrower query returns only one of the same two, at the same score.
    3: [{ id: "b", title: "Creep", artist: "Radiohead" }],
  });

  const result = await resolve({ title: "Creep", artist: "Radiohead" }, search);

  assert.equal(result.decision.kind, "review", "the tie stands: fewer candidates is not evidence");
  assert.equal(result.attempts.find((attempt) => attempt.query.shape === 3)?.outcome, "held_for_review");
});

test("a materially better later match does resolve an uncertain earlier one", async () => {
  const { search } = fixture({
    1: [{ id: "weak", title: "Creepin'", artist: "Radiohead" }],
    3: [{ id: "right", title: "Creep", artist: "Radiohead" }],
  });

  const result = await resolve({ title: "Creep", artist: "Radiohead" }, search);

  assert.equal(result.decision.kind, "accept");
  if (result.decision.kind !== "accept") return;
  assert.equal(result.decision.candidate.id, "right");
  assert.equal(result.attempts[0]?.outcome, "review");
  assert.equal(result.attempts[2]?.outcome, "accepted");
});
