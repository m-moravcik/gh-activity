// Counts each account's contributions by local day for the last 53 weeks, which hold the
// calendar year the panel shows: commits, and
// opened pull requests and issues, as GitHub's own calendar does. The calendar itself is not
// in GitHub's REST API, and its public page leaves private work out, so the days are counted
// with searches made as each account. A search is asked only for its total, never its items.

import { refreshToday } from "./today";
import { ACCOUNTS_KEY, addDays, asYear, dayOf, firstDay, githubLogins, midnight, yearKey, type Year } from "./year";

// GitHub allows an account 30 searches a minute, and today's pull requests use the same ones.
const SPARE_SEARCHES = 6;
// Asked faster than this, or right after it said no, GitHub answers 403 for a while.
const PACE_MS = 2300;
const REFUSED_MS = 65_000;
// The first read of the year goes back this many days at a time and keeps each part.
const PART_DAYS = 14;
// Work merged today can carry an older date, so once a day the last two weeks are read again.
const DEEP_DAYS = 14;
// A page asks as it opens; a read this recent is kept and not asked again.
const FRESH_MS = 9 * 60 * 1000;

const KINDS = [
  { search: "commits", date: "author-date" },
  { search: "issues", date: "created" }, // pull requests and issues
] as const;
type Kind = (typeof KINDS)[number];

// The answer is JSON, on one line or many, sometimes followed by a help line.
function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    const end = text.indexOf("\n}");
    return JSON.parse(end < 0 ? text.split("\n")[0] : text.slice(0, end + 2));
  }
}

const utc = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How many contributions of one kind a span of whole local days holds. */
type Count = (kind: Kind, first: string, last: string) => Promise<number>;

function counter(context: any, login: string, ref: string): Count {
  let next = 0;
  return async (kind, first, last) => {
    const end = new Date(midnight(last, 1).getTime() - 1000);
    const q = `author:${login} ${kind.date}:${utc(midnight(first))}..${utc(end)}`;
    const path = `/search/${kind.search}?q=${encodeURIComponent(q)}&per_page=1`;
    let why = "";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (next > Date.now()) await wait(next - Date.now());
      const answer = await context.integrations.call(ref, "read", { path });
      if (answer.refused) throw new Error(`read ${answer.refused}: ${String(answer.text).slice(0, 160)}`);
      const got = parse(String(answer.text ?? ""));
      const limited = got?.status === 403 || got?.status === 429;
      const spent = Number(got?.rateLimit?.remaining) <= SPARE_SEARCHES;
      next = Date.now() + (limited ? REFUSED_MS : PACE_MS);
      if (spent) next = Math.max(next, Date.parse(got.rateLimit.resetAt) + 1000 || 0);
      const total = got?.body?.total_count;
      // GitHub marks a count it did not finish; asked again, it usually does.
      if (typeof total === "number" && !got.body.incomplete_results) return total;
      why = typeof total === "number" ? "not finished by GitHub" : `status ${got?.status} ${String(got?.body?.message ?? "").slice(0, 120)}`;
      if (typeof total !== "number" && !limited) break;
    }
    throw new Error(`search ${kind.search} ${first}..${last}: ${why}`);
  };
}

/**
 * Adds a span's contributions to `into`, day by day. `total` is the span's own count: a span
 * is halved until it is one day or empty, and the second half is what the first leaves, so
 * only first halves are asked for.
 */
async function spread(count: Count, kind: Kind, first: string, last: string, total: number, into: Record<string, number>): Promise<void> {
  if (total <= 0) return;
  if (first === last) {
    into[first] = (into[first] ?? 0) + total;
    return;
  }
  const length = Math.round((midnight(last).getTime() - midnight(first).getTime()) / 86_400_000) + 1;
  const middle = addDays(first, Math.floor(length / 2) - 1);
  const left = Math.min(total, await count(kind, first, middle));
  await spread(count, kind, first, middle, left, into);
  await spread(count, kind, addDays(middle, 1), last, total - left, into);
}

async function readSpan(count: Count, first: string, last: string): Promise<Record<string, number>> {
  const days: Record<string, number> = {};
  for (const kind of KINDS) await spread(count, kind, first, last, await count(kind, first, last), days);
  return days;
}

/** The kept days without the span just read and those too old to keep, plus the span's own. */
function merged(kept: Record<string, number>, fresh: Record<string, number>, first: string, last: string, oldest: string) {
  const days: Record<string, number> = {};
  for (const [day, n] of Object.entries(kept)) if (day >= oldest && (day < first || day > last)) days[day] = n;
  return { ...days, ...fresh };
}

async function readAccount(context: any, login: string, ref: string): Promise<void> {
  const count = counter(context, login, ref);
  const key = yearKey(login);
  let year: Year = asYear(await context.db.get(key)) ?? { from: "", readAt: "", deepDay: "", days: {} };

  const now = new Date();
  const today = dayOf(now);
  const oldest = firstDay(today);
  if (!year.readAt || now.getTime() - Date.parse(year.readAt) > FRESH_MS) {
    // Yesterday again too, and every day since the last read when the app was off for longer.
    const deep = year.deepDay !== today;
    const since = year.readAt ? addDays(dayOf(new Date(year.readAt)), -1) : today;
    let first = [addDays(today, deep ? 1 - DEEP_DAYS : -1), since].sort()[0];
    if (first < oldest) first = oldest;
    const days = merged(year.days, await readSpan(count, first, today), first, today, oldest);
    const from = year.from && year.from < first ? year.from : first;
    year = { from, readAt: now.toISOString(), deepDay: today, days };
    await context.db.set(key, year);
  }

  // The first time, the rest of the year, newest part first. A restart goes on from `from`.
  while (year.from > oldest) {
    const last = addDays(year.from, -1);
    const start = addDays(year.from, -PART_DAYS);
    const first = start < oldest ? oldest : start;
    year = { ...year, from: first, days: merged(year.days, await readSpan(count, first, last), first, last, oldest) };
    await context.db.set(key, year);
    if (first === oldest) context.log(`${login}: the whole year is read, ${Object.values(year.days).reduce((a, b) => a + b, 0)} contributions`);
  }
}

async function readAll(context: any): Promise<void> {
  const connected: any[] = await context.integrations.list();
  const logins = githubLogins(connected);
  // The panel draws the accounts from here, so it knows which ones to show.
  await context.db.set(ACCOUNTS_KEY, logins);
  // Each account has its own search allowance, and one that fails leaves the others alone:
  // what it had stays, with the time it was read.
  await Promise.all(
    logins.map(async (login) => {
      try {
        const ref = connected.find((entry) => entry?.kind === "github" && entry.account === login)?.connection;
        if (!ref) throw new Error("no such GitHub account is connected");
        await readAccount(context, login, ref);
      } catch (error) {
        context.log(`${login}: ${String(error).slice(0, 200)}`);
      }
    }),
  );
}

// The timer and a page that just opened may ask at once; they share one read.
let running: Promise<void> | null = null;
function refresh(context: any): Promise<void> {
  running ??= readAll(context).finally(() => {
    running = null;
  });
  return running;
}

/**
 * The two reads the panel makes while it is open, against its own store and integrations.
 * Nothing runs when the panel is closed: each read starts when the panel asks for it.
 */
export function panelReads(store: any, integrations: any) {
  const context = { db: store, integrations, log: (line: string) => console.warn(line) };
  return { refresh: () => refresh(context), refreshToday: () => refreshToday(context) };
}
