import { Button } from "@grasp-os/ui/components/button";
import {
  ButtonGroup,
  ButtonGroupSeparator,
} from "@grasp-os/ui/components/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, Icon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ComponentProps, RefObject } from "react";

import { StartIndependentRun } from "./start-run.tsx";

// What tries a workflow, in its page's bar, whichever view shows. Its
// builders have Test (`TestControl`), always the draft's dry run, whose
// window docks by the canvas (test-draft.tsx); once a version is live, a
// menu beside it runs that for real, so no press on the button itself ever
// does. Anyone else has Run alone (`RunButton`), which starts what is live.
// While the workflow is paused what runs it for real is out of use, and says
// why; Test tries its draft all the same.

/** The bar too narrow for the word of what tries it. */
const NARROW = "@container bar (width < 37.5rem)";

const styles = stylex.create({
  // Its word gives way to its icon after Share's (share-with-team.tsx), and
  // before the workflow's name does.
  word: {
    display: { default: "contents", [NARROW]: "none" },
  },
  // By its icon alone it is as wide as the bar's other icons.
  control: { width: { default: null, [NARROW]: size.controlSm } },
  item: { display: "grid", rowGap: `calc(${space["1"]} / 2)` },
});

/** How the draft's test stands. */
export interface TestStanding {
  /** Whether its window is open. */
  opened: boolean;
  /** Whether one runs now. */
  going: boolean;
  /** How the last one went, in a word; none before one, or for an earlier draft. */
  status: string | undefined;
}

/** What the bar's Test and the window it opens by the canvas have of each other. */
export interface TestLink {
  /** None while there is nothing to test: no draft that has a drawing, or none read yet. */
  standing: TestStanding | null;
  onStanding: (standing: TestStanding | null) => void;
  /** Opens the window, or closes it; from another view, opens it once the canvas shows. */
  toggle: RefObject<(() => void) | null>;
  /** The button, which takes focus back as the window closes. */
  button: RefObject<HTMLButtonElement | null>;
}

/** Links the bar's Test (`TestControl`) to the window on the canvas (`TestDraft`). */
export const useTestLink = (): TestLink => {
  const [standing, setStanding] = useState<TestStanding | null>(null);
  const toggle = useRef<(() => void) | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return { standing, onStanding: setStanding, toggle, button };
};

/** What Run starts, and where it leads. */
type Runs = Omit<
  ComponentProps<typeof StartIndependentRun>,
  "open" | "onOpenChange" | "returnTo"
>;

/** Run, for whoever doesn't build it: starts the live version by hand, in a dialog. */
export const RunButton = (runs: Runs) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const word = t({
    message: "Run",
    context: "start a workflow's run by hand",
  });
  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={word}
        disabled={runs.paused}
        focusableWhenDisabled
        onClick={() => {
          setOpen(true);
        }}
        ref={button}
        size="sm"
        style={styles.control}
        tooltip={
          runs.paused
            ? t`This workflow is paused, so it doesn't start new runs. Someone who builds it can resume it.`
            : word
        }
        variant="outline"
      >
        <Icon icon={PlayIcon} />
        <span {...stylex.props(styles.word)}>{word}</span>
      </Button>
      <StartIndependentRun
        {...runs}
        onOpenChange={setOpen}
        open={open}
        returnTo={() => button.current}
      />
    </>
  );
};

/** More ways to run it, beside Test: its live version, for real. */
const RunMenu = (runs: Runs) => {
  const { t } = useLingui();
  const [running, setRunning] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`More run options`}
            ref={button}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          // The dialog it opens takes the focus, and gives it back.
          finalFocus={running ? "none" : "trigger"}
        >
          <DropdownMenuItem
            disabled={runs.paused}
            icon={PlayIcon}
            label={t`Run live version`}
            onSelect={() => {
              setRunning(true);
            }}
          >
            <span {...stylex.props(styles.item)}>
              <span>{t`Run live version`}</span>
              {/* Out of use, the whole item is dimmed: why reads as its name does. */}
              <Text
                as="span"
                color={runs.paused ? "default" : "muted"}
                size="xs"
              >
                {runs.paused
                  ? t`Paused. Resume it in Settings first.`
                  : t`Runs the published version for real`}
              </Text>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <StartIndependentRun
        {...runs}
        onOpenChange={setRunning}
        open={running}
        returnTo={() => button.current}
      />
    </>
  );
};

/**
 * Test, for its builders: opens the draft's test by the canvas, and closes
 * it. Beside it, once a version is live, the menu that runs that
 * (`RunMenu`). `blocked` says why it can't be tested just now; unset while
 * it can, or while its draft isn't read yet, which the button says itself.
 */
export const TestControl = ({
  link: { standing, button },
  shown,
  blocked,
  onTest,
  live,
  ...runs
}: Omit<Runs, "live"> & {
  /** Its live version; null before the first. */
  live: number | null;
  link: TestLink;
  /** Whether the canvas shows, and so the window, if it is open. */
  shown: boolean;
  blocked: string | undefined;
  onTest: () => void;
}) => {
  const { t } = useLingui();
  const { opened = false, going = false, status } = standing ?? {};
  const word = t`Test`;
  // Begins with the word on the button in every language, so someone who
  // says what they see presses it.
  const name = status === undefined ? word : `${word} · ${status}`;
  const open = opened && shown;
  // Left on: a window already open can always be closed again.
  const off = !open && (standing === null || blocked !== undefined);
  const does =
    status === undefined ? t`Try the draft safely: nothing is sent.` : name;
  const test = (
    <Button
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={name}
      // Held on while its window is open, as a menu's button is.
      data-open={open ? "" : undefined}
      disabled={off}
      focusableWhenDisabled
      onClick={onTest}
      ref={button}
      size="sm"
      style={styles.control}
      tooltip={
        off ? (blocked ?? t`You can test once the draft has loaded.`) : does
      }
      variant={live === null ? "outline" : "ghost"}
    >
      {going ? <Spinner /> : <Icon icon={PlayIcon} />}
      <span {...stylex.props(styles.word)}>{word}</span>
    </Button>
  );
  return live === null ? (
    test
  ) : (
    <ButtonGroup aria-label={t`Test and run`}>
      {test}
      <ButtonGroupSeparator />
      <RunMenu {...runs} live={live} />
    </ButtonGroup>
  );
};
