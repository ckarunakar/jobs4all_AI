/**
 * Read-only jobs repository. SERVER-SIDE ONLY.
 * --------------------------------------------------------------------------
 * Reads scraped jobs from the single table ITJC_SCRAPPER.dbo.temp_tbl_Scrap_jobs
 * (descriptions are inline — no join) and maps rows to `JobListing`. The natural
 * key is `job_reference` (unique). Filtering (job type / city / recency / skill
 * / sort) happens here in SQL with parameterized WHERE clauses — never in React.
 * No user input is ever concatenated into SQL; the table name and ORDER BY come
 * from fixed, allowlisted strings only.
 *
 * The feed is IT-only: the scraper table also carries non-IT postings (~89% of
 * rows), which `IsIT`/`ITScore` separate — see MIN_IT_SCORE. Every feed query
 * gates on it. Lookups of a specific job (fetchJobById, fetchTrackedJobListings)
 * do NOT — a job already in someone's pipeline must still resolve.
 */

import "server-only";
import { getPool, sql } from "./sqlServer";
import { stripHtml } from "@/lib/utils/text";
import { classifyJobType, JOB_TYPE_CATEGORIES } from "@/lib/jobs/jobTypes";
import type { JobFilters, JobListing } from "@/types/jobListing";
import {
  cityLabel,
  normalizeCityQuery,
  type CityOption,
} from "@/lib/jobs/cityOption";

const JOBS_TABLE = "ITJC_SCRAPPER.dbo.temp_tbl_Scrap_jobs";

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 100;

/**
 * IT-only feed threshold. The scraper's own `IsIT` flag is exactly
 * `ITScore >= 3`, and that last point is where the noise lives: "Membership
 * Sales Specialist", "Director - Interior Design" and "Plant Health Care
 * Technician / Stump Grinder" all score exactly 3. Requiring 4 drops those
 * 3,607 borderline rows (22,606 -> 18,999 jobs) while losing only 4 of the
 * 5,766 postings whose title says software engineer / developer / data
 * scientist / devops. Measured against the live table 2026-09-17.
 *
 * Lower this to 3 to fall back to the scraper's own definition.
 */
const MIN_IT_SCORE = 4;

/**
 * Fixed predicate restricting a query to IT postings. Both halves are
 * deliberate: `IsIT` keeps us aligned with the scraper if it ever redefines
 * the flag, `ITScore` applies our stricter bar. Contains no user input.
 */
const IT_ONLY = `IsIT = 1 AND ITScore >= ${MIN_IT_SCORE}`;

function toIso(v: unknown): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

function str(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s || undefined;
}

/** Escape LIKE metacharacters in user text (used with ESCAPE '\').
 *  Order matters: the escape char itself must be escaped first. */
