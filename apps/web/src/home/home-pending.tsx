import { Card } from "@grasp-os/ui/components/card";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { homeStyles } from "./home-styles.ts";

// Home before what waits is read, in the room the read page takes
// (home-styles.ts), so nothing moves once it comes: the greeting's lines
// and the list's rows waiting as Items do before their data, and two
// cards' worth of quiet lines beside them.

/** How many rows wait: about the list's first fold. */
const rows = 4;

/** Each card's lines: a fixed run, so two loads draw the same shape. */
const cards = [3, 2];

const styles = stylex.create({
  lines: {
    display: "grid",
    gap: space["2"],
    padding: space["5"],
  },
  // A paragraph's last line stops short, as a paragraph's does.
  last: { width: "60%" },
  greeting: { width: "70%", minHeight: font.headingLgLine },
});

export const HomePending = () => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          <div {...stylex.props(homeStyles.page)}>
            <div {...stylex.props(homeStyles.left)}>
              <div aria-hidden="true" {...stylex.props(homeStyles.intro)}>
                <Skeleton size="lg" style={styles.greeting} />
                <div {...stylex.props(homeStyles.said)}>
                  <Skeleton size="lg" />
                  <Skeleton size="lg" style={styles.last} />
                </div>
              </div>
              <ItemGroup aria-label={t`What waits on you`}>
                {Array.from({ length: rows }, (_, index) => (
                  <Item key={index} loading size="sm">
                    <ItemMedia />
                    <ItemContent>
                      <ItemTitle />
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            </div>
            <div aria-hidden="true" {...stylex.props(homeStyles.cards)}>
              {cards.map((lines, index) => (
                <Card key={index} padding="none">
                  <div {...stylex.props(styles.lines)}>
                    {Array.from({ length: lines }, (__, line) => (
                      <Skeleton
                        key={line}
                        style={line === lines - 1 ? styles.last : undefined}
                      />
                    ))}
                  </div>
                </Card>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
