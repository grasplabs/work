import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import { EyeIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { scrollbarHidden, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { UnsavedNote } from "../drafts/unsaved-note.tsx";
import { formatList } from "../format.ts";
import { shownFailure } from "../frame/page-states.tsx";
import { corners } from "./corners.stylex.ts";
import type { Test } from "./use-test.ts";

// What a test's window is made of, docked by the canvas or as a sheet on a
// phone: its title and Close, what scrolls, and what stands by its buttons.

/** How far what is cut off at the window's foot fades out. */
const FADE = space["8"];

const styles = stylex.create({
  // Docked in the open step's place, on the high lift, with the corner of a
  // block of steps. As tall as its place; where that is short of what it
  // holds at the least, it scrolls whole.
  docked: {
    "--damsko-side-panel-pad": space["4"],
    position: "static",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    boxSizing: "border-box",
    width: "auto",
    minWidth: 0,
    minHeight: 0,
    margin: 0,
    padding: space.sidePanelPad,
    overflowY: "auto",
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "CanvasText",
    borderRadius: corners.panel,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    color: colors.bodyForeground,
    userSelect: "text",
  },
  // Its head, as a popover's: the title, and under it what it does.
  head: { display: "grid", rowGap: space["1"] },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingUi,
    color: colors.foreground,
    textWrap: "balance",
  },
  description: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  // Its buttons, at the end of its foot, the main one last.
  footer: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: space["2"],
  },
  // What scrolls, between the title and the buttons, which stay in place.
  scroll: {
    // Nothing in it, as while a test goes on: no room kept for it.
    display: { default: "block", ":has(> :empty)": "none" },
    minWidth: 0,
    // Where hardly any room is left, the whole window scrolls instead.
    flexShrink: 1,
    minHeight: "3rem",
    overflowY: "auto",
    overscrollBehavior: "contain",
    paddingBlock: space["1"],
  },
  scrollDocked: {
    // As tall as it may be: the buttons stay at the window's foot.
    flexGrow: 1,
    // Room for a field's ring, and for a row that opens, whose fill stands
    // out of it, at the edge that clips them.
    marginInline: `calc(-1 * ${size.collapsiblePadding})`,
    paddingInline: size.collapsiblePadding,
    // More below fades out there (`useScrollEdges`), and what takes focus
    // stops clear of it.
    scrollPaddingBlockEnd: FADE,
    maskImage: {
      default: null,
      ":is([data-under-end])": {
        default: `linear-gradient(to bottom, black calc(100% - ${FADE}), transparent)`,
        [media.forcedColors]: "none",
      },
    },
  },
  // In the sheet, a line over the buttons while there is more below: its
  // rows are controls, which no fade washes out.
  scrollSheet: {
    marginBlockStart: space["4"],
    paddingInline: space["6"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: "transparent",
      ":is([data-under-end])": colors.border,
    },
  },
  content: { display: "grid", rowGap: space["5"], minWidth: 0 },
  // What is said by the buttons: rows of the window itself, and in the
  // sheet, whose parts each keep their own edges, a part of its own.
  notesDocked: { display: "contents" },
  notesSheet: {
    display: { default: "flex", ":empty": "none" },
    flexDirection: "column",
    flexShrink: 0,
    rowGap: space["3"],
    marginBlockStart: space["4"],
    paddingInline: space["6"],
  },
  // The title and Close, which stays at its first line however long it is.
  top: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
  named: { display: "flex", alignItems: "center", gap: space["2"] },
  see: { alignSelf: "flex-start" },
});

/** Closes the window: its button takes focus back, as it does from the sheet. */
export const CloseContext = createContext<() => void>(() => {
  // Outside a window, nothing to close.
});

const DockedHeader = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.head)}>{children}</div>
);
const DockedTitle = ({ children }: { children: ReactNode }) => (
  <h2 {...stylex.props(styles.title)}>{children}</h2>
);
const DockedDescription = ({ children }: { children: ReactNode }) => (
  <p {...stylex.props(styles.description)}>{children}</p>
);
const DockedFooter = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.footer)}>{children}</div>
);
/** What closes the docked window as it shows a step: opening that step's panel takes the window's place, and closes it. */
const DockedClose = ({
  children,
}: {
  asChild: true;
  children: ReactNode;
}): ReactNode => children;

/** What the window is made of docked by the canvas, and as a sheet on a phone. */
const dockedParts = {
  Header: DockedHeader,
  Title: DockedTitle,
  Description: DockedDescription,
  Footer: DockedFooter,
  Close: DockedClose,
};
const sheetParts = {
  Header: DialogHeader,
  Title: DialogTitle,
  Description: DialogDescription,
  Footer: DialogFooter,
  Close: DialogClose,
};

/** Tucks the window away: its button, which says how the test went, brings it back as it was. */
const SeeSteps = () => {
  const { t } = useLingui();
  const close = use(CloseContext);
  return (
    <Button
      onClick={close}
      size="sm"
      style={styles.see}
      type="button"
      variant="ghost"
    >
      <Icon icon={EyeIcon} />
      {t`See the steps on the canvas`}
    </Button>
  );
};

