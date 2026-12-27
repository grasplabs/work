import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { hasRewriteText } from "@grasp-os/shared/home-skills";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpIcon,
  Icon,
  UndoIcon,
  WandSparklesIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui, Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";
import type { FocusEvent, ReactNode } from "react";

import { Why } from "../../components/why-tooltip.tsx";
import { layout, surface } from "../tray-styles.ts";
import { useTakesFocus } from "../use-takes-focus.ts";
import type { Rewriting } from "./use-rewrite.ts";

const styles = stylex.create({
  strip: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    rowGap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: { default: "3rem", [media.maxSmOrCoarse]: "3.25rem" },
    paddingBlock: space["2"],
    // With an `xs` button's own room, its words stand on the letter's edge.
    paddingInline: space["1"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    borderEndStartRadius: `calc(${radius.lg} - ${size.hairline})`,
    borderEndEndRadius: `calc(${radius.lg} - ${size.hairline})`,
    cornerShape: radius.shape,
    outline: "none",
  },
  // While it rewrites, it stays in sight at the foot of the page as a long
  // text scrolls under it, on the block's own ground.
  docked: {
    position: "sticky",
    insetBlockEnd: `calc(-1 * ${size.appShellPageRoomBelow})`,
    zIndex: 1,
  },
  ways: {
    display: "flex",
    flexWrap: "wrap",
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  away: { display: "inline-flex", flexShrink: 0, alignSelf: "flex-start" },
  telling: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexBasis: "100%",
    minWidth: 0,
    margin: 0,
  },
  // Why nothing changed, on a line of its own under the instruction.
  note: { flexBasis: "100%", minWidth: 0, paddingInline: space["2"] },
});

/** A press on one of its parts keeps the bar; one anywhere else puts it away. */
export const staysIn = (event: FocusEvent<HTMLElement>): boolean =>
  // Another window has the focus now: the field has it again on the way back.
  document.activeElement === event.currentTarget ||
  (event.relatedTarget instanceof Node &&
    event.currentTarget
      .closest("[data-rewriting]")
      ?.contains(event.relatedTarget) === true);

/** Takes the last rewrite back, for as long as nothing was typed after it. */
const UndoRewrite = ({
  rewriting,
  among = false,
}: {
  rewriting: Rewriting;
  /** Among the controls it is an icon, as their room is for the ways to rewrite. */
  among?: boolean;
}) => {
  const { t } = useLingui();
  if (rewriting.placed === undefined) {
    return null;
  }
  return among ? (
    <Button
      aria-label={t`Undo rewrite`}
      disabled={rewriting.busy !== undefined}
      onClick={() => {
        rewriting.undo();
      }}
      size="icon-xs"
      variant="ghost"
    >
      <Icon icon={UndoIcon} />
    </Button>
  ) : (
    <Button
      onClick={() => {
        rewriting.undo();
      }}
      size="xs"
      variant="ghost"
    >
      <Icon icon={UndoIcon} />
      <Trans>Undo rewrite</Trans>
    </Button>
  );
};

/** What to make of the part picked, in the person's own words: the strip's whole width. */
const Telling = ({
  rewriting,
  whole,
}: {
  rewriting: Rewriting;
  /** Whether all of the text is picked. */
  whole: boolean;
}) => {
  const { t } = useLingui();
  const { asked, busy } = rewriting;
  const field = useTakesFocus<HTMLInputElement>(true);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (asked.trim() !== "") {
          void rewriting.apply({ tone: "other", text: asked });
        }
      }}
      {...stylex.props(styles.telling)}
    >
      <InputGroup size="sm">
        <InputGroupInput
          aria-label={whole ? t`Rewrite your reply` : t`Rewrite selection`}
          autoComplete="off"
          readOnly={busy !== undefined}
          maxLength={homeBriefLimits.maxRewriteInstruction}
          onValueChange={(next) => {
            rewriting.ask(next);
          }}
          placeholder={t`Describe how to rewrite this…`}
          ref={field}
          value={asked}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label={t`Rewrite`}
            status={busy === "other" ? "loading" : "idle"}
            focusableWhenDisabled
            disabled={busy !== undefined || asked.trim() === ""}
            type="submit"
          >
            <Icon icon={ArrowUpIcon} />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <Button
        aria-label={t`Back to the options`}
        onClick={() => {
          rewriting.tell(false);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </form>
  );
};

