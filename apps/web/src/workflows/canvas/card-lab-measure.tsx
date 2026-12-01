import { Card } from "@grasp-os/ui/components/card";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useState } from "react";

import { FlowCard } from "./flow-card.tsx";
import type { FlowCardProps } from "./flow-card.tsx";

// The card lab's measures (card-lab.tsx, `#type` and `#spacing`): the
// canvas's own card drawn, then read in the page. Every number here is
// measured from what the browser drew, not written down, so a change to
// the card shows here as it is.

const styles = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 20rem), 1fr))",
    gap: space["6"],
    alignItems: "start",
  },
  cell: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  specimen: { position: "relative", width: "100%", maxWidth: "20rem" },
  // A guide over the specimen: a box or a line at a measured place.
  guide: {
    position: "absolute",
    boxSizing: "border-box",
    pointerEvents: "none",
  },
  tile: {
    outlineWidth: 1,
    outlineStyle: "dashed",
    outlineColor: colors.info,
  },
  words: {
    outlineWidth: 1,
    outlineStyle: "dashed",
    outlineColor: colors.success,
  },
  centre: {
    height: 0,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.destructive,
  },
  socket: {
    width: 7,
    height: 7,
    transform: "translate(-50%, -50%)",
    borderRadius: "50%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.mutedForeground,
    backgroundColor: colors.card,
  },
});

const at = stylex.create({
  box: (x: number, y: number, width: number, height: number) => ({
    left: x,
    top: y,
    width,
    height,
  }),
  line: (y: number) => ({ left: 0, right: 0, top: y }),
  point: (x: number, y: number) => ({ left: x, top: y }),
});

/** A number in px, to one decimal. */
const px = (value: number, locale: string): string =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} px`;

/** A box relative to another, rounded to tenths. */
const within = (box: DOMRect, frame: DOMRect) => ({
  x: box.left - frame.left,
  y: box.top - frame.top,
  w: box.width,
  h: box.height,
});

interface Measured {
  card: { w: number; h: number };
  tile: { x: number; y: number; w: number; h: number };
  words: { x: number; y: number; w: number; h: number };
  panel: { x: number; y: number; w: number; h: number } | undefined;
  /** The panel's own padding: its first row's start from the panel's. */
  inset: number | undefined;
  /** The gap between the panel's rows. */
  rows: number | undefined;
}

/** Reads a drawn card's boxes. */
const measure = (frame: HTMLElement): Measured | undefined => {
  const card = frame.querySelector("[data-node]");
  const tile = frame.querySelector("[data-slot=item-media]");
  const words = frame.querySelector("[data-slot=item-content]");
  if (card === null || tile === null || words === null) {
    return undefined;
  }
  const box = card.getBoundingClientRect();
  const panel = frame.querySelector("[data-slot=item-footer] > span");
  const first = panel?.firstElementChild;
  const second = first?.nextElementSibling;
  const panelBox = panel?.getBoundingClientRect();
  return {
    card: { w: box.width, h: box.height },
    tile: within(tile.getBoundingClientRect(), box),
    words: within(words.getBoundingClientRect(), box),
    panel: panelBox === undefined ? undefined : within(panelBox, box),
    inset:
      first === null || first === undefined || panelBox === undefined
        ? undefined
        : first.getBoundingClientRect().left - panelBox.left,
    rows:
      first === null ||
      first === undefined ||
      second === null ||
      second === undefined
        ? undefined
        : second.getBoundingClientRect().top -
          first.getBoundingClientRect().bottom,
  };
};

/** A card with its guides drawn over it, and what they measured. */
const Specimen = ({ props }: { props: FlowCardProps }) => {
  const { t, i18n } = useLingui();
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [found, setFound] = useState<Measured | undefined>();
  useLayoutEffect(() => {
    if (frame === null) {
      return () => {
        // Not drawn yet.
      };
    }
    const read = () => {
      setFound(measure(frame));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(frame);
    return () => {
      observer.disconnect();
    };
  }, [frame]);
  const middle = found === undefined ? "" : px(found.card.w / 2, i18n.locale);
  const items =
    found === undefined
      ? []
      : [
          {
            id: "pad",
            label: t`Padding, start and top`,
            value: `${px(found.tile.x, i18n.locale)} · ${px(Math.min(found.tile.y, found.words.y), i18n.locale)}`,
          },
          {
            id: "tile",
            label: t`Tile`,
            value: `${px(found.tile.w, i18n.locale)} × ${px(found.tile.h, i18n.locale)}`,
          },
          {
            id: "gap",
            label: t`Tile to words`,
            value: px(found.words.x - found.tile.x - found.tile.w, i18n.locale),
          },
          {
            id: "centre",
            label: t`Tile's middle from the words'`,
            value: px(
              found.tile.y +
                found.tile.h / 2 -
                (found.words.y + found.words.h / 2),
              i18n.locale
            ),
          },
          ...(found.panel === undefined
            ? []
            : [
                {
                  id: "head",
                  label: t`Head to panel`,
                  value: px(
                    found.panel.y - found.words.y - found.words.h,
                    i18n.locale
                  ),
                },
                {
                  id: "inset",
                  label: t`Panel's padding`,
                  value:
                    found.inset === undefined
                      ? "–"
                      : px(found.inset, i18n.locale),
                },
                {
                  id: "rows",
                  label: t`Between its rows`,
                  value:
                    found.rows === undefined
                      ? "–"
                      : px(found.rows, i18n.locale),
                },
              ]),
          {
            id: "socket",
            label: t`Socket`,
            value: t`Middle of its foot, at ${middle}`,
          },
        ];
  return (
    <div {...stylex.props(styles.cell)}>
      <div ref={setFrame} {...stylex.props(styles.specimen)}>
        <FlowCard {...props} />
        {found === undefined ? null : (
          <>
            <span
              {...stylex.props(
                styles.guide,
                styles.tile,
                at.box(found.tile.x, found.tile.y, found.tile.w, found.tile.h)
              )}
            />
            <span
              {...stylex.props(
                styles.guide,
                styles.words,
                at.box(
                  found.words.x,
                  found.words.y,
                  found.words.w,
                  found.words.h
                )
              )}
            />
            <span
              {...stylex.props(
                styles.guide,
                styles.centre,
                at.line(found.tile.y + found.tile.h / 2)
              )}
            />
            <span
              {...stylex.props(
                styles.guide,
                styles.socket,
                at.point(found.card.w / 2, found.card.h)
              )}
            />
          </>
        )}
      </div>
      <KeyValueList items={items} orientation="horizontal" />
    </div>
  );
};

