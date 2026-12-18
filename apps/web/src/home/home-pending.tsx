import { Item, ItemContent, ItemMedia } from "@grasp-os/ui/components/item";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext } from "@tanstack/react-router";

import { useSkeletonReveal } from "../frame/delayed-skeleton.ts";
import { cardStyles } from "./home-card-styles.ts";
import { HomeHello } from "./home-hello.tsx";
import { listStyles } from "./home-list-styles.ts";
import { layout } from "./home-mail-styles.ts";
import { homeStyles } from "./home-styles.ts";

// Home before what waits is read, in the room the read page takes
// (home-styles.ts), so nothing moves once it comes: the greeting as it will
// stand, the line under it, the list's rows on the list's own inset, and two
// cards with a head and a body each beside them.

const styles = stylex.create({
  // A row's source, on the tile the row's mark takes.
  tile: { width: size.controlSm, height: size.controlSm },
  // A card's source, bare beside its title.
  mark: { width: size.iconSm, height: size.iconSm },
  // The cards as far apart as the read ones.
  stream: { gap: space["6"] },
  said: { width: "48%" },
  next: { width: "62%" },
  lines: {
    display: "grid",
    gap: space["2"],
    padding: space["5"],
  },
  long: { width: "72%" },
  middle: { width: "58%" },
  short: { width: "44%" },
});

/** The rows that wait, about the list's first fold, each title of its own length. */
const rows = ["long", "short", "middle", "long"] as const;

/** Each card's lines in its body: a fixed run, so two loads draw the same shape. */
const cards = [3, 2];

export const HomePending = () => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const reveal = useSkeletonReveal();
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          <div {...stylex.props(homeStyles.page)}>
            <div {...stylex.props(homeStyles.left)}>
              <div {...stylex.props(homeStyles.intro)}>
                <HomeHello name={identity.name} />
                <output
                  aria-busy="true"
                  aria-label={t`Loading…`}
                  {...stylex.props(homeStyles.said, reveal)}
                >
                  <Skeleton size="lg" style={styles.said} />
                  <Skeleton size="lg" style={styles.next} />
                </output>
              </div>
              <div
                aria-hidden="true"
                {...stylex.props(
                  listStyles.list,
                  listStyles.listOutset,
                  reveal
                )}
              >
                {rows.map((length, index) => (
                  <Item key={index} size="sm">
                    <ItemMedia>
                      <Skeleton style={styles.tile} variant="rectangular" />
                    </ItemMedia>
                    <ItemContent style={layout.grow}>
                      <Skeleton size="default" style={styles[length]} />
                      <Skeleton size="sm" style={styles.short} />
                    </ItemContent>
                  </Item>
                ))}
              </div>
            </div>
            <div
              aria-hidden="true"
              {...stylex.props(homeStyles.cards, styles.stream, reveal)}
            >
              {cards.map((lines, index) => (
                <div key={index} {...stylex.props(cardStyles.frame)}>
                  <div {...stylex.props(cardStyles.bar, cardStyles.barDone)}>
                    <Skeleton style={styles.mark} variant="rectangular" />
                    <Skeleton size="lg" style={styles.middle} />
                  </div>
                  <div {...stylex.props(cardStyles.under, styles.lines)}>
                    {Array.from({ length: lines }, (_, line) => (
                      <Skeleton
                        key={line}
                        size="default"
                        style={line === lines - 1 ? styles.middle : undefined}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
