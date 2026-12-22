import { Card, CardContent } from "@grasp-os/ui/components/card";
import { Field, FieldContent, FieldGroup } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";

import { useSkeletonReveal } from "../delayed-skeleton.ts";

// A settings section's pending state (a route's first paint, before its
// values), built from the parts the section will show, so nothing moves
// when it arrives: a group per part, its title as it will stand where the
// page knows it and a placeholder where it doesn't, over its card (as
// settings/section.tsx's SettingsGroup), each holding rows whose name,
// help and control are quiet. Under the Settings layout, which draws the
// page's title. Damsko has no page skeletons: they are the product's.
//
//   <PageSkeletonSettings sections={[3, { rows: 2, title: t`Plan` }]} />
//   <PageSkeletonSettings sections={[{ rows: 2, title: false }, 3]} />
//   <PageSkeletonSettings sections={[{ rows: 3, variant: "items" }]} />   a card listing things (devices)

/** The level lines a chart draws (its y axis's ticks), the lowest its baseline. */
const LINES = 5;
/** Where a chart draws inside its box (Damsko's chart's own room). */
const chartInset = { top: 8, right: 8 } as const;
const axisRoom = { x: 30, y: 36 } as const;

const styles = stylex.create({
  // The sections, a section's gap apart, as the loaded settings page lays them.
  page: { display: "grid", gap: space.sectionHeaderGap, minWidth: 0 },
  group: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["2"],
    minWidth: 0,
  },
  head: { paddingInline: space["4"] },
  // A small control in its column: as wide as a choice's, at the rows' shared end.
  control: { width: "9rem", maxWidth: "100%", height: size.controlSm },
  // A text to write, its name over its field of five lines.
  texts: { display: "grid", gap: space["6"] },
  text: { display: "grid", gap: space["2"] },
  field: { height: `calc(5 * ${font.textSmLine} + 2 * ${space["2"]})` },
  lines: { display: "grid" },
  name: { width: "9rem", maxWidth: "100%" },
  help: { width: "16rem", maxWidth: "100%" },
  // The chart's frame while it waits: its level lines where the chart
  // draws them, dotted 2 on 2 as its grid's, and nothing filled.
  frame: (height: number) => ({ position: "relative", width: "100%", height }),
  level: (top: number) => ({
    position: "absolute",
    top,
    left: axisRoom.y,
    right: chartInset.right,
    height: 1,
    backgroundImage: `repeating-linear-gradient(to right, ${colors.border} 0 2px, transparent 2px 4px)`,
  }),
});

/** A section given in full: its rows, and what stands over them. */
interface SkeletonSection {
  /** How many settings it holds (none for a chart's card). @default 0 */
  rows?: number;
  /** The title over the card, where the page knows it; `false` for none. A placeholder without it. */
  title?: string | false;
  /** How many lines the sentence under a known title takes. @default 0 */
  described?: number;
  /**
   * `settings`, rows with a control; `items`, two-line Items at the
   * setting rows' size, for a list of things (Security's devices);
   * `texts`, a text to write each (Instructions); `chart`, a chart's own
   * frame at 240px (Organization AI). @default "settings"
   */
  variant?: "settings" | "items" | "texts" | "chart";
}

/** The rows of a card waiting: a name and its help, and a small control in its place. */
const Rows = ({ rows }: { rows: number }) => (
  <FieldGroup>
    {Array.from({ length: rows }, (_, row) => (
      <Field key={row} orientation="responsive">
        <FieldContent>
          <Skeleton style={styles.name} />
          <Skeleton style={styles.help} />
        </FieldContent>
        <Skeleton style={styles.control} variant="rectangular" />
      </Field>
    ))}
  </FieldGroup>
);

/** Texts to write waiting: each one's name and what it is for over its field. */
const TextRows = ({ rows }: { rows: number }) => (
  <div {...stylex.props(styles.texts)}>
    {Array.from({ length: rows }, (_, row) => (
      <div key={row} {...stylex.props(styles.text)}>
        {rows > 1 ? <Skeleton style={styles.name} /> : null}
        <Skeleton style={styles.field} variant="rectangular" />
      </div>
    ))}
  </div>
);

