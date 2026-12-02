import { test } from "node:test";
import assert from "node:assert/strict";

import { recordingKey } from "../src/identity.ts";
import { InvalidIdentityInputError, contentKey } from "../src/normalise.ts";

test("a valid ISRC is the identity", () => {
  assert.equal(
    recordingKey({ title: "Get Lucky", artist: "Daft Punk", isrc: "US-UM7-13-00001" }),
    "USUM71300001",
  );
});

test("with no ISRC the content key is the identity", () => {
  assert.equal(
    recordingKey({ title: "Get Lucky", artist: "Daft Punk" }),
    contentKey("Get Lucky", "Daft Punk"),
  );
  assert.equal(
    recordingKey({ title: "Get Lucky", artist: "Daft Punk", isrc: null }),
    "daft punk|get lucky",
  );
});

test("a malformed ISRC never becomes an identity", () => {
  const key = recordingKey({ title: "Get Lucky", artist: "Daft Punk", isrc: "not-an-isrc" });
  assert.equal(key, "daft punk|get lucky");
  assert.notEqual(key, "NOTANISRC");
});

test("identity is stable across calls and input noise", () => {
  // Same recording, two spellings and two ISRC spellings: one identity.
  assert.equal(
    recordingKey({ title: " Get Lucky ", artist: "daft punk", isrc: "us-um7-13-00001" }),
    recordingKey({ title: "Get Lucky (feat. Pharrell)", artist: "Daft Punk", isrc: "USUM71300001" }),
  );
  // Same when neither side has an ISRC: the content key absorbs the noise.
  assert.equal(
    recordingKey({ title: " Get Lucky ", artist: "daft punk" }),
    recordingKey({ title: "Get Lucky (feat. Pharrell)", artist: "Daft Punk" }),
  );
});

test("a valid ISRC still needs a usable text key, because the ledger stores content_key", () => {
  // Deliberate, not incidental: `rescue.content_key` is `not null` and the recap
  // must show a readable row, so blank text is refused rather than given an
  // identity the database cannot hold.
  assert.throws(
    () => recordingKey({ title: "  ", artist: "", isrc: "USUM71300001" }),
    (error: unknown) =>
      error instanceof InvalidIdentityInputError && /artist is empty/.test(error.message),
  );
});
