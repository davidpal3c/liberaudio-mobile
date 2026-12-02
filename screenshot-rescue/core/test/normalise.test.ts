import { test } from "node:test";
import assert from "node:assert/strict";

import {
  contentKey,
  InvalidIdentityInputError,
  normaliseArtist,
  normaliseTitle,
  primaryArtist,
} from "../src/normalise.ts";

test("review §5.1 — four spellings of Get Lucky share one content key", () => {
  const keys = [
    contentKey("Get Lucky", "Daft Punk"),
    contentKey("Get Lucky (feat. Pharrell Williams)", "Daft Punk"),
    contentKey("Get Lucky - Remastered", "Daft Punk"),
    contentKey("get lucky (radio edit)", "daft punk"),
  ];

  assert.equal(new Set(keys).size, 1, `expected one key, got ${JSON.stringify(keys)}`);
  assert.equal(keys[0], "daft punk|get lucky");
});

test("diacritics fold, in NFC and in NFD", () => {
  const composed = contentKey("Hoppípolla", "Sigur Rós");
  const decomposed = contentKey("Hoppi\u0301polla", "Sigur Ro\u0301s");

  assert.equal(composed, "sigur ros|hoppipolla");
  assert.equal(decomposed, composed);
});

test("typographic quotes and dashes are unified", () => {
  assert.equal(normaliseTitle("Don’t Stop Me Now"), "dont stop me now");
  assert.equal(normaliseTitle("Get Lucky — Remastered"), "get lucky");
  assert.equal(normaliseTitle("Get Lucky – Radio Edit"), "get lucky");
});

test("featured credits never enter the key", () => {
  assert.equal(normaliseTitle("Get Lucky (feat. Pharrell Williams)"), "get lucky");
  assert.equal(normaliseTitle("Get Lucky [ft. Pharrell]"), "get lucky");
  assert.equal(normaliseTitle("Get Lucky feat. Pharrell Williams"), "get lucky");
  assert.equal(normaliseArtist("Daft Punk feat. Pharrell Williams"), "daft punk");
  assert.equal(normaliseArtist("Daft Punk featuring Pharrell"), "daft punk");
});

test("edition qualifiers are stripped, meaningful parentheses are not", () => {
  for (const title of [
    "Get Lucky (Remastered 2011)",
    "Get Lucky - 2011 Remaster",
    "Get Lucky [Live]",
    "Get Lucky (Live at Wembley)",
    "Get Lucky (Deluxe Edition)",
    "Get Lucky (Explicit)",
    "Get Lucky (Radio Edit)",
  ]) {
    assert.equal(normaliseTitle(title), "get lucky", title);
  }

  assert.equal(normaliseTitle("Song (Part 1)"), "song part 1");
  assert.equal(normaliseTitle("Song (Remix)"), "song remix");
  assert.equal(normaliseTitle("Song (Acoustic)"), "song acoustic");
});

test("punctuation is a token boundary, not meaning", () => {
  assert.equal(normaliseTitle("S.O.S."), "sos");
  assert.equal(normaliseTitle("AC/DC"), "ac dc");
  assert.equal(normaliseTitle("Jay-Z"), "jay z");
});

test("case and whitespace are irrelevant", () => {
  assert.equal(normaliseTitle("  Get   Lucky\n"), "get lucky");
  assert.equal(normaliseTitle("GET LUCKY"), normaliseTitle("get lucky"));
  assert.equal(contentKey("Get Lucky", "Daft Punk"), contentKey(" get lucky ", " DAFT PUNK "));
});

test("an empty side is rejected, never turned into a key", () => {
  assert.throws(() => contentKey("", "Daft Punk"), InvalidIdentityInputError);
  assert.throws(() => contentKey("Get Lucky", "   "), InvalidIdentityInputError);
  assert.throws(() => contentKey("Get Lucky", "!!!"), InvalidIdentityInputError);
});

test("ampersand and the word 'and' are the same token", () => {
  assert.equal(
    contentKey("Mrs Robinson", "Simon & Garfunkel"),
    contentKey("Mrs Robinson", "Simon and Garfunkel"),
  );
  assert.equal(
    contentKey("Rock & Roll", "Led Zeppelin"),
    contentKey("Rock and Roll", "Led Zeppelin"),
  );
  assert.equal(normaliseArtist("R&B"), "r and b");
  assert.equal(normaliseTitle("AC/DC"), "ac dc");
});

test("one leading article is stripped from artists, never from titles", () => {
  assert.equal(contentKey("Hey Jude", "The Beatles"), contentKey("Hey Jude", "Beatles"));
  assert.equal(
    contentKey("Stayin' Alive", "The Bee Gees"),
    contentKey("Stayin' Alive", "Bee Gees"),
  );
  assert.equal(normaliseArtist("The"), "the");
  assert.equal(normaliseArtist("The The"), "the");
  assert.notEqual(normaliseTitle("The End"), normaliseTitle("End"));
});

test("SR-04 — a comma credit has a primary artist, while the content key keeps the full credit", () => {
  assert.equal(primaryArtist("Daft Punk, Pharrell Williams"), "daft punk");
  assert.equal(primaryArtist("Daft Punk feat. Pharrell"), "daft punk");
  assert.equal(primaryArtist("The Beatles"), "beatles");
  // The narrower artist belongs to the query ladder, not to identity: two
  // different collaborations must not collapse into one ledger row.
  assert.notEqual(
    contentKey("Get Lucky", "Daft Punk, Pharrell Williams"),
    contentKey("Get Lucky", "Daft Punk"),
  );
});

test("SR-04 — 'Pt.' and 'Part' are one title", () => {
  assert.equal(normaliseTitle("Song, Pt. 2"), "song part 2");
  assert.equal(normaliseTitle("Song (Part 2)"), "song part 2");
  assert.equal(contentKey("Song, Pt. 2", "A"), contentKey("Song (Part 2)", "A"));
});
