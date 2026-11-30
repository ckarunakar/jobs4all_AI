# City + state, Clear filters, and guest nav — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship changes 1–3 of the design as one PR: city suggestions read "City, ST" and filter on both, the "no more cards" screens get a Clear filters button, and guests see only Swipe + Log in.

**Architecture:** A small pure helper (`lib/jobs/cityOption.ts`) owns the "City, ST" label and the typed-text tidy-up, and is unit-tested. The filter-options query returns `{ city, state }` pairs. The Filters panel stores both and sends both to `/api/jobs`, which already filters on `state`. The swipe page and bottom nav read the existing `isLoggedIn` and `activeFilterCount` from the swipe store. No server auth change and no DB schema change.

**Tech Stack:** Next.js 16.2.9 (App Router, Turbopack), React 19, TypeScript, Tailwind v4, mssql (SQL Server), `node:test`.

**Spec:** `docs/superpowers/specs/2026-11-29-city-state-guest-nav-signout-design.md` (sections 1–3 and Delivery item 1). Section 4 (sign-out) is a separate plan.

**Branch:** `feat/city-state-guest-nav` (already holds the spec commit `d04bf1d`, based on `main` b2f6074).

## Global Constraints

- The repo is public. Committed text describes behavior only.
- The jobs feed is IT-only: use the existing `IT_ONLY` constant (`IsIT = 1 AND ITScore >= 4`) in every new query.
- Label format is exactly `City, ST` (city, comma, space, two-letter state). City-only when a row has no state.
- Suggestions: "Matches stay capped at 20, ordered by city then state. Only rows that have a state become suggestions."
- Popular pairs, in this order: San Francisco CA, New York NY, Chicago IL, Boston MA, Seattle WA, Austin TX, Atlanta GA, Los Angeles CA, Washington DC, Dallas TX. "As today, only pairs that exist in the data are shown."
- "The pair counts as one active filter in the Filters badge."
- `lib/swipe/swipeStore.tsx` is rewritten heavily on `feat/server-side-profile`. Touch it only where this plan says (two lines).
- Tests run with `node --test "lib/**/*.test.ts"`. Tested modules use `.ts`-extension relative imports and never import `server-only` or `@/` paths.
- Out of scope: the Profile page's "Location preferences" box stays free text. Login still lands on `/swipe`. Marketing-page links to `/profile` stay. No change to the server's login-only pages.
- Don't create DB accounts or run DDL.
- Stage files by explicit path. Never commit `scripts/store-sync-harness/`, `.superpowers/`, the root `itjclogo.png`, any `* 2.*` file, or `ITJC-2026 (1).zip`.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Don't stop a dev server you didn't start. If one is already listening on :3000, use it for curl checks.
- Baseline on b2f6074: `npx tsc --noEmit` clean, `npx eslint` clean on the touched paths, 33/33 tests pass. Each task leaves all three clean.

## Review Focus

1. **Editing the box after a pick.** "Columbus, OH" edited to "Columbus, O" must drop the pick, and Apply must show "Select a city from the list." No stale city/state pair gets applied. (Task 1, Step 9.)
2. **Reopening the panel with a city applied.** The box shows "Columbus, OH", and Apply with no edits keeps the city + state filter without the select-from-list error. (Task 1, Step 9.)
3. **Typed LIKE wildcards** (`%`, `_`, `[`) are searched as literal characters, never as wildcards, and never cause a 500. (Task 1, Step 8.)
4. **Same-name cities** appear as separate rows and filter separately: `Portland, ME` returns only ME jobs. (Task 1, Step 8.)
5. **Clear filters with "Use my preferences" on** drops only the Filters-panel filters; the preference switch stays on and still narrows the reloaded feed. (Task 2, Step 4.)

---

### Task 1: City + state in the Filters panel

**Files:**
- Create: `lib/jobs/cityOption.ts`
- Test: `lib/jobs/cityOption.test.ts`
- Modify: `lib/db/jobsRepository.ts:320-396` (`COMMON_CITIES`, `FilterOptions`, `fetchFilterOptions`)
- Modify: `app/api/jobs/filter-options/route.ts:1-8` (doc comment only)
- Modify: `lib/swipe/swipeStore.tsx:39-46` (`JobFilterState`) and `:58-75` (`buildJobsUrl`), one line each
- Modify: `components/swipe/JobFilterButton.tsx`

