/**
 * A city paired with its state. The label ("Columbus, OH") is what the Filters
 * panel shows and what the user's typed text is matched against.
 */

export interface CityOption {
  city: string;
  state: string;
}

/** "Columbus, OH"; the city alone when the state is blank; "" without a city. */
export function cityLabel(o: {
  city?: string | null;
  state?: string | null;
}): string {
  const city = (o.city ?? "").trim();
  if (!city) return "";
  const state = (o.state ?? "").trim();
  return state ? `${city}, ${state}` : city;
}

/** Collapse whitespace runs, normalise commas to ", ", and trim. */
export function normalizeCityQuery(q: string): string {
  return q.replace(/\s+/g, " ").replace(/ ?, ?/g, ", ").trim();
}
