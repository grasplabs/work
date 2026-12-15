import { Heading } from "@grasp-os/ui/components/heading";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type { LinkedCrumb } from "./crumb.tsx";
import { SiteHeader } from "./site-header.tsx";

// One shell for an App and a workflow alike, from the moment it is started
// to every day after: its bar, then the thing itself, with
// Grasp's chat about it docked beside (chat/chat-subject.ts). An App with
// no page yet asks one question in its main area (`ItemStart`).
//
// An App's bar (`ItemBar`, the site's own, site-header.tsx) holds its
// preview's controls, Share and Publish. A canvas has none: what a bar
// would hold floats over its corners (canvas-bar.tsx). Neither repeats what
// the sidebar shows: the way back and the name are drawn only where it
// doesn't.

// The shell's width, which its bar's parts give way to, narrowest last.
// Named "bar" for the container queries of what pages put in it (`@container bar`).
const BAR = "@container bar";

const styles = stylex.create({
  // What floats over a canvas is placed on it (canvas-bar.tsx).
  shell: {
    position: "relative",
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
  state: {
    display: { default: "inline-flex", [`${BAR} (width < 48rem)`]: "none" },
    flexShrink: 0,
    alignItems: "center",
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
});

/** The item's one bar: the way back where the sidebar has none, and where it stands; its views and actions. */
export const ItemBar = ({
  back,
  name,
  inSidebar,
  title,
  lead,
  state,
  status,
  middle,
  actions,
  seamless,
}: {
  back: LinkedCrumb;
  /** The page's heading, for a screen reader. */
  name: string;
  /** Whether the sidebar, while in sight, shows the item's own level: its way back and its name. */
  inSidebar?: boolean;
  /** The item's name after the way back, where nothing else shows it. */
  title?: string;
  /** What stands at the bar's start in place of the way back and the name: an App's views. */
  lead?: ReactNode;
  /** Where it stands: Draft, Live and its label, or its version. */
  state?: ReactNode;
  /**
   * What it is doing now, after where it stands: in the room the bar has
   * free, up against its actions, never taking the name's.
   */
  status?: ReactNode;
  /**
   * The thing's own controls (an App's preview's), centered in the bar;
   * `status` then stands before the actions in the end track.
   */
  middle?: ReactNode;
  /** The page's actions, ending with Publish. */
  actions?: ReactNode;
  /** Whether it stands on a studio's surface (apps/studio-frame.tsx), with no ground or line of its own. */
  seamless?: boolean;
}) => (
  <>
    <h1 {...stylex.props(visuallyHidden)}>{name}</h1>
    <SiteHeader
      actions={actions}
      back={back}
      center={middle}
      inSidebar={inSidebar}
      lead={lead}
      seamless={seamless}
      status={status}
      title={title}
      // Where it stands gives way to its actions where the bar is narrow.
      trailing={
        state === undefined ? null : (
          <span {...stylex.props(styles.state)}>{state}</span>
        )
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
