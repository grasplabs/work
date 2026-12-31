import type { Public } from "@grasp-os/shared/teammates";
import { designOf, stephen } from "@grasp-os/souls/design";
import type { Home } from "@grasp-os/souls/home";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";

// Home while nothing waits: the person's Souls lie in one heap round Stephen.
// As the last card goes they come in with their hands up; as something new
// comes the one that brings it gets up and jumps over the others, and they
// leave the column to its card. They giggle when they are clicked on, and
// somebody who doesn't stop makes all of them laugh.

/** So many lie there with Stephen, at most. */
const OTHERS = 7;
/** So long nobody may tickle them until they say what they wait for again. */
const CALM_MS = 4000;

/** The cards stand beside the list (home-styles.ts). */
const beside = "@container (width >= 43rem)";

const styles = stylex.create({
  // As wide as the cards, and no higher than what shows of them. Beside the
  // greeting they lie nearer to the middle of the window.
  stage: {
    position: "relative",
    width: "100%",
    aspectRatio: "5 / 4",
    minHeight: "17rem",
    maxHeight: "calc(100dvh - 12rem)",
    marginBlockStart: {
      default: 0,
      [beside]: "max(0px, (100dvh - 44rem) / 3)",
    },
  },
  // Over the cards that came, until they are gone.
  over: {
    position: "absolute",
    inset: 0,
    zIndex: 4,
    pointerEvents: "none",
  },
  // Rows that came in above the cards moved these down: they stay where they lay.
  stays: (shift: number) => ({ translate: `0 ${-shift}px` }),
  // What hides the cards until somebody has brought them.
  veil: {
    position: "absolute",
    inset: 0,
    backgroundColor: colors.sidebarCard,
    transitionProperty: "opacity",
    transitionDuration: motionVars.open,
    transitionTimingFunction: duration.ease,
  },
  gone: { opacity: 0 },
  press: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: 0,
    insetBlockEnd: "18%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.xl,
    backgroundColor: "transparent",
    cursor: "inherit",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
  },
  words: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: "84%",
    paddingInline: space["4"],
    textAlign: "center",
    transitionProperty: "opacity",
    transitionDuration: motionVars.open,
  },
});

/** The person's own that work now, those made last where they are more than there is room for; none where they can't be read. */
const readOwn = async (core: CoreConnection): Promise<Public[]> => {
  try {
    const { items } = await core.withSession(
      async (session) =>
        await session.teammates.list({ view: "mine", limit: 100 })
    );
    return items.filter(({ state }) => state === "active").slice(-OTHERS);
  } catch {
    return [];
  }
};

/** Who lies there, and what lays them there; null where that didn't load. */
const load = async (core: CoreConnection) => {
  try {
    const [{ mountHome }, own] = await Promise.all([
      import("@grasp-os/souls/home"),
      readOwn(core),
    ]);
    return {
      mountHome,
      team: [
        { id: "stephen", design: stephen },
        ...own.map((soul) => ({ id: soul.teammateId, design: designOf(soul) })),
      ],
    };
  } catch {
    // Home says without them that nothing waits.
    return null;
  }
};

export const HomeDone = ({
  arrive,
  leaving,
  caller,
  shift,
  onGone,
}: {
  /** The last card went just now: they come in. */
  arrive: boolean;
  /** Something waits again. */
  leaving: boolean;
  /** The Soul whose work that is; none where it is nobody's of them. */
  caller: string | undefined;
  /** How far the cards went down as rows came in above them, in px. */
  shift: number;
  onGone: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const host = useRef<HTMLDivElement>(null);
  const home = useRef<Home>(null);
  const calm = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** How many lie there; undefined before they do. */
  const [many, setMany] = useState<number>();
  const [tickled, setTickled] = useState(false);
  /** Somebody has brought the cards. */
  const [brought, setBrought] = useState(false);
  if (brought && !leaving) {
    setBrought(false);
  }

  const whose = useEffectEvent(() => caller);
  const gone = useEffectEvent(() => {
    onGone();
  });
  useEffect(() => {
    if (!leaving) {
      return nothing;
    }
    let back = false;
    const leave = async () => {
      await home.current?.call(whose());
      if (!back) {
        setBrought(true);
        await home.current?.gone;
      }
      if (!back) {
        gone();
      }
    };
    void leave();
    return () => {
      back = true;
      home.current?.rest();
    };
  }, [leaving]);

  const comesIn = useEffectEvent(() => arrive);
  useEffect(() => {
    let left = false;
    const start = async () => {
      const there = await load(core);
      if (left || there === null || host.current === null) {
        return;
      }
      const { mountHome, team } = there;
      setMany(team.length);
      home.current = mountHome(host.current, team, {
        arrive: comesIn(),
        onPick: (_, how) => {
          if (how.tickled) {
            setTickled(true);
            clearTimeout(calm.current);
            calm.current = setTimeout(setTickled, CALM_MS, false);
          }
        },
      });
    };
    void start();
    return () => {
      left = true;
      clearTimeout(calm.current);
      home.current?.stop();
      home.current = null;
    };
  }, [core]);

  const waits =
    many === 1
      ? t`I'll wait here for the next task.`
      : t`We'll wait here for the next task.`;
  const laughs = many === 1 ? t`Stop tickling me!` : t`Stop tickling us!`;
  return (
    <div data-slot="home-done" {...stylex.props(leaving && styles.over)}>
      {leaving ? (
        <div {...stylex.props(styles.veil, brought && styles.gone)} />
      ) : null}
      <div
        ref={host}
        {...stylex.props(styles.stage, leaving && styles.stays(shift))}
      >
        {many === undefined || leaving ? null : (
          <button
            aria-label="Stephen"
            onClick={({ detail }) => {
              // A click finds whom it is on by itself.
              if (detail === 0) {
                home.current?.pick();
              }
            }}
            type="button"
            {...stylex.props(styles.press)}
          />
        )}
        <output {...stylex.props(styles.words, leaving && styles.gone)}>
          {many === undefined ? null : (
            <Text as="span" color="muted" size="sm">
              {tickled ? laughs : waits}
            </Text>
          )}
        </output>
      </div>
    </div>
  );
};
