// What server.ts keeps for each account and panel.tsx draws: contributions by local day.

/** The store key holding the logins of the GitHub accounts connected to this panel. */
export const ACCOUNTS_KEY = "accounts";

/** The logins of the connected GitHub accounts, in the order the app lists them. */
export function githubLogins(connected: any[]): string[] {
  const logins = connected.flatMap((entry) => (entry?.kind === "github" && typeof entry.account === "string" ? [entry.account as string] : []));
  return [...new Set(logins)];
}

/** One account's year. Days from `from` to the last read are known; a day left out had nothing. */
export type Year = {
  from: string; // the earliest day read, "" before the first read
  readAt: string; // when the newest days were last read
  deepDay: string; // the day the last two weeks were last read again
  days: Record<string, number>;
};

export const yearKey = (login: string) => `year:${login}`;

const pad = (n: number) => String(n).padStart(2, "0");

/** A local day as YYYY-MM-DD, so days compare as text. */
export function dayOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight at the start of a day, moved by whole days. */
export function midnight(day: string, move = 0): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + move);
}

export const addDays = (day: string, n: number) => dayOf(midnight(day, n));

/** A day's place in its week, Monday first. */
export const weekday = (day: string) => (midnight(day).getDay() + 6) % 7;

/** The first and the last day of the year the panel shows: the one today is in. */
export const newYear = (today: string) => `${today.slice(0, 4)}-01-01`;
export const yearEnd = (today: string) => `${today.slice(0, 4)}-12-31`;

/**
 * The oldest day kept: the Monday 52 weeks before this week's, and never later than 1 January.
 * The days before 1 January are not shown; early in a year the week and the streak reach into them.
 */
export function firstDay(today: string): string {
  const monday = addDays(today, -weekday(today) - 52 * 7);
  return monday < newYear(today) ? monday : newYear(today);
}

export function asYear(value: unknown): Year | null {
  const y = value as Year | null;
  return y && typeof y.from === "string" && typeof y.readAt === "string" && y.days && typeof y.days === "object" ? y : null;
}
