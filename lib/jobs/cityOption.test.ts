import { test } from "node:test";
import assert from "node:assert/strict";
import { cityLabel, normalizeCityQuery } from "./cityOption.ts";

test("cityLabel reads 'City, ST'", () => {
  assert.equal(cityLabel({ city: "Columbus", state: "OH" }), "Columbus, OH");
});

test("cityLabel is the city alone when there is no state", () => {
  assert.equal(cityLabel({ city: "Columbus" }), "Columbus");
  assert.equal(cityLabel({ city: "Columbus", state: "  " }), "Columbus");
});

test("cityLabel is empty when no city is picked", () => {
  assert.equal(cityLabel({}), "");
  assert.equal(cityLabel({ state: "OH" }), "");
});

test("cityLabel trims stray spaces from the data", () => {
  assert.equal(cityLabel({ city: " Portland ", state: "ME " }), "Portland, ME");
});

test("normalizeCityQuery tidies spaces and commas", () => {
  assert.equal(normalizeCityQuery("  columbus "), "columbus");
  assert.equal(normalizeCityQuery("columbus,oh"), "columbus, oh");
  assert.equal(normalizeCityQuery("Columbus ,  OH"), "Columbus, OH");
  assert.equal(normalizeCityQuery("new   york"), "new york");
  assert.equal(normalizeCityQuery("columbus, "), "columbus,");
});

test("typed text from the design matches the Columbus, OH label", () => {
  const label = cityLabel({ city: "Columbus", state: "OH" }).toLowerCase();
  for (const typed of ["columbus", "columbus, o", "Columbus, OH", "columbus,oh"]) {
    assert.ok(label.includes(normalizeCityQuery(typed).toLowerCase()), typed);
  }
});