/** The ways to rewrite the part picked that are ready to press, and Other, to say how. */
const Ways = ({ rewriting }: { rewriting: Rewriting }) => {
  const { t } = useLingui();
  const tones = [
    { tone: "shorter", label: t`Shorter` },
    { tone: "warmer", label: t`Warmer` },
    { tone: "direct", label: t`More direct` },
    { tone: "formal", label: t`Formal` },
  ] as const;
  const row = useRef<HTMLFieldSetElement>(null);
  const { asking } = rewriting;
  useLayoutEffect(() => {
    // Focus comes here when Rewrite was pressed, and when what had it is
    // gone: the line to say how in. From words picked it stays in them.
    if (asking || document.activeElement === document.body) {
      row.current?.focus({ preventScroll: true });
    }
  }, [asking]);
  return (
    <>
      <fieldset
        aria-label={t`Ways to rewrite`}
        ref={row}
        tabIndex={-1}
        {...stylex.props(styles.ways, layout.landing)}
      >
        {tones.map(({ tone, label }) => (
          <Button
            key={tone}
            status={rewriting.busy === tone ? "loading" : "idle"}
            disabled={rewriting.busy !== undefined}
            focusableWhenDisabled
            onClick={() => {
              void rewriting.apply({ tone });
            }}
            size="xs"
            variant="ghost"
          >
            {label}
          </Button>
        ))}
        <Button
          disabled={rewriting.busy !== undefined}
          onClick={() => {
            rewriting.tell(true);
          }}
          size="xs"
          variant="ghost"
        >
          <Trans context="a custom rewrite instruction">Other</Trans>
        </Button>
      </fieldset>
      <span {...stylex.props(styles.away)}>
        <UndoRewrite among rewriting={rewriting} />
        <Button
          aria-label={t`Close rewrite`}
          onClick={() => {
            rewriting.drop();
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
    </>
  );
};

/**
 * What rewrites the part picked, in the strip's place: the ways ready to
 * press, or the line that says how. They stand after the field, so Tab goes
 * from the words picked to them and they stay.
 */
const RewriteControls = ({
  rewriting,
  whole,
}: {
  rewriting: Rewriting;
  whole: boolean;
}) => {
  const { note, telling } = rewriting;
  return (
    <>
      {telling ? (
        <Telling rewriting={rewriting} whole={whole} />
      ) : (
        <Ways rewriting={rewriting} />
      )}
      <output
        {...stylex.props(note === undefined ? visuallyHidden : styles.note)}
      >
        {note === undefined ? null : (
          <Text as="span" color="muted" size="xs">
            {note}
          </Text>
        )}
      </output>
    </>
  );
};

export const RewriteStrip = ({
  rewriting,
  children,
}: {
  rewriting: Rewriting;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const { picked, text, whole } = rewriting;
  const empty = !hasRewriteText(text);
  return (
    <div
      aria-label={picked === undefined ? undefined : t`Rewrite`}
      onBlur={(event) => {
        if (picked !== undefined && !staysIn(event)) {
          rewriting.close();
        }
      }}
      onKeyDown={(event) => {
        if (
          !rewriting.telling &&
          !event.nativeEvent.isComposing &&
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          if (event.shiftKey) {
            rewriting.redo();
          } else {
            rewriting.undo();
          }
        }
        if (
          event.key === "Escape" &&
          picked !== undefined &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          if (rewriting.telling) {
            rewriting.tell(false);
          } else {
            rewriting.drop();
          }
        }
      }}
      role="toolbar"
      // A press between its buttons stays in the strip.
      tabIndex={-1}
      {...stylex.props(
        styles.strip,
        surface.ground,
        picked !== undefined && styles.docked
      )}
    >
      {picked === undefined ? (
        <>
          {rewriting.enabled ? (
            <>
              <Why why={empty ? t`Write your message first.` : undefined}>
                <Button
                  disabled={empty}
                  focusableWhenDisabled
                  onClick={() => {
                    rewriting.pickAll();
                  }}
                  size="xs"
                  variant="ghost"
                >
                  <Icon icon={WandSparklesIcon} />
                  <Trans>Rewrite</Trans>
                </Button>
              </Why>
              <UndoRewrite rewriting={rewriting} />
            </>
          ) : null}
          {children}
        </>
      ) : (
        <RewriteControls rewriting={rewriting} whole={whole} />
      )}
    </div>
  );
};
