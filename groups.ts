// The person's own groups of today's pull requests, kept in the panel's store. There are none
// until they add one, and every repository outside a group is a row of its own.

export const GROUPS_KEY = "groups";

export type Group = {
  name: string;
  /** Patterns apart by spaces or commas; see `matches`. */
  match: string;
  /** Keep only what the person merged: their own pull requests and bots', merged by them. */
  onlyMine: boolean;
};

export type Grouped = {
  repo: string;
  state: string;
  author: string;
  authorBot?: boolean;
  mergedBy?: string;
};

export type Row<T> = {
  id: string;
  label: string;
  /** The repository whose rows leave out its name, or "". */
  main: string;
  /** The person's group, or null for a single repository. */
  group: Group | null;
  prs: T[];
};

export function asGroups(value: unknown): Group[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (g): g is Group => typeof g?.name === "string" && typeof g.match === "string" && typeof g.onlyMine === "boolean",
  );
}

/** What is saved from the editor's rows: a row without a pattern matches nothing, so it goes. */
export function cleaned(draft: Group[]): Group[] {
  return draft
    .map((g) => ({ name: g.name.trim() || g.match.trim(), match: g.match.trim(), onlyMine: g.onlyMine }))
    .filter((g) => g.match !== "");
}

/**
 * Whether one of the patterns names the repository "owner/name". A pattern with a slash is
 * held against both parts; one without against the owner or the name alone. `*` stands for
 * any run of characters. Case does not count, as on GitHub.
 */
export function matches(patterns: string, repo: string): boolean {
  const full = repo.toLowerCase();
  const [owner = "", name = ""] = full.split("/");
  return patterns
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((pattern) => {
      const whole = new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
      return pattern.includes("/") ? whole.test(full) : whole.test(owner) || whole.test(name);
    });
}

/** The first group that takes the repository. */
export const groupOf = (groups: Group[], repo: string) => groups.find((g) => matches(g.match, repo));

function kept(group: Group, pr: Grouped, logins: string[]) {
  if (!group.onlyMine) return true;
  const mine = (login?: string) => login !== undefined && logins.includes(login);
  return pr.state === "merged" && mine(pr.mergedBy) && (mine(pr.author) || pr.authorBot === true);
}

/** The pull requests by the row they draw in; `logins` are the person's own accounts. */
export function rows<T extends Grouped>(groups: Group[], prs: T[], logins: string[]): Row<T>[] {
  const byId = new Map<string, Row<T>>();
  for (const pr of prs) {
    const group = groupOf(groups, pr.repo) ?? null;
    if (group && !kept(group, pr, logins)) continue;
    const id = group ? `group:${groups.indexOf(group)}` : pr.repo;
    const row = byId.get(id) ?? { id, label: group?.name ?? pr.repo.split("/")[1] ?? pr.repo, main: group ? "" : pr.repo, group, prs: [] };
    if (group && pr.repo.split("/")[1]?.toLowerCase() === group.name.toLowerCase()) row.main = pr.repo;
    row.prs.push(pr);
    byId.set(id, row);
  }
  const list = [...byId.values()];
  // Two repositories of one name keep their owners, so they stay apart.
  const single = list.filter((r) => !r.group);
  const names = single.map((r) => r.label);
  for (const row of single) if (names.indexOf(row.label) !== names.lastIndexOf(row.label)) row.label = row.id;
  return list;
}
