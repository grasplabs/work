import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { EllipsisIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

// A step's card on the canvas, the one every concept draws: Damsko's Item
// standing alone (outline), its mark in the icon square, its title, a
// muted line saying which step and what kind, and its "…" at the end.
// Nothing hand-drawn: the look is the library's.

const styles = stylex.create({
  // One width for every card, so rows and phases line up.
  card: { width: "18rem", flexShrink: 0 },
});

export const StepItem = ({
  icon,
  title,
  line,
  more,
  ref,
}: {
  icon: IconData;
  title: ReactNode;
  /** Which step and what kind ("Step 2 · Condition"). */
  line: ReactNode;
  /** The name of its "…", when it has one. */
  more?: string;
  /** Where the canvas measures it, to draw its lines. */
  ref?: Ref<HTMLDivElement>;
}) => (
  <div data-flow-card="" ref={ref} {...stylex.props(styles.card)}>
    <Item size="sm" variant="outline">
      <ItemMedia variant="icon">
        <Icon icon={icon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{line}</ItemDescription>
      </ItemContent>
      {more === undefined ? null : (
        <ItemActions>
          <Button aria-label={more} size="icon-sm" variant="ghost">
            <Icon icon={EllipsisIcon} />
          </Button>
        </ItemActions>
      )}
    </Item>
  </div>
);
