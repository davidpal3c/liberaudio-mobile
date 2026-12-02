import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AliasConflictError,
  createAliasIndex,
  createMemoryAliasStore,
  type AliasIndex,
  InvalidAliasError,
} from "../src/aliases.ts";

function freshIndex(): AliasIndex {
  return createAliasIndex(createMemoryAliasStore());
}

test("one recording is found by ISRC, provider id and title variant", () => {
  const index = freshIndex();
  index.link(7, { kind: "isrc", isrc: "US-UM7-13-00001" });
  index.link(7, { kind: "provider_id", provider: "apple_music", providerTrackId: "1440833098" });
  index.link(7, {
    kind: "title_variant",
    title: "Get Lucky (feat. Pharrell Williams)",
    artist: "Daft Punk",
  });

  assert.equal(index.resolve({ kind: "isrc", isrc: "usum71300001" }), 7);
  assert.equal(
    index.resolve({ kind: "provider_id", provider: "APPLE_MUSIC", providerTrackId: "1440833098" }),
    7,
  );
  assert.equal(index.resolveTitleVariant("get lucky - remastered", "daft punk"), 7);
});

test("resolveAny returns the first alias that is known", () => {
  const index = freshIndex();
  index.link(3, { kind: "title_variant", title: "Creep", artist: "Radiohead" });

  assert.equal(
    index.resolveAny([
      { kind: "isrc", isrc: "GBUM71300001" },
      { kind: "title_variant", title: "Creep", artist: "Radiohead" },
    ]),
    3,
  );
  assert.equal(index.resolveAny([{ kind: "isrc", isrc: "GBUM71300001" }]), undefined);
});

test("identity is never reassigned by a second link", () => {
  const index = freshIndex();
  index.link(1, { kind: "isrc", isrc: "USUM71300001" });

  assert.throws(
    () => index.link(2, { kind: "isrc", isrc: "US-UM7-13-00001" }),
    (error: unknown) =>
      error instanceof AliasConflictError &&
      error.kind === "isrc" &&
      error.value === "USUM71300001" &&
      error.existingId === 1 &&
      error.incomingId === 2,
  );

  index.link(1, { kind: "isrc", isrc: "USUM71300001" });
  assert.equal(index.resolve({ kind: "isrc", isrc: "USUM71300001" }), 1);
});

test("bad input is refused, not stored", () => {
  const index = freshIndex();

  assert.throws(() => index.link(1, { kind: "isrc", isrc: "nope" }), InvalidAliasError);
  assert.throws(
    () => index.link(0, { kind: "ocr_fingerprint", fingerprint: "abc" }),
    InvalidAliasError,
  );
  assert.throws(
    () => index.link(1, { kind: "ocr_fingerprint", fingerprint: "   " }),
    InvalidAliasError,
  );

  assert.equal(index.resolve({ kind: "isrc", isrc: "USUM71300001" }), undefined);
});