/** E: cards with their guides and measures. */
export const CardMeasures = ({
  cards,
}: {
  cards: readonly (FlowCardProps | undefined)[];
}) => {
  const { t } = useLingui();
  return (
    <>
      <Text color="muted" size="sm">
        {t`Blue: the tile. Green: the words. Red: the tile's middle. The dot: the socket.`}
      </Text>
      <div {...stylex.props(styles.grid)}>
        {cards.map((props) =>
          props === undefined ? null : (
            <Specimen
              key={`${props.task.id}:${String(props.compact)}`}
              props={props}
            />
          )
        )}
      </div>
    </>
  );
};

interface Style {
  key: string;
  sample: string;
  size: string;
  line: string;
  weight: string;
  family: string;
}

/** Reads each text style a drawn card uses. */
const stylesOf = (frame: HTMLElement): Style[] => {
  const picks: [string, Element | null][] = [
    ["title", frame.querySelector("[data-slot=item-title]")],
    ["subtitle", frame.querySelector("[data-part=quiet] > *")],
    ["words", frame.querySelector("[data-slot=item-footer] > span")],
    ["pill", frame.querySelector("[data-slot=badge]")],
    [
      "mono",
      [...frame.querySelectorAll("[data-slot=item-footer] span")].find((each) =>
        getComputedStyle(each).fontFamily.toLowerCase().includes("mono")
      ) ?? null,
    ],
  ];
  return picks.flatMap(([key, element]) => {
    if (element === null) {
      return [];
    }
    const style = getComputedStyle(element);
    return [
      {
        key,
        sample: (element.textContent ?? "").slice(0, 40),
        size: style.fontSize,
        line: style.lineHeight,
        weight: style.fontWeight,
        family: style.fontFamily.split(",")[0]?.replaceAll('"', "") ?? "",
      },
    ];
  });
};

/** D: every text style on a card, measured. */
export const CardTypeScale = ({
  props,
}: {
  props: FlowCardProps | undefined;
}) => {
  const { t } = useLingui();
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [found, setFound] = useState<Style[]>([]);
  const names: Record<string, string> = {
    title: t`Name`,
    subtitle: t`Quiet line`,
    words: t`Content`,
    pill: t`Pill`,
    mono: t`Field`,
  };
  useLayoutEffect(() => {
    if (frame === null) {
      return () => {
        // Not drawn yet.
      };
    }
    const read = () => {
      setFound(stylesOf(frame));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(frame);
    return () => {
      observer.disconnect();
    };
  }, [frame]);
  const distinct = new Set(
    found.map(
      (each) => `${each.size}/${each.line}/${each.weight}/${each.family}`
    )
  ).size;
  return (
    <div {...stylex.props(styles.grid)}>
      <div ref={setFrame} {...stylex.props(styles.specimen)}>
        {props === undefined ? null : <FlowCard {...props} />}
      </div>
      <Card>
        <KeyValueList
          items={found.map((each) => ({
            id: each.key,
            label: names[each.key] ?? each.key,
            value: `${each.size} / ${each.line} · ${each.weight} · ${each.family}`,
          }))}
          orientation="horizontal"
        />
        <Text color="muted" size="sm">
          {t`${distinct} text styles on this card.`}
        </Text>
      </Card>
    </div>
  );
};