/** That the draft can't run as it is, and which steps to finish; nothing where it can. */
const Unfinished = ({
  steps,
}: {
  /** Their names: none where what is wrong is no step's. */
  steps: readonly string[] | undefined;
}) => {
  const { t } = useLingui();
  if (steps === undefined) {
    return null;
  }
  const names = formatList(steps);
  return (
    <Alert variant="warning">
      <AlertTitle>{t`Not ready to test`}</AlertTitle>
      <AlertDescription>
        {steps.length === 0
          ? t`The draft has something to fix first. Publish shows what.`
          : t`Open these steps on the canvas and finish them first: ${names}.`}
      </AlertDescription>
    </Alert>
  );
};

/** Puts the docked window away, what is filled in and the last result kept; a test that goes on, goes on. */
const CloseTest = () => {
  const { t } = useLingui();
  const close = use(CloseContext);
  return (
    <Button
      aria-label={t`Close`}
      onClick={close}
      size="icon-xs"
      type="button"
      variant="ghost"
    >
      <Icon icon={XIcon} />
    </Button>
  );
};

/**
 * Why what was pressed didn't go through, in its plain sentence, with core's
 * reference to copy for support where it gave one: never in the words. Where
 * core says only that something failed, what happened and what to do next.
 */
const TestFailed = ({ failure }: { failure: string | undefined }) => {
  const { t } = useLingui();
  if (failure === undefined) {
    return null;
  }
  const { sentence, reference } = shownFailure(failure);
  const bare =
    reference === undefined
      ? t`The test couldn't start. Try again.`
      : t`The test couldn't start. Try again, or send the reference to support.`;
  const said = sentence ?? bare;
  return (
    <Alert variant="destructive">
      <AlertDescription>{said}</AlertDescription>
      {reference === undefined ? null : (
        <AlertAction>
          <CopyButton size="xs" value={reference} variant="outline">
            {t`Copy reference`}
          </CopyButton>
        </AlertAction>
      )}
    </Alert>
  );
};

/** What scrolls in the window, once it has less room than that takes. */
const Scroll = ({
  sheet,
  children,
}: {
  sheet: boolean;
  children: ReactNode;
}) => {
  const edges = useScrollEdges({ axis: "block" });
  return (
    <div
      data-slot="test-scroll"
      ref={edges}
      {...stylex.props(
        styles.scroll,
        sheet ? styles.scrollSheet : styles.scrollDocked,
        scrollbarHidden
      )}
    >
      <div {...stylex.props(styles.content)}>{children}</div>
    </div>
  );
};

/** The test window's rows: its title, what scrolls and its buttons. */
export const Rows = ({
  title,
  line,
  going = false,
  test,
  compact = false,
  children,
  footer,
}: {
  title: string;
  line: string;
  /** Whether a test goes on: said beside the title. */
  going?: boolean;
  /** Why nothing starts, or what was pressed didn't go through: by the buttons, never scrolled away. */
  test: Pick<Test, "failure" | "sheet" | "unfinished" | "unsaved">;
  /** Whether it shows one test run, which the canvas shows too. */
  compact?: boolean;
  children: ReactNode;
  footer: ReactNode;
}) => {
  const { sheet, failure, unfinished, unsaved } = test;
  const { Header, Title, Description, Footer, Close } = sheet
    ? sheetParts
    : dockedParts;
  const named = (
    <Title>
      <span {...stylex.props(styles.named)}>
        {going ? <Spinner /> : null}
        {title}
      </span>
    </Title>
  );
  return (
    <>
      <Header>
        {/* The sheet has a Close of its own, in its corner. */}
        {sheet ? (
          named
        ) : (
          <div {...stylex.props(styles.top)}>
            {named}
            <CloseTest />
          </div>
        )}
        <Description>{line}</Description>
      </Header>
      {/* Said as it changes: a heading is read only where one goes. */}
      <output {...stylex.props(visuallyHidden)}>{title}</output>
      <Scroll sheet={sheet}>{children}</Scroll>
      <div {...stylex.props(sheet ? styles.notesSheet : styles.notesDocked)}>
        {/* Docked, the canvas stands beside it already. */}
        {compact && sheet ? <SeeSteps /> : null}
        <UnsavedNote Close={Close} unsaved={unsaved} />
        {unsaved === undefined ? <Unfinished steps={unfinished} /> : null}
        <TestFailed failure={failure} />
      </div>
      <Footer>{footer}</Footer>
    </>
  );
};

/** The window docked in `place`, by the canvas's frame: Escape in it closes it, as Close does. */
export const DockedWindow = ({
  place,
  onClose,
  children,
}: {
  place: HTMLElement;
  onClose: () => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return createPortal(
    <dialog
      aria-label={t`Test this draft`}
      data-slot="test-window"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
      open
      {...stylex.props(styles.docked)}
    >
      {children}
    </dialog>,
    place
  );
};
