// What a pull request row, or a folded repository header, shows while the pointer or the
// keyboard rests on it.
import { useLayoutEffect, useRef, type ReactNode } from "react";

export type PrDetail = {
  repo: string;
  number: number;
  title: string;
  state: "merged" | "open" | "draft" | "closed";
  author: string;
  mergedBy?: string;
  labels?: string[];
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  createdAt: string;
  mergedAt: string;
  closedAt: string;
  at?: string;
};

// Times are in the reader's own zone, as the panel's days are.
const dayOf = new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" });
const timeOf = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit" });
const dateOf = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

// "14:32" today, "Dec 19 09:10" on another day.
export function when(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const time = timeOf.format(d);
  return dayOf.format(d) === dayOf.format(new Date()) ? time : `${dateOf.format(d)} ${time}`;
}

/**
 * Where the detail may go, in pixels from the top of its row's box: the row's height, and the
 * part of the panel the user can see now. The rail's panel body scrolls when the rail is
 * short while the panel's frame stays as tall as the whole panel, so the frame's own size says
 * nothing about what is in sight.
 */
export type Place = { rowHeight: number; seenTop: number; seenBottom: number };

const GAP = 2;
const EDGE = 4;

/**
 * Below the row when it fits in sight, else above it; when neither side holds it whole, inside
 * what is in sight on the roomier side, over the row if it must, and cut to that height.
 */
export function spot(height: number, place: Place): { top: number; maxHeight?: number } {
  const { rowHeight, seenTop, seenBottom } = place;
  const below = seenBottom - EDGE - (rowHeight + GAP);
  const above = -GAP - (seenTop + EDGE);
  if (height <= below) return { top: rowHeight + GAP };
  if (height <= above) return { top: -GAP - height };
  const room = Math.max(0, seenBottom - seenTop - 2 * EDGE);
  if (height > room) return { top: seenTop + EDGE, maxHeight: room };
  return below >= above ? { top: seenBottom - EDGE - height } : { top: seenTop + EDGE };
}

function files(n: number) {
  return n === 1 ? "in 1 file" : `in ${n} files`;
}

type Fact = [string, ReactNode];

/** The box itself, placed where `place` leaves room for it, measured before its first paint. */
function Tip({ place, id, children }: { place: Place; id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.maxHeight = "";
    const at = spot(el.offsetHeight, place);
    el.style.top = `${at.top}px`;
    if (at.maxHeight !== undefined) el.style.maxHeight = `${at.maxHeight}px`;
  });
  return (
    <div className="tp-detail" role="tooltip" id={id} ref={ref}>
      {children}
    </div>
  );
}

function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="tp-d-facts">
      {facts.map(([term, value]) => (
        <div className="tp-d-fact" key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Lines({ add, del, files: n }: { add: number; del: number; files?: number | null }) {
  return (
    <>
      <span className="tp-d-add">+{add}</span> <span className="tp-d-del">{"−"}{del}</span>
      {n != null && <span className="tp-d-muted"> {files(n)}</span>}
    </>
  );
}

export function Detail({ pr, place, id }: { pr: PrDetail; place: Place; id: string }) {
  const facts: Fact[] = [["Author", pr.author || "unknown"]];
  facts.push(["Opened", when(pr.createdAt)]);
  if (pr.state === "merged") {
    const by = pr.mergedBy ? `${pr.mergedBy} at ${when(pr.mergedAt)}` : `at ${when(pr.mergedAt)}`;
    facts.push(["Merged", by]);
  } else if (pr.state === "closed") {
    facts.push(["Closed", `${when(pr.closedAt)}, not merged`]);
  } else if (pr.state === "draft") {
    facts.push(["State", "draft"]);
  }
  facts.push([
    "Changes",
    pr.additions == null || pr.deletions == null ? (
      <span className="tp-d-muted">not read yet</span>
    ) : (
      <Lines add={pr.additions} del={pr.deletions} files={pr.changedFiles} />
    ),
  ]);
  const labels = pr.labels ?? [];
  if (labels.length > 0) {
    facts.push([
      "Labels",
      <span className="tp-d-labels">
        {labels.map((l) => (
          <span className="tp-d-label" key={l}>
            {l}
          </span>
        ))}
      </span>,
    ]);
  }
  return (
    <Tip place={place} id={id}>
      <div className="tp-d-title">{pr.title}</div>
      <div className="tp-d-repo">
        {pr.repo} #{pr.number}
      </div>
      <Facts facts={facts} />
    </Tip>
  );
}

function counted(names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([n, c]) => `${n} ${c}`)
    .join(", ");
}

/**
 * A folded repository's day in a few lines: how many pull requests were merged and when the
 * last one was, how many are still open or were closed unmerged, the lines the merged ones
 * changed, and, where the group holds more than one, its repositories and authors.
 */
export function GroupDetail({
  label,
  repo,
  note,
  prs,
  place,
  id,
}: {
  label: string;
  /** The one repository the group is, or null for a group of several. */
  repo: string | null;
  /** A line on what the group leaves out, or null. */
  note: string | null;
  prs: PrDetail[];
  place: Place;
  id: string;
}) {
  const merged = prs.filter((p) => p.state === "merged");
  const open = prs.filter((p) => p.state === "open" || p.state === "draft");
  const drafts = open.filter((p) => p.state === "draft").length;
  const closed = prs.filter((p) => p.state === "closed").length;
  const facts: Fact[] = [];
  if (merged.length > 0) {
    const last = merged.map((p) => p.mergedAt).sort().at(-1) ?? "";
    facts.push(["Merged", `${merged.length}, last at ${when(last)}`]);
  } else {
    facts.push(["Merged", "0"]);
  }
  if (open.length > 0) {
    facts.push([
      "Open",
      drafts > 0 ? `${open.length}, ${drafts} ${drafts === 1 ? "draft" : "drafts"}` : `${open.length}`,
    ]);
  }
  if (closed > 0) facts.push(["Closed", `${closed} not merged`]);
  if (merged.length > 0) {
    const known = merged.filter((p) => p.additions != null && p.deletions != null);
    const missing = merged.length - known.length;
    const add = known.reduce((sum, p) => sum + (p.additions ?? 0), 0);
    const del = known.reduce((sum, p) => sum + (p.deletions ?? 0), 0);
    const fileCount = known.every((p) => p.changedFiles != null)
      ? known.reduce((sum, p) => sum + (p.changedFiles ?? 0), 0)
      : null;
    facts.push([
      "Changes",
      known.length === 0 ? (
        <span className="tp-d-muted">not read yet</span>
      ) : (
        <>
          <Lines add={add} del={del} files={fileCount} />
          {missing > 0 && <span className="tp-d-muted">, {missing} not read yet</span>}
        </>
      ),
    ]);
  }
  const repos = new Set(prs.map((p) => p.repo));
  if (repos.size > 1) facts.push(["Repos", counted(prs.map((p) => p.repo.split("/")[1] ?? p.repo))]);
  const authors = new Set(prs.map((p) => p.author));
  if (authors.size > 1) facts.push(["Authors", counted(prs.map((p) => p.author || "unknown"))]);
  return (
    <Tip place={place} id={id}>
      <div className="tp-d-title">{label}</div>
      {repo && <div className="tp-d-repo">{repo}</div>}
      <Facts facts={facts} />
      {note && <div className="tp-d-note">{note}</div>}
    </Tip>
  );
}
