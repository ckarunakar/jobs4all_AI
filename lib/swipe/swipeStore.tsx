"use client";

/**
 * Swipe store — client-side state for the swipe app. Persists job statuses,
 * notes, and the profile to localStorage. A signed-in user's profile is also
 * kept in sync with their account (/api/profile; see lib/profile/profileSync).
 * Guests never see or store a profile: a guest load starts from a blank one,
 * removes a copy that belongs to an account, and leaves an unclaimed copy in
 * place for the next sign-in's claim rules.
 *
 * TODO(backend): swap localStorage for API calls; keep this action surface.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DEFAULT_SWIPE_PROFILE } from "@/lib/swipe/defaultProfile";
import { RECOMMEND_THRESHOLD } from "@/lib/careerOps/scoreUtils";
import { swipeJobScore } from "@/lib/swipe/jobScore";
import { SCORE_TOP_N } from "@/lib/config";
import {
  jobListingsToSwipeJobs,
  jobListingToSwipeJob,
} from "@/lib/jobs/jobListingToSwipeJob";
import type { ResumeProfile } from "@/lib/careerOps/types";
import type { CareerOpsAiScore } from "@/lib/careerOps/aiScore";
import type { JobListing } from "@/types/jobListing";
import type { SwipeDecision, SwipeJob, SwipeJobStatus } from "@/types/swipe";
import {
  derivePrefFilterParams,
  hasPrefFilters,
  prefFilterSummaryText,
  type PrefFilterParams,
} from "@/lib/swipe/prefFilters";
import {
  createProfileSaver,
  decideProfileSync,
  normalizeOwner,
  resolveOwner,
  SIGN_OUT_SAVE_TIMEOUT_MS,
  type ProfileSaveJob,
  type ProfileSaver,
} from "@/lib/profile/profileSync";
import { hasOwnedProfile, withoutProfile } from "@/lib/profile/browserProfile";
import {
  fetchServerProfile,
  sendServerProfile,
} from "@/lib/profile/profileApi";

/** Active job filters — drive the SQL WHERE clauses via /api/jobs (server-side). */
export interface JobFilterState {
  jobType?: string;
  city?: string;
  state?: string;
  skills?: string[];
  postedWithinDays?: 1 | 7 | 30;
  sort?: "default" | "newest";
}

/** Number of active filters (for the filter-button badge). */
export function countActiveFilters(f: JobFilterState): number {
  let n = 0;
  if (f.jobType) n++;
  if (f.city) n++;
  if (f.skills && f.skills.length > 0) n++;
  if (f.postedWithinDays) n++;
  if (f.sort && f.sort !== "default") n++;
  return n;
}

function buildJobsUrl(
  filters: JobFilterState,
  prefs?: PrefFilterParams,
  limit = 100,
): string {
  const p = new URLSearchParams();
  p.set("limit", String(limit));
  if (filters.jobType) p.set("jobType", filters.jobType);
  if (filters.city) p.set("city", filters.city);
  if (filters.state) p.set("state", filters.state);
  for (const s of filters.skills ?? []) p.append("skill", s);
  if (filters.postedWithinDays)
    p.set("postedWithinDays", String(filters.postedWithinDays));
  if (filters.sort && filters.sort !== "default") p.set("sort", filters.sort);
  for (const v of prefs?.prefLoc ?? []) p.append("prefLoc", v);
  for (const v of prefs?.prefRole ?? []) p.append("prefRole", v);
  for (const v of prefs?.prefTech ?? []) p.append("prefTech", v);
  return `/api/jobs?${p.toString()}`;
}

/**
 * Fetch jobs from the SQL Server feed with optional filters. On failure the
 * deck is left empty and `error` carries the reason — there is no fallback
 * data source. An *empty* filtered result is returned as-is (so the UI can
 * say "no jobs matched").
 */
