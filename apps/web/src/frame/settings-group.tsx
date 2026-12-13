import { Card } from "@grasp-os/ui/components/card";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { InfoTip } from "./info-tip.tsx";

const styles = stylex.create({
  // The title over the card, a small step apart, read as one group.
  group: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space[2],
    minWidth: 0,
  },
  head: {
    paddingInline: space.tableCellInline,
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: space[2],
  },
  heading: { maxWidth: "100%" },
  // The info mark beside the title, no taller than the title's line.
  info: {
    display: "inline-flex",
    alignItems: "center",
    height: font.textSmLine,
  },
  flush: { minWidth: 0 },
  // One calm line on a card that has no rows.
  line: {
    margin: 0,
    paddingBlock: space[3],
    paddingInline: space.tableCellInline,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

/** The one line a group's card shows where it has no rows: what to do. */
export const GroupLine = ({ children }: { children: ReactNode }) => (
  <p {...stylex.props(styles.line)}>{children}</p>
);

/** One group of rows on a card, its title over it. */
export const SettingsGroup = ({
  title,
  description,
  info,
  aside,
  actions,
  children,
}: {
  title: string;
  /** A sentence under the title. */
  description?: ReactNode;
  /** More about it, behind an info mark beside its title. */
  info?: string;
  /** Beside the title, after its info mark: a figure, a badge. */
  aside?: ReactNode;
  /** What it does, at the end of the title's row: xs buttons. */
  actions?: ReactNode;
  children?: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.group)}>
      <div {...stylex.props(styles.head)}>
        <SectionHeader
          style={styles.heading}
          badge={
            info === undefined && aside === undefined ? undefined : (
              <>
                {info === undefined ? null : (
                  <span {...stylex.props(styles.info)}>
                    <InfoTip>{info}</InfoTip>
                  </span>
                )}
                {aside}
              </>
            )
          }
          description={description}
          id={id}
          title={title}
          variant="group"
        />
        {actions}
      </div>
      <Card padding="none" style={styles.flush}>
        {children}
      </Card>
    </section>
  );
};
