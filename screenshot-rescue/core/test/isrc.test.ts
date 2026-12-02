import { test } from "node:test";
import assert from "node:assert/strict";

import { isValidIsrc, normaliseIsrc, parseIsrc } from "../src/isrc.ts";

test("canonical form is 12 characters, uppercase, no hyphens", () => {
  assert.equal(normaliseIsrc("US-UM7-13-00001"), "USUM71300001");
  assert.equal(normaliseIsrc("usum71300001"), "USUM71300001");
  assert.equal(normaliseIsrc(" US UM7 13 00001 "), "USUM71300001");
  assert.equal(normaliseIsrc("ISRC: US-UM7-13-00001"), "USUM71300001");
});

test("malformed values are rejected rather than repaired", () => {
  for (const bad of [
    "",
    "   ",
    "USUM7130000",
    "USUM713000011",
    "1SUM71300001",
    "USUM7130000X",
    "US-UM7-13-0000",
    "not-an-isrc",
  ]) {
    assert.equal(normaliseIsrc(bad), null, bad);
    assert.equal(isValidIsrc(bad), false, bad);
    assert.equal(parseIsrc(bad), null, bad);
  }
});

test("parse exposes the four fields", () => {
  assert.deepEqual(parseIsrc("US-UM7-13-00001"), {
    canonical: "USUM71300001",
    country: "US",
    registrant: "UM7",
    year: "13",
    designation: "00001",
  });
});