async function fetchJobs(
  filters: JobFilterState = {},
  prefs?: PrefFilterParams,
): Promise<{
  jobs: SwipeJob[];
  error: string | null;
}> {
  try {
    const res = await fetch(buildJobsUrl(filters, prefs));
    const data = (await res.json()) as {
      ok?: boolean;
      jobs?: JobListing[];
      error?: string;
    };
    if (!res.ok || !data.ok || !Array.isArray(data.jobs)) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return { jobs: jobListingsToSwipeJobs(data.jobs), error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load jobs";
    return { jobs: [], error: message };
  }
}

/** LastAction values the tracker accepts (SwipeJobStatus minus "new"). */
const TRACKED_STATUSES: readonly SwipeJobStatus[] = [
  "interested",
  "saved",
  "ready",
  "applied",
  "interview",
  "rejected",
  "skipped",
];

function isTrackedStatus(v: string): v is SwipeJobStatus {
  return (TRACKED_STATUSES as readonly string[]).includes(v);
}

/** Fetch the logged-in user's server-side pipeline (statuses + notes). */
async function fetchTrackedJobs(): Promise<{
  jobs: SwipeJob[];
  notes: Record<string, string>;
  error: string | null;
}> {
  try {
    const res = await fetch("/api/jobs/tracked");
    const data = (await res.json()) as {
      ok?: boolean;
      jobs?: Array<{ job: JobListing; status: string; notes: string | null }>;
      error?: string;
    };
    if (!res.ok || !data.ok || !Array.isArray(data.jobs)) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    const notes: Record<string, string> = {};
    const jobs: SwipeJob[] = [];
    for (const entry of data.jobs) {
      if (!isTrackedStatus(entry.status)) continue;
      const sj = jobListingToSwipeJob(entry.job);
      sj.status = entry.status;
      if (entry.notes) notes[sj.id] = entry.notes;
      jobs.push(sj);
    }
    return { jobs, notes, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to load pipeline";
    return { jobs: [], notes: {}, error: message };
  }
}

/** Re-apply persisted per-job statuses (keyed by id) onto a fresh job list. */
function withStatuses(
  jobs: SwipeJob[],
  statuses: Record<string, SwipeJobStatus>,
): SwipeJob[] {
  return jobs.map((j) => ({ ...j, status: statuses[j.id] ?? j.status }));
}

/**
 * Deck order after a batch: scored-but-unswiped first (best score first),
 * unscored unswiped next (original order), swiped jobs after (order there is
 * irrelevant — the queue only reads status "new").
 */
function sortScoredFirst(list: SwipeJob[]): SwipeJob[] {
  const scoredNew = list.filter((j) => j.status === "new" && j.careerOpsScore);
  const unscoredNew = list.filter(
    (j) => j.status === "new" && !j.careerOpsScore,
  );
  const rest = list.filter((j) => j.status !== "new");
  scoredNew.sort(
    (a, b) => (b.careerOpsScore?.score ?? 0) - (a.careerOpsScore?.score ?? 0),
  );
  return [...scoredNew, ...unscoredNew, ...rest];
}

// v2: profile now starts empty (was the "Jordan Lee" sample profile in v1).
// Bumping the key discards old persisted state so the blank profile takes effect.
export const STORAGE_KEY = "itjobcafe.swipe.v2";

/** Per-account flag marking the one-time localStorage → server import as done. */
export function importFlagKey(email: string): string {
  return `itjobcafe.swipe.imported.${email}`;
}

/** What is stored under STORAGE_KEY. Guests store only statuses, notes and
 *  the preference switch; the profile fields below are written for signed-in
 *  accounts, or are an unclaimed copy a guest leaves untouched. */
interface Persisted {
  statuses: Record<string, SwipeJobStatus>;
  notes: Record<string, string>;
  profile?: ResumeProfile;
  prefFilters?: boolean;
  /** Normalized email of the account this copy belongs to: set by sync, or
   *  claimed by a signed-in edit when sync could not confirm ownership (a
   *  failed GET unless the copy was already this account's). "" = guest-era,
   *  nobody's yet; also a blank placeholder shown after a failed GET, until
   *  an edit claims it or a successful sync decides. Absent in older data
   *  (then read from `profile.email`). Another account's copy is never shown
   *  to or uploaded by the signed-in account. */
  profileOwner?: string;
  /** True while the copy has signed-in edits the server hasn't confirmed.
   *  Only edits to a copy this page's sync confirmed set it, so a claimed
   *  copy is never dirty and the page that claimed it never uploads it; the
   *  owner's next sync decides (the server copy if there is one, else the
   *  claimed edits are uploaded). */
  profileDirty?: boolean;
}

/** `p` with the signed-in email stamped on (unchanged for guests): the
 *  account's email is authoritative for resume uploads and scoring. */
function withSessionEmail(
  p: ResumeProfile,
  sessionEmail: string | undefined,
): ResumeProfile {
  return sessionEmail ? { ...p, email: sessionEmail } : p;
}

export interface ScoreNextJobsResult {
  ok: boolean;
  error?: string;
  scored?: number;
  cached?: number;
  count?: number;
}

interface SwipeStore {
  jobs: SwipeJob[];
  profile: ResumeProfile;
  notes: Record<string, string>;
  hydrated: boolean;
  /** True when a session exists. Gates seen-history sync and score UI. */
  isLoggedIn: boolean;
  /** Non-null when the jobs feed failed to load. */
  error: string | null;
  /** Non-null when the saved pipeline failed to load. */
  pipelineError: string | null;
  /** True while a batch scoring of new jobs is running. */
  scoring: boolean;
  /** Ids with a single-job scoring request in flight. */
  scoringJobIds: Set<string>;
  /** Currently-applied job filters. */
  jobFilters: JobFilterState;
  /** Number of active filters (for the filter-button badge). */
  activeFilterCount: number;
  /** True while a filtered/default job fetch is in flight. */
  filtering: boolean;
  /** Preference-baseline toggle (default true; persisted). */
  usePreferenceFilters: boolean;
  /** Caption of the profile's pref tags ("2 locations · 3 tech"); null when none. */
  prefFilterSummary: string | null;
  /** Flip the preference baseline and refetch the deck. */
  setUsePreferenceFilters: (on: boolean) => void;
  /** Jobs still awaiting a decision (the deck queue). */
  queue: SwipeJob[];
  decide: (jobId: string, decision: SwipeDecision) => void;
  setStatus: (jobId: string, status: SwipeJobStatus) => void;
  setNotes: (jobId: string, notes: string) => void;
  markApplied: (jobId: string, notes?: string) => void;
  updateProfile: (patch: Partial<ResumeProfile>) => void;
  /** Merge a patch into the draft filter state (does not fetch). */
  updateJobFilters: (patch: Partial<JobFilterState>) => void;
  /** Apply filters: fetch matching jobs server-side and replace the deck. */
  loadFilteredJobs: (
    filters?: JobFilterState,
  ) => Promise<{
    ok: boolean;
    count: number;
    error: string | null;
    stale?: boolean;
  }>;
  /**
   * Sign-out: save unsaved profile edits (waits at most
   * SIGN_OUT_SAVE_TIMEOUT_MS), remove the profile from the browser, then run
   * `finish`. A second call while one is pending returns the same promise.
   * Rejects if `finish` rejects.
   */
  clearProfileAndSignOut: (finish: () => Promise<unknown>) => Promise<void>;
  /** Clear filters and reload the default feed. */
  clearJobFilters: () => void;
  /** Score the next 10 unscored queue jobs; scored jobs float to the front. */
  scoreNextJobs: () => Promise<ScoreNextJobsResult>;
  /** Score one job in place (no deck re-sort). */
  scoreOneJob: (jobId: string) => Promise<{ ok: boolean; error?: string }>;
  reset: () => void;
  metrics: {
    total: number;
    reviewed: number;
    interested: number;
    skipped: number;
    saved: number;
    applied: number;
    averageScore: number;
    recommended: number;
  };
}

const Ctx = createContext<SwipeStore | null>(null);

const DECISION_STATUS: Record<SwipeDecision, SwipeJobStatus> = {
  interested: "interested",
  skip: "skipped",
  save: "saved",
};

export function SwipeStoreProvider({
  children,
  sessionEmail,
  isLoggedIn = false,
}: {
  children: React.ReactNode;
  /** Logged-in email — seeded onto the profile so uploads/scoring use it. */
  sessionEmail?: string;
  /** True when a session exists. Gates seen-history sync and score UI. */
  isLoggedIn?: boolean;
}) {
  const [jobs, setJobs] = useState<SwipeJob[]>([]);
  const [notes, setNotesState] = useState<Record<string, string>>({});
  const [profile, setProfile] = useState<ResumeProfile>(DEFAULT_SWIPE_PROFILE);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Non-null when the server-side pipeline (tracked jobs) failed to load.
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [scoring, setScoring] = useState(false);
  const [scoringJobIds, setScoringJobIds] = useState<Set<string>>(new Set());
  // Session-level score memory: survives deck replacement (filters/reset) so
  // already-scored jobs stay visibly scored when they reappear.
  const scoresRef = useRef<Map<string, CareerOpsAiScore>>(new Map());
  // Synchronous guard against same-frame double-clicks racing scoreOneJob:
  // state updates aren't visible until the next render, so this ref catches
  // a second call before setScoringJobIds would.
  const inFlightSingleRef = useRef<Set<string>>(new Set());
  // Monotonic id for filter fetches: a response only lands if it is still
  // the newest request (filter queries can run ~25s — see the 2026-08-23 spec).
  const filterReqRef = useRef(0);

  /** Re-attach any known scores to a freshly fetched job list. */
  const withKnownScores = useCallback(
    (list: SwipeJob[]): SwipeJob[] =>
      list.map((j) => {
        const known = scoresRef.current.get(j.id);
        return known && !j.careerOpsScore
          ? { ...j, careerOpsScore: known }
          : j;
      }),
    [],
  );

  /** Replace only the undecided ("new") portion of the deck; jobs the user
   *  has acted on stay so the tracker survives filtering. */
  const replaceDeck = useCallback(
    (fetched: SwipeJob[]) => {
      setJobs((prev) => {
        const kept = prev.filter((j) => j.status !== "new");
        const keptIds = new Set(kept.map((j) => j.id));
        return withKnownScores([
          ...kept,
          ...fetched.filter((j) => !keptIds.has(j.id)),
        ]);
      });
    },
    [withKnownScores],
  );
  const [jobFilters, setJobFilters] = useState<JobFilterState>({});
  const [filtering, setFiltering] = useState(false);
  // Preference-baseline toggle — default ON; absent in storage means true.
  const [usePreferenceFilters, setUsePreferenceFiltersState] = useState(true);

  // Server-side profile sync. `accountKey` is "" for guests (no sync at all).
  const accountKey =
    isLoggedIn && sessionEmail ? normalizeOwner(sessionEmail) : "";
  // Who the browser copy belongs to, and whether it has unconfirmed edits.
  const [profileOwner, setProfileOwner] = useState("");
  const [profileDirty, setProfileDirty] = useState(false);
  // The account whose sync decision has been applied (null = pending). Until
  // it equals accountKey, the shown profile may be a placeholder the server
  // copy is about to replace, so nothing is saved or written to storage.
  const [syncedFor, setSyncedFor] = useState<string | null>(null);
  // On an in-place account change the first render with the new props would
  // still show the previous account's in-memory profile (effects haven't run
  // yet). Swap it for a blank one during render, before anything commits.
  const [renderedAccount, setRenderedAccount] = useState(accountKey);
  if (renderedAccount !== accountKey) {
    setRenderedAccount(accountKey);
    if (accountKey && profileOwner !== "" && profileOwner !== accountKey) {
      setProfile(withSessionEmail(DEFAULT_SWIPE_PROFILE, sessionEmail));
    }
  }
  // The live account. Set in a layout effect so it changes with the commit,
  // before any async callback (a late save response, a resume upload's
  // updateProfile) can run against the new account.
  const accountRef = useRef("");
  useLayoutEffect(() => {
    accountRef.current = accountKey;
  }, [accountKey]);
  // Bumped on every signed-in edit; a save only clears dirty if no edit
  // happened after it was queued.
  const versionRef = useRef(0);
  const saverRef = useRef<ProfileSaver | null>(null);
  // Set when sign-out starts; while set, the persist and save effects stand
  // down so nothing writes the browser copy or re-creates it once removed.
  // Only a failed sign-out clears it: after a successful one it stays set, so
  // nothing is written between `finish` and the page unloading.
  const signingOutRef = useRef(false);
  const signOutPendingRef = useRef<Promise<void> | null>(null);
  // Bumped when a sign-out fails so the persist effect runs again and
  // rewrites the browser copy even if the restored values equal the rendered ones.
  const [signOutRetry, setSignOutRetry] = useState(0);
  // Bumped to run the hydration/sync effect again for the same account: it
  // re-reads the stored copy and makes the sync decision from scratch.
  const [syncRun, setSyncRun] = useState(0);
  // The account this page's sync confirmed the browser copy belongs to (null
  // = not confirmed: before the decision, or after a failed GET unless the
  // copy was already this account's). Only confirmed edits are saved;
  // unconfirmed ones just claim the copy. In memory only, reset on every
  // hydration run.
  const confirmedForRef = useRef<string | null>(null);

  // One saver per account. Cancelling on change drops the old account's
  // queued save, and the saver ignores its late responses (account check).
  useEffect(() => {
    if (!accountKey) return;
    const saver = createProfileSaver({
      send: sendServerProfile,
      currentAccount: () => accountRef.current,
      onSaved: (job) => {
        if (job.version === versionRef.current) setProfileDirty(false);
      },
    });
    saverRef.current = saver;
    return () => {
      saver.cancel();
      if (saverRef.current === saver) saverRef.current = null;
    };
  }, [accountKey]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    let cancelled = false;

    // Read persisted statuses/notes/profile first (localStorage is sync).
    let statuses: Record<string, SwipeJobStatus> = {};
    let storedNotes: Record<string, string> = {};
    let persistedProfile: Partial<ResumeProfile> | null = null;
    let prefFiltersOn = true;
    // Owner is read before the session email is stamped onto the profile:
    // in older data that stored email is the only record of the owner.
    let storedOwner = "";
    let storedDirty = false;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Persisted;
        statuses = parsed.statuses ?? {};
        storedNotes = parsed.notes ?? {};
        if (accountKey) {
          if (parsed.profile) persistedProfile = parsed.profile;
          storedOwner = resolveOwner(parsed.profileOwner, parsed.profile?.email);
          storedDirty = parsed.profileDirty === true;
        } else if (hasOwnedProfile(parsed)) {
          // A guest load removes an account's copy from this browser.
          localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify(withoutProfile(parsed as unknown as Record<string, unknown>)),
          );
        }
        if (parsed.prefFilters === false) prefFiltersOn = false;
      }
    } catch {
      // ignore corrupt state
    }

    // Seed the profile; the logged-in email (if any) is authoritative, so the
    // resume upload + scoring always use the account's email, not a typo.
    const stamp = (p: ResumeProfile): ResumeProfile =>
      withSessionEmail(p, sessionEmail);
    const base = persistedProfile
      ? { ...DEFAULT_SWIPE_PROFILE, ...persistedProfile }
      : DEFAULT_SWIPE_PROFILE;
    // Signed in, a copy owned by another account is never shown — not even
    // while the server answer is pending — so it can't be edited into this
    // account.
    const showStored =
      !accountKey || storedOwner === "" || storedOwner === accountKey;
    const seededProfile = stamp(showStored ? base : DEFAULT_SWIPE_PROFILE);
    const seededPrefFilters = showStored ? prefFiltersOn : true;
    setProfile(seededProfile);
    setUsePreferenceFiltersState(seededPrefFilters);
    setProfileOwner(storedOwner);
    setProfileDirty(storedDirty);
    setSyncedFor(null);
    confirmedForRef.current = null;
    // Edits bump the version: if it moved by the time the decision applies,
    // the person edited while the GET was pending.
    const versionAtStart = versionRef.current;

    // Signed in: fetch the server copy and apply the sync decision, made from
    // the storage snapshot above (not from edits made since). Returns the
    // profile + switch the first job fetch should use, or null if cancelled.
    async function syncProfile(): Promise<{
      profile: ResumeProfile;
      prefFilters: boolean;
    } | null> {
      // An answer for another account (the cookie changed in another tab)
      // comes back as an error: this tab's own copy, or a blank one.
      const server = await fetchServerProfile(accountKey);
      if (cancelled) return null;
      const decision = decideProfileSync(
        {
          profile: persistedProfile ? base : null,
          owner: storedOwner,
          dirty: storedDirty,
        },
        server,
        accountKey,
      );
      const editedDuringGet = versionRef.current !== versionAtStart;
      // After a failed GET the copy counts as confirmed only when it was
      // already this account's. A blank placeholder shown after a failed GET
      // stays unowned ("") and is claimed by an edit; the next successful
      // sync decides what happens to it.
      const confirmed = server.kind !== "error" || storedOwner === accountKey;
      confirmedForRef.current = confirmed ? accountKey : null;
      let resolved = { profile: seededProfile, prefFilters: seededPrefFilters };
      if (decision === "use-server" || decision === "start-blank") {
        // Replaces what is shown, including edits made during the GET.
        const next = stamp(
          decision === "use-server" && server.kind === "found"
            ? server.profile
            : DEFAULT_SWIPE_PROFILE,
        );
        const prefFilters = server.kind === "error" ? true : server.prefFilters;
        setProfile(next);
        setUsePreferenceFiltersState(prefFilters);
        // A placeholder from a failed GET stays unowned, so a later failed
        // GET can't treat it as this account's confirmed copy.
        setProfileOwner(
          decision === "start-blank" && server.kind === "error"
            ? ""
            : accountKey,
        );
        setProfileDirty(false);
        resolved = { profile: next, prefFilters };
      } else {
        // The local copy stands; keep any edits made during the GET.
        setProfile((prev) => stamp(prev));
        if (decision === "upload-local") {
          // The save effect uploads it once the gate below opens.
          versionRef.current += 1;
          setProfileOwner(accountKey);
          setProfileDirty(true);
        } else if (confirmed) {
          // This account's own copy: edits made during the GET only claimed
          // it, so mark them now to be saved like any other edit.
          if (editedDuringGet) setProfileDirty(true);
        } else {
          // A copy the server hasn't confirmed (failed GET, not already this
          // account's): nothing in it may be saved from this page (edits only
          // claim it for this account).
          setProfileDirty(false);
        }
      }
      setSyncedFor(accountKey);
      return resolved;
    }

    // One-time import of localStorage pipeline state into the account.
    // Existing server rows win; the flag is only set on success so a failed
    // import retries next load. Cap 500 (localStorage has no timestamps, so
    // "most recent" is unknowable — first 500 it is). On success the guest
    // payload is absorbed by this account: the stored statuses/notes are
    // cleared (profile kept) so a later account — or a later guest session —
    // on this shared browser starts fresh instead of re-inheriting the same
    // pipeline (the import flag is per-email; the payload itself is not).
    async function maybeImport(): Promise<void> {
      if (!isLoggedIn || !sessionEmail) return;
      const importKey = importFlagKey(sessionEmail);
      try {
        if (localStorage.getItem(importKey)) return;
      } catch {
        return;
      }
      const entries = Object.entries(statuses)
        .filter(([, s]) => s !== "new")
        .slice(0, 500)
        .map(([jobReference, status]) => ({
          jobReference,
          status,
          notes: storedNotes[jobReference] || undefined,
        }));
      try {
        if (entries.length > 0) {
          const res = await fetch("/api/jobs/seen/import", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ entries }),
          });
          if (!res.ok) return; // no flag — retry next load
        }
        localStorage.setItem(importKey, "1");
        // Absorb the guest-era payload into this account: clear the stored
        // statuses/notes (every other field — profile, toggle, owner/dirty —
        // untouched) so this pipeline isn't re-imported by the next account
        // to log in on this browser.
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as Persisted;
            localStorage.setItem(
              STORAGE_KEY,
              JSON.stringify({ ...parsed, statuses: {}, notes: {} }),
            );
          }
        } catch {
          // ignore corrupt state — nothing to clear
        }
      } catch (err) {
        console.warn("[swipe] pipeline import failed:", err);
      }
    }

    async function load(): Promise<void> {
      // Join the same filterReqRef sequencing as filter applies: hydration's
      // first fetch can take 17-19s with prefs on, and the Filters button is
      // only gated by `filtering` (false pre-hydration) — a filter/toggle
      // applied mid-hydration must win, not be clobbered by this response.
      const reqId = ++filterReqRef.current;
      // Profile sync comes first so the feed's preference filters use the
      // resolved profile and switch, not the pre-sync placeholder.
      let resolved = { profile: seededProfile, prefFilters: seededPrefFilters };
      if (accountKey) {
        const synced = await syncProfile();
        if (!synced) return;
        resolved = synced;
      }
      const derived = derivePrefFilterParams(resolved.profile);
      const prefs =
        resolved.prefFilters && hasPrefFilters(derived) ? derived : undefined;
      if (isLoggedIn) {
        await maybeImport();
        const [feed, tracked] = await Promise.all([
          fetchJobs({}, prefs),
          fetchTrackedJobs(),
        ]);
        if (cancelled) return;
        if (reqId === filterReqRef.current) {
          // Server state wins: localStorage statuses are NOT applied. The
          // feed excludes seen jobs server-side, so overlap is
          // belt-and-braces only.
          const trackedIds = new Set(tracked.jobs.map((j) => j.id));
          setJobs(
            withKnownScores([
              ...tracked.jobs,
              ...feed.jobs.filter((j) => !trackedIds.has(j.id)),
            ]),
          );
          setNotesState(tracked.notes);
          setError(feed.error);
          setPipelineError(tracked.error);
        }
      } else {
        const res = await fetchJobs({}, prefs);
        if (cancelled) return;
        if (reqId === filterReqRef.current) {
          setJobs(withKnownScores(withStatuses(res.jobs, statuses)));
          setNotesState(storedNotes);
          setError(res.error);
        }
      }
      setHydrated(true);
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [sessionEmail, isLoggedIn, accountKey, withKnownScores, syncRun]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    // Signing out: nothing is written. The final save may still be pending
    // (the browser copy not yet removed); once removed, it stays removed.
    if (signingOutRef.current) return;
    // Signed in, the blob is written as soon as this account's sync decision
    // is applied, not after the (slow) first job fetch: saves no longer wait
    // for it, so a stale stored owner/dirty would otherwise survive a
    // confirmed save and be re-uploaded over it next load. This branch only
    // refreshes the profile fields (stored statuses/notes are kept), so it
    // needs nothing from hydration. Guests still wait for it, as before.
    if (!accountKey && !hydrated) return;
    // Before the decision, nothing is written: the profile shown is a
    // placeholder, and storing it under the previous owner/dirty flags could
    // later upload it as that owner's profile.
    if (accountKey && syncedFor !== accountKey) return;
    try {
      if (isLoggedIn) {
        // Logged in: statuses/notes live server-side, not in localStorage —
        // don't let this effect clobber the on-disk guest-era payload with
        // {} (e.g. because the one-time import hasn't run/succeeded yet, or
        // the tracked fetch failed). Preserve whatever is already stored so
        // a failed import still has data to retry with next load; refresh
        // only the profile.
        let prevStatuses: Record<string, SwipeJobStatus> = {};
        let prevNotes: Record<string, string> = {};
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as Persisted;
            prevStatuses = parsed.statuses ?? {};
            prevNotes = parsed.notes ?? {};
          }
        } catch {
          // ignore corrupt state
        }
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            statuses: prevStatuses,
            notes: prevNotes,
            profile,
            prefFilters: usePreferenceFilters,
            profileOwner,
            profileDirty,
          }),
        );
      } else {
        // Guest: statuses, notes and the switch only. Any profile already in
        // the stored blob (an unclaimed copy) is left exactly as it was.
        const statuses = Object.fromEntries(jobs.map((j) => [j.id, j.status]));
        let previousBlob: Record<string, unknown> = {};
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") previousBlob = parsed;
          }
        } catch {
          // ignore corrupt state
        }
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            ...previousBlob,
            statuses,
            notes,
            prefFilters: usePreferenceFilters,
          }),
        );
      }
    } catch {
      // storage unavailable — non-fatal
    }
  }, [
    jobs,
    notes,
    profile,
    hydrated,
    isLoggedIn,
    usePreferenceFilters,
    profileOwner,
    profileDirty,
    accountKey,
    syncedFor,
    signOutRetry,
  ]);

  // Save signed-in edits ~1 s after the last change (the saver debounces and
  // keeps saves in order). Only once this account's sync decision is applied,
  // only for a copy owned by this account, and only when this page's sync
  // confirmed that ownership: edits to a copy the server never confirmed (e.g.
  // a claimed copy after a failed GET) must not overwrite the server profile.
  // Unconfirmed edits never set dirty either; the check keeps the rule here.
  // The save for the current edits, or null when nothing should be saved.
  const buildSaveJob = useCallback((): ProfileSaveJob | null => {
    if (!profileDirty || !sessionEmail || !accountKey) return null;
    if (syncedFor !== accountKey || profileOwner !== accountKey) return null;
    if (confirmedForRef.current !== accountKey) return null;
    return {
      account: accountKey,
      version: versionRef.current,
      body: {
        profile,
        prefFilters: usePreferenceFilters,
        expectedEmail: sessionEmail,
      },
    };
  }, [
    profile,
    usePreferenceFilters,
    profileDirty,
    profileOwner,
    syncedFor,
    accountKey,
    sessionEmail,
  ]);

  useEffect(() => {
    if (signingOutRef.current) return;
    const job = buildSaveJob();
    if (job) saverRef.current?.schedule(job);
  }, [buildSaveJob]);

  // Best-effort final save when the tab is hidden or closed.
  useEffect(() => {
    if (!profileDirty || !accountKey) return;
    const flush = () => saverRef.current?.flush(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [profileDirty, accountKey]);

  // A signed-in edit. Once this page's sync confirmed the copy is this
  // account's, it is marked for saving. Otherwise (any unconfirmed copy:
  // before the decision, or after a failed GET, including a placeholder shown
  // after one) it only claims the copy for this account: never shown to or uploaded by another account, and not saved
  // over a server profile this page hasn't seen. Guest edits mark nothing.
  const markProfileEdited = useCallback(() => {
    if (!accountKey) return;
    versionRef.current += 1;
    if (confirmedForRef.current === accountKey) setProfileDirty(true);
    else setProfileOwner(accountKey);
  }, [accountKey]);

  // Sync one job's full state (status + notes + snapshot) for the logged-in
  // user (fire-and-forget; never blocks the swipe). MERGE-on-server means a
  // lost write self-heals on the job's next touch. Deduped per in-flight
  // request — NOT permanently — so React double-fires don't re-POST, while a
  // later touch (including a bounce back to the same status) or a retry
  // after a failed POST still fires once the earlier request has settled.
  // jobId === job_reference.
  const syncedRef = useRef<Set<string>>(new Set());
  const syncJobState = useCallback(
    (job: SwipeJob, status: SwipeJobStatus, notesValue?: string) => {
      if (!isLoggedIn || !job.id || status === "new") return;
      const key = `${job.id}:${status}:${notesValue ?? ""}`;
      if (syncedRef.current.has(key)) return;
      syncedRef.current.add(key);
      void fetch("/api/jobs/seen", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jobReference: job.id,
          status,
          notes: notesValue,
          snapshot: {
            title: job.title,
            company: job.company,
            location: job.location,
            url: job.applicationUrl || undefined,
          },
        }),
      })
        .catch((err) => {
          console.warn("[swipe] failed to sync job state:", err);
        })
        .finally(() => {
          syncedRef.current.delete(key);
        });
    },
    [isLoggedIn],
  );

  const setStatus = useCallback(
    (jobId: string, status: SwipeJobStatus) => {
      setJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, status } : j)),
      );
      const job = jobs.find((j) => j.id === jobId);
      // Notes omitted → server keeps existing notes (COALESCE).
      if (job) syncJobState(job, status);
    },
    [jobs, syncJobState],
  );

  const decide = useCallback(
    (jobId: string, decision: SwipeDecision) => {
      setStatus(jobId, DECISION_STATUS[decision]);
    },
    [setStatus],
  );

  // Notes travel WITH the status in one POST — two racing requests could
  // otherwise resurrect stale values via COALESCE.
  const markApplied = useCallback(
    (jobId: string, notesValue?: string) => {
      if (notesValue !== undefined) {
        setNotesState((prev) => ({ ...prev, [jobId]: notesValue }));
      }
      setJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, status: "applied" } : j)),
      );
      const job = jobs.find((j) => j.id === jobId);
      if (job) syncJobState(job, "applied", notesValue);
    },
    [jobs, syncJobState],
  );

  const setNotes = useCallback(
    (jobId: string, value: string) => {
      setNotesState((prev) => ({ ...prev, [jobId]: value }));
      const job = jobs.find((j) => j.id === jobId);
      if (job && job.status !== "new") syncJobState(job, job.status, value);
    },
    [jobs, syncJobState],
  );

  const updateProfile = useCallback(
    (patch: Partial<ResumeProfile>) => {
      // A callback from before an in-place account change (e.g. a resume
      // upload finishing late) applies nothing to the new account's copy.
      if (accountKey !== accountRef.current) return;
      markProfileEdited();
      setProfile((prev) => ({ ...prev, ...patch }));
    },
    [markProfileEdited, accountKey],
  );

  const scoreNextJobs = useCallback(async (): Promise<ScoreNextJobsResult> => {
    if (scoring) return { ok: false, error: "Already scoring…" };
    const candidates = jobs
      .filter((j) => j.status === "new" && !j.careerOpsScore && !scoringJobIds.has(j.id))
      .slice(0, SCORE_TOP_N);
    if (candidates.length === 0) {
      return { ok: false, error: "All jobs are scored." };
    }

    setScoring(true);
    setScoringJobIds((prev) => {
      const next = new Set(prev);
      for (const j of candidates) next.add(j.id);
      return next;
    });
    try {
      const res = await fetch("/api/scoring/score-batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jobIds: candidates.map((j) => j.id),
          profile,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        return { ok: false, error: data?.error ?? "Scoring failed" };
      }

      const byId = new Map<string, CareerOpsAiScore>();
      for (const r of data.results ?? []) {
        if (r?.jobId && r?.careerOpsScore) byId.set(r.jobId, r.careerOpsScore);
      }
      byId.forEach((score, id) => scoresRef.current.set(id, score));

      // Merge scores in (nothing is discarded), then float scored jobs to the
      // front of the queue ranked by fit.
      setJobs((prev) =>
        sortScoredFirst(
          prev.map((j) =>
            byId.has(j.id)
              ? { ...j, careerOpsScore: byId.get(j.id) }
              : j,
          ),
        ),
      );

      return {
        ok: true,
        scored: data.scoredCount,
        cached: data.cachedCount,
        count: data.count,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Scoring failed",
      };
    } finally {
      setScoringJobIds((prev) => {
        const next = new Set(prev);
        for (const j of candidates) next.delete(j.id);
        return next;
      });
      setScoring(false);
    }
  }, [scoring, jobs, profile, scoringJobIds]);

  // Score one job in place (per-card "Ask AI to score"). Deliberately NO
  // re-sort: the card being read must not move.
  const scoreOneJob = useCallback(
    async (jobId: string): Promise<{ ok: boolean; error?: string }> => {
      if (!jobId) return { ok: false, error: "Missing job id" };
      if (scoringJobIds.has(jobId)) {
        return { ok: false, error: "Already scoring this job." };
      }
      if (inFlightSingleRef.current.has(jobId)) {
        return { ok: false, error: "Already scoring this job." };
      }
      if (jobs.find((j) => j.id === jobId)?.careerOpsScore) {
        return { ok: true };
      }
      inFlightSingleRef.current.add(jobId);
      setScoringJobIds((prev) => new Set(prev).add(jobId));
      try {
        const res = await fetch("/api/scoring/score-job", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jobId, profile }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.careerOpsScore) {
          return { ok: false, error: data?.error ?? "Scoring failed" };
        }
        scoresRef.current.set(jobId, data.careerOpsScore);
        setJobs((prev) =>
          prev.map((j) =>
            j.id === jobId ? { ...j, careerOpsScore: data.careerOpsScore } : j,
          ),
        );
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Scoring failed",
        };
      } finally {
        inFlightSingleRef.current.delete(jobId);
        setScoringJobIds((prev) => {
          const next = new Set(prev);
          next.delete(jobId);
          return next;
        });
      }
    },
    [jobs, profile, scoringJobIds],
  );

  // Update the draft filter state locally (no fetch until Apply).
  const updateJobFilters = useCallback((patch: Partial<JobFilterState>) => {
    setJobFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  /** Current pref params when the baseline is on and the profile has any. */
  const activePrefs = useCallback(
    (on: boolean): PrefFilterParams | undefined => {
      const derived = derivePrefFilterParams(profile);
      return on && hasPrefFilters(derived) ? derived : undefined;
    },
    [profile],
  );

  // Apply filters: fetch the matching jobs server-side and replace the deck.
  // Fresh jobs are all status "new", so progress resets to 0.
  const loadFilteredJobs = useCallback(
    async (
      filters?: JobFilterState,
    ): Promise<{
      ok: boolean;
      count: number;
      error: string | null;
      stale?: boolean;
    }> => {
      const reqId = ++filterReqRef.current;
      const active = filters ?? {};
      if (filters) setJobFilters(filters);
      setFiltering(true);
      try {
        const res = await fetchJobs(active, activePrefs(usePreferenceFilters));
        if (reqId !== filterReqRef.current) {
          // A newer filter request superseded this one — drop the response.
          return { ok: true, count: 0, error: null, stale: true };
        }
        replaceDeck(res.jobs);
        setError(res.error);
        return { ok: true, count: res.jobs.length, error: res.error };
      } finally {
        if (reqId === filterReqRef.current) setFiltering(false);
      }
    },
    [replaceDeck, activePrefs, usePreferenceFilters],
  );

  // Clear filters and reload the default (unfiltered) feed.
  const clearJobFilters = useCallback(() => {
    const reqId = ++filterReqRef.current;
    setJobFilters({});
    setFiltering(true);
    fetchJobs({}, activePrefs(usePreferenceFilters))
      .then((res) => {
        if (reqId !== filterReqRef.current) return;
        replaceDeck(res.jobs);
        setError(res.error);
      })
      .finally(() => {
        if (reqId === filterReqRef.current) setFiltering(false);
      });
  }, [replaceDeck, activePrefs, usePreferenceFilters]);

  // Flip the preference baseline and refetch the deck immediately. The new
  // value is passed explicitly — state set on the previous line isn't
  // visible to activePrefs yet.
  const setUsePreferenceFilters = useCallback(
    (on: boolean) => {
      if (accountKey !== accountRef.current) return; // stale (see updateProfile)
      markProfileEdited();
      setUsePreferenceFiltersState(on);
      // No pref tags on the profile means the refetch would be a guaranteed
      // no-op — skip the (slow) round trip entirely.
      if (!hasPrefFilters(derivePrefFilterParams(profile))) return;
      const reqId = ++filterReqRef.current;
      setFiltering(true);
      fetchJobs(jobFilters, activePrefs(on))
        .then((res) => {
          if (reqId !== filterReqRef.current) return;
          replaceDeck(res.jobs);
          setError(res.error);
        })
        .finally(() => {
          if (reqId === filterReqRef.current) setFiltering(false);
        });
    },
    [jobFilters, activePrefs, replaceDeck, profile, markProfileEdited, accountKey],
  );

  const clearProfileAndSignOut = useCallback(
    (finish: () => Promise<unknown>): Promise<void> => {
      if (signOutPendingRef.current) return signOutPendingRef.current;
      signingOutRef.current = true;
      // Whether this account's sync decision was applied when sign-out began.
      // Only then is the shown profile the account's copy rather than a
      // placeholder, and only then can a failed sign-out put it back as it was.
      const decided = syncedFor === accountKey;
      const kept = { profile, profileOwner, profileDirty };
      // The stored blob as read just before the profile is removed
      // (undefined until then).
      let storedRaw: string | null | undefined;
      const run = async () => {
        const saver = saverRef.current;
        const job = buildSaveJob();
        if (saver && job) {
          saver.schedule(job);
          saver.flush(false);
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, SIGN_OUT_SAVE_TIMEOUT_MS);
          });
          try {
            await Promise.race([saver.settled(), timeout]);
          } finally {
            clearTimeout(timer);
          }
        }
        saver?.cancel();
        try {
          let blob: Record<string, unknown> = {};
          try {
            const raw = localStorage.getItem(STORAGE_KEY);
            storedRaw = raw;
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed && typeof parsed === "object") blob = parsed;
            }
          } catch {
            // ignore corrupt state
          }
          localStorage.setItem(STORAGE_KEY, JSON.stringify(withoutProfile(blob)));
        } catch {
          // storage unavailable — non-fatal
        }
        setProfile(DEFAULT_SWIPE_PROFILE);
        setProfileOwner("");
        setProfileDirty(false);
        await finish();
      };
      const pending = run().catch((err) => {
        signingOutRef.current = false;
        signOutPendingRef.current = null;
        if (decided) {
          setProfile(kept.profile);
          setProfileOwner(kept.profileOwner);
          setProfileDirty(kept.profileDirty);
          setSignOutRetry((n) => n + 1);
        } else {
          // What was shown was a placeholder. Put the stored blob back and
          // run the sync again, so it decides from the stored copy as on a
          // fresh load. The decision is cleared here, so the persist and save
          // effects stay closed until the new one is applied.
          if (storedRaw !== undefined) {
            try {
              if (storedRaw === null) localStorage.removeItem(STORAGE_KEY);
              else localStorage.setItem(STORAGE_KEY, storedRaw);
            } catch {
              // storage unavailable — non-fatal
            }
          }
          setSyncedFor(null);
          confirmedForRef.current = null;
          setSyncRun((n) => n + 1);
        }
        throw err;
      });
      signOutPendingRef.current = pending;
      return pending;
    },
    [buildSaveJob, profile, profileOwner, profileDirty, syncedFor, accountKey],
  );

  const reset = useCallback(() => {
    if (accountKey !== accountRef.current) return; // stale (see updateProfile)
    setNotesState({});
    if (accountKey) {
      markProfileEdited();
    } else {
      // A guest load already removes an account's browser copy, and a guest
      // Reset stores no profile; only the in-memory profile is cleared here.
      setProfileOwner("");
      setProfileDirty(false);
    }
    setProfile(DEFAULT_SWIPE_PROFILE);
    setJobFilters({});
    setFiltering(true);
    const reqId = ++filterReqRef.current;
    if (isLoggedIn) {
      // Logged in: Reset re-syncs from the server — it does NOT clear the
      // saved pipeline (there is deliberately no delete endpoint). No prefs
      // on the fetch: the profile was just reset to the default, which has
      // no preference tags, so no pref params belong on this request.
      Promise.all([fetchJobs(), fetchTrackedJobs()])
        .then(([feed, tracked]) => {
          if (reqId !== filterReqRef.current) return;
          const trackedIds = new Set(tracked.jobs.map((j) => j.id));
          setJobs(
            withKnownScores([
              ...tracked.jobs,
              ...feed.jobs.filter((j) => !trackedIds.has(j.id)),
            ]),
          );
          setNotesState(tracked.notes);
          setError(feed.error);
          setPipelineError(tracked.error);
        })
        .finally(() => {
          if (reqId === filterReqRef.current) setFiltering(false);
        });
    } else {
      fetchJobs()
        .then((res) => {
          if (reqId !== filterReqRef.current) return;
          setJobs(withKnownScores(res.jobs));
          setError(res.error);
        })
        .finally(() => {
          if (reqId === filterReqRef.current) setFiltering(false);
        });
    }
  }, [isLoggedIn, withKnownScores, markProfileEdited, accountKey]);

  const queue = useMemo(
    () => jobs.filter((j) => j.status === "new"),
    [jobs],
  );

  // Summary of the PROFILE's preference tags (independent of the toggle) —
  // null when the profile has none. UI shows toggle + captions from this.
  const prefFilterSummary = useMemo(
    () => prefFilterSummaryText(derivePrefFilterParams(profile)),
    [profile],
  );

  const activeFilterCount = useMemo(
    () => countActiveFilters(jobFilters),
    [jobFilters],
  );

  const metrics = useMemo(() => {
    const count = (s: SwipeJobStatus) =>
      jobs.filter((j) => j.status === s).length;
    const scores = jobs.map((j) => swipeJobScore(j));
    return {
      total: jobs.length,
      reviewed: jobs.filter((j) => j.status !== "new").length,
      interested: count("interested"),
      skipped: count("skipped"),
      saved: count("saved"),
      applied: count("applied"),
      averageScore: scores.length
        ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2))
        : 0,
      recommended: jobs.filter((j) => swipeJobScore(j) >= RECOMMEND_THRESHOLD)
        .length,
    };
  }, [jobs]);

  const value: SwipeStore = {
    jobs,
    profile,
    notes,
    hydrated,
    isLoggedIn,
    error,
    pipelineError,
    scoring,
    scoringJobIds,
    jobFilters,
    activeFilterCount,
    filtering,
    usePreferenceFilters,
    prefFilterSummary,
    setUsePreferenceFilters,
    queue,
    decide,
    setStatus,
    setNotes,
    markApplied,
    updateProfile,
    updateJobFilters,
    loadFilteredJobs,
    clearJobFilters,
    scoreNextJobs,
    scoreOneJob,
    clearProfileAndSignOut,
    reset,
    metrics,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSwipeStore(): SwipeStore {
  const ctx = useContext(Ctx);
  if (!ctx)
    throw new Error("useSwipeStore must be used within a SwipeStoreProvider");
  return ctx;
}

/** Like useSwipeStore, but returns null outside a provider (landing page). */
export function useSwipeStoreOptional(): SwipeStore | null {
  return useContext(Ctx);
}
