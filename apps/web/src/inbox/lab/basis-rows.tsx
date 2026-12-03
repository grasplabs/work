import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { CardDescription, CardTitle } from "@grasp-os/ui/components/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Stepper } from "@grasp-os/ui/components/stepper";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { GmailLogo } from "../../connections/brand-logos.ts";
import { Pill } from "../pill.tsx";
import { Cell, Section } from "./basis-parts.tsx";
import type { LabDay } from "./lab-day.ts";
import { DraftRow, PersonRow, PrepRow } from "./rich.tsx";

// Basis 4: rows, measured. Every kind of row the Inbox draws, as it draws
// it, with the offset of its picture (a face, a mark, an icon) from its
// words measured in the page, and guides to see it.
//
// The rule: a picture is centred on the block of words beside it. One
// line or two, the picture's middle is the words' middle, within half a
// pixel. Damsko's Item centres its media on the first line when there is
// a description (an icon's line); a face taller than a line then rides
// high, so the Inbox's rows with a face and two lines set their media to
// the block's centre (rich.tsx `PersonRow`, the clean card's head).

const styles = stylex.create({
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
  },
  specimen: { position: "relative" },
  result: { display: "flex", alignItems: "center", gap: space["2"] },
  // A guide across the specimen: a hairline at a measured height.
  guide: {
    position: "absolute",
    insetInline: 0,
    height: 0,
    borderBlockStartWidth: 1,
    pointerEvents: "none",
  },
  centre: {
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.info,
  },
  words: {
    borderBlockStartStyle: "dashed",
    borderBlockStartColor: colors.success,
  },
  cap: {
    borderBlockStartStyle: "dotted",
    borderBlockStartColor: colors.warning,
  },
  baseline: {
    borderBlockStartStyle: "dotted",
    borderBlockStartColor: colors.destructive,
  },
  // Where a guide stands: a measured height, so a style of its own.
  at: (top: number) => ({ insetBlockStart: top }),
  head: { display: "flex", alignItems: "center", gap: space["4"] },
  // The Inbox's rule on Damsko's Item: a face beside two lines on their middle.
  centred: { alignSelf: "center" },
  headWords: { display: "flex", flexDirection: "column", gap: space["1"] },
});

// The row's picture: its media, else the pill at its end, else a mark.
const pictures = [
  "[data-slot=item-media] [data-slot=avatar], [data-slot=item-media] [data-slot=avatar-group]",
  "[data-slot=brand-icon]",
  "[data-slot=item-actions] [data-slot=badge]",
];
const wordsOf = "[data-slot=item-content], [data-measure=words]";

interface Measure {
  offset: number;
  /** Heights in the specimen, from its top, for the guides. */
  picture: number;
  words: number;
  cap: number;
  baseline: number;
}

/** A specimen's buttons, and an effect's cleanup that has nothing to stop. */
const nothing = () => {
  // Nothing to do: a specimen's buttons, or nothing was started.
};

/** The first line's cap height and baseline, from the words' own font. */
const firstLine = (
  element: Element
): { baseline: number; cap: number } | null => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const text = walker.nextNode();
  if (text === null || text.parentElement === null) {
    return null;
  }
  const range = document.createRange();
  range.selectNodeContents(text);
  const [line] = range.getClientRects();
  const style = getComputedStyle(text.parentElement);
  const canvas = document.createElement("canvas").getContext("2d");
  if (line === undefined || canvas === null) {
    return null;
  }
  canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const metrics = canvas.measureText("H");
  const box = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
  const baseline =
    line.top + (line.height - box) / 2 + metrics.fontBoundingBoxAscent;
  return { baseline, cap: baseline - metrics.actualBoundingBoxAscent };
};

/** Measures the specimen: the picture's middle against the words' middle. */
const measure = (box: HTMLElement): Measure | undefined => {
  const picture = pictures
    .map((selector) => box.querySelector(selector))
    .find((found) => found !== null);
  const words = box.querySelector(wordsOf);
  if (picture === undefined || picture === null || words === null) {
    return undefined;
  }
  const { top } = box.getBoundingClientRect();
  const p = picture.getBoundingClientRect();
  const w = words.getBoundingClientRect();
  const line = firstLine(words);
  const pictureMiddle = p.top + p.height / 2;
  const wordsMiddle = w.top + w.height / 2;
  return {
    offset: Math.round((pictureMiddle - wordsMiddle) * 10) / 10,
    picture: pictureMiddle - top,
    words: wordsMiddle - top,
    cap: (line?.cap ?? w.top) - top,
    baseline: (line?.baseline ?? w.bottom) - top,
  };
};

/** One row, measured, with its offset and, on request, its guides. */
const Measured = ({
  guides,
  children,
}: {
  guides: boolean;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const box = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<Measure>();
  useEffect(() => {
    const element = box.current;
    if (element === null) {
      return nothing;
    }
    const read = () => {
      setFound(measure(element));
    };
    const sized = new ResizeObserver(read);
    sized.observe(element);
    read();
    return () => {
      sized.disconnect();
    };
  }, []);
  const offset = found?.offset;
  const passes = offset !== undefined && Math.abs(offset) <= 0.5;
  return (
    <>
      <div
        data-measured={offset === undefined ? "" : String(offset)}
        ref={box}
        {...stylex.props(styles.specimen)}
      >
        {children}
        {guides && found !== undefined ? (
          <>
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.guide,
                styles.centre,
                styles.at(found.picture)
              )}
            />
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.guide,
                styles.words,
                styles.at(found.words)
              )}
            />
            <span
              aria-hidden="true"
              {...stylex.props(styles.guide, styles.cap, styles.at(found.cap))}
            />
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.guide,
                styles.baseline,
                styles.at(found.baseline)
              )}
            />
          </>
        ) : null}
      </div>
      <div {...stylex.props(styles.result)}>
        {offset === undefined ? (
          <Text color="muted" size="sm">
            {t`Not measured`}
          </Text>
        ) : (
          <Pill tone={passes ? "success" : "destructive"}>
            {t`Offset ${offset} px`}
          </Pill>
        )}
      </div>
    </>
  );
};

