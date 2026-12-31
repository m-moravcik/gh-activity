import { useEffect, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { PanelProps } from "@infinitary/contracts";
import { type PrCounts, Prs } from "./Prs";
import { panelReads } from "./sync";
import styles from "./activity.css";
import { ACCOUNTS_KEY, addDays, asYear, dayOf, firstDay, midnight, newYear, weekday, yearEnd, yearKey, type Year } from "./year";

const QUARTERS = ["01", "04", "07", "10"]; // the months named above the grid
const STALE_MS = 60 * 60 * 1000;
const YEAR_EVERY_MS = 10 * 60 * 1000;

const number = (n: number) => n.toLocaleString("en-US");
const words = (day: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", options).format(midnight(day));
const dayWords = (day: string) => words(day, { weekday: "short", month: "short", day: "numeric" });
// The phone draws a panel with its text enlarged and no side padding; it alone sets this factor.
const onPhone = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--inf-text-scale")) > 0;

function age(ms: number) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** The days from one to another, both included. */
function span(first: string, last: string) {
  const days: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Everything the panel says, from the accounts' kept days: `days` is the calendar year up to today. */
function summed(years: Record<string, Year | null>, logins: string[], today: string) {
  const start = firstDay(today);
  const january = newYear(today);
  const read = logins.flatMap((login) => (years[login]?.from ? [years[login] as Year] : []));
  // A day counts only once every account that was read holds it.
  const from = read.map((y) => y.from).concat(start).sort().at(-1) as string;
  const kept = span(start, today).map((day) => ({
    day,
    count: read.length > 0 && day >= from ? read.reduce((sum, y) => sum + (y.days[day] ?? 0), 0) : null,
  }));
  const days = kept.filter((d) => d.day >= january);
  const sum = (list: typeof kept) => list.reduce((n, d) => n + (d.count ?? 0), 0);

  // Steps by rank, not by size, so a few huge days do not flatten the year; the last one is
  // only for the busiest days, so a busy month keeps its peaks.
  const active = days.flatMap((d) => (d.count ? [d.count] : [])).sort((a, b) => a - b);
  const steps = [0.3, 0.6, 0.85].map((share) => active[Math.floor(active.length * share)] ?? 0);

  // The week and the streak may have begun before 1 January, so they count every kept day.
  // Today without work yet does not end a streak.
  let at = kept.length - 1;
  if (!kept[at].count) at -= 1;
  let streak = 0;
  while (at - streak >= 0 && kept[at - streak].count) streak += 1;

  return {
    days,
    from,
    whole: from <= january,
    total: sum(days),
    today: days[days.length - 1].count,
    week: sum(kept.slice(-(weekday(today) + 1))),
    streak,
    streakOpen: at - streak >= 0 && kept[at - streak].count === null, // it may go on into days not read yet
    level: (count: number) => (count === 0 ? 0 : 1 + steps.filter((s) => count >= s).length),
  };
}

export default function Panel({ store, rail, integrations }: PanelProps) {
  const invoke = useMemo(() => {
    const reads = panelReads(store, integrations);
    return async (name: string, _input?: unknown) => (name === "refreshToday" ? reads.refreshToday() : reads.refresh());
  }, [store, integrations]);
  const [years, setYears] = useState<Record<string, Year | null> | null>(null);
  const [logins, setLogins] = useState<string[]>([]);
  // True once a read found no account the panel may reach, which is not "not read yet".
  const [noAccount, setNoAccount] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The day the pointer or the arrow keys rest on, or the year from its number.
  const [hovered, setHovered] = useState<number | "year" | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [prs, setPrs] = useState<PrCounts>({ merged: 0, open: 0, caveat: null, unread: false });

  useEffect(() => {
    const read = () =>
      void store.get(ACCOUNTS_KEY).then(async (value) => {
        const names = Array.isArray(value) ? value.filter((n): n is string => typeof n === "string") : [];
        const all = await Promise.all(names.map(async (login) => [login, asYear(await store.get(yearKey(login)))] as const));
        setLogins(names);
        setNoAccount(Array.isArray(value) && names.length === 0);
        setYears(Object.fromEntries(all));
      });
    read();
    return store.subscribe(read);
  }, [store]);
  useEffect(() => {
    const read = () => void Promise.resolve(invoke("refresh", {})).catch(() => undefined);
    read();
    const t = setInterval(read, YEAR_EVERY_MS);
    return () => clearInterval(t);
  }, [invoke]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  const today = dayOf(new Date(now));
  const all = useMemo(() => summed(years ?? {}, logins, today), [years, logins, today]);
  const { days } = all;
  // The grid holds the whole calendar year, a week a column; the days still ahead keep its shape.
  const january = newYear(today);
  const blank = weekday(january);
  const columnOf = (index: number) => Math.floor((blank + index) / 7) + 1;
  const wholeYear = useMemo(() => span(january, yearEnd(january)), [january]);
  const columns = { gridTemplateColumns: `repeat(${columnOf(wholeYear.length - 1)}, minmax(0, 1fr))` };

  // An account not read lately, or never, is named: its part of every number is old or missing.
  const late = years
    ? logins.map((login) => ({ login, at: years[login]?.readAt ?? "" })).filter((a) => !a.at || now - Date.parse(a.at) > STALE_MS)
    : [];
  const oldest = Math.min(...late.filter((a) => a.at).map((a) => Date.parse(a.at)));
  const caveat = Number.isFinite(oldest) ? `${age(now - oldest)} old` : late.length > 0 ? "partial" : null;

  // Folded: how old the numbers are first, then today's merged and open pull requests.
  const { merged, open, unread: prsUnread } = prs;
  // The year and the pull requests are read apart, so each says its own age.
  const prsOld = prs.caveat;
  useEffect(() => {
    if (!rail) return;
    const parts = [
      ...(caveat ? [{ text: caveat }] : []),
      ...(prsOld ? [{ text: `PRs ${prsOld}` }] : []),
      ...(prsUnread ? [{ text: "PRs not read lately" }] : []),
      ...(merged ? [{ text: `${merged} merged` }] : []),
      ...(open ? [{ text: `${open} open` }] : []),
      ...(all.today === null ? [] : [{ text: `${number(all.today)} contributions today` }, { text: `${number(all.week)} this week` }]),
    ];
    if (noAccount) return void rail.summarize([{ text: "no GitHub account" }]);
    rail.summarize(parts.length > 0 ? parts.slice(0, 4) : null);
  }, [rail, all.today, all.week, caveat, prsOld, merged, open, prsUnread, noAccount]);

  const pointed = hovered ?? focused;
  const at = typeof pointed === "number" ? days[pointed] : undefined;
  const lead = at ? at.count : all.today === null ? null : all.total;
  const when = at
    ? at.day === today ? "today" : dayWords(at.day)
    : all.whole ? `in ${january.slice(0, 4)}` : `since ${words(all.from, { month: "short", day: "numeric" })}, reading ${january.slice(0, 4)}`;

  // The last line holds three facts: how it goes now, or whose the pointed number is.
  const facts =
    pointed !== null && lead !== null
      ? logins.map((login) => {
          const kept = years?.[login];
          const own = !kept?.from ? null : at ? kept.days[at.day] ?? 0
            : days.reduce((n, d) => n + (d.count === null ? 0 : kept.days[d.day] ?? 0), 0);
          return { name: login, value: own === null ? "–" : number(own), none: !own };
        })
      : [
          { name: "Today", value: all.today === null ? "–" : number(all.today), none: !all.today },
          { name: "Week", value: all.today === null ? "–" : number(all.week), none: !all.week },
          { name: "Streak", value: all.today === null ? "–" : `${all.streak}${all.streakOpen ? "+" : ""} d`, none: !all.streak },
        ];

  const unread = late.filter((a) => !a.at).map((a) => a.login);
  const notes = late.filter((a) => a.at).map((a) => `${a.login} read ${age(now - Date.parse(a.at))} ago`);
  if (unread.length > 0) notes.push(`${unread.join(", ")} not read yet`);

  const point = (e: PointerEvent<HTMLElement>) => {
    const index = (e.target as HTMLElement).dataset.index;
    if (index !== undefined) setHovered(Number(index));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    setHovered(null);
    setFocused((f) => Math.max(0, Math.min(days.length - 1, (f ?? days.length - 1) + step)));
  };

  const prList = <Prs store={store} invoke={invoke} collapsed={rail?.collapsed === true} onCounts={setPrs} />;
  if (noAccount) {
    return (
      <div className="ga" data-phone={onPhone() || undefined}>
        <style>{styles}</style>
        <div className="ga-note">
          No GitHub account to read. This panel reads one, connected in Settings → Integrations. With two or more
          connected, the app gives an added panel none of them.
        </div>
        {prList}
      </div>
    );
  }

  return (
    <div className="ga" data-phone={onPhone() || undefined}>
      <style>{styles}</style>
      <div
        className="ga-lead"
        aria-live="polite"
        onPointerEnter={() => setHovered("year")}
        onPointerLeave={(e) => e.pointerType === "mouse" && setHovered(null)}
      >
        <span className="ga-count">{lead === null ? "–" : number(lead)}</span>
        <span className="ga-when">{lead === null ? (at ? `${when}, not read yet` : "Not read yet") : when}</span>
      </div>
      <div className="ga-year">
        <div className="ga-months" style={columns} aria-hidden="true">
          {QUARTERS.map((month) => {
            const day = `${january.slice(0, 4)}-${month}-01`;
            return <span key={day} style={{ gridColumnStart: columnOf(wholeYear.indexOf(day)) }}>{words(day, { month: "short" })}</span>;
          })}
        </div>
        <div
          className="ga-grid"
          style={columns}
          tabIndex={0}
          role="group"
          aria-label="Contributions by day. Left and right arrows move by a week, up and down by a day."
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={(e) => e.pointerType === "mouse" && setHovered(null)}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && setFocused((f) => f ?? days.length - 1)}
          onBlur={() => {
            setFocused(null);
            setHovered(null);
          }}
          onKeyDown={onKeyDown}
        >
          {wholeYear.map((day, i) => {
            const d = days[i];
            // 1 January sits on its own weekday's row and the days after it follow.
            const style = i === 0 ? { gridRowStart: blank + 1 } : undefined;
            return d ? (
              <span
                key={day}
                className="ga-day"
                style={style}
                data-index={i}
                data-level={d.count === null ? undefined : all.level(d.count)}
                data-pointed={pointed === i || undefined}
                aria-hidden="true"
              />
            ) : (
              <span key={day} className="ga-day" data-ahead aria-hidden="true" />
            );
          })}
        </div>
      </div>
      <div className="ga-facts">
        {facts.map((f) => (
          <span key={f.name} className="ga-fact">
            {f.name} <span className="ga-value" data-none={f.none || undefined}>{f.value}</span>
          </span>
        ))}
      </div>
      {notes.length > 0 && <div className="ga-note">{notes.join(" · ")}</div>}
      {prList}
    </div>
  );
}
