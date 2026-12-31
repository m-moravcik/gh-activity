import { useEffect, useMemo, useRef, useState } from "react";
import { MicroLabel, StatusDot } from "@infinitary/ui";
import type { PanelProps } from "@infinitary/contracts";
import styles from "./prs.css";
import { Detail, GroupDetail, type Place, when } from "./detail";
import { GroupEditor } from "./GroupEditor";
import { asGroups, type Group, GROUPS_KEY, rows } from "./groups";

type State = "merged" | "open" | "draft" | "closed";
type Pr = {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: State;
  author: string;
  authorBot?: boolean;
  mergedBy?: string;
  labels?: string[];
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  createdAt: string;
  mergedAt: string;
  closedAt: string;
  at: string;
};
type Account = { login: string; readAt: string; incomplete: boolean }; // readAt "" when never read
type Snapshot = { day: string; accounts: Account[]; prs: Pr[] };

const TONE: Record<State, "ok" | "ring" | "idle"> = { merged: "ok", open: "ring", draft: "ring", closed: "idle" };
const STATE_WORD: Record<State, string> = { merged: "merged", open: "open", draft: "draft", closed: "closed" };
const RANK: Record<State, number> = { open: 0, draft: 0, merged: 1, closed: 2 };

const ROWS = 8;
const STALE_MS = 15 * 60 * 1000;
export const TODAY_EVERY_MS = 5 * 60 * 1000;

function asSnapshot(v: unknown): Snapshot | null {
  const s = v as Snapshot | null;
  return s && Array.isArray(s.prs) && Array.isArray(s.accounts) && typeof s.day === "string" ? s : null;
}
function pad(n: number) {
  return String(n).padStart(2, "0");
}
function localDay(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/**
 * The part of the panel the user can see now, in this page's coordinates. The frame is as
 * tall as the whole panel while the rail's panel body around it scrolls, so only an
 * intersection with the window, which counts every scroll box around the frame, says it.
 */
function inSight(root: HTMLElement): Promise<{ top: number; bottom: number }> {
  const whole = () => {
    const box = root.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom };
  };
  if (typeof IntersectionObserver !== "function") return Promise.resolve(whole());
  return new Promise((resolve) => {
    const watch = new IntersectionObserver((entries) => {
      watch.disconnect();
      const seen = entries[entries.length - 1]?.intersectionRect;
      // Drawn out of sight (a photograph of a draft), the whole panel stands in.
      resolve(seen && seen.height > 0 ? { top: seen.top, bottom: seen.bottom } : whole());
    });
    watch.observe(root);
  });
}
function age(ms: number) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** What the panel's folded header says about today's pull requests. */
export type PrCounts = { merged: number; open: number; caveat: string | null; unread: boolean };

type Props = Pick<PanelProps, "store"> & {
  invoke: (name: string, input?: unknown) => Promise<unknown>;
  collapsed: boolean;
  onCounts: (counts: PrCounts) => void;
};

