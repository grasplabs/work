import { PageHeader } from "@grasp-os/ui/components/page-header";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
  SidePanelText,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

import { PagePanelHeader } from "../frame/page-panel.tsx";

// What the Brain's shelf pages share (Sources, Memories): the head (the
// title and a line under it), the row under it with the pills at its
// start and the search and the page's actions at its end, laid out by the
// row's own width, the shelf under it, and the panel a thing opens in
// beside the page (the frame's PagePanel), its sections as Damsko's
// inspector-01 lays them out.

// The header by its own width, which the page's panel narrows whatever
// the window's (PillTabs `wrap`): the pills, a 21rem search and the page's
// actions on one line from 48rem; under 26rem not even the pills and the
// actions share a row.
const ONE_LINE = "@container (width >= 48rem)";
const STACKED = "@container (width < 26rem)";

export const shelfStyles = stylex.create({
  // The page's parts a calm step apart.
  page: { gap: space["6"] },
  // The title, and the line under it close below.
  head: { display: "grid", rowGap: space["1"] },
  // The page's actions (Sources' Import files and "…"), side by side
  // always: the "…" never alone. Beside the search on one line; at the
  // pills' row's end when the search takes a row of its own; under the
  // search where the pills leave them no room.
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    marginInlineStart: { default: "auto", [ONE_LINE]: 0, [STACKED]: 0 },
  },
  // The search: on one line with the pills where it has at least what the
  // longest placeholder (French) and the Search button need, growing to a
  // field's width; otherwise a row of its own across the whole header, under
  // the pills and the actions (still before them in the tab order).
  search: {
    order: { default: 1, [ONE_LINE]: 0, [STACKED]: 0 },
    flexGrow: 1,
    flexBasis: { default: "100%", [ONE_LINE]: "21rem" },
    maxWidth: { default: "none", [ONE_LINE]: "32rem" },
    marginInlineStart: { default: 0, [ONE_LINE]: "auto" },
  },
  // A shelf: its cards first, then what else it holds, each part a step apart.
  shelf: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    paddingBlockStart: space["5"],
  },
});

/**
 * A shelf page's head: its title, which takes focus where what had it
 * went and nothing on the shelf takes its place (`heading`), and a quiet
 * line under it.
 */
export const ShelfHead = ({
  title,
  line,
  heading,
}: {
  title: ReactNode;
  line: ReactNode;
  heading: Ref<HTMLSpanElement>;
}) => (
  <div {...stylex.props(shelfStyles.head)}>
    <PageHeader
      title={
        <span ref={heading} tabIndex={-1}>
          {title}
        </span>
      }
    />
    <Text color="muted">{line}</Text>
  </div>
);

/** One section of a shelf's panel: its words, or what it holds. */
export interface PanelPart {
  id: string;
  label: string;
  text?: ReactNode;
  content?: ReactNode;
  /** Whether its content draws its own card (`SidePanelSection`'s `card`). */
  bare?: boolean;
}

/**
 * A thing open beside the shelf, as Damsko's inspector-01 lays one out
 * (SidePanel, its head and its sections), with what that block lacks and
 * the reference's had: the head waiting while the thing is read, and what
 * follows the sections (the registry gap "inspector-01 has no loading
 * state and nothing after its sections").
 */
export const ShelfInspector = ({
  title,
  description,
  meta,
  actions,
  loading,
  sections,
  foot,
  onClose,
}: {
  title: string;
  description: ReactNode;
  meta: ReactNode[] | undefined;
  actions?: ReactNode;
  loading: boolean;
  sections: readonly PanelPart[];
  foot: ReactNode;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={title}>
      <PagePanelHeader
        actions={actions}
        description={description}
        loading={loading}
        meta={meta}
        onClose={onClose}
        title={title}
      />
      <SidePanelContent>
        {sections.map((section) => (
          <SidePanelSection
            card={section.bare !== true}
            key={section.id}
            title={section.label}
          >
            {section.text === undefined ? (
              section.content
            ) : (
              <SidePanelText aria-label={t`Show the whole text`}>
                {section.text}
              </SidePanelText>
            )}
          </SidePanelSection>
        ))}
        {foot}
      </SidePanelContent>
    </SidePanel>
  );
};
