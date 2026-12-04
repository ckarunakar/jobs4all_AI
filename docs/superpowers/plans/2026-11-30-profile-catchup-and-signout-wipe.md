# Server-side profile catch-up (4a) and sign-out wipe (4b) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Land the server-side profile branch on top of today's `main` (PR 2). Then make sign-out remove the profile from the browser, and stop showing or storing a profile for guests (PR 3).

**Architecture:**
- **4a** merges `main` into `feat/server-side-profile`, adds one store-harness scenario proving PR #11's résumé autofill still saves through the sync store, re-runs every check, and stops for the user's browser walkthrough.
- **4b** adds two small pure pieces: a way to wait until the profile saver is idle, and helpers that tell an account's browser copy from an unclaimed one and remove the profile fields. On those, it builds two store changes:
  - **Guest loads.** The stored profile is never used or written; an account's copy is deleted, and an unclaimed one is left for the next sign-in.
  - **Sign-out.** A new store action does a final save, wipes the profile, then signs out. The Settings button calls it.

**Tech Stack:** Next.js 16.2.9, React 19, TypeScript, next-auth v5 (`next-auth/react`), mssql, `node:test`, the store sync harness (`npm run test:store`).

**Spec:** `docs/superpowers/specs/2026-11-29-city-state-guest-nav-signout-design.md`, section 4 and Delivery items 2–3. Background: `docs/superpowers/specs/2026-10-20-server-side-profile-design.md`, the server-side profile design on that branch.

## Global Constraints

- The repo is public. Committed text describes behavior only. Never describe how sign-out or guest loads behave before 4b as a problem; write the target behavior.
- Storage: one blob in `localStorage` under `STORAGE_KEY` = `"itjobcafe.swipe.v2"`. "The profile" in storage means the fields `profile`, `profileOwner` and `profileDirty`. `statuses`, `notes` and `prefFilters` always stay. The per-account import flag (`importFlagKey(email)`) is untouched.
- **Owned copy:** the stored blob's raw `profileOwner` is a non-empty string. **Unclaimed copy:** `profileOwner` is `""` or missing, which includes pre-sync data whose `profile.email` is set. Decide this from the raw field. Never use `resolveOwner` here, because it reads `profile.email` for legacy data.
- The final save on sign-out waits at most `SIGN_OUT_SAVE_TIMEOUT_MS` = `3000`. The wipe happens whether or not that save worked.
- A sign-out final save runs only under the same conditions as the existing save effect: dirty, owned by this account, sync decision applied, and ownership confirmed by this page. An unconfirmed copy is never uploaded.
- Delete-account behavior is unchanged: `DeleteAccountCard` already removes the whole blob.
- No DDL and no new DB accounts. `user_profiles` already exists on the live DB.
- Don't change `POLICY_LAST_UPDATED`. Its bump is a separate ship-time step.
- Tests:
  - `npm test` (`node --test "lib/**/*.test.ts"`): tested modules use `.ts` relative imports and never import `server-only` or `@/`.
  - `npm run test:store` (store harness).
  - `scripts/verify-profile-sync.sh` (live DB, 4a only). It creates and then deletes the test account `profile-verify@example.com`.
- Commit by explicit path. Every message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit `.superpowers/`, the root `itjclogo.png`, any `* 2.*` file, or `ITJC-2026 (1).zip`. On `feat/server-side-profile`, `scripts/store-sync-harness/*.mjs` ARE tracked (its `out/` is ignored).
- Never push, open a PR or merge without the user's go-ahead. Never stop a dev server you didn't start.
- AGENTS.md: this Next.js version differs from training data. Read `node_modules/next/dist/docs/` before writing Next-specific code.

## Review Focus

1. **Double-clicking Sign out** during the final-save wait signs out once and sends at most one final save. (Task B3, scenario W5.)
2. **A session that expires without clicking Sign out** leaves an owned, possibly dirty copy. The next guest load shows a blank profile, removes the copy, and keeps notes and the preference switch. (Task B2, updated S8.)
3. **A second signed-in tab** rewrites the profile after the first tab signed out. The next guest load removes it, because it's an owned copy. This is the same path as item 2. (Task B2, updated S5b.)
4. **Signing out after a failed profile GET** (an unconfirmed copy with claimed edits) sends no PUT, still wipes, and finishes without waiting. (Task B3, scenario W4.)
5. **Signing back in after sign-out** restores the profile from the server with no PUT, so there's no blank upload over it. (Task B3, scenario W1.)

