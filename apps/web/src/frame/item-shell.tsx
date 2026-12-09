import { Heading } from "@grasp-os/ui/components/heading";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { SiteHeader } from "./site-header.tsx";
import type { Crumb } from "./site-header.tsx";

// One shell for an App and a workflow alike, from the moment it is started
// to every day after: one bar, the site's own (site-header.tsx), with the
// way back to their list, the item's name and where it stands on the
// left, and on the right its views, Share and the page's one lime
// action; under it, the thing itself, with
// Grasp's chat about it docked beside (chat/chat-subject.ts). An App with
// no page yet asks one question in its main area (`ItemStart`).

// The shell's width, which its bar's parts give way to, narrowest last.
// Named "bar" for the container queries of what pages put in it (`@container bar`).
const BAR = "@container bar";

const styles = stylex.create({
  shell: {
    containerName: "bar",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  thing: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // Where it stands gives way to its actions where the bar is narrow; a
  // compact one keeps its place down to a bar a phone's width (a phone, or
  // beside the docked chat on a window of 1024px).
  state: {
    display: { default: "inline-flex", [`${BAR} (width < 48rem)`]: "none" },
    flexShrink: 0,
    alignItems: "center",
  },
  stateCompact: {
    display: { default: "inline-flex", [`${BAR} (width < 30rem)`]: "none" },
  },
  // Named for a screen reader, which the trail shows as its last step.
  unseen: {
    position: "absolute",
    width: size.hairline,
    height: size.hairline,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  start: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    backgroundColor: colors.muted,
  },
  startMiddle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "100%",
    paddingInline: space[6],
    paddingBlock: space[12],
  },
  startColumn: {
    display: "flex",
    flexDirection: "column",
    gap: space[6],
    width: "100%",
    maxWidth: "42rem",
    paddingBlockEnd: space[10],
  },
  question: { textAlign: "center" },
  // Its own controls in the middle of the room the bar has free, between
  // the name and the actions; what it is doing after them, at the end.
  middle: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: space[3],
    flexGrow: 1,
    // The controls keep their room; the name before them is cut first.
    flexShrink: 0,
  },
  // What it is doing takes only the room left over, never the name's:
  // it counts for nothing as the row is measured.
  middleEnd: {
    display: "flex",
    justifyContent: "flex-end",
    minWidth: 0,
    contain: "inline-size",
  },
});

/** The item's one bar: back, its name and where it stands; its views and actions. */
export const ItemBar = ({
  back,
  name,
  crumbs,
  state,
  compactState = false,
  status,
  middle,
  actions,
}: {
  back: Crumb;
  name: string;
  /** The trail, where it goes past the item's name (a view of it): back, then the item, by default. */
  crumbs?: readonly Crumb[];
  /** Where it stands: Draft, Live and its label, or its version. */
  state?: ReactNode;
  /**
   * Whether where it stands is short and must be seen (a workflow paused):
   * it gives way only on a phone's bar, not beside the docked chat.
   */
  compactState?: boolean;
  /**
   * What it is doing now, after where it stands: in the room the bar has
   * free, up against its actions, never taking the name's.
   */
  status?: ReactNode;
  /**
   * The thing's own controls (an App's preview's), in the middle of the
   * room the bar has free; `status` then stands after them.
   */
  middle?: ReactNode;
  /** Share, then the page's one lime action, in that order. */
  actions?: ReactNode;
}) => (
  <>
    {/* The page's heading, which the trail shows as its last step. */}
    <h1 {...stylex.props(styles.unseen)}>{name}</h1>
    <SiteHeader
      actions={actions}
      crumbs={crumbs ?? [back, { label: name }]}
      // Where it stands gives way to its actions where the bar is narrow.
      trailing={
        <>
          {state === undefined ? null : (
            <span
              {...stylex.props(
                styles.state,
                compactState && styles.stateCompact
              )}
            >
              {state}
            </span>
          )}
          {middle === undefined ? (
            status
          ) : (
            <div {...stylex.props(styles.middle)}>
              <span />
              {middle}
              <div {...stylex.props(styles.middleEnd)}>{status}</div>
            </div>
          )}
        </>
      }
    />
  </>
);

/** The shell: its bar, then the thing itself filling the rest. */
export const ItemShell = ({
  bar,
  children,
}: {
  bar: ReactNode;
  children: ReactNode;
}) => (
  // Where it is narrow, a page's buttons go to their icons first (Share, a
  // workflow's Runs); where it stands gives way after them (`ItemBar`'s
  // `state`). Its views keep their words (the design kit's tabs never stand
  // as icons alone), the page's main action too, and the item's name gives
  // way last.
  <div {...stylex.props(styles.shell)}>
    {bar}
    <div {...stylex.props(styles.thing)}>{children}</div>
  </div>
);

/**
 * The start, in the main area: one question, in the serif, with the box to
 * answer it in (`composer`) under it, and other ways to start under that.
 */
export const ItemStart = ({
  question,
  composer,
  children,
}: {
  question: ReactNode;
  composer: ReactNode;
  children?: ReactNode;
}) => (
  <section aria-labelledby="item-start" {...stylex.props(styles.start)}>
    <div {...stylex.props(styles.startMiddle)}>
      <div {...stylex.props(styles.startColumn)}>
        <div {...stylex.props(styles.question)}>
          <Heading id="item-start" level={2} size="lg">
            {question}
          </Heading>
        </div>
        {composer}
        {children}
      </div>
    </div>
  </section>
);