/** Today's pull requests by repository, under the year. A repository with nothing merged and nothing open has no row. */
export function Prs({ store, invoke, collapsed, onCounts }: Props) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [mine, setMine] = useState<Group[]>([]);
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [all, setAll] = useState<Record<string, boolean>>({});
  // The list and every group start collapsed, and fold back when the panel folds.
  const [listed, setListed] = useState(false);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  // What shows its detail - a row by its URL, a folded repository by "group:" and its id -
  // from the pointer (after a short rest) or the keyboard (at once).
  const [detail, setDetail] = useState<{ key: string; place: Place } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // What the pointer or the keyboard rests on now, so a late answer for one it left shows nothing.
  const resting = useRef<string | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const read = () => {
      void store.get("snapshot").then((v) => setSnap(asSnapshot(v)));
      void store.get(GROUPS_KEY).then((v) => setMine(asGroups(v)));
    };
    read();
    return store.subscribe(read);
  }, [store]);
  useEffect(() => {
    const read = () => void Promise.resolve(invoke("refreshToday", {})).catch(() => undefined);
    read();
    const t = setInterval(read, TODAY_EVERY_MS);
    return () => clearInterval(t);
  }, [invoke]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (collapsed) {
      setListed(false);
      setAll({});
      setOpened({});
      setEditing(false);
    }
  }, [collapsed]);

  // Yesterday's snapshot is not today's list: until the first read of the day lands, nothing.
  const today = snap && snap.day === localDay(new Date(now)) ? snap.prs : [];
  // Within a group the still open ones lead, then the merged, then the closed, each newest first.
  // Groups and repositories sort by their pull request count that day, most first; ties by name.
  // One with nothing merged and nothing open has no row until its first one.
  const groups = useMemo(() => {
    const logins = (snap?.accounts ?? []).map((a) => a.login);
    return rows(mine, today, logins)
      .map((g) => {
        const items = g.prs.sort((a, b) => RANK[a.state] - RANK[b.state] || b.at.localeCompare(a.at));
        return {
          ...g,
          prs: items,
          merged: items.filter((p) => p.state === "merged").length,
          open: items.filter((p) => p.state === "open" || p.state === "draft").length,
        };
      })
      .filter((g) => g.merged + g.open > 0)
      .sort((a, b) => b.prs.length - a.prs.length || a.label.localeCompare(b.label));
  }, [today, mine, snap?.accounts]);
  // What the rows hold, so the folded header never counts a hidden one.
  const prs = useMemo(() => groups.flatMap((g) => g.prs), [groups]);
  const most = Math.max(1, ...groups.map((g) => g.merged));
  const merged = prs.filter((p) => p.state === "merged").length;
  const open = prs.filter((p) => p.state === "open" || p.state === "draft").length;
  // An account not read lately keeps its earlier pull requests of the day, which are then old;
  // one not read today at all is missing from the counts.
  const accounts = snap?.accounts ?? [];
  const readToday = (a: Account) => a.readAt !== "" && localDay(new Date(a.readAt)) === localDay(new Date(now));
  const late = accounts.filter((a) => a.readAt === "" || now - Date.parse(a.readAt) > STALE_MS);
  const oldest = Math.min(...late.filter(readToday).map((a) => Date.parse(a.readAt)));
  const newest = Math.max(...accounts.filter((a) => a.readAt !== "").map((a) => Date.parse(a.readAt)));
  // An empty list that nobody read lately is not a day without pull requests, so it says so.
  const unread = late.length > 0 && late.length === accounts.length && prs.length === 0;
  // A folded header shows only counts, so it says when they are old or an account is missing.
  const caveat = Number.isFinite(oldest)
    ? `${age(now - oldest)} old`
    : late.some((a) => !readToday(a))
      ? "partial"
      : null;

  useEffect(() => {
    onCounts({ merged, open, caveat, unread: snap !== null && unread });
  }, [onCounts, merged, open, caveat, unread, snap !== null]);

  if (snap && unread) {
    return (
      <div className="tp tp-section">
        <style>{styles}</style>
        <MicroLabel>PRs today</MicroLabel>
        <div className="tp-note">{Number.isFinite(newest) ? `Not read for ${age(now - newest)}` : "Not read yet"}</div>
      </div>
    );
  }
  // With groups of their own the section stays while a filter hides the whole day, so they can
  // still be changed.
  if (!snap || (prs.length === 0 && (mine.length === 0 || today.length === 0))) return null;

  const save = (next: Group[]) => {
    void store.set(GROUPS_KEY, next);
    setMine(next);
    setOpened({});
    setEditing(false);
  };

  const rest = (key: string, el: HTMLElement, delayMs: number) => {
    if (timer.current) clearTimeout(timer.current);
    resting.current = key;
    const place = () => {
      const root = rootRef.current;
      if (!root) return;
      void inSight(root).then((seen) => {
        if (resting.current !== key || !el.isConnected) return;
        const row = el.getBoundingClientRect();
        setDetail({
          key,
          place: { rowHeight: row.height, seenTop: seen.top - row.top, seenBottom: seen.bottom - row.top },
        });
      });
    };
    if (delayMs > 0) timer.current = setTimeout(place, delayMs);
    else place();
  };
  const leave = (key: string) => {
    if (timer.current) clearTimeout(timer.current);
    if (resting.current === key) resting.current = null;
    setDetail((d) => (d && d.key === key ? null : d));
  };

  const row = (p: Pr, main?: string) => {
    const name = p.repo.split("/")[1] ?? p.repo;
    const where = p.repo === main ? "" : `${name} `;
    const id = `tp-detail-${p.repo.replace(/[^A-Za-z0-9]/g, "-")}-${p.number}`;
    return (
      <div
        className="tp-item"
        key={p.url}
        aria-describedby={detail?.key === p.url ? id : undefined}
        onMouseEnter={(e) => rest(p.url, e.currentTarget, 250)}
        onMouseLeave={() => leave(p.url)}
        onFocus={(e) => rest(p.url, e.currentTarget, 0)}
        // A panel cannot open a page in a browser, so a click on the row shows its detail at once.
        onClick={(e) => rest(p.url, e.currentTarget, 0)}
        onBlur={() => leave(p.url)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && detail?.key === p.url) {
            e.preventDefault();
            resting.current = null;
            setDetail(null);
          }
        }}
      >
        {/* A 20px row, as dense as the repository headers; a button, so Tab reaches it, while
            its wrapper above handles the click. */}
        <button type="button" className="tp-pr">
          <StatusDot tone={TONE[p.state]} label={`${STATE_WORD[p.state]} ${when(p.at)}`} nativeTitle={false} />
          <span className="tp-pr-title">{p.title}</span>
          {p.state !== "merged" && <span className="tp-pr-word">{STATE_WORD[p.state]}</span>}
          <span className="tp-pr-num">{`${where}#${p.number}`}</span>
        </button>
        {detail?.key === p.url && <Detail pr={p} place={detail.place} id={id} />}
      </div>
    );
  };

  return (
    <div className="tp tp-section" ref={rootRef}>
      <style>{styles}</style>
      <button
        type="button"
        className="tp-fold"
        aria-expanded={listed}
        aria-label={`PRs today, ${open ? `${open} open, ` : ""}${merged} merged`}
        onClick={() => setListed(!listed)}
      >
        <svg className={listed ? "tp-caret tp-caret-open" : "tp-caret"} viewBox="0 0 8 8" aria-hidden="true">
          <path d="M2.5 1.5 5.5 4 2.5 6.5" />
        </svg>
        <MicroLabel>PRs today</MicroLabel>
        <span className="tp-total" aria-hidden="true">
          {open > 0 && (
            <>
              <span className="tp-ring" />
              {open} ·
            </>
          )}
          <span>{merged} merged</span>
        </span>
      </button>
      {listed && groups.map((g) => {
        const isOpen = opened[g.id] === true;
        const list = all[g.id] ? g.prs : g.prs.slice(0, ROWS);
        const said = [`${g.merged} merged`];
        if (g.open) said.push(`${g.open} open`);
        // A folded repository shows its day in a few lines on rest; an open one shows its rows instead.
        const key = `group:${g.id}`;
        const tipId = `tp-group-${g.id.replace(/[^A-Za-z0-9]/g, "-")}`;
        const tip = !isOpen && detail?.key === key;
        return (
          <section className="tp-group" key={g.id}>
            <div
              className="tp-item"
              onMouseEnter={(e) => !isOpen && rest(key, e.currentTarget, 250)}
              onMouseLeave={() => leave(key)}
              // The keyboard rests on it as the pointer does; a click's focus does not.
              onFocus={(e) => !isOpen && (e.target as HTMLElement).matches(":focus-visible") && rest(key, e.currentTarget, 0)}
              onBlur={() => leave(key)}
              // A press, or the key that opens it, lets it go.
              onPointerDown={() => leave(key)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && tip) e.preventDefault();
                if (e.key === "Escape" || e.key === "Enter" || e.key === " ") leave(key);
              }}
            >
              <button
                type="button"
                className="tp-head"
                aria-expanded={isOpen}
                aria-label={`${g.label}, ${said.join(", ")}`}
                aria-describedby={tip ? tipId : undefined}
                onClick={() => setOpened((o) => ({ ...o, [g.id]: !isOpen }))}
              >
                <svg className={isOpen ? "tp-caret tp-caret-open" : "tp-caret"} viewBox="0 0 8 8" aria-hidden="true">
                  <path d="M2.5 1.5 5.5 4 2.5 6.5" />
                </svg>
                <span className="tp-name">{g.label}</span>
                <span className="tp-open" aria-hidden="true">
                  {g.open > 0 && (
                    <>
                      <span className="tp-ring" />
                      {g.open}
                    </>
                  )}
                </span>
                <span className="tp-bar" aria-hidden="true">
                  <span className="tp-fill" style={{ width: `${(g.merged / most) * 100}%` }} />
                </span>
                <span className={g.merged > 0 ? "tp-count" : "tp-count tp-zero"} aria-hidden="true">
                  {g.merged}
                </span>
              </button>
              {tip && detail && (
                <GroupDetail
                  label={g.label}
                  repo={g.group ? null : g.id}
                  note={g.group?.onlyMine ? "Only your own and bots' PRs that you merged" : null}
                  prs={g.prs}
                  place={detail.place}
                  id={tipId}
                />
              )}
            </div>
            {isOpen && (
              <>
                {list.map((p) => row(p, g.main))}
                {g.prs.length > list.length && (
                  <button type="button" className="tp-pr tp-more" onClick={() => setAll((a) => ({ ...a, [g.id]: true }))}>
                    <span className="tp-pr-title">{`${g.prs.length - list.length} more`}</span>
                  </button>
                )}
              </>
            )}
          </section>
        );
      })}
      {listed && !editing && (
        <button type="button" className="tp-pr tp-more" onClick={() => setEditing(true)}>
          <span className="tp-pr-title">{mine.length > 0 ? "Edit groups" : "Group repositories"}</span>
        </button>
      )}
      {listed && editing && <GroupEditor groups={mine} onSave={save} onCancel={() => setEditing(false)} />}
      {accounts.some((a) => a.incomplete) && <div className="tp-note">The list may be incomplete</div>}
      {late.map((a) => (
        <div className="tp-note" key={a.login}>
          {readToday(a) ? `${a.login} read ${age(now - Date.parse(a.readAt))} ago` : `${a.login} not read today`}
        </div>
      ))}
    </div>
  );
}
