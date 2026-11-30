# City + state, Clear filters, guest nav, and sign-out — design

Date: 2026-11-29. Status: approved by the user on 2026-11-30.

The user asked for four changes to the swipe app (itjobcafe.ai):

1. When you type a city, it should show the state as well.
2. Clear filters should take you back to the swipe cards.
3. Dashboard and Applications should only appear after login.
4. Logged-out users shouldn't have a profile or résumé saved in the browser.

## Intent

- **Cities.** Many US city names exist in several states. Today, picking "Columbus" in the Filters panel mixes jobs from four states, and "Portland" mixes Oregon, Maine and Indiana. Showing and filtering on "City, ST" makes the city filter mean what the user picked.
- **Clear filters.** Swiping through every filtered job leads to a screen that says "Try clearing filters" but has no button. The user should be able to clear filters right there and get back to swiping.
- **Guest nav.** Guests see Dashboard, Applications, Profile and Settings in the bottom nav. Every one of them just bounces to the login page, so the app should show them only once someone is signed in.
- **Sign-out.** Signing out should leave no profile or résumé list in the browser, and a guest's profile should never be stored.

## Decisions the user made (2026-11-29)

- City + state goes in the **Filters panel only**. The Profile page's "Location preferences" box stays free text.
- Clear filters goes as a **button on the "no more jobs" screens**. The Filters panel's own Clear filters button already closes the panel and reloads the cards.
- **Hide until logged in.** Guests see only Swipe and Log in. Dashboard, Applications, Profile and Settings appear after login.
- **Wipe the profile on sign-out, and never save one for guests.**
- **Approach A for #4.** First land the server-side profile (branch `feat/server-side-profile`), then add the wipe. On `main` today the browser is the profile's only home, so wiping it would erase a user's preferences on every sign-out. With the server copy in place, signing back in restores them.

## Approaches considered for #4

- **A. Land the server-side profile first, then wipe on sign-out.** Chosen. The profile already has a server home on that branch, which is built and reviewed, and its `user_profiles` table was created on the live database on 2026-10-26. It merges cleanly with `main` (b2f6074).
- **B. Wipe on sign-out now, on its own.** Rejected. Users would re-enter their preferences after every login until A lands.
- **C. Lock the browser copy to the account instead of deleting it.** Rejected. The user wants nothing of the profile left in the browser after sign-out.

Items 1–3 each have one sensible build; they're described below.

## Goals

- City suggestions read "Columbus, OH". Picking one shows jobs in that city **and** that state only.
- Every "no more cards" screen offers Clear filters whenever filters are on.
- A guest's bottom nav is Swipe + Log in. Signed-in users keep all five tabs.
- After sign-out, nothing of the profile or résumé list remains in browser storage. A guest never gets a profile written to browser storage. The one transitional exception is an unclaimed copy saved before 4a; see 4b.
- Signing back in brings the profile back from the server.

## Non-goals

- Suggestions for the Profile "Location preferences" box.
- Storing guests' profiles on the server.
- Sending users to the page they originally clicked after login. Login still lands on Swipe.
- Changing the marketing pages' "Set Up Profile" or "Applying Process Start" links, which point to `/profile`.
- Any change to the mobile app work.

## Anti-goals

- A sign-out that loses a signed-in user's preferences when they log back in. That's why A comes first.
- A city filter that silently drops the state and mixes jobs from other states.
- Guest swipe history (statuses, notes) being wiped. Only the profile goes.

## Constraints

- The repo is public. Committed text describes behavior only.
- Jobs come from `ITJC_SCRAPPER.dbo.temp_tbl_Scrap_jobs` (IT-only filter `IsIT = 1 AND ITScore >= 4`).
  - `state` holds two-letter US codes ("CA", "TX").
  - 31 IT rows have a city but no state.
  - `country` is always "USA".
- `/api/jobs` already accepts a `state` query param, and the jobs query already filters `state = @state`.
- `lib/swipe/swipeStore.tsx` is rewritten heavily on `feat/server-side-profile`. Changes 1–3 should touch it as little as possible, so the later merges stay easy.
- Tests run with `node --test "lib/**/*.test.ts"`; tested modules use `.ts`-extension relative imports and never import `server-only`. The server-side profile branch adds `npm test`, `npm run test:store` (a store harness) and `scripts/verify-profile-sync.sh` (live DB).
- Don't create DB accounts or run DDL without the user's OK. None is needed here, because `user_profiles` already exists.

## The design

### 1. City + state (Filters panel)

- **Suggestions.** `/api/jobs/filter-options` returns cities as `{ city, state }` pairs instead of plain strings. This applies both to `commonCities` (shown before typing) and to `cities` (matches for `citySearch`).
  - The shape changes outright. The Filters panel (`JobFilterButton.tsx`) is its only caller, and the mobile app doesn't exist yet.
  - The label is "City, ST".
  - Typed text matches the label, so "columbus", "columbus, o" and "Columbus, OH" all find Columbus, Ohio.
  - Matches stay capped at 20, ordered by city then state.
  - **Only rows that have a state become suggestions.** The 31 IT rows with a city but no state are never offered as a city pick. A stateless "Columbus" would filter on city alone and mix in every Columbus. Those jobs still appear in the unfiltered feed.
- **Popular cities.** The shortlist becomes pairs: San Francisco CA, New York NY, Chicago IL, Boston MA, Seattle WA, Austin TX, Atlanta GA, Los Angeles CA, Washington DC, Dallas TX.
  - Each pair was checked against the IT data on 2026-11-29. Washington is stored as "DC" (18 jobs).
  - The smaller same-name cities (Austin MN, Dallas GA/OR) still show up when typed.
  - As today, only pairs that exist in the data are shown.
