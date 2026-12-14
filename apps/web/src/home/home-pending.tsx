import { Card } from "@grasp-os/ui/components/card";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { homeStyles } from "./home-styles.ts";

// Home before what waits is read, in the room the read page takes
// (home-styles.ts), so nothing moves once it comes: the greeting's lines,
// the brief's heading and its one line, and two cards' worth of quiet
// lines beside them.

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
  greeting: { width: "70%" },
  brief: { display: "grid", gap: space["2"] },
  heading: { width: "30%" },
  line: { width: "50%" },
});

export const HomePending = () => (
  <div {...stylex.props(homeStyles.screen)}>
    <div {...stylex.props(homeStyles.pane)}>
      <div {...stylex.props(homeStyles.frame)}>
        <div {...stylex.props(homeStyles.page)}>
          <div {...stylex.props(homeStyles.left)}>
            <div aria-hidden="true" {...stylex.props(homeStyles.intro)}>
              <Skeleton size="lg" style={styles.greeting} />
              <Skeleton />
            </div>
            <div aria-hidden="true" {...stylex.props(styles.brief)}>
              <Skeleton style={styles.heading} />
              <Skeleton style={styles.line} />
            </div>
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