**Interfaces:**
- Produces, in `lib/jobs/cityOption.ts`:
  - `export interface CityOption { city: string; state: string }`
  - `export function cityLabel(o: { city?: string | null; state?: string | null }): string`. It accepts DB rows, where `state` can be NULL, as well as `JobFilterState`. Returns `"Columbus, OH"`, the trimmed city alone when the state is missing or blank, and `""` when the city is missing or blank.
  - `export function normalizeCityQuery(q: string): string`. Collapses whitespace runs to one space, turns any comma with surrounding spaces into `", "`, then trims.
- Produces: `FilterOptions` becomes `{ commonCities: CityOption[]; cities: CityOption[]; jobTypes: string[] }`. The JSON body of `GET /api/jobs/filter-options` changes to match.
- Produces: `JobFilterState` gains `state?: string`. `buildJobsUrl` sends it as the `state` query param.
- Consumes: `containsPattern(text)` and `IT_ONLY`, both already in `lib/db/jobsRepository.ts`. `/api/jobs` already reads `state` (`app/api/jobs/route.ts:73`), and the repository already filters `state = @state`.

- [ ] **Step 1: Write the failing tests** in `lib/jobs/cityOption.test.ts`

```ts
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
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --test lib/jobs/cityOption.test.ts`
Expected: FAIL, because the module `./cityOption.ts` is not found.

- [ ] **Step 3: Implement `lib/jobs/cityOption.ts`** with the three exports from the Interfaces block. Use no imports. A short header comment says that the label is what the Filters panel shows and what typed text is matched against.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test "lib/**/*.test.ts"`
Expected: `# pass 39`, `# fail 0` (33 existing + 6 new).

- [ ] **Step 5: Return pairs from `fetchFilterOptions`** in `lib/db/jobsRepository.ts`
  - Replace `COMMON_CITIES` with `POPULAR_CITIES: CityOption[]` holding the ten pairs from Global Constraints, in that order.
  - **Popular check.** Keep the bound `city IN (@c0…@c9)` query, but select `DISTINCT city, state`. Build a set of `cityLabel(row)` and keep the `POPULAR_CITIES` entries whose label is in the set.
  - **Autocomplete.** Bind `@q` to `containsPattern(normalizeCityQuery(q))`. Map each row to `{ city: row.city.trim(), state: row.state.trim() }` and drop later rows whose `cityLabel` repeats. Use this query:

```sql
SELECT DISTINCT TOP 20 city, state
  FROM ${JOBS_TABLE}
 WHERE ${IT_ONLY}
   AND city  IS NOT NULL AND LTRIM(RTRIM(city))  <> ''
   AND state IS NOT NULL AND LTRIM(RTRIM(state)) <> ''
   AND CONCAT(city, ', ', state) LIKE @q ESCAPE '\'
 ORDER BY city, state
```

  - Update the `FilterOptions` doc comments: cities are `{ city, state }` pairs, and only rows with a state are offered.
  - Import `cityLabel`, `normalizeCityQuery` and `type CityOption` from `@/lib/jobs/cityOption`.

- [ ] **Step 6: Update the route's doc comment** in `app/api/jobs/filter-options/route.ts`. Change the Returns line to `{ ok: true, commonCities: {city,state}[], cities: {city,state}[], jobTypes: string[] }`. The route code itself doesn't change.

- [ ] **Step 7: Carry `state` through the store and the panel**
  - In `lib/swipe/swipeStore.tsx`, add `state?: string;` to `JobFilterState`, right after `city`. In `buildJobsUrl`, add `if (filters.state) p.set("state", filters.state);` right after the city line. Leave `countActiveFilters` alone: state is only ever set together with city, so the pair already counts once.
  - In `components/swipe/JobFilterButton.tsx`:
    - `commonCities` and `citySuggestions` become `CityOption[]`.
    - `openPanel` seeds the box with `cityLabel(jobFilters)`.
    - `selectCity(o: CityOption)` sets `city` and `state` on the draft and puts `cityLabel(o)` in the box.
    - `clearCity`, and typing away from the pick (`v.trim() !== cityLabel(draft)`), clear both `city` and `state`.
    - `applyFilters` blocks with the existing "Select a city from the list." when `typed && cityLabel(draft) !== typed`. It applies `city` and `state` only when `typed` is non-empty.
    - Dropdown rows use `cityLabel(o)` as key and text. The check mark shows when both city and state equal the draft's.
    - The "Filtering by" line shows `cityLabel(draft)`.
    - Update the file's header comment to say the city field picks a city + state pair.

