import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";
import type { ReactNode } from "react";

import { useSkeletonReveal } from "../frame/delayed-skeleton.ts";
import { memoryCard } from "./memory-card/memory-card.stylex.ts";

// The Brain's pages before their data, in the boxes of what they will show,
// so nothing moves when the page arrives: a list's quiet rows
// (`PageSkeletonList`), or a shelf's cards (`PageSkeletonCards`). Unseen
// until the wait is long enough to notice (delayed-skeleton.ts). Damsko has
// no page skeletons: the Brain's own, on Damsko's PageHeader, Item and
// Skeleton.

const styles = stylex.create({
  page: { display: "grid", gap: space["6"], minWidth: 0 },
  // A one-line row, as the reference's row list draws one: 44px, the
  // panel's inset, a hairline over every row but the first.
  rows: { display: "grid", margin: 0, padding: 0, listStyle: "none" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    height: size.tapTarget,
    minWidth: 0,
    paddingInline: space.sidePanelPadding,
    borderBlockStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  icon: { flexShrink: 0, width: size.iconSm, height: size.iconSm },
  w40: { width: "6rem" },
  w48: { width: "8rem" },
  w56: { width: "10rem" },
  w64: { width: "7rem" },
  detail: { width: "4rem", marginInlineStart: "auto" },
});

// A shelf's cards as they stand once read (memory-card/styles.ts, whose
// grid the skills' and the sources' follow): one to four a row, each a
// pocket in its matte over a name and two lines.
const cards = stylex.create({
  room: { containerType: "inline-size", width: "100%", minWidth: 0 },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 28rem)": "repeat(2, minmax(0, 1fr))",
      "@container (width >= 44rem)": "repeat(3, minmax(0, 1fr))",
      "@container (width >= 64rem)": "repeat(4, minmax(0, 1fr))",
    },
    columnGap: space["5"],
    rowGap: space["6"],
  },
  card: {
    display: "grid",
    minWidth: 0,
    padding: memoryCard.matte,
    borderRadius: memoryCard.corner,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: memoryCard.edge,
  },
  pocket: { width: "100%", height: "auto", aspectRatio: memoryCard.ratio },
  words: {
    display: "grid",
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInline: "6px",
  },
  name: { width: "55%" },
  summary: { width: "80%" },
});

/** A row's name while it waits: its width by its place, so the rows don't line up as one block. */
const NameLine = ({ index }: { index: number }) => {
  switch (index % 8) {
    case 0:
    case 4: {
      return <Skeleton size="sm" style={styles.w56} />;
    }
    case 1:
    case 5: {
      return <Skeleton size="sm" style={styles.w40} />;
    }
    case 2:
    case 7: {
      return <Skeleton size="sm" style={styles.w64} />;
    }
    default: {
      return <Skeleton size="sm" style={styles.w48} />;
    }
  }
};

/** A list page before its rows: its header's placeholder where the page doesn't know its title, then quiet rows. */
export const PageSkeletonList = ({
  rows = 6,
  variant = "rows",
  header = true,
  toolbar,
}: {
  /** How many rows to hold room for: as many as the page shows at first. */
  rows?: number;
  /** `rows`, one-line rows (44px); `items`, Items two lines high with an icon in its square. */
  variant?: "rows" | "items";
  /** A placeholder for the page's header; `false` where the page draws its title already. */
  header?: boolean;
  /** Between the header and the rows: the page's tabs or search, as a placeholder of their kind. */
  toolbar?: ReactNode;
}) => (
  <div
    aria-busy="true"
    data-slot="page-skeleton-list"
    {...stylex.props(styles.page, useSkeletonReveal("brain"))}
  >
    {header ? <PageHeader loading title="" /> : null}
    {toolbar}
    <div aria-hidden="true">
      {variant === "items" ? (
        <ItemGroup>
          {Array.from({ length: rows }, (_, index) => (
            <Fragment key={index}>
              {index > 0 ? <ItemSeparator /> : null}
              <Item loading>
                <ItemMedia variant="icon" />
                <ItemContent>
                  <ItemTitle />
                  <ItemDescription />
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </ItemGroup>
      ) : (
        <ul {...stylex.props(styles.rows)}>
          {Array.from({ length: rows }, (_, index) => (
            <li key={index} {...stylex.props(styles.row)}>
              <Skeleton style={styles.icon} variant="rectangular" />
              <NameLine index={index} />
              <Skeleton size="sm" style={styles.detail} />
            </li>
          ))}
        </ul>
      )}
    </div>
  </div>
);

/** A shelf before its cards: their own boxes on their own grid, two rows of four at the widest. */
export const PageSkeletonCards = () => (
  <div
    aria-busy="true"
    data-slot="page-skeleton-cards"
    {...stylex.props(cards.room, useSkeletonReveal("brain"))}
  >
    <div aria-hidden="true" {...stylex.props(cards.grid)}>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} {...stylex.props(cards.card)}>
          <Skeleton style={cards.pocket} variant="rectangular" />
          <div {...stylex.props(cards.words)}>
            <Skeleton style={cards.name} />
            <Skeleton />
            <Skeleton style={cards.summary} />
          </div>
        </div>
      ))}
    </div>
  </div>
);