---

## Part A — PR 2: server-side profile up to date with `main` (4a)

### Task A1: Merge `main` into `feat/server-side-profile` and re-verify

**Files:**
- Modify: `scripts/store-sync-harness/harness.mjs` (add scenario `AF` before the final summary block)
- Modify: `docs/superpowers/specs/2026-10-20-server-side-profile-design.md` (the "Left as today" sign-out bullet)
- Add: this plan file

**Interfaces:**
- Consumes: the harness helpers already in `harness.mjs`: `scenario`, `freshScenario`, `setBlob`, `getBlob`, `mount`, `unmount`, `waitFor`, `sleep`, `check`, `puts`, `jobFetches`, `filled`, `A`, `api`, `server`, `calls`.
- Produces: the merged branch, which Part B branches from after PR 2 merges.

- [ ] **Step 1: Check out and update the branch.** First confirm `git fetch` shows `origin/main` = local `main`. Then run `git checkout feat/server-side-profile && git pull --ff-only`. Expected: the branch is at `b92f34f` or later, and `git status` shows no tracked changes.

- [ ] **Step 2: Merge.** Run `git merge --no-ff main -m "Merge main into feat/server-side-profile" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.
  Expected: no conflicts. A trial `git merge-tree` on 2026-11-30 was clean. If it conflicts, run `git merge --abort` and report BLOCKED with the conflicting paths.

- [ ] **Step 3: Reword the old design's sign-out bullet.** In `docs/superpowers/specs/2026-10-20-server-side-profile-design.md`, under "### Left as today", replace the whole **Sign-out** bullet, including its two sub-bullets and the "Clearing the browser copy…" paragraph, with:

  `- **Sign-out:** covered by a follow-up design, \`2026-11-29-city-state-guest-nav-signout-design.md\` (section 4).`