- **Filter state.** The swipe filter state carries `state` next to `city`.
  - Picking a suggestion sets both. Clearing the city clears both.
  - The pair counts as one active filter in the Filters badge.
  - Both are sent as the `city` and `state` query params, which `/api/jobs` already accepts and filters on.
- **Input.** After a pick, the box shows "Columbus, OH". The existing "Select a city from the list" check compares the typed text with the picked label. Anywhere the active city filter is displayed, it reads "City, ST".

### 2. Clear filters on the "no more cards" screens (swipe page)

Three screens get a **Clear filters** button, but only while Filters-panel filters are active. The button calls the store's existing `clearJobFilters()`, which drops the filters and reloads the full feed onto the cards.
- The empty state "You've reviewed all jobs matching these filters". Its text already suggests clearing filters.
- The end-of-deck summary (Reviewed / Interested / Skipped / Saved).
- The preference-filter empty state ("No jobs match your preferences"), which shows instead of the first one when "Use my preferences" is on. Its "Show all jobs" button stays.

### 3. Guest nav

- **Bottom nav.** For guests it shows Swipe and Log in. Signed-in users see Swipe, Dashboard, Applications, Profile and Settings, as today.
- **Swipe page buttons that lead to login-only pages are hidden for guests:**
  - "Review interested jobs" and "View dashboard" on the end-of-deck summary;
  - "Edit preferences" on the preference-filter empty state.
- **The end-of-deck summary needs a way forward for guests.** It shows a **Log in** button where those buttons were, plus Clear filters from #2 when filters are on.
- The pages themselves are already login-only (`app/(app)/(protected)/layout.tsx`), so no server change is needed.

### 4. Sign-out wipe and no guest profile (after the server-side profile lands)

**Step 4a: land `feat/server-side-profile`.**
1. Merge current `main` into it.
2. Re-run its checks: `npm test`, `npm run test:store`, and `scripts/verify-profile-sync.sh` against the live DB.
3. Re-check the résumé autofill from PR #11. That code fills the profile and reloads the feed, using a ref plus an effect keyed on `setUsePreferenceFilters`. Confirm it still fills empty fields, still reloads the feed, and that the filled values reach the server.
4. The user runs that branch's 8-step browser walkthrough. It is the merge gate.
5. Open the PR and merge it.

**Step 4b: the wipe.** This goes on top of 4a, as its own PR.
- **What "the profile" means in storage.** Everything sits in the one `itjobcafe.swipe.v2` blob. The résumé list is `profile.resumes`, inside the profile object, so removing `profile` plus the sync fields `profileOwner` and `profileDirty` removes both. Statuses, notes and the preference switch stay.
- **Guests never use or store a profile.**
  - When the store loads with no session, it ignores any stored profile and starts from the blank default.
  - `isLoggedIn` comes from the server session in `app/(app)/layout.tsx`, the same on both branches.
  - While signed out, the store saves swipe statuses, notes and the "filter by my preferences" switch, but never the profile.
  - **On that guest load, a stored profile that already belongs to an account is deleted.** That's a non-empty `profileOwner`, meaning 4a has synced it, so the server holds it. This also covers a session that expires without a sign-out click, and a second tab that re-saved the profile after the first tab signed out.
  - **An unclaimed copy is hidden but kept until the next sign-in.** That's an older browser copy from before 4a, with `profileOwner` empty or missing. It may be the person's only copy: their session could expire before 4a's one-time upload runs. So it's never shown or used while logged out, and the next sign-in hands it to 4a's existing claim rules. After that it's owned, and the normal sign-out wipe applies. No new unclaimed copies can appear, because guests can't edit a profile and the store no longer saves one for them.
- **Signing out clears the profile.** This applies to the Settings "Sign out" button; delete-account already clears everything.
  - The button calls a new store action, which owns the steps below. The store holds the sync state.
  1. If the profile has changes the server hasn't confirmed yet, the action tries one final save, waiting about 3 seconds at most.
  2. Whether or not that save worked, it removes the profile and its sync fields from browser storage.
  3. It resets the in-memory profile to the blank default, then calls next-auth's `signOut`.
  4. Losing an unsaved edit when the server is unreachable at sign-out is accepted. Nothing being left behind wins.
- **Other open tabs** keep the profile in memory until they reload. If one of them saves the profile again first, the next guest load deletes it, because it's owned. No cross-tab listener is needed.
- **Signing in** loads the profile from the server, using 4a's existing logic.
- **Guest swipe history** (statuses, notes) is left alone, including the copy kept for the one-time import into an account.
- **Walkthrough updates for 4a's spec:**
  - "A guest sees no change" becomes "A guest starts with a blank profile and nothing is saved."
  - The step where account A signs out and a guest then uses the same browser adds: after A signs out, the browser holds no profile, and the guest view is blank.

## Delivery

There are three PRs, in this order, each merged when the user says so:
1. **Changes 1–3:** branch `feat/city-state-guest-nav`.
2. **`feat/server-side-profile`,** brought up to date with `main` (4a).
3. **The sign-out wipe (4b),** on top of 2.

## Left to the builder

- Component and function names, and where the pair-to-label helper lives. It should be unit-tested: "City, ST", city-only, and matching typed text.
- The exact final-save timeout, around 3 seconds.
- The visual style of the new buttons, following the existing Button variants.
- How the guest nav reads login state; `useSwipeStore().isLoggedIn` already exists.