- [ ] **Step 8: Check the API against the live data**

Use the dev server on :3000, or start one with `npm run dev` in the background if none is running. Run each command; the expected output follows it.

```bash
B=http://localhost:3000/api/jobs
curl -s "$B/filter-options" | node -e 'const d=JSON.parse(require("fs").readFileSync(0));console.log(d.ok, d.commonCities.map(c=>c.city+", "+c.state).join(" | "))'
```
Expected: `true`, then the ten pairs in Global-Constraints order, including `Washington, DC`. A pair may be missing only if the data no longer has it.

```bash
curl -s "$B/filter-options?citySearch=portland" | node -e 'const d=JSON.parse(require("fs").readFileSync(0));console.log(d.cities)'
```
Expected: separate entries for each Portland state in the data (OR, ME, IN), each with a non-empty `state`.

```bash
curl -s "$B/filter-options?citySearch=columbus%2C%20o" | node -e 'const d=JSON.parse(require("fs").readFileSync(0));console.log(d.cities.map(c=>c.city+", "+c.state))'
```
Expected: includes `Columbus, OH`. Every entry contains "columbus, o" (any case).

```bash
for q in %25 _ %5B; do curl -s -o /dev/null -w "%{http_code} " "$B/filter-options?citySearch=$q"; curl -s "$B/filter-options?citySearch=$q" | node -e 'const d=JSON.parse(require("fs").readFileSync(0));console.log(d.cities.length)'; done
```
Expected: `200` every time. For `%` and `[`, the count is `0`, since no city name contains those characters. For `_`, it is `0` unless a real city name contains an underscore. This is Review Focus 3.

```bash
curl -s "$B?city=Portland&state=ME&limit=200" | node -e 'const d=JSON.parse(require("fs").readFileSync(0));console.log(d.jobs.length, [...new Set(d.jobs.map(j=>j.state))])'
```
Expected: a count of at least 1, and the state set is exactly `[ 'ME' ]`. This is Review Focus 4.

- [ ] **Step 9: Check the panel in the browser**

Open `http://localhost:3000/swipe` as a guest, then open Filters.
- Before typing, the city box lists "Popular cities" as "City, ST".
- Type `columbus`, pick "Columbus, OH", Apply: the toast reports matching jobs, and the badge shows 1 for the city.
- Reopen the panel: the box reads "Columbus, OH". Apply with no edits keeps the filter, with no error (Review Focus 2).
- Edit the box to "Columbus, O", Apply: "Select a city from the list." appears (Review Focus 1).
- Clear the city with ✕, Apply: the city filter is gone.

If you can't drive a browser, write "browser check not run" in the report and list these steps for the controller's manual check.

- [ ] **Step 10: Type-check, lint, test**

Run: `npx tsc --noEmit && npx eslint lib/jobs lib/db/jobsRepository.ts lib/swipe/swipeStore.tsx components/swipe/JobFilterButton.tsx app/api/jobs/filter-options && node --test "lib/**/*.test.ts"`
Expected: no tsc or eslint output, then `# pass 39`, `# fail 0`.

- [ ] **Step 11: Commit**