/** The sidebar's own rows, measured where they stand: each icon's middle against its label's. */
const SidebarRows = () => {
  const { t } = useLingui();
  const offsetWords = (offset: number) => t`Offset ${offset} px`;
  const [rows, setRows] = useState<{ name: string; offset: number }[]>([]);
  useEffect(() => {
    const read = () => {
      const links = [
        ...document.querySelectorAll<HTMLElement>("[data-slot=sidebar] nav a"),
      ].slice(0, 12);
      setRows(
        links.flatMap((link) => {
          const icon = link.querySelector("svg, [data-slot=brand-icon]");
          const label = [...link.querySelectorAll("span")].find(
            (span) => span.children.length === 0 && span.textContent !== ""
          );
          if (icon === null || label === undefined) {
            return [];
          }
          const i = icon.getBoundingClientRect();
          const l = label.getBoundingClientRect();
          return [
            {
              name: label.textContent,
              offset:
                Math.round(
                  (i.top + i.height / 2 - (l.top + l.height / 2)) * 10
                ) / 10,
            },
          ];
        })
      );
    };
    const timer = setTimeout(read, 500);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  if (rows.length === 0) {
    return (
      <Text color="muted" size="sm">
        {t`Not measured`}
      </Text>
    );
  }
  return (
    <>
      {rows.map((row) => (
        <div key={row.name} {...stylex.props(styles.result)}>
          <Pill tone={Math.abs(row.offset) <= 0.5 ? "success" : "destructive"}>
            {offsetWords(row.offset)}
          </Pill>
          <Text size="sm">{row.name}</Text>
        </div>
      ))}
    </>
  );
};

/** Basis 4: every row the Inbox draws, measured. */
export const RowsSection = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  const [guides, setGuides] = useState(false);
  const [draft] = day.drafts.items;
  const [point] = day.meeting.prep;
  const [person] = day.meeting.people;
  return (
    <Section
      about={t`The rule: a picture is centred on the block of words beside it, one line or two, within half a pixel. Each row is measured in the page.`}
      id="basis-rows"
      title={t`4. Row alignment`}
      wide
    >
      <Cell
        letter=""
        note={t`Guides: blue the picture's middle, green the words' middle, amber the first line's cap height, red its baseline.`}
      >
        <div {...stylex.props(styles.bar)}>
          <Switch
            aria-label={t`Show the guides`}
            checked={guides}
            onCheckedChange={setGuides}
          />
          <Text size="sm">{t`Show the guides`}</Text>
        </div>
      </Cell>
      {draft === undefined ? null : (
        <Cell letter="A" note={t`A draft row: a face, one line.`}>
          <Measured guides={guides}>
            <DraftRow
              draft={draft}
              onReview={nothing}
              onSend={nothing}
              onUndo={nothing}
              stage="ready"
            />
          </Measured>
        </Cell>
      )}
      {point === undefined ? null : (
        <Cell
          letter="B"
          note={t`A prep line with its source: two lines, a pill at the end.`}
        >
          <Measured guides={guides}>
            <PrepRow point={point} />
          </Measured>
        </Cell>
      )}
      {person === undefined ? null : (
        <Cell letter="C" note={t`A person row: a large face, two lines.`}>
          <Measured guides={guides}>
            <PersonRow person={person} />
          </Measured>
        </Cell>
      )}
      <Cell letter="D" note={t`A row with a one-line subtitle.`}>
        <Measured guides={guides}>
          <Item size="xs">
            <ItemMedia style={styles.centred}>
              <Avatar decorative name="Thomas Smit" size="xs">
                <AvatarFallback />
              </Avatar>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Thomas Smit</ItemTitle>
              <ItemDescription>CFO, Van Dijk Logistics</ItemDescription>
            </ItemContent>
          </Item>
        </Measured>
      </Cell>
      <Cell letter="E" note={t`A row with a two-line subtitle.`}>
        <Measured guides={guides}>
          <Item size="xs">
            <ItemMedia style={styles.centred}>
              <Avatar decorative name="Sophie Bakker" size="xs">
                <AvatarFallback />
              </Avatar>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Sophie Bakker</ItemTitle>
              <ItemDescription>{person?.cares ?? ""}</ItemDescription>
            </ItemContent>
          </Item>
        </Measured>
      </Cell>
      <Cell
        letter="F"
        note={t`The clean card's head: the app's tile beside title and line.`}
      >
        <Measured guides={guides}>
          <div {...stylex.props(styles.head)}>
            <BrandIcon logo={GmailLogo} name="Gmail" size="lg" />
            <span data-measure="words" {...stylex.props(styles.headWords)}>
              <CardTitle>{day.drafts.title}</CardTitle>
              <CardDescription>{day.drafts.why}</CardDescription>
            </span>
          </div>
        </Measured>
      </Cell>
      <Cell
        letter="G"
        note={t`A stepper: its steps' marks and names (not a row; shown for its line).`}
      >
        <Stepper
          aria-label={t`Onboarding`}
          steps={day.deal.steps.map((label) => ({ label }))}
          value={day.deal.at}
        />
      </Cell>
      <Cell
        letter="H"
        note={t`The sidebar's rows: measured live in the sidebar, listed here.`}
      >
        <SidebarRows />
      </Cell>
    </Section>
  );
};
