import { asGroups, groupOf, GROUPS_KEY } from "./groups";
import { githubLogins } from "./year";

// Every pull request opened or merged today (local day) in the repositories of the owners
// each connected GitHub account owns or belongs to, plus that account's own pull requests
// elsewhere. Written to the store as "snapshot"; the panel groups it.

const MAX_PAGES = 10;
const OWNERS_TTL_MS = 6 * 60 * 60 * 1000;

type Answer = { status?: number; ok?: boolean; body?: any; nextPath?: string | null };
type Read = (path: string) => Promise<Answer | null>;

// The integration answers JSON, sometimes followed by a help line; take the first value.
function firstJson(text: string): any {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// One account's read, through `ref`, its connection's own reference.
async function read(context: any, login: string, ref: string, path: string): Promise<Answer | null> {
  const answer = await context.integrations.call(ref, "read", { path });
  if (answer.refused) {
    context.log(`${login}: read ${answer.refused}: ${String(answer.text).slice(0, 160)}`);
    return null;
  }
  const parsed = firstJson(String(answer.text ?? ""));
  if (!parsed || typeof parsed !== "object") {
    context.log(`${login}: answer not understood`);
    return null;
  }
  // A wrapped answer carries status and body; a bare one is the body itself.
  const wrapped = "body" in parsed && ("status" in parsed || "ok" in parsed);
  const result: Answer = wrapped ? parsed : { status: 200, ok: true, body: parsed, nextPath: null };
  if (result.ok === false || (typeof result.status === "number" && result.status >= 400)) {
    context.log(`${login}: read ${path.split("?")[0]}: status ${result.status}`);
    return null;
  }
  return result;
}

type Owners = { at: number; owners: string[] };

async function owners(context: any, login: string, read: Read): Promise<string[] | null> {
  const key = `owners:${login}`;
  const kept = (await context.db.get(key)) as Owners | null;
  if (kept && Date.now() - kept.at < OWNERS_TTL_MS) return kept.owners;
  const set = new Set<string>([login]);
  // Collaborator repositories count too: an organization can show its repositories to the
  // sign-in without showing its membership. An owner with only archived repositories is left out.
  let path: string | null = "/user/repos?affiliation=owner,collaborator,organization_member&per_page=100";
  let pages = 0;
  while (path && pages < 5) {
    const page = await read(path);
    if (!page || !Array.isArray(page.body)) return kept?.owners ?? null;
    pages += 1;
    for (const repo of page.body) {
      const owner = repo?.owner?.login;
      if (typeof owner === "string" && owner && !repo.archived) set.add(owner);
    }
    path = page.nextPath ?? null;
  }
  const fresh: Owners = { at: Date.now(), owners: [...set].sort() };
  await context.db.set(key, fresh);
  context.log(`${login}: owners ${fresh.owners.join(", ")}`);
  return fresh.owners;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}
function localDay(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function localMidnightStamp(d: Date) {
  const mid = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const off = -mid.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${localDay(mid)}T00:00:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

async function search(read: Read, q: string): Promise<{ items: any[]; incomplete: boolean } | null> {
  const items: any[] = [];
  let incomplete = false;
  let total = 0;
  let path: string | null = `/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=100`;
  let pages = 0;
  while (path && pages < MAX_PAGES) {
    const page = await read(path);
    if (!page || !Array.isArray(page.body?.items)) return null;
    pages += 1;
    total = Number(page.body.total_count ?? total);
    if (page.body.incomplete_results) incomplete = true;
    items.push(...page.body.items);
    path = items.length >= total ? null : page.nextPath ?? null;
  }
  if (items.length < total) incomplete = true;
  return { items, incomplete };
}

export type Pr = {
  account: string; // the account it was read with
  repo: string; // owner/name
  number: number;
  title: string;
  url: string;
  state: "merged" | "open" | "draft" | "closed";
  author: string;
  authorBot: boolean;
  mergedBy: string; // who merged it, from the pull request itself; "" while not read
  labels: string[];
  additions: number | null; // null while the pull request itself is not read
  deletions: number | null;
  changedFiles: number | null;
  updatedAt: string;
  createdAt: string;
  mergedAt: string;
  closedAt: string;
  at: string; // the newest of today's events, for ordering
};

function toPr(item: any, account: string): Pr | null {
  const url = typeof item?.html_url === "string" ? item.html_url : "";
  const repo = typeof item?.repository_url === "string" ? item.repository_url.split("/repos/")[1] ?? "" : "";
  if (!url || !repo || !item.pull_request) return null;
  const mergedAt = item.pull_request.merged_at ?? "";
  const state: Pr["state"] = mergedAt ? "merged" : item.state === "closed" ? "closed" : item.draft ? "draft" : "open";
  const createdAt = item.created_at ?? "";
  const closedAt = item.closed_at ?? "";
  return {
    account,
    repo,
    number: Number(item.number ?? 0),
    title: String(item.title ?? ""),
    url,
    state,
    author: String(item.user?.login ?? ""),
    authorBot: item.user?.type === "Bot",
    mergedBy: "",
    labels: Array.isArray(item.labels)
      ? item.labels.map((l: any) => (typeof l === "string" ? l : String(l?.name ?? ""))).filter(Boolean)
      : [],
    additions: null,
    deletions: null,
    changedFiles: null,
    updatedAt: String(item.updated_at ?? ""),
    createdAt,
    mergedAt,
    closedAt,
    at: "",
  };
}

// Search does not say who merged a pull request or how big it is, so each one is read once
// from the pull request itself and kept until it changes (its updated_at moves). That is the
// row's detail and may wait for the next run. Who merged may not wait in a group that keeps
// only what the person merged.
const DETAILS_VERSION = 1;
type Detail = { updatedAt: string; mergedBy: string; additions: number; deletions: number; changedFiles: number };
type Details = { version: number; day: string; by: Record<string, Detail> };

async function fillDetails(context: any, login: string, read: Read, prs: Pr[], day: string): Promise<boolean> {
  const key = `details:${login}`;
  const kept = (await context.db.get(key)) as Details | null;
  const fresh = kept && kept.version === DETAILS_VERSION && kept.day === day && kept.by;
  const by: Record<string, Detail> = fresh ? { ...kept.by } : {};
  const groups = asGroups(await context.db.get(GROUPS_KEY));
  const required = (pr: Pr) => pr.state === "merged" && groupOf(groups, pr.repo)?.onlyMine === true;
  let looked = 0;
  let stopped = false;
  // Required ones first, so a failure later leaves only details missing.
  for (const pr of [...prs.filter(required), ...prs.filter((pr) => !required(pr))]) {
    let detail = by[pr.url];
    if ((!detail || detail.updatedAt !== pr.updatedAt) && !stopped) {
      const answer = await read(`/repos/${pr.repo}/pulls/${pr.number}`);
      if (answer && answer.body && typeof answer.body === "object") {
        const b = answer.body;
        const merger = b.merged_by?.login;
        detail = {
          updatedAt: pr.updatedAt,
          mergedBy: typeof merger === "string" ? merger : "",
          additions: Number(b.additions ?? 0),
          deletions: Number(b.deletions ?? 0),
          changedFiles: Number(b.changed_files ?? 0),
        };
        by[pr.url] = detail;
        looked += 1;
      } else if (required(pr)) {
        return false;
      } else {
        stopped = true;
      }
    }
    if (!detail) continue;
    pr.mergedBy = detail.mergedBy;
    pr.additions = detail.additions;
    pr.deletions = detail.deletions;
    pr.changedFiles = detail.changedFiles;
  }
  // Keep only today's pull requests.
  const today = new Set(prs.map((pr) => pr.url));
  for (const url of Object.keys(by)) if (!today.has(url)) delete by[url];
  if (looked > 0 || !fresh) await context.db.set(key, { version: DETAILS_VERSION, day, by });
  if (stopped) context.log(`${login}: some details not read this time; the next run reads them`);
  return true;
}

type Day = { prs: Pr[]; incomplete: boolean };

/** One account's pull requests of the day, or null when they could not be read. */
async function readDay(context: any, login: string, ref: string, now: Date): Promise<Day | null> {
  const get: Read = (path) => read(context, login, ref, path);
  const own = await owners(context, login, get);
  if (!own) return null;
  const since = localMidnightStamp(now);
  const sinceMs = Date.parse(since);
  const mine = await search(get, `is:pr ${own.map((o) => `user:${o}`).join(" ")} updated:>=${since}`);
  if (!mine) return null;
  const away = own.map((o) => `-user:${o}`).join(" ");
  const elsewhere = await search(get, `is:pr author:${login} ${away} updated:>=${since}`);
  if (!elsewhere) return null;

  const prs: Pr[] = [];
  for (const item of [...mine.items, ...elsewhere.items]) {
    const pr = toPr(item, login);
    if (!pr) continue;
    const created = Date.parse(pr.createdAt) >= sinceMs;
    const merged = pr.mergedAt !== "" && Date.parse(pr.mergedAt) >= sinceMs;
    if (!created && !merged) continue;
    pr.at = merged ? pr.mergedAt : pr.createdAt;
    prs.push(pr);
  }
  if (!(await fillDetails(context, login, get, prs, localDay(now)))) {
    context.log(`${login}: who merged was not read this time`);
    return null;
  }
  return { prs, incomplete: mine.incomplete || elsewhere.incomplete };
}

type Account = { login: string; readAt: string; incomplete: boolean }; // readAt "" when never read
type Snapshot = { day: string; accounts: Account[]; prs: Pr[] };

// An account that could not be read keeps what it had today, with the time it was read, and
// the others go on. The snapshot is written even when nothing was read, so a folded header
// does not go on showing old counts as if they were fresh.
async function readAll(context: any): Promise<void> {
  const now = new Date();
  const day = localDay(now);
  const last = (await context.db.get("snapshot")) as Snapshot | null;
  const connected: any[] = await context.integrations.list();
  const accounts: Account[] = [];
  const byUrl = new Map<string, Pr>();
  const said: string[] = [];
  for (const login of githubLogins(connected)) {
    const ref = connected.find((entry) => entry?.kind === "github" && entry.account === login)?.connection;
    let got: Day | null = null;
    try {
      if (ref) got = await readDay(context, login, ref, now);
      else context.log(`${login}: no such GitHub account is connected`);
    } catch (error) {
      context.log(`${login}: ${String(error).slice(0, 160)}`);
    }
    const before = last?.accounts?.find((a) => a.login === login);
    const kept = last?.day === day ? last.prs.filter((pr) => pr.account === login) : [];
    accounts.push(
      got
        ? { login, readAt: now.toISOString(), incomplete: got.incomplete }
        : { login, readAt: before?.readAt ?? "", incomplete: before?.incomplete ?? false },
    );
    for (const pr of got?.prs ?? kept) if (!byUrl.has(pr.url)) byUrl.set(pr.url, pr);
    said.push(`${login} ${got ? got.prs.length : "not read"}`);
  }
  const prs = [...byUrl.values()].sort((a, b) => b.at.localeCompare(a.at));
  await context.db.set("snapshot", { day, accounts, prs });
  for (const key of ["mergedBy", "owners", "details", "failedAt"]) await context.db.delete(key); // earlier versions' keys
  context.log(`snapshot: ${prs.length} pull requests today (${said.join(", ")})`);
}

// A read begun this recently is kept: a little under the page's five minutes, so its own timer
// never skips a turn.
const FRESH_MS = 4 * 60 * 1000;
const TRIED_KEY = "todayTried";

// Two asks while one read runs share it.
let running: Promise<void> | null = null;

/** A page asks as it opens and every five minutes after. The app ends a folded panel's page and
 *  opens it again after a write here, so when the last read began is kept in the store: a time
 *  held by the page would be forgotten, and each new page would read GitHub again. */
export async function refreshToday(context: any): Promise<void> {
  running ??= (async () => {
    const now = new Date();
    const tried = (await context.db.get(TRIED_KEY)) as { at: number; day: string } | null;
    if (tried && now.getTime() - tried.at < FRESH_MS && tried.day === localDay(now)) return;
    await context.db.set(TRIED_KEY, { at: now.getTime(), day: localDay(now) });
    await readAll(context);
  })().finally(() => {
    running = null;
  });
  return running;
}