```bash
git add lib/jobs/cityOption.ts lib/jobs/cityOption.test.ts lib/db/jobsRepository.ts app/api/jobs/filter-options/route.ts lib/swipe/swipeStore.tsx components/swipe/JobFilterButton.tsx
git commit -m "feat: city filter suggests and filters on City, ST

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: Clear filters and guest buttons on the swipe page's end screens

**Files:**
- Modify: `app/(app)/swipe/page.tsx` (the `jobs.length === 0` branch around lines 152–187, the `EmptySummary` call at 190–196, and `EmptySummary` at 228–284)

**Interfaces:**
- Consumes: `clearJobFilters`, `activeFilterCount` and `isLoggedIn` from `useSwipeStore()`. All three already exist.
- Produces: `EmptySummary` gains props `isLoggedIn: boolean`, `filtersActive: boolean` and `onClearFilters: () => void`.

- [ ] **Step 1: The filtered empty state gets a button.** The `EmptyState` shown when `activeFilterCount > 0` ("You've reviewed all jobs matching these filters") gets `action={<Button onClick={clearJobFilters}>Clear filters</Button>}`. The "You're all caught up" variant (no filters) gets no action.

- [ ] **Step 2: Hide "Edit preferences" for guests.** The "No jobs match your preferences" state keeps "Show all jobs" for everyone. Its `/profile` link renders only when `isLoggedIn`.

- [ ] **Step 3: The end-of-deck summary branches on login and filters.**
  - Pass the three new props from the page: `filtersActive={activeFilterCount > 0}` and `onClearFilters={clearJobFilters}`.
  - Signed in: "Review interested jobs" (primary) and "View dashboard" (secondary), as today.
  - Guest: one primary "Log in" button, a `Link` to `/login` with the lucide `LogIn` icon.
  - In both cases, when `filtersActive`, add a secondary "Clear filters" button after the others.

- [ ] **Step 4: Check it in the running app.**
  - **Guest:** open `/swipe` and apply a filter that matches few jobs (for example a small city plus "Past 24 hours"), then swipe through them all.
    - The end-of-deck card shows Log in and Clear filters, and neither "Review interested jobs" nor "View dashboard".
    - Clear filters shows the loading skeleton, then a full deck, and the Filters badge disappears.
  - **Filtered empty state:** apply a filter combination with zero jobs. The "You've reviewed all jobs matching these filters" screen shows Clear filters, and clicking it reloads the full feed.
  - **Review Focus 5:** with "Use my preferences" on (this needs a profile with preferences, so a signed-in user), use Clear filters from an end screen. The "Preferences on" chip is still in the header after the reload.
  - If you can't drive a browser or have no signed-in session, write which of these were not run in the report.

- [ ] **Step 5: Type-check, lint, test**

Run: `npx tsc --noEmit && npx eslint "app/(app)/swipe" && node --test "lib/**/*.test.ts"`
Expected: no tsc or eslint output, then `# pass 39`, `# fail 0`.

- [ ] **Step 6: Commit**

```bash
git add "app/(app)/swipe/page.tsx"
git commit -m "feat: Clear filters on the no-more-jobs screens; guests get Log in there

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: Guest bottom nav

**Files:**
- Modify: `components/swipe/swipe-nav-items.ts`
- Modify: `components/swipe/MobileNav.tsx`

**Interfaces:**
- Produces: `export const GUEST_NAV_ITEMS: SwipeNavItem[]` in `swipe-nav-items.ts`. It holds the same Swipe item object that `SWIPE_NAV_ITEMS` uses, then `{ label: "Log in", href: "/login", icon: LogIn }`. `SWIPE_NAV_ITEMS` is unchanged in content and order.
- Consumes: `isLoggedIn` from `useSwipeStore()`, already read in `MobileNav`.

- [ ] **Step 1: Define the guest list.** In `swipe-nav-items.ts`, pull the Swipe entry into a shared constant used by both lists, and add `GUEST_NAV_ITEMS`. Move the `LogIn` import and the Log in item out of `MobileNav.tsx` into this file.

- [ ] **Step 2: Use it in the nav.** In `MobileNav.tsx`: `const items = isLoggedIn ? SWIPE_NAV_ITEMS : GUEST_NAV_ITEMS;`. Remove `LOGIN_ITEM`.

- [ ] **Step 3: Screenshot the guest nav**

Run:
```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars --window-size=390,844 --screenshot=<scratchpad>/guest-nav.png http://localhost:3000/swipe
```
Expected: the screenshot's bottom bar shows exactly two tabs, Swipe and Log in. Look at the image; a blank frame means the page didn't load.

- [ ] **Step 4: Type-check, lint, test**

Run: `npx tsc --noEmit && npx eslint components/swipe && node --test "lib/**/*.test.ts"`
Expected: no tsc or eslint output, then `# pass 39`, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add components/swipe/swipe-nav-items.ts components/swipe/MobileNav.tsx
git commit -m "feat: guests see only Swipe and Log in in the bottom nav

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Before the PR: the user's check in a browser

No test login exists, so the signed-in parts need the user. Hand them this list with the PR.

1. Logged out: the bottom nav shows Swipe and Log in only.
2. Logged in: the bottom nav shows Swipe, Dashboard, Applications, Profile and Settings.
3. Filters → type "portland": Portland appears once per state. Pick "Portland, ME" and Apply: every card is in ME.
4. Swipe through a filtered deck. The end screen offers Clear filters, plus Review interested jobs and View dashboard when logged in, or Log in when logged out.
5. With "Use my preferences" on, Clear filters from an end screen keeps "Preferences on".
