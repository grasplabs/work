import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  PopoverClose,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
} from "@grasp-os/ui/components/popover";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import { EyeIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { scrollbarHidden, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { UnsavedNote } from "../drafts/unsaved-note.tsx";
import { ErrorText } from "../errors/error-text.tsx";
import { formatList } from "../format.ts";
import type { Test } from "./use-test.ts";

// What a test's window is made of, beside its button or as a sheet on a
// phone: its title and Close, what scrolls, and what stands by its buttons;
// and how much room it has.

/** How far what is cut off at the window's foot fades out. */
const FADE = space["8"];

const styles = stylex.create({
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
  scrollBeside: {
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
  notesBeside: { display: "contents" },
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
  title: { display: "flex", alignItems: "center", gap: space["2"] },
  see: { alignSelf: "flex-start" },
});

/** What the window is made of beside its button, and as a sheet on a phone. */
const besideParts = {
  Header: PopoverHeader,
  Title: PopoverTitle,
  Description: PopoverDescription,
  Footer: PopoverFooter,
  Close: PopoverClose,
};
const sheetParts = {
  Header: DialogHeader,
  Title: DialogTitle,
  Description: DialogDescription,
  Footer: DialogFooter,
  Close: DialogClose,
};

/** Tucks the window away: its button, which says how the test went, brings it back as it was. */
const SeeSteps = ({
  Close,
}: {
  Close: typeof PopoverClose | typeof DialogClose;
}) => {
  const { t } = useLingui();
  return (
    <Close asChild>
      <Button size="sm" style={styles.see} type="button" variant="ghost">
        <Icon icon={EyeIcon} />
        {t`See the steps on the canvas`}
      </Button>
    </Close>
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

/** Puts the window beside its button away, what is filled in and the last result kept; a test that goes on, goes on. */
const CloseTest = () => {
  const { t } = useLingui();
  return (
    <PopoverClose asChild>
      <Button
        aria-label={t`Close`}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </PopoverClose>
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
        sheet ? styles.scrollSheet : styles.scrollBeside,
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
    : besideParts;
  const named = (
    <Title>
      <span {...stylex.props(styles.title)}>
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
      <div {...stylex.props(sheet ? styles.notesSheet : styles.notesBeside)}>
        {compact ? <SeeSteps Close={Close} /> : null}
        <UnsavedNote Close={Close} unsaved={unsaved} />
        {unsaved === undefined ? <Unfinished steps={unfinished} /> : null}
        <ErrorText>{failure}</ErrorText>
      </div>
      <Footer>{footer}</Footer>
    </>
  );
};

/**
 * Gives `form` the room its window has, kept as the window is placed anew:
 * the UI SDK measures it on the window alone (`--available-height`, which
 * nothing in it inherits), and the form needs it to keep its buttons in
 * sight while what is above them scrolls.
 */
export const watchRoom = (form: HTMLFormElement): (() => void) => {
  const window = form.closest<HTMLElement>('[data-slot="popover-content"]');
  const take = (): void => {
    const room = window?.style.getPropertyValue("--available-height") ?? "";
    if (room !== form.style.getPropertyValue("--test-room")) {
      form.style.setProperty("--test-room", room);
    }
  };
  const observer = new MutationObserver(take);
  if (window !== null) {
    observer.observe(window, { attributeFilter: ["style"] });
  }
  take();
  return () => {
    observer.disconnect();
  };
};

/** How tall the window of `form` is with all it holds in sight, whatever room it has now; 0 before it shows. */
const wholeHeight = (form: HTMLFormElement): number => {
  const window = form.closest<HTMLElement>('[data-slot="popover-content"]');
  const height = window?.offsetHeight ?? 0;
  // What is cut off: where the form scrolls, and where the window does once hardly any room is left.
  const cut = [
    ...(window?.querySelectorAll(
      '[data-slot="popover-body"], [data-slot="test-scroll"]'
    ) ?? []),
  ].map(({ scrollHeight, clientHeight }) => scrollHeight - clientHeight);
  return height === 0 ? 0 : cut.reduce((sum, each) => sum + each, height);
};

/**
 * How tall the window is with all there is to fill in, read once as that
 * shows: a line opened since scrolls, and never moves the window. Undefined
 * until then; 0 for a test that goes or went, which may scroll so that the
 * steps it takes stay in sight.
 */
export const useTall = (
  form: HTMLFormElement | null,
  view: Test["view"]
): number | undefined => {
  const [tall, setTall] = useState<number>();
  useEffect(() => {
    if (form === null || view !== "setup") {
      return () => {
        // Nothing watched.
      };
    }
    const sizes = new ResizeObserver(() => {
      const whole = wholeHeight(form);
      if (whole > 0) {
        setTall(whole);
        sizes.disconnect();
      }
    });
    sizes.observe(form);
    return () => {
      sizes.disconnect();
    };
  }, [form, view]);
  return view === "setup" ? tall : 0;
};
