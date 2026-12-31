import { useState } from "react";
import { Button, Input, Switch } from "@infinitary/ui";
import { cleaned, type Group } from "./groups";

const BLANK: Group = { name: "", match: "", onlyMine: false };

/** The form for the person's groups; nothing is kept until Save. */
export function GroupEditor({ groups, onSave, onCancel }: { groups: Group[]; onSave: (groups: Group[]) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<Group[]>(() => (groups.length > 0 ? groups : [BLANK]));
  const change = (at: number, part: Partial<Group>) => setDraft((d) => d.map((g, i) => (i === at ? { ...g, ...part } : g)));
  const save = () => onSave(cleaned(draft));
  return (
    <div className="tp-editor">
      <div className="tp-note">A pattern is an owner or a repository: acme, web-*, acme/site. Apart by spaces.</div>
      {draft.map((g, i) => (
        <fieldset className="tp-edit" key={i} aria-label={`Group ${i + 1}`}>
          <Input aria-label="Group name" placeholder="Name" value={g.name} onChange={(e) => change(i, { name: e.target.value })} onSend={save} />
          <Input aria-label="Repository patterns" placeholder="Owner or repository" mono wordHint value={g.match} onChange={(e) => change(i, { match: e.target.value })} onSend={save} />
          <Switch label="Only my and bot PRs I merged" checked={g.onlyMine} onChange={(onlyMine) => change(i, { onlyMine })} />
          <Button variant="ghost" size="sm" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>
            Remove group
          </Button>
        </fieldset>
      ))}
      <Button variant="ghost" size="sm" onClick={() => setDraft((d) => [...d, BLANK])}>
        Add group
      </Button>
      <div className="tp-edit-actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="secondary" size="sm" onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