- [ ] **Step 4: Add harness scenario AF** (PR #11's autofill through the sync store). `SwipeResumeUploadCard` calls `updateProfile(patch)` and, one render later, `setUsePreferenceFilters(true)`:

```js
await scenario("AF", "résumé autofill: filled roles and skills reach the server and narrow the feed", async () => {
  freshScenario({ cookieEmail: A, profiles: { [A]: filled("Alice") } });
  setBlob({ statuses: {}, notes: {}, profile: filled("Alice", { email: A }), prefFilters: true, profileOwner: A, profileDirty: false });
  mount({ sessionEmail: A, isLoggedIn: true });
  check("hydrates", await waitFor(() => api?.hydrated));
  calls = [];
  api.updateProfile({ targetRoles: ["Software Engineer"], techStack: ["React", "TypeScript", "Node.js"] });
  await sleep(20);
  api.setUsePreferenceFilters(true);
  await sleep(1500);
  check("one PUT carrying the filled roles and skills", puts().length === 1 && puts()[0].body.profile.targetRoles[0] === "Software Engineer" && puts()[0].body.profile.techStack.length === 3, puts());
  check("server has them", server.profiles[A]?.targetRoles?.[0] === "Software Engineer", server.profiles[A]);
  check("the feed reloads with the new roles", jobFetches().some((c) => c.url.includes("prefRole=Software+Engineer")), jobFetches().map((c) => c.url));
});
```

- [ ] **Step 5: Run every check.**
  - Command: `npm test && npm run test:store && npx tsc --noEmit && npm run lint && npm run build`
  - Expected: `# fail 0` from `npm test`; the harness summary `N/N checks passed`, including the 3 new AF checks; tsc and lint silent; build succeeds. Report the counts.

- [ ] **Step 6: Run the live-DB acceptance script against the dev server** (it serves whatever branch is checked out). Command: `scripts/verify-profile-sync.sh http://localhost:3000`. Expected: every check passes, and the script deletes its test account at the end. Report the pass count.

- [ ] **Step 7: Commit.**

```bash
git add scripts/store-sync-harness/harness.mjs docs/superpowers/specs/2026-10-20-server-side-profile-design.md docs/superpowers/plans/2026-11-30-profile-catchup-and-signout-wipe.md
git commit -m "test: résumé autofill saves through the profile sync; point sign-out at its follow-up design

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 8: STOP for the user's walkthrough** (the merge gate). Hand the user the six steps from `2026-10-20-server-side-profile-design.md` ("A browser walkthrough before merging"), plus a seventh:
  - **7. Résumé autofill.** Signed in, with Target roles and Tech stack empty, upload a tech résumé on Profile. Roles and three skills fill in and the swipe feed narrows. A second browser signed in to the same account shows them after a reload.

  Push, open the PR and merge only when the user says so.

---

## Part B — PR 3: sign-out wipe and no guest profile (4b)

Start only after PR 2 is merged. Branch `feat/signout-profile-wipe` from the updated `main`.

### Task B1: Saver `settled()` and browser-copy helpers

**Files:**
- Modify: `lib/profile/profileSync.ts` (`ProfileSaver`, `createProfileSaver`, a new constant)
- Modify: `lib/profile/profileSync.test.ts`
- Create: `lib/profile/browserProfile.ts`
- Test: `lib/profile/browserProfile.test.ts`

**Interfaces:**
- Produces, in `profileSync.ts`:
  - `export const SIGN_OUT_SAVE_TIMEOUT_MS = 3000;`
  - `ProfileSaver.settled(): Promise<void>`. It resolves once nothing is waiting (scheduled or due) and nothing is in flight: immediately if already idle, and after `cancel()` drops a waiting edit.
- Produces, in `browserProfile.ts` (no imports):
  - `export function hasOwnedProfile(blob: unknown): boolean`. True only when `blob` is an object whose `profileOwner` is a non-empty string.
  - `export function withoutProfile(blob: Record<string, unknown>): Record<string, unknown>`. A copy without `profile`, `profileOwner` and `profileDirty`; everything else is kept, and the input is not mutated.

- [ ] **Step 1: Write the failing tests.**
  - In `profileSync.test.ts`, use the file's existing `harness`, `job`, `deferred` and `settle` helpers. Each test records `let done = false; void h.saver.settled().then(() => { done = true; });` at the point shown:
    - `"settled resolves at once when the saver is idle"`: at once, then after `await settle()`, expect `done === true`.
    - `"settled waits for a scheduled edit to be sent and confirmed"`: `schedule(job(1))`, then settled. After `mock.timers.tick(999); await settle()`, `done` is false. After `tick(1); await settle(); await settle()`, `done` is true, and `sends` equals `[["v1", false]]`.
    - `"settled waits for the in-flight save"`: the send returns `d.promise`. Run `schedule(job(1)); flush(false)`, then settled. After `await settle()`, `done` is false. After `d.resolve(true)` plus two `settle()`s, `done` is true.
    - `"settled waits for an overlapped flush and its re-send"`: sends return deferreds d1, d2, d3 in order.
      - Run `schedule(job(1)); flush(false)`, then `schedule(job(2)); flush(false)` (overlapped), then settled.
      - Resolve d1, then settle: not done. Resolve d2, then settle: not done; the re-send of v2 is out. Resolve d3, then settle twice: done.
      - `sends` equals `[["v1",false],["v2",false],["v2",false]]`.
    - `"settled resolves when cancel drops a waiting edit"`: run `schedule(job(1))`, then settled, then `cancel()`, then `await settle()`. Expect `done === true` and `sends` to equal `[]`.
  - In `browserProfile.test.ts`:
    - `hasOwnedProfile`:
      - `{ profileOwner: "a@x.com" }` is true.
      - `{ profileOwner: "" }` and `{}` are false.
      - `{ profile: { email: "a@x.com" } }` is false (legacy data is unclaimed).
      - `null`, `"x"` and `{ profileOwner: 5 }` are false.
    - `withoutProfile({ statuses: { j: "saved" }, notes: { j: "n" }, prefFilters: false, profile: {}, profileOwner: "a", profileDirty: true, extra: 1 })` deep-equals `{ statuses: { j: "saved" }, notes: { j: "n" }, prefFilters: false, extra: 1 }`, and the input still has `profile`.

- [ ] **Step 2: Run the tests; they fail.** Command: `node --test lib/profile/profileSync.test.ts lib/profile/browserProfile.test.ts`. Expected: FAIL, because `settled` is not a function and `./browserProfile.ts` is not found.

- [ ] **Step 3: Implement.** For `settled()`, keep a list of resolvers. Resolve them whenever the saver becomes idle: after a send settles with nothing due or waiting, after `cancel()`, and at call time if already idle. Update the saver's doc comment.

- [ ] **Step 4: Run the tests; they pass.** Command: `npm test`. Expected: `# fail 0`, with 9 more tests than Task A1's count.

- [ ] **Step 5: Commit.** Stage `lib/profile/profileSync.ts lib/profile/profileSync.test.ts lib/profile/browserProfile.ts lib/profile/browserProfile.test.ts`. Message: `feat: the profile saver reports when it is idle; helpers for the browser copy`, plus the trailer.

### Task B2: Guests never see or store a profile

**Files:**
- Modify: `lib/swipe/swipeStore.tsx`. Two places: the hydration effect's storage read and seeding, and the persist effect's guest branch.
- Modify: `scripts/store-sync-harness/harness.mjs` (scenarios S5b, S8, S11, S13)

**Interfaces:**
- Consumes: `hasOwnedProfile` and `withoutProfile` from `@/lib/profile/browserProfile` (Task B1).

- [ ] **Step 1: Update the four harness scenarios to the new guest behavior** (they fail until Steps 3–4 are in):
  - **S5b.** Replace its guest-view check (the one asserting `api.profile.fullName === "Olivia"`) with:
    `check("guest sees a blank profile; the other account's copy is removed", api.profile.fullName === "" && !("profile" in getBlob()) && !("profileOwner" in getBlob()), getBlob());`
    The other checks don't change.
  - **S8.** Retitle it "guest: no GET/PUT; an account's copy is removed, a legacy copy is kept, no profile is stored".
    - In the first half, replace "owner/dirty carried" and "guest edits still stored locally" with:
      `check("the owned copy is removed and nothing replaces it", !("profile" in blob) && !("profileOwner" in blob) && !("profileDirty" in blob), blob);`
      `check("the switch is still stored", blob.prefFilters === false, blob);`
    - In the second half, replace the `note(...)` with:
      `check("legacy copy: guest sees blank, copy kept with no owner field", api.profile.fullName === "" && getBlob().profile?.fullName === "Alice" && !("profileOwner" in getBlob()), getBlob());`
    - Keep "no /api/profile calls" in both halves.
  - **S11.** Retitle it "in-place guest → A with a guest-era copy: hidden from the guest, then shown and copied up once".
    - Before `renders = []`, add:
      `check("guest sees blank; the unclaimed copy is kept", api.profile.fullName === "" && getBlob().profile?.fullName === "Gina", getBlob());`
    - Replace "guest-era copy shown throughout (never blanked)" with:
      `const i = asA.findIndex((r) => r.fullName === "Gina"); check("as A, Gina appears and stays", i >= 0 && asA.slice(i).every((r) => r.fullName === "Gina"), names(asA));`
  - **S13.** Retitle it "R8: A's dirty copy in the blob, a guest loads and presses Reset, A signs in → use-server, no blank upload". Replace "guest reset released the copy" with:
    `check("guest load removed A's copy and Reset stores no profile", !("profile" in getBlob()) && !("profileOwner" in getBlob()), getBlob());`

- [ ] **Step 2: Run the harness; those four fail.** Command: `npm run test:store`. Expected: the S5b, S8, S11 and S13 checks above FAIL, and every other check passes.

- [ ] **Step 3: Implement the guest load in the hydration effect.** When `!accountKey`:
  - Seed `DEFAULT_SWIPE_PROFILE`, owner `""` and dirty `false`, whatever is stored. Keep reading `statuses`, `notes` and `prefFilters` as today.
  - If `hasOwnedProfile(parsed)`, write `withoutProfile(parsed)` back to `STORAGE_KEY` right away, inside the existing try.
  - The signed-in path is unchanged.

- [ ] **Step 4: Implement the guest persist.** In the persist effect's guest branch, write `{ ...previousBlob, statuses, notes, prefFilters: usePreferenceFilters }`, where `previousBlob` is the stored blob read the way the signed-in branch already reads it (`{}` if none or corrupt). Never write the in-memory `profile`, `profileOwner` or `profileDirty`. An unclaimed copy therefore stays as it was. Update the `Persisted` doc comment to match.

- [ ] **Step 5: Run everything.** Command: `npm run test:store && npm test && npx tsc --noEmit && npm run lint`. Expected: all harness checks pass, `# fail 0`, and tsc and lint are silent. Any other scenario that now fails is a regression to fix, not an expectation to edit.

- [ ] **Step 6: Commit.** Stage `lib/swipe/swipeStore.tsx scripts/store-sync-harness/harness.mjs`. Message: `feat: guests never see or store a profile; an account's browser copy is removed on a guest load`, plus the trailer.

### Task B3: Sign-out clears the profile

**Files:**
- Modify: `lib/swipe/swipeStore.tsx` (new action; a sign-out guard in the persist and save effects)
- Modify: `components/auth/SignOutButton.tsx`
- Modify: `scripts/store-sync-harness/harness.mjs` (scenarios W1–W5)
- Modify: `components/legal/PrivacyPolicy.tsx`, `README.md`, and `docs/superpowers/specs/2026-10-20-server-side-profile-design.md` (walkthrough steps)

**Interfaces:**
- Consumes:
  - `SIGN_OUT_SAVE_TIMEOUT_MS` and `ProfileSaver.settled()` from Task B1.
  - `withoutProfile` from Task B1.
  - `useSwipeStoreOptional()`, which already exists.
- Produces:
  - `SwipeStore.clearProfileAndSignOut(finish: () => Promise<unknown>): Promise<void>`.
  - A call made while another is pending returns the pending call's promise, so `finish` runs once.
  - It rejects if `finish` rejects.

- [ ] **Step 1: Add harness scenarios W1–W5** after S13. Each one starts with `freshScenario({ cookieEmail: A, profiles: { [A]: filled("Alice") } })`, then `setBlob({ statuses: {}, notes: { j1: "n" }, profile: filled("Alice", { email: A }), prefFilters: true, profileOwner: A, profileDirty: false })`, then `mount({ sessionEmail: A, isLoggedIn: true })`, then `check("hydrates", await waitFor(() => api?.hydrated))`. `wiped()` means `!("profile" in getBlob()) && !("profileOwner" in getBlob()) && !("profileDirty" in getBlob())`. `finishedAt` is set by the stub `async () => { finishedAt = now(); }`, and `t0 = now()` is taken just before the call.
  - **W1 "unsaved edit: one final PUT, wipe, finish; signing back in restores it"**
    - Run `api.updateProfile({ school: "MIT" })`, then `await api.clearProfileAndSignOut(stub)`.
    - Check: one PUT with `body.profile.school === "MIT"`; `server.profiles[A].school === "MIT"`; `finishedAt !== null`; `wiped()`; `getBlob().notes.j1 === "n" && getBlob().prefFilters === true`; `api.profile.fullName === ""`.
    - Then `await sleep(1500)` and check `wiped()` with still one PUT.
    - Then run `unmount(); calls = []`, mount as A again, wait until hydrated, then `sleep(1300)`. Check that `api.profile.school === "MIT"` and there are no PUTs.
  - **W2 "server unreachable: waits about 3 s, then wipes and finishes"**
    - Set `server.putDelay = 10000`, run `updateProfile({ school: "MIT" })`, then call.
    - Check `finishedAt - t0` is between 2500 and 4500, and `wiped()`.
  - **W3 "nothing unsaved: no PUT, finishes at once"**
    - Call with no edits.
    - Check: no PUTs, `finishedAt - t0 < 200`, `wiped()`.
  - **W4 "after a failed GET: no PUT, wipe, finish at once"**
    - Use `freshScenario({ cookieEmail: A, profiles: { [A]: filled("Server Alice") }, getMode: "500" })` and no `setBlob`. After hydration, run `updateProfile({ fullName: "Partial" })`, then call.
    - Check: no PUTs, `finishedAt - t0 < 200`, `wiped()`, `server.profiles[A].fullName === "Server Alice"`.
  - **W5 "double click: finish runs once"**
    - Set `server.putDelay = 500` and run `updateProfile({ school: "MIT" })`. With `let n = 0; const fin = async () => { n++; };`, run `await Promise.all([api.clearProfileAndSignOut(fin), api.clearProfileAndSignOut(fin)])`.
    - Check `n === 1` and one PUT.

- [ ] **Step 2: Run the harness; W1–W5 fail** (`api.clearProfileAndSignOut is not a function`).

- [ ] **Step 3: Implement `clearProfileAndSignOut`** in `swipeStore.tsx`, in this order:
  1. Set a signing-out ref.
  2. If the existing save-effect conditions hold, `schedule` the current body `{ profile, prefFilters: usePreferenceFilters, expectedEmail: sessionEmail }` with the current version, `flush(false)`, and `await Promise.race([saver.settled(), sleep(SIGN_OUT_SAVE_TIMEOUT_MS)])`.
  3. `saver.cancel()`.
  4. Write `withoutProfile(storedBlob)` to `STORAGE_KEY`.
  5. Set the in-memory profile to `DEFAULT_SWIPE_PROFILE`, owner to `""` and dirty to `false`.
  6. `await finish()`.

  While the ref is set, the persist effect and the save effect return early. If `finish` rejects, clear the ref and rethrow. Add the action to the `SwipeStore` interface and the context value.

- [ ] **Step 4: Wire the button.** In `SignOutButton.tsx`:
  - Clicking calls `store.clearProfileAndSignOut(() => signOut({ callbackUrl: "/" }))`. If `useSwipeStoreOptional()` returns null, it calls `signOut({ callbackUrl: "/" })` directly.
  - While pending, the button is disabled and shows a spinning `Loader2` and the label "Signing out…".
  - On rejection, it re-enables and calls `toast("Couldn't sign out. Try again.", "danger")`.

- [ ] **Step 5: Update the docs to the new behavior.**
  - **`PrivacyPolicy.tsx`:** replace "Your browser or the app also keeps a copy on your device." with "While you're signed in, your browser or the app also keeps a copy on your device, and signing out of the website removes the browser's copy." Leave `POLICY_LAST_UPDATED` as is.
  - **`README.md`, Known limitations:** replace the "Guest profiles stay in the browser." bullet with:

    "- **Profiles need an account.** Guests can swipe, and their swipe history stays in the browser, but a profile is kept only for signed-in users (in `user_profiles`, with a browser copy that signing out removes)."
  - **`2026-10-20-server-side-profile-design.md`, walkthrough:**
    - Step 5 becomes "**A guest** starts with a blank profile, and nothing is saved."
    - Append to step 4: "After A signs out, the browser holds no profile, and the guest view is blank."

- [ ] **Step 6: Run everything.** Command: `npm run test:store && npm test && npx tsc --noEmit && npm run lint && npm run build`. Expected: all harness checks pass, including W1–W5; `# fail 0`; tsc and lint silent; the build succeeds.

- [ ] **Step 7: Commit.** Stage `lib/swipe/swipeStore.tsx components/auth/SignOutButton.tsx scripts/store-sync-harness/harness.mjs components/legal/PrivacyPolicy.tsx README.md docs/superpowers/specs/2026-10-20-server-side-profile-design.md`. Message: `feat: signing out saves pending edits, then removes the profile from the browser`, plus the trailer.

## Before PR 3: the user's check in a browser

1. Signed in with a filled profile, click Sign out. In DevTools → Application → Local Storage, `itjobcafe.swipe.v2` has no `profile`, `profileOwner` or `profileDirty`, and the swipe page shows no "Preferences on" chip.
2. Sign back in: the profile is back.
3. Edit the profile and click Sign out within a second. After signing back in, the edit is there.
4. Logged out, reload the swipe page: still no profile in storage.
