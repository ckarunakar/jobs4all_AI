/** Helpers for the profile copy kept in the browser. No imports, so any runtime can load it. */

/** True only when the stored blob names an owner: a non-empty string `profileOwner`. */
export function hasOwnedProfile(blob: unknown): boolean {
  if (typeof blob !== "object" || blob === null) return false;
  const owner = (blob as Record<string, unknown>).profileOwner;
  return typeof owner === "string" && owner !== "";
}

/** A copy of the stored blob without the profile, its owner and its dirty flag. The input is not mutated. */
export function withoutProfile(blob: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...blob };
  delete copy.profile;
  delete copy.profileOwner;
  delete copy.profileDirty;
  return copy;
}