function escapeLike(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .replace(/\[/g, "\\[");
}

/** Anything NOT part of a skill token ("java" ≠ "javascript"/"java8";
 *  "c++", "c#", ".net", "node.js" match whole). */
const SKILL_BOUNDARY = "[^a-z0-9+#.]";

/** Whole-word LIKE pattern for one skill, built in Node and bound whole. */
function skillPattern(skill: string): string {
  return `%${SKILL_BOUNDARY}${escapeLike(skill)}${SKILL_BOUNDARY}%`;
}

/** Plain contains LIKE pattern (no word boundaries) — for location tags. */
function containsPattern(text: string): string {
  return `%${escapeLike(text)}%`;
}

interface RawRow {
  id?: unknown; // job_reference
  title?: unknown;
  company?: unknown;
  city?: unknown;
  state?: unknown;
  zip?: unknown;
  country?: unknown;
  locationRaw?: unknown; // the pre-formatted Location column
  url?: unknown;
  jobType?: unknown;
  postedAt?: unknown;
  isRemote?: unknown;
  category?: unknown;
  description?: unknown;
}

function mapRow(row: RawRow): JobListing | null {
  const id = str(row.id);
  const title = str(row.title);
  // A listing needs its key (job_reference) and a title.
  if (!id || !title) return null;

  const city = str(row.city);
  const state = str(row.state);
  const zip = str(row.zip);
  const cityState = [city, state].filter(Boolean).join(", ");
  const built = cityState ? cityState + (zip ? ` ${zip}` : "") : zip;
  // Prefer City/State/Zip; fall back to the raw Location column.
  const location = built || str(row.locationRaw) || "Location not specified";

  // Description is inline on this table (HTML-stripped, never null).
  const description = stripHtml(str(row.description)) || "";

  return {
    id,
    jobReference: id,
    title,
    company: str(row.company) || "Unknown Company",
    location,
    city,
    state,
    zip,
    country: str(row.country),
    isRemote: row.isRemote == null ? undefined : Number(row.isRemote) === 1,
    category: str(row.category),
    url: str(row.url),
    jobType: str(row.jobType),
    postedAt: toIso(row.postedAt),
    description,
    source: "sql-server",
  };
}

/** Column list shared by the list + by-id queries (aliased to RawRow keys). */
const SELECT_COLUMNS = `
  job_reference AS id,
  Title         AS title,
  company       AS company,
  city          AS city,
  state         AS state,
  zip           AS zip,
  country       AS country,
  Location      AS locationRaw,
  url           AS url,
  job_type      AS jobType,
  posted_at     AS postedAt,
  Isremote      AS isRemote,
  category      AS category,
  description   AS description`;

/**
 * Run the read-only, filtered query and return normalized listings. When
 * `loginUserId` is given, jobs the user has already seen are excluded in SQL
 * (NOT EXISTS) — never pulled into Node.
 */
export async function fetchJobListings(
  filters: JobFilters = {},
  loginUserId?: number,
): Promise<JobListing[]> {
  const limit = Math.min(
    Math.max(Math.trunc(filters.limit ?? DEFAULT_LIMIT), 1),
    MAX_LIMIT,
  );

  const pool = await getPool();
  const request = pool.request();
  request.input("limit", sql.Int, limit);

  const where: string[] = ["Title IS NOT NULL", IT_ONLY];

  if (filters.search) {
    request.input("search", sql.NVarChar, `%${filters.search}%`);
    where.push("(Title LIKE @search OR company LIKE @search)");
  }
  if (filters.state) {
    request.input("state", sql.NVarChar, filters.state);
    where.push("state = @state");
  }
  if (filters.city) {
    request.input("city", sql.NVarChar, filters.city);
    where.push("city = @city");
  }
  // Job type is a normalized category (e.g. "Full-time"); expand it to every
  // raw variant that classifies into it, then match with an IN list.
  if (filters.jobType) {
    if (filters.jobType === "Not specified") {
      where.push("(job_type IS NULL OR LTRIM(RTRIM(job_type)) = '')");
    } else {
      const distinct = await pool.request().query<{ job_type: string }>(
        `SELECT DISTINCT job_type FROM ${JOBS_TABLE}
          WHERE ${IT_ONLY}
            AND job_type IS NOT NULL AND LTRIM(RTRIM(job_type)) <> ''`,
      );
      const variants = distinct.recordset
        .map((r) => String(r.job_type))
        .filter((v) => classifyJobType(v) === filters.jobType);
      if (variants.length === 0) {
        where.push("1 = 0"); // unknown category → no matches
      } else {
        variants.forEach((v, i) => request.input(`jt${i}`, sql.NVarChar, v));
        where.push(
          `job_type IN (${variants.map((_, i) => `@jt${i}`).join(", ")})`,
        );
      }
    }
  }

  // Skill keywords: whole-word match against the DESCRIPTION only (ALL-match).
  // A skill counts only when the posting spells it out in its own text — the
  // title is not matchable, so a "Java Developer" whose description never says
  // Java no longer qualifies, and neither does "Medical Assistant Registered /
  // MA-R" for the skill "r". Every selected skill must appear, so the clauses
  // AND together (the group still ANDs with all other active filters).
  // The full pattern (boundary classes included) is built in Node and bound
  // as one parameter; the haystack is space-padded so boundaries work at the
  // start/end of the text.
  const skills = (filters.skills ?? []).filter(Boolean);
  if (skills.length > 0) {
    const clauses = skills.map((s, i) => {
      request.input(`skill${i}`, sql.NVarChar, skillPattern(s));
      return `(' ' + ISNULL(description, '') + ' ') LIKE @skill${i} ESCAPE '\\'`;
    });
    where.push(`(${clauses.join(" AND ")})`);
  }

  // Preference baseline (2026-09-04 spec): three independent OR-groups,
  // ANDed with each other and with every manual filter. Kept separate from
  // the manual skills group so a preference tag can never satisfy a manual
  // skill filter.
  const prefTech = (filters.prefTech ?? []).filter(Boolean);
  if (prefTech.length > 0) {
    const clauses = prefTech.map((t, i) => {
      request.input(`prefTech${i}`, sql.NVarChar, skillPattern(t));
      return `(' ' + Title + ' ' + ISNULL(description, '') + ' ') LIKE @prefTech${i} ESCAPE '\\'`;
    });
    where.push(`(${clauses.join(" OR ")})`);
  }

  // Role/target-role keywords: whole-word/phrase against the title only.
  const prefRoles = (filters.prefRoles ?? []).filter(Boolean);
  if (prefRoles.length > 0) {
    const clauses = prefRoles.map((r, i) => {
      request.input(`prefRole${i}`, sql.NVarChar, skillPattern(r));
      return `(' ' + Title + ' ') LIKE @prefRole${i} ESCAPE '\\'`;
    });
    where.push(`(${clauses.join(" OR ")})`);
  }

  // Location tags: contains-match on the location columns; a tag containing
  // "remote" also accepts flagged-remote rows.
  const prefLocations = (filters.prefLocations ?? []).filter(Boolean);
  if (prefLocations.length > 0) {
    const clauses = prefLocations.map((tag, i) => {
      request.input(`prefLoc${i}`, sql.NVarChar, containsPattern(tag));
      const cols = `(city LIKE @prefLoc${i} ESCAPE '\\' OR state LIKE @prefLoc${i} ESCAPE '\\' OR Location LIKE @prefLoc${i} ESCAPE '\\')`;
      return /remote/i.test(tag) ? `(${cols} OR Isremote = 1)` : cols;
    });
    where.push(`(${clauses.join(" OR ")})`);
  }

  // Recency: posted_at within the past N days (1 = past 24h). Nulls excluded
  // when a recency filter is active. The datepart keyword is fixed; only the
  // numeric window is bound.
  if (filters.postedWithinDays === 1) {
    where.push(
      "posted_at IS NOT NULL AND posted_at >= DATEADD(hour, -24, GETUTCDATE())",
    );
  } else if (
    filters.postedWithinDays === 7 ||
    filters.postedWithinDays === 30
  ) {
    request.input("postedDays", sql.Int, filters.postedWithinDays);
    where.push(
      "posted_at IS NOT NULL AND posted_at >= DATEADD(day, -@postedDays, GETUTCDATE())",
    );
  }

  // Exclude jobs this user has already swiped/reviewed (persistent, SQL-side).
  if (loginUserId != null) {
    request.input("loginUserId", sql.Int, loginUserId);
    where.push(
      `NOT EXISTS (
         SELECT 1 FROM ITJC_SCRAPPER.dbo.user_job_seen s
         WHERE s.LoginUserID = @loginUserId
           AND s.JobReference = job_reference
           AND s.SourceTable = 'temp_tbl_Scrap_jobs'
       )`,
    );
  }

  // ORDER BY is an allowlisted string (never user input):
  //  - newest  → posted_at DESC
  //  - default → diverse company round-robin (random pick per company)
  const orderBy =
    filters.sort === "newest" ? "posted_at DESC" : "companyRank, NEWID()";

  const query = `
    WITH filtered AS (
      SELECT
        job_reference, Title, company, city, state, zip, country, Location, url,
        job_type, posted_at, Isremote, category, description,
        ROW_NUMBER() OVER (PARTITION BY company ORDER BY NEWID()) AS companyRank
      FROM ${JOBS_TABLE}
      WHERE ${where.join(" AND ")}
    )
    SELECT TOP (@limit) ${SELECT_COLUMNS}
    FROM filtered
    ORDER BY ${orderBy}`;

  const result = await request.query<RawRow>(query);
  const rows: RawRow[] = Array.from(result.recordset);
  return rows.map(mapRow).filter((j): j is JobListing => j !== null);
}

/** Cap on typed city search text: escaping can double it and the bound parameter holds 200. */
const MAX_CITY_SEARCH_LEN = 80;

/** Popular city + state pairs surfaced first in the filter panel (before the user types). */
const POPULAR_CITIES: CityOption[] = [
  { city: "San Francisco", state: "CA" },
  { city: "New York", state: "NY" },
  { city: "Chicago", state: "IL" },
  { city: "Boston", state: "MA" },
  { city: "Seattle", state: "WA" },
  { city: "Austin", state: "TX" },
  { city: "Atlanta", state: "GA" },
  { city: "Los Angeles", state: "CA" },
  { city: "Washington", state: "DC" },
  { city: "Dallas", state: "TX" },
];

export interface FilterOptions {
  /** Popular { city, state } pairs that actually exist in the data (shown first, in order). */
  commonCities: CityOption[];
  /** { city, state } autocomplete matches for `citySearch` (empty when no search); only rows with a state are offered. */
  cities: CityOption[];
  /** Distinct job_type values. */
  jobTypes: string[];
}

/**
 * Options for the filter panel: distinct job types, the popular-city shortlist
 * (filtered to pairs present in the data), and — when `citySearch` is given —
 * up to 20 matching { city, state } suggestions. All parameterized.
 */
export async function fetchFilterOptions(
  citySearch?: string,
): Promise<FilterOptions> {
  const pool = await getPool();

  // Distinct raw job types → clean categories that are actually present.
  const jobTypesRes = await pool.request().query<{ job_type: string }>(
    `SELECT DISTINCT job_type
       FROM ${JOBS_TABLE}
      WHERE ${IT_ONLY}
        AND job_type IS NOT NULL AND LTRIM(RTRIM(job_type)) <> ''`,
  );
  const presentCategories = new Set(
    jobTypesRes.recordset.map((r) => classifyJobType(r.job_type)),
  );
  const jobTypes = JOB_TYPE_CATEGORIES.filter((c) =>
    presentCategories.has(c),
  );

  // Which popular pairs exist in the data (bound params, fixed placeholders).
  const commonReq = pool.request();
  POPULAR_CITIES.forEach((c, i) =>
    commonReq.input(`c${i}`, sql.NVarChar(200), c.city),
  );
  const placeholders = POPULAR_CITIES.map((_, i) => `@c${i}`).join(", ");
  const commonRes = await commonReq.query<{
    city: string;
    state: string | null;
  }>(
    `SELECT DISTINCT city, state FROM ${JOBS_TABLE}
      WHERE ${IT_ONLY} AND city IN (${placeholders})`,
  );
  const present = new Set(commonRes.recordset.map((r) => cityLabel(r)));
  const commonCities = POPULAR_CITIES.filter((c) => present.has(cityLabel(c)));

  // City autocomplete (typed text matches "City, ST" or "City ST"), capped.
  const cities: CityOption[] = [];
  const trimmedSearch = citySearch?.trim().slice(0, MAX_CITY_SEARCH_LEN);
  const q = trimmedSearch ? normalizeCityQuery(trimmedSearch) : "";
  if (q) {
    const cityRes = await pool
      .request()
      .input("q", sql.NVarChar(200), containsPattern(q))
      .query<{ city: string; state: string }>(
        `SELECT DISTINCT TOP 20 city, state
           FROM ${JOBS_TABLE}
          WHERE ${IT_ONLY}
            AND city  IS NOT NULL AND LTRIM(RTRIM(city))  <> ''
            AND state IS NOT NULL AND LTRIM(RTRIM(state)) <> ''
            AND (CONCAT(LTRIM(RTRIM(city)), ', ', LTRIM(RTRIM(state))) LIKE @q ESCAPE '\\'
              OR CONCAT(LTRIM(RTRIM(city)), ' ',  LTRIM(RTRIM(state))) LIKE @q ESCAPE '\\')
          ORDER BY city, state`,
      );
    const seen = new Set<string>();
    for (const r of cityRes.recordset) {
      const o = { city: String(r.city).trim(), state: String(r.state).trim() };
      const label = cityLabel(o);
      if (seen.has(label)) continue;
      seen.add(label);
      cities.push(o);
    }
  }

  return { commonCities, cities, jobTypes };
}

/** Fetch a single job by its job_reference (parameterized). */
export async function fetchJobById(id: string): Promise<JobListing | null> {
  const pool = await getPool();
  const result = await pool
    .request()
    .input("id", sql.VarChar(200), id)
    .query<RawRow>(
      `SELECT TOP 1 ${SELECT_COLUMNS}
       FROM ${JOBS_TABLE}
       WHERE job_reference = @id`,
    );

  const row = result.recordset?.[0];
  return row ? mapRow(row) : null;
}

/** A tracked (pipeline) job: live listing when the scraper still has it,
 *  else rebuilt from the snapshot captured at write time. */
export interface TrackedJobListing {
  listing: JobListing;
  status: string;
  notes: string | null;
}

/**
 * The user's pipeline: seen rows with a status, newest-updated first, capped
 * at 500, LEFT JOINed to the live jobs table. Rows whose job vanished from
 * the scraper table fall back to the snapshot (empty description).
 */
export async function fetchTrackedJobListings(
  loginUserId: number,
): Promise<TrackedJobListing[]> {
  const pool = await getPool();
  const result = await pool
    .request()
    .input("loginUserId", sql.Int, loginUserId)
    .query<RawRow & {
      seenJobReference?: unknown;
      seenStatus?: unknown;
      seenNotes?: unknown;
      snapTitle?: unknown;
      snapCompany?: unknown;
      snapLocation?: unknown;
      snapUrl?: unknown;
    }>(
      `SELECT TOP 500
         s.JobReference  AS seenJobReference,
         s.LastAction    AS seenStatus,
         s.Notes         AS seenNotes,
         s.JobTitle      AS snapTitle,
         s.JobCompany    AS snapCompany,
         s.JobLocation   AS snapLocation,
         s.JobUrl        AS snapUrl,
         j.job_reference AS id,
         j.Title         AS title,
         j.company       AS company,
         j.city          AS city,
         j.state         AS state,
         j.zip           AS zip,
         j.country       AS country,
         j.Location      AS locationRaw,
         j.url           AS url,
         j.job_type      AS jobType,
         j.posted_at     AS postedAt,
         j.Isremote      AS isRemote,
         j.category      AS category,
         j.description   AS description
       FROM ITJC_SCRAPPER.dbo.user_job_seen s
       LEFT JOIN ${JOBS_TABLE} j ON j.job_reference = s.JobReference
       WHERE s.LoginUserID = @loginUserId
         AND s.SourceTable = 'temp_tbl_Scrap_jobs'
         AND s.LastAction IS NOT NULL
       ORDER BY s.UpdatedAt DESC`,
    );

  const out: TrackedJobListing[] = [];
  for (const row of Array.from(result.recordset)) {
    const status = str(row.seenStatus);
    const reference = str(row.seenJobReference);
    if (!status || !reference) continue;
    // Live row when the join hit (mapRow needs id + title); snapshot fallback.
    const listing: JobListing = mapRow(row) ?? {
      id: reference,
      jobReference: reference,
      title: str(row.snapTitle) ?? "(no longer listed)",
      company: str(row.snapCompany) ?? "Unknown Company",
      location: str(row.snapLocation) ?? "Location not specified",
      url: str(row.snapUrl),
      description: "",
      source: "sql-server",
    };
    out.push({ listing, status, notes: str(row.seenNotes) ?? null });
  }
  return out;
}
