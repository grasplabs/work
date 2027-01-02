import { chatReactions } from "@grasp-os/shared/chat";
import type { ChatRating } from "@grasp-os/shared/chat";
import { bubbleCorner } from "@grasp-os/ui/components/bubble.stylex";
import { Button } from "@grasp-os/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { announce, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars, ringInsetMarker } from "@grasp-os/ui/lib/vars.stylex";
import { SmilePlusIcon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";

import { useCore } from "../../core/use-core.ts";
import { rated } from "../chat-watch.ts";

// The person's reaction to an answer: any one emoji, kept as the answer's
// rating (`chats.rate`). The button among the answer's actions opens the
// six at hand; More puts every emoji in their place. The one chosen stands
// beside the actions, or on the corner of the bubble of a Soul's answer
// (talk-bubble.tsx), and a press on it takes it back. What a Soul puts on what
// the person wrote stands on that bubble's corner the same way, and only shows.

/** Every emoji in `locale`, and the grid that shows them. */
const loadEmoji = async (locale: string) => {
  const [{ emojiIn }, { EmojiGrid: Grid }] = await Promise.all([
    import("./emoji-data.ts"),
    import("./emoji-grid.tsx"),
  ]);
  return { Grid, data: await emojiIn(locale) };
};

/** Half as high as a reaction on a bubble's corner. */
const cornerHalf = "0.9375rem";

const styles = stylex.create({
  // The popover's own size, room and corner, for a bar of buttons.
  bar: {
    "--damsko-popover-padding": space["1"],
    "--damsko-radius-xl": radius.full,
    "--damsko-radius-shape": "round",
    display: "contents",
  },
  card: {
    "--damsko-popover-padding": space["2"],
    display: "contents",
  },
  popover: { width: "max-content" },
  // Never squeezed into the room over its button: it opens under it instead.
  whole: { minHeight: `min(19rem, 100dvh - 2 * ${space.popupGutter})` },
  // Its buttons, each as large as a finger needs where one presses.
  choices: {
    // From the scale: `size.controlSm` is this very variable, which the
    // answer's foot makes smaller.
    "--damsko-control-sm": {
      default: space["8"],
      [media.pointerCoarse]: size.tapTarget,
    },
    "--tap-room-inline": "0px",
    "--tap-room-block": "0px",
    display: "flex",
    gap: { default: "0.125rem", [media.pointerCoarse]: 0 },
  },
  // Apple draws an emoji left of its middle and high at small sizes. Drawn at
  // 28px and scaled down it stands in the middle; it adds nothing to its
  // button's height.
  glyph: { fontSize: "1.75rem", lineHeight: 0, pointerEvents: "none" },
  large: { transform: "translateY(0.5px) scale(calc(22 / 28))" },
  small: { transform: "scale(calc(17 / 28))" },
  own: {
    // Where a finger presses, as far from the last action as its target reaches.
    "--tap-room-inline": { default: null, [media.pointerCoarse]: space["2"] },
    marginInlineStart: { default: null, [media.pointerCoarse]: space["1"] },
    display: "inline-flex",
    opacity: { default: 1, "@starting-style": 0 },
    transform: { default: "none", "@starting-style": "scale(0.6)" },
    transitionProperty: "opacity, transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  gone: { opacity: 0, transform: "scale(0.6)" },
  // Half over the edge of its bubble's corner, in the room the bubble cuts for
  // it. Anything longer grows outwards: its inner end stays where it is.
  corner: {
    "--damsko-control-sm": `calc(2 * ${cornerHalf})`,
    "--tap-room-inline": null,
    position: "absolute",
    zIndex: 1,
    insetBlockStart: `calc(-1 * (${bubbleCorner.over} + ${cornerHalf}))`,
    insetInlineStart: `calc(100% - ${bubbleCorner.inside} - ${cornerHalf})`,
    marginInlineStart: 0,
  },
  // Under files sent without a word, which have no bubble: at their end.
  under: { alignSelf: "flex-end" },
  // Where it only shows: as large as its button, with nothing to press.
  kept: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.controlSm,
    height: size.controlSm,
  },
  // On a corner it has its button's ground too: it stands half off the bubble.
  keptCorner: {
    borderRadius: radius.full,
    cornerShape: "round",
    backgroundColor: colors.control,
    boxShadow: shadow.bevelMuted,
    outline: {
      default: "none",
      [media.forcedColors]: `${size.hairline} solid`,
    },
  },
});

/** An emoji, centred as it is painted; its button carries the name. */
export const Glyph = ({
  emoji,
  small = false,
}: {
  emoji: string;
  small?: boolean;
}) => (
  <span
    aria-hidden="true"
    {...stylex.props(styles.glyph, small ? styles.small : styles.large)}
  >
    {emoji}
  </span>
);

/** What each reaction at hand says to those who hear the page; any other is said as itself. */
const useReactionNames = (): Readonly<Record<string, string>> => {
  const { t } = useLingui();
  return {
    "👍": t`Like`,
    "❤️": t`Love`,
    "😂": t`Haha`,
    "😮": t`Wow`,
    "🙏": t`Thanks`,
    "👀": t`Looking`,
  };
};

/**
 * The last save of each answer's reaction on its way, by `answerKey`: the
 * next waits for it, so what core keeps is the one chosen last.
 */
const saving = new Map<string, Promise<boolean>>();

/**
 * Runs `save`, which gives whether it went through and never fails, once
 * those of the same answer before it are done: gives that, and whether no
 * other came after it meanwhile.
 */
const inTurn = async (
  answer: string,
  save: () => Promise<boolean>
): Promise<{ saved: boolean; last: boolean }> => {
  const before = saving.get(answer);
  const run = async (): Promise<boolean> => {
    await before;
    return await save();
  };
  const mine = run();
  saving.set(answer, mine);
  const saved = await mine;
  const last = saving.get(answer) === mine;
  if (last) {
    saving.delete(answer);
  }
  return { saved, last };
};

/** An answer among all chats': a message's ID is its chat's own. */
const answerKey = (chatId: string, id: number | undefined): string =>
  JSON.stringify([chatId, id]);

/**
 * The person's reaction to `answer`: the one core keeps, or the one they
 * chose here (`null` for taken back) for as long as it is being saved. One
 * that isn't saved goes back to the one core keeps, and says so, unless
 * they chose yet another meanwhile or went to another chat.
 */
export const useReaction = (
  chatId: string,
  answer: { id: number; rating?: ChatRating } | undefined
) => {
  const { t } = useLingui();
  const core = useCore();
  const key = answerKey(chatId, answer?.id);
  const [chosen, setChosen] = useState<{
    answer: string;
    value: string | null;
  }>();
  /** The chat shown now: none once the answer is gone from the page. */
  const shown = useRef<string>(undefined);
  useEffect(() => {
    shown.current = chatId;
    return () => {
      shown.current = undefined;
    };
  }, [chatId]);
  const value =
    chosen?.answer === key ? chosen.value : (answer?.rating?.value ?? null);
  const react = async (next: string | null): Promise<void> => {
    if (answer === undefined) {
      return;
    }
    const { id } = answer;
    const rating = next === null ? null : { value: next };
    const picked = { answer: key, value: next };
    setChosen(picked);
    const { saved, last } = await inTurn(key, async () => {
      try {
        await core.withSession(
          async ({ chats }) => {
            await chats.rate(chatId, id, rating);
          },
          undefined,
          { repeatable: true }
        );
      } catch {
        return false;
      }
      rated(core, chatId, id, rating);
      return true;
    });
    setChosen((now) => (now === picked ? undefined : now));
    if (!saved && last && shown.current === chatId) {
      toast.error(t`Your reaction wasn't saved. Try again.`);
    }
  };
  return { answer: key, value: value ?? undefined, react };
};

/** The button that opens the reactions, among an answer's actions. */
export const ReactionPicker = ({
  ref,
  side = "top",
  value,
  onPick,
}: {
  ref: Ref<HTMLButtonElement>;
  /** Where the six open: over the actions, unless they stand beside a bubble with a corner to keep free. */
  side?: "bottom" | "top";
  value: string | undefined;
  /** Gets the emoji pressed, or `null` for the person's own, pressed again. */
  onPick: (reaction: string | null) => void;
}) => {
  const { t, i18n } = useLingui();
  const names = useReactionNames();
  const [open, setOpen] = useState(false);
  // Every emoji, once asked for: the grid in the bar's place.
  const [every, setEvery] = useState<Awaited<ReturnType<typeof loadEmoji>>>();
  // Counts each time it opens or closes: a grid asked for before is let go.
  const turned = useRef(0);
  const turn = (next: boolean) => {
    turned.current += 1;
    setOpen(next);
    if (next) {
      setEvery(undefined);
    }
  };
  const pick = (reaction: string) => {
    turn(false);
    onPick(reaction === value ? null : reaction);
  };
  // Another than the six takes the last one's place, to be pressed again too.
  const atHand: readonly string[] =
    value === undefined || chatReactions.some((each) => each === value)
      ? chatReactions
      : [value, ...chatReactions.slice(0, -1)];
  return (
    <div {...stylex.props(every === undefined ? styles.bar : styles.card)}>
      <Popover open={open} onOpenChange={turn}>
        <PopoverTrigger asChild>
          <Button
            ref={ref}
            aria-label={t`React`}
            size="icon-sm"
            tooltipSide={side}
            variant="ghost"
          >
            <Icon icon={SmilePlusIcon} />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side={side}
          style={[styles.popover, every !== undefined && styles.whole]}
        >
          {every === undefined ? (
            <div {...stylex.props(styles.choices, ringInsetMarker)}>
              {atHand.map((reaction) => (
                <Button
                  key={reaction}
                  aria-label={names[reaction] ?? reaction}
                  aria-pressed={reaction === value}
                  onClick={() => {
                    pick(reaction);
                  }}
                  size="icon-sm"
                  variant="ghost"
                >
                  <Glyph emoji={reaction} />
                </Button>
              ))}
              {/* Its press loads the grid and the emoji; the button says so, and should it fail. */}
              <Button
                aria-label={t`More emoji`}
                onClick={async () => {
                  const asked = turned.current;
                  const loaded = await loadEmoji(i18n.locale);
                  if (turned.current === asked) {
                    setEvery(loaded);
                  }
                }}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={PlusIcon} />
              </Button>
            </div>
          ) : (
            <every.Grid data={every.data} onPick={pick} />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
};

/** A reaction that only shows, `said` to those who hear the page. */
const Kept = ({
  corner,
  emoji,
  said,
}: {
  corner: boolean;
  emoji: string;
  said: string;
}) => (
  <span {...stylex.props(styles.kept, corner && styles.keptCorner)}>
    <Glyph emoji={emoji} small />
    <span {...stylex.props(visuallyHidden)}>{said}</span>
  </span>
);

/**
 * The emoji the Soul `name` put on what the person wrote: on its bubble's
 * corner, or under its files. Said as it comes, as the log says no answer came
 * that is only this; never as an earlier chat is opened, whose rows may go by
 * the IDs of the last one's: key it by its chat.
 */
export const SoulReaction = ({
  corner = false,
  name,
  value,
}: {
  /** Whether it stands on its bubble's corner. */
  corner?: boolean;
  name: string | undefined;
  /** None until it puts one there. */
  value: string | undefined;
}) => {
  const { t } = useLingui();
  const names = useReactionNames();
  const soul = name ?? "Grasp";
  const reaction = names[value ?? ""] ?? value;
  const said = t`${soul} reacted with ${reaction}`;
  const last = useRef(value);
  useEffect(() => {
    if (last.current !== value) {
      last.current = value;
      if (value !== undefined) {
        announce(said);
      }
    }
  }, [said, value]);
  return value === undefined ? null : (
    <span {...stylex.props(styles.own, corner ? styles.corner : styles.under)}>
      <Kept corner={corner} emoji={value} said={said} />
    </span>
  );
};

/**
 * The person's own reaction, beside an answer's actions: a press takes it
 * back, or it only shows, where nothing can (no `onRemove`).
 */
export const OwnReaction = ({
  corner = false,
  value,
  onRemove,
}: {
  /** Whether it stands on its bubble's corner. */
  corner?: boolean;
  value: string | undefined;
  onRemove: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const names = useReactionNames();
  const still = useReducedMotion();
  // Taken back, it fades where it stood, then leaves its place.
  const [shown, setShown] = useState(value);
  if (value !== shown && (value !== undefined || still)) {
    setShown(value);
  }
  if (shown === undefined) {
    return null;
  }
  const name = names[shown] ?? shown;
  return (
    <span
      inert={value === undefined}
      onTransitionEnd={({ currentTarget, target }) => {
        // Its button's own transitions end here too.
        if (value === undefined && target === currentTarget) {
          setShown(undefined);
        }
      }}
      {...stylex.props(
        styles.own,
        corner && styles.corner,
        value === undefined && styles.gone
      )}
    >
      {onRemove === undefined ? (
        <Kept corner={corner} emoji={shown} said={t`Your reaction, ${name}`} />
      ) : (
        <Button
          aria-label={t`Remove your reaction, ${name}`}
          onClick={onRemove}
          size="icon-sm"
          variant="outline"
        >
          <Glyph emoji={shown} small />
        </Button>
      )}
    </span>
  );
};
