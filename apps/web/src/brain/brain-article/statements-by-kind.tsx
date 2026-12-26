import type { Statement } from "@grasp-os/shared/brain";
import { Icon, MessageSquareIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { PillTabs } from "../../frame/pill-tabs.tsx";
import type { Kern, StatementRow } from "../article-kern.ts";
import { isTeamClaim, statementKindLabel } from "../brain.ts";
import { kindIcon } from "../statement-kind.tsx";
import { StatementLine } from "./kern.tsx";
import { Surface } from "./surface.tsx";

const styles = stylex.create({
  // The pills over the chosen kind's statements.
  kinds: { marginBlockEnd: space["2"] },
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
});

/**
 * The statements one kind at a time, a pill per kind, so the page stays as short as the longest
 * kind, in a card of the page. From the prototype's `components/brain-article/statements-by-kind.tsx`. A link to one
 * statement (`activeId`) opens its kind's tab and brings it into view.
 */
export const StatementsByKind = ({
  kern,
  rows,
  activeId,
  onRemove,
}: {
  kern: Kern;
  rows: StatementRow[];
  activeId?: string | undefined;
  /** Takes one statement out of the brain, for whoever may: never a team's claim. */
  onRemove?: ((statement: Statement) => void) | undefined;
}) => {
  const { t, i18n } = useLingui();
  const box = useRef<HTMLDivElement>(null);
  const kindOf = (id: string | undefined) =>
    rows.find((row) => row.statement.id === id)?.statement.kind;
  const [chosen, setChosen] = useState(
    kindOf(activeId) ?? kern.counts[0]?.kind
  );
  // A kind whose last statement went gives way to the first, for good.
  const [first] = kern.counts;
  if (first !== undefined && !kern.counts.some(({ kind }) => kind === chosen)) {
    setChosen(first.kind);
  }
  const [opened, setOpened] = useState(activeId);
  if (activeId !== opened) {
    setOpened(activeId);
    const kind = kindOf(activeId);
    if (kind !== undefined) {
      setChosen(kind);
    }
  }
  useEffect(() => {
    if (activeId === undefined) {
      return;
    }
    box.current
      ?.querySelector(`[data-statement="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [activeId]);
  return (
    <Surface
      count={rows.length}
      icon={MessageSquareIcon}
      title={t`What they told us`}
    >
      <div ref={box}>
        {first === undefined || chosen === undefined ? null : (
          <PillTabs
            label={t`Kinds of statements`}
            onChange={setChosen}
            style={styles.kinds}
            tabs={kern.counts.map(({ kind, count }) => ({
              value: kind,
              label: i18n._(statementKindLabel[kind]),
              leading: <Icon icon={kindIcon[kind]} />,
              count,
            }))}
            value={chosen}
          >
            <ul {...stylex.props(styles.list)}>
              {rows
                .filter((row) => row.statement.kind === chosen)
                .map((row) => (
                  <StatementLine
                    key={row.statement.id}
                    // Never a team's claim: it stands while five of its
                    // people back it (GRA-1748).
                    onRemove={
                      isTeamClaim(row.statement.id) ? undefined : onRemove
                    }
                    row={row}
                  />
                ))}
            </ul>
          </PillTabs>
        )}
      </div>
    </Surface>
  );
};
