import { test } from "node:test";
import assert from "node:assert/strict";
import { hasOwnedProfile, withoutProfile } from "./browserProfile.ts";

test("hasOwnedProfile is true only for a non-empty string owner", () => {
  assert.equal(hasOwnedProfile({ profileOwner: "a@x.com" }), true);
  assert.equal(hasOwnedProfile({ profileOwner: "" }), false);
  assert.equal(hasOwnedProfile({}), false);
  assert.equal(hasOwnedProfile({ profile: { email: "a@x.com" } }), false); // legacy data is unclaimed
  assert.equal(hasOwnedProfile(null), false);
  assert.equal(hasOwnedProfile("x"), false);
  assert.equal(hasOwnedProfile({ profileOwner: 5 }), false);
});

test("withoutProfile drops the profile fields, keeps the rest, and does not mutate", () => {
  const input = {
    statuses: { j: "saved" }, notes: { j: "n" }, prefFilters: false,
    profile: {}, profileOwner: "a", profileDirty: true, extra: 1,
  };
  assert.deepEqual(withoutProfile(input), {
    statuses: { j: "saved" }, notes: { j: "n" }, prefFilters: false, extra: 1,
  });
  assert.ok("profile" in input);
});
