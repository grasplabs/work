import { chatReactions } from "@grasp-os/shared/chat";
import type { ChatRating } from "@grasp-os/shared/chat";
import { Button } from "@grasp-os/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import {
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { SmilePlusIcon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { EmojiData } from "frimousse";
import { lazy, Suspense, useState } from "react";
import type { Ref } from "react";

import { useCoreAction } from "../use-core-action.ts";

// The person's reaction to an answer: any one emoji, kept as the answer's
// rating (`chats.rate`). The button among the answer's actions opens the
// six at hand; More puts every emoji in their place. The one chosen stands
// beside the actions, and a press on it takes it back.

const EmojiGrid = lazy(async () => {
  const { EmojiGrid: grid } = await import("./emoji-grid.tsx");
  return { default: grid };
});

/** Every emoji in `locale`, once the grid that shows them is here too. */
const loadEmoji = async (locale: string): Promise<EmojiData> => {
  const [{ emojiIn }] = await Promise.all([
    import("./emoji-data.ts"),
    import("./emoji-grid.tsx"),
  ]);
  return await emojiIn(locale);
};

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
  // Never squeezed into the room under its button: it opens above instead.
  whole: { minHeight: `min(19rem, 100dvh - 2 * ${space.popupGutter})` },
  // Its buttons, each as large as a finger needs where one presses.
  choices: {
    "--damsko-control-sm": {
      default: "2rem",
      [media.pointerCoarse]: size.tapTarget,
    },
    "--tap-room-inline": "0px",
    "--tap-room-block": "0px",
    minInlineSize: "auto",
    margin: 0,
    padding: 0,
    borderStyle: "none",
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
    "--tap-room-inline": { default: null, [media.pointerCoarse]: "0.5rem" },
    marginInlineStart: { default: null, [media.pointerCoarse]: space["1"] },
    display: "inline-flex",
    opacity: { default: 1, "@starting-style": 0 },
    transform: { default: "none", "@starting-style": "scale(0.6)" },
    transitionProperty: "opacity, transform",
    transitionDuration: {
      default: duration.ui,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  gone: { opacity: 0, transform: "scale(0.6)" },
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
 * The person's reaction to `answer`: as stored, until they choose another
 * or take it back here, which shows at once. One that isn't saved goes
 * back to the one before, and says so.
 */
export const useReaction = (
  chatId: string,
  answer: { id: number; rating?: ChatRating } | undefined
) => {
  const { t } = useLingui();
  const { run } = useCoreAction();
  // Chosen here, `null` for taken back, and for which answer: a turn that
  // goes on past where it was cut off ends in another.
  const [chosen, setChosen] = useState<{ id: number; value: string | null }>();
  const kept = answer?.rating?.value ?? null;
  const value = chosen?.id === answer?.id ? (chosen?.value ?? null) : kept;
  const react = async (next: string | null): Promise<void> => {
    if (answer === undefined) {
      return;
    }
    const picked = { id: answer.id, value: next };
    setChosen(picked);
    await run(
      async ({ chats }) => {
        await chats.rate(
          chatId,
          answer.id,
          next === null ? null : { value: next }
        );
      },
      () => {
        // Unless they chose yet another meanwhile, which is on its way.
        setChosen((now) => (now === picked ? chosen : now));
        toast.error(t`Your reaction wasn't saved. Try again.`);
      },
      { repeatable: true }
    );
  };
  return { value: value ?? undefined, react };
};

/** The button that opens the reactions, among an answer's actions. */
export const ReactionPicker = ({
  ref,
  value,
  onPick,
}: {
  ref: Ref<HTMLButtonElement>;
  value: string | undefined;
  /** Gets the emoji pressed, or `null` for the person's own, pressed again. */
  onPick: (reaction: string | null) => void;
}) => {
  const { t, i18n } = useLingui();
  const names = useReactionNames();
  const [open, setOpen] = useState(false);
  // Every emoji, once asked for: the grid in the bar's place.
  const [every, setEvery] = useState<EmojiData>();
  const pick = (reaction: string) => {
    setOpen(false);
    onPick(reaction === value ? null : reaction);
  };
  // Another than the six takes the last one's place, to be pressed again too.
  const atHand: readonly string[] =
    value === undefined || chatReactions.some((each) => each === value)
      ? chatReactions
      : [value, ...chatReactions.slice(0, -1)];
  return (
    <div {...stylex.props(every === undefined ? styles.bar : styles.card)}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setEvery(undefined);
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button
            ref={ref}
            aria-label={t`React`}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={SmilePlusIcon} />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          style={[styles.popover, every !== undefined && styles.whole]}
        >
          {every === undefined ? (
            <div {...stylex.props(styles.choices)}>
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
                  setEvery(await loadEmoji(i18n.locale));
                }}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={PlusIcon} />
              </Button>
            </div>
          ) : (
            <Suspense fallback={null}>
              <EmojiGrid data={every} onPick={pick} />
            </Suspense>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
};

/** The person's own reaction, beside an answer's actions: a press takes it back. */
export const OwnReaction = ({
  value,
  onRemove,
}: {
  value: string | undefined;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const names = useReactionNames();
  // Taken back, it fades where it stood.
  const [shown, setShown] = useState(value);
  if (value !== undefined && value !== shown) {
    setShown(value);
  }
  if (shown === undefined) {
    return null;
  }
  const name = names[shown] ?? shown;
  return (
    <span
      inert={value === undefined}
      {...stylex.props(styles.own, value === undefined && styles.gone)}
    >
      <Button
        aria-label={t`Remove your reaction, ${name}`}
        onClick={onRemove}
        size="icon-sm"
        variant="outline"
      >
        <Glyph emoji={shown} small />
      </Button>
    </span>
  );
};
