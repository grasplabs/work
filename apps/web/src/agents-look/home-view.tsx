import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { surface } from "../home/home-mail-styles.ts";
import { ApprovalCard } from "./approval-card.tsx";
import { look } from "./look-styles.ts";
import { Presence } from "./parts.tsx";
import type { Draft, Teammate } from "./teammates.ts";
import type { Act } from "./use-teammates.ts";

// What waits for a yes, one at a time, in the very card it is on Home, with
// the teammate who wrote it looking over its edge. The draft shown stays
// where it is once it was settled, as the line it leaves, until the person
// goes on.

const styles = stylex.create({
  view: { display: "flex", flexDirection: "column", minWidth: 0 },
  by: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    marginBlockStart: `calc(-1 * ${space["2"]})`,
  },
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    marginInline: `calc(-1 * ${space["2"]})`,
  },
  clear: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["8"],
    paddingInline: space["4"],
    textAlign: "center",
  },
  faces: { display: "flex" },
});

/** Nothing waits: everyone who is awake is pleased about it. */
const Clear = ({ teammates }: { teammates: readonly Teammate[] }) => (
  <div {...stylex.props(surface.tray)}>
    <div {...stylex.props(surface.block, surface.raised, styles.clear)}>
      <span {...stylex.props(styles.faces)}>
        {teammates.map(({ id, palette, status }) => (
          <Presence
            doing={status === "paused" ? "paused" : "pleased"}
            follow
            key={id}
            palette={palette}
            size="card"
          />
        ))}
      </span>
      <Text color="default" size="lg" variant="display">
        Nothing needs your yes.
      </Text>
      <Text color="muted" size="sm">
        Your teammates put their next replies here and on Home.
      </Text>
    </div>
  </div>
);

const saysOf = (settled: boolean, paused: boolean, draft: Draft): string => {
  if (settled) {
    return "On its way. Thank you!";
  }
  return paused
    ? "I’m asleep, so this waits until you wake me."
    : `I wrote this for ${draft.mail.from}. May I send it?`;
};

export const HomeView = ({
  teammates,
  drafts,
  act,
  onPlaybook,
}: {
  teammates: readonly Teammate[];
  drafts: readonly Draft[];
  act: Act;
  onPlaybook: (teammate: string) => void;
}) => {
  const [shown, setShown] = useState(drafts[0]);
  const [approved, setApproved] = useState<string>();
  const teammate = teammates.find(({ id }) => id === shown?.teammate);
  if (shown === undefined || teammate === undefined) {
    return <Clear teammates={teammates} />;
  }
  const next = drafts.find(({ id }) => id !== shown.id);
  const waits = drafts.some(({ id }) => id === shown.id);
  const settled = approved === shown.id;
  const paused = teammate.status === "paused";
  const doing = paused ? "paused" : "waiting";
  return (
    <section aria-label="Needs your yes" {...stylex.props(styles.view)}>
      <div {...stylex.props(styles.by, look.onTray)}>
        <span {...stylex.props(styles.orb)}>
          <Presence
            doing={settled ? "pleased" : doing}
            follow
            nodOn={`${shown.id}-${String(settled)}`}
            palette={teammate.palette}
            size="card"
          />
        </span>
        <div {...stylex.props(look.words)}>
          <Text color="muted" size="sm">
            {teammate.name}
          </Text>
          <output>
            <Text as="span" color="default" size="lg" variant="display">
              {saysOf(settled, paused, shown)}
            </Text>
          </output>
        </div>
      </div>
      <ApprovalCard
        act={act}
        draft={shown}
        key={shown.id}
        onApproved={() => {
          setApproved(shown.id);
        }}
        onNext={
          waits
            ? undefined
            : () => {
                setShown(next);
              }
        }
        onPlaybook={() => {
          onPlaybook(teammate.id);
        }}
        teammate={teammate}
      />
    </section>
  );
};
