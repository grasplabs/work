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
import { chat, layout, surface } from "./home-mail-styles.ts";
import { homeStyles } from "./home-styles.ts";

// Home before what waits is read, in the room the read page takes
// (home-styles.ts), so nothing moves once it comes: the greeting as it will
// stand, the line under it, the list's rows on the list's own inset, and
// beside them one card in its tray: who, what they wrote, and the reply.

const styles = stylex.create({
  // A row's source, on the tile the row's mark takes.
  tile: { width: size.controlSm, height: size.controlSm },
  said: { width: "62%" },
  wrote: { display: "grid", gap: space["2"], width: "58%" },
  lines: {
    display: "grid",
    gap: space["2"],
    padding: space["4"],
  },
  foot: { width: "5rem", height: size.controlSm },
  long: { width: "72%" },
  middle: { width: "58%" },
  short: { width: "44%" },
});

/** The rows that wait, about the list's first fold, each title of its own length. */
const rows = ["long", "short", "middle", "long"] as const;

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
            <div aria-hidden="true" {...stylex.props(homeStyles.cards, reveal)}>
              <div {...stylex.props(surface.tray)}>
                <div {...stylex.props(surface.block, surface.raised)}>
                  <div {...stylex.props(cardStyles.head, layout.edge)}>
                    <Skeleton style={styles.tile} variant="rectangular" />
                    <div {...stylex.props(layout.grow)}>
                      <Skeleton size="sm" style={styles.middle} />
                      <Skeleton size="sm" style={styles.short} />
                    </div>
                  </div>
                  <div {...stylex.props(layout.ruled, chat.thread)}>
                    <div
                      {...stylex.props(chat.bubble, chat.theirs, styles.wrote)}
                    >
                      <Skeleton size="default" />
                      <Skeleton size="default" style={styles.middle} />
                    </div>
                    <div {...stylex.props(chat.side)}>
                      <div
                        {...stylex.props(
                          chat.bubble,
                          chat.mine,
                          chat.written,
                          styles.lines
                        )}
                      >
                        <Skeleton size="default" />
                        <Skeleton size="default" />
                        <Skeleton size="default" style={styles.middle} />
                      </div>
                    </div>
                  </div>
                  <div {...stylex.props(layout.foot)}>
                    <Skeleton style={styles.foot} variant="rectangular" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