/** A list of things in a settings card waiting: two-line Items at the setting rows' size. */
const ItemRows = ({ rows }: { rows: number }) => (
  <ItemGroup>
    {Array.from({ length: rows }, (_, row) => (
      <Fragment key={row}>
        {row === 0 ? null : <ItemSeparator />}
        <Item loading size="xs">
          <ItemMedia />
          <ItemContent>
            <ItemTitle />
            <ItemDescription />
          </ItemContent>
        </Item>
      </Fragment>
    ))}
  </ItemGroup>
);

/** A chart's level lines at their places, with no marks. */
const ChartFrame = ({ height }: { height: number }) => {
  const plot = height - chartInset.top - axisRoom.x;
  return (
    <div aria-hidden="true" {...stylex.props(styles.frame(height))}>
      {Array.from({ length: LINES }, (_, index) => (
        <span
          key={index}
          {...stylex.props(
            styles.level(chartInset.top + (plot * index) / (LINES - 1))
          )}
        />
      ))}
    </div>
  );
};

/** One section's rows: setting rows, a list of things, texts to write, or a chart's frame. */
const SectionRows = ({ rows = 0, variant = "settings" }: SkeletonSection) => {
  switch (variant) {
    case "chart": {
      return <ChartFrame height={240} />;
    }
    case "items": {
      return <ItemRows rows={rows} />;
    }
    case "texts": {
      return <TextRows rows={rows} />;
    }
    case "settings": {
      return <Rows rows={rows} />;
    }
    default: {
      return variant satisfies never;
    }
  }
};

type Reveal = ReturnType<typeof useSkeletonReveal>;

/** What stands over a section's card: its title where the page knows it, else a placeholder. */
const SectionTitle = ({
  title,
  described = 0,
  reveal,
}: {
  title: string | undefined;
  described: number | undefined;
  reveal: Reveal;
}) => {
  if (title === undefined) {
    return (
      <div {...stylex.props(styles.head, reveal)}>
        <SectionHeader loading title="" variant="group" />
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.head)}>
      <SectionHeader
        description={
          described === 0 ? undefined : (
            <span aria-hidden="true" {...stylex.props(styles.lines, reveal)}>
              {Array.from({ length: described }, (_, line) => (
                <Skeleton
                  key={line}
                  style={
                    line > 0 && line === described - 1 ? styles.help : undefined
                  }
                />
              ))}
            </span>
          )
        }
        title={title}
        variant="group"
      />
    </div>
  );
};

/** One section waiting: its title over its card, or the card alone. */
const Section = ({
  section,
  reveal,
}: {
  section: SkeletonSection;
  reveal: Reveal;
}) => {
  const { variant, title, described } = section;
  // A chart and a text stand inside the card's inset; rows run to its edges.
  const inset = variant === "chart" || variant === "texts";
  const card = (
    <div aria-hidden="true" {...stylex.props(reveal)}>
      <Card size="sm">
        <CardContent flush={!inset}>
          <SectionRows {...section} />
        </CardContent>
      </Card>
    </div>
  );
  if (title === false) {
    return card;
  }
  return (
    <div {...stylex.props(styles.group)}>
      <SectionTitle described={described} reveal={reveal} title={title} />
      {card}
    </div>
  );
};

/** A settings section before its values: each part's quiet rows under its title. */
export const PageSkeletonSettings = ({
  sections,
}: {
  /** Each part, top to bottom: how many settings it holds, or the part in full. */
  sections: readonly (number | SkeletonSection)[];
}) => {
  const reveal = useSkeletonReveal("settings");
  return (
    <div aria-busy="true" {...stylex.props(styles.page)}>
      {sections.map((section, index) => (
        <Section
          key={index}
          reveal={reveal}
          section={typeof section === "number" ? { rows: section } : section}
        />
      ))}
    </div>
  );
};
