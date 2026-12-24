import { stephen } from "@grasp-os/souls/design";
import { EmptyMedia } from "@grasp-os/ui/components/empty";
import * as stylex from "@stylexjs/stylex";

import { SoulFigure } from "./soul-figure.tsx";

// Stephen on a page or a list with nothing in it.

const styles = stylex.create({ stage: { width: 88, height: 88 } });

export const StephenEmpty = () => (
  <EmptyMedia style={styles.stage}>
    <SoulFigure design={stephen} size="fill" />
  </EmptyMedia>
);
