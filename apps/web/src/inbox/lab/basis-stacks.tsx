import { BrandIcon, BrandIconGroup } from "@grasp-os/ui/components/brand-icon";
import type { BrandIconSize } from "@grasp-os/ui/components/brand-icon";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import {
  AttioLogo,
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
  GranolaLogo,
} from "../../connections/brand-logos.ts";
import { Pill } from "../pill.tsx";
import type { BasisDay } from "./basis-data.ts";
import { Cell, Section } from "./basis-parts.tsx";

// Basis 1: one item from several sources (a prep line read from Gmail,
// Granola and Attio), its marks stacked. Damsko's own group (A) stands
// its tiles a step apart and never over each other; the rest overlap
// them, each with a ring of the card's ground between, to see whether
// the overlap earns its place. Every stack at the two sizes the cards
// use: 24px in rows, 32px where it leads.

const styles = stylex.create({
  sizes: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["6"],
  },
  stack: { display: "inline-flex", alignItems: "center" },
  // A tile in a stack: the card's ground round it, as a ring, so where
  // two overlap a hairline of ground parts them.
  ring: {
    display: "inline-flex",
    boxShadow: `0 0 0 2px ${colors.card}`,
    cornerShape: radius.shape,
    transitionProperty: "margin",
    transitionDuration: duration.ui,
  },
  ringXs: { borderRadius: radius.sm },
  ringSm: { borderRadius: `min(${radius.xl}, calc(${size.avatarSm} / 2))` },
  overlap4: { marginInlineStart: "-4px" },
  overlap6: { marginInlineStart: "-6px" },
  overlap8: { marginInlineStart: "-8px" },
  apart: { marginInlineStart: space["1"] },
  // Marks alone, without tiles, overlapping inside a pill.
  bare: { marginInlineStart: "-3px" },
  fan: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
  names: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

interface Source {
  logo: IconData;
  name: string;
}

const three: Source[] = [
  { logo: GmailLogo, name: "Gmail" },
  { logo: GranolaLogo, name: "Granola" },
  { logo: AttioLogo, name: "Attio" },
];
const five: Source[] = [
  ...three,
  { logo: GoogleCalendarLogo, name: "Google Calendar" },
  { logo: GoogleDriveLogo, name: "Google Drive" },
];

type Overlap = "overlap4" | "overlap6" | "overlap8";

/** Marks overlapping, each tile ringed in the card's ground. */
const Stack = ({
  sources,
  at,
  overlap,
  spread = false,
}: {
  sources: readonly Source[];
  at: Extract<BrandIconSize, "xs" | "sm">;
  overlap: Overlap;
  /** Fanned out: the tiles a step apart. */
  spread?: boolean;
}) => (
  <span {...stylex.props(styles.stack)}>
    {sources.map((source, index) => (
      <span
        key={source.name}
        {...stylex.props(
          styles.ring,
          at === "xs" ? styles.ringXs : styles.ringSm,
          index > 0 && (spread ? styles.apart : styles[overlap])
        )}
      >
        <BrandIcon logo={source.logo} name={source.name} size={at} />
      </span>
    ))}
  </span>
);

/** A variant at both sizes. */
const BothSizes = ({
  render,
}: {
  render: (at: "xs" | "sm") => React.ReactNode;
}) => (
  <div {...stylex.props(styles.sizes)}>
    {render("xs")}
    {render("sm")}
  </div>
);

/** G: stacked at rest; rested on, fanned out with their names. */
const FanOut = ({ at }: { at: "xs" | "sm" }) => {
  const [open, setOpen] = useState(false);
  return (
    <span
      onPointerEnter={() => {
        setOpen(true);
      }}
      onPointerLeave={() => {
        setOpen(false);
      }}
      {...stylex.props(styles.fan)}
    >
      <Stack at={at} overlap="overlap8" sources={three} spread={open} />
      {open ? (
        <span {...stylex.props(styles.names)}>
          {three.map((source) => (
            <Pill
              key={source.name}
              lead={{ logo: source.logo, name: source.name }}
            >
              {source.name}
            </Pill>
          ))}
        </span>
      ) : null}
    </span>
  );
};

/** Basis 1: stacked sources. */
export const StacksSection = ({ day }: { day: BasisDay }) => {
  const { t } = useLingui();
  const line = day.words.prep[0] ?? "";
  return (
    <Section
      about={t`One item read from several sources, its marks stacked. Each at 24px (rows) and 32px (where it leads).`}
      id="basis-stacks"
      title={t`1. Stacked sources`}
    >
      <Cell
        letter="A"
        note={t`Damsko's own group: tiles a step apart, never over each other.`}
      >
        <BothSizes
          render={(at) => <BrandIconGroup items={three} size={at} />}
        />
      </Cell>
      <Cell
        letter="B"
        note={t`Overlap 4px, a ring of the card's ground between.`}
      >
        <BothSizes
          render={(at) => <Stack at={at} overlap="overlap4" sources={three} />}
        />
      </Cell>
      <Cell letter="C" note={t`Overlap 6px.`}>
        <BothSizes
          render={(at) => <Stack at={at} overlap="overlap6" sources={three} />}
        />
      </Cell>
      <Cell letter="D" note={t`Overlap 8px: a third of the small tile.`}>
        <BothSizes
          render={(at) => <Stack at={at} overlap="overlap8" sources={three} />}
        />
      </Cell>
      <Cell letter="E" note={t`Three shown, then the rest counted.`}>
        <BothSizes
          render={(at) => (
            <span {...stylex.props(styles.stack)}>
              <Stack at={at} overlap="overlap6" sources={three} />
              <span {...stylex.props(styles.apart)}>
                <Text as="span" color="muted" size="sm">
                  +2
                </Text>
              </span>
            </span>
          )}
        />
      </Cell>
      <Cell
        letter="F"
        note={t`The marks alone, overlapping in one pill, with a count.`}
      >
        <Pill lead={{ logo: GmailLogo, name: "Gmail" }}>
          <span {...stylex.props(styles.stack)}>
            {three.slice(1).map((source) => (
              <span key={source.name} {...stylex.props(styles.bare)}>
                <BrandIcon
                  decorative
                  logo={source.logo}
                  name={source.name}
                  size="xs"
                  tile={false}
                />
              </span>
            ))}
          </span>{" "}
          {day.words.sources(3)}
        </Pill>
      </Cell>
      <Cell
        letter="G"
        note={t`Stacked at rest; rest on it and it fans out with names.`}
      >
        <BothSizes render={(at) => <FanOut at={at} />} />
      </Cell>
      <Cell
        letter="H"
        note={t`One lead source at full size, the rest small beside it.`}
      >
        <span {...stylex.props(styles.stack)}>
          <BrandIcon logo={GmailLogo} name="Gmail" size="sm" />
          <span {...stylex.props(styles.apart)}>
            <Stack at="xs" overlap="overlap6" sources={three.slice(1)} />
          </span>
        </span>
      </Cell>
      <Cell letter="I" note={t`In a row: the stack at its start.`}>
        <Item size="xs">
          <ItemMedia>
            <Stack at="xs" overlap="overlap6" sources={three} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{line}</ItemTitle>
          </ItemContent>
        </Item>
      </Cell>
      <Cell
        letter="J"
        note={t`In a row: the stack at its end, the words first.`}
      >
        <Item size="xs">
          <ItemContent>
            <ItemTitle>{line}</ItemTitle>
            <ItemDescription>{day.words.sources(5)}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Stack at="xs" overlap="overlap6" sources={five.slice(0, 3)} />
            <Text as="span" color="muted" size="sm">
              +2
            </Text>
          </ItemActions>
        </Item>
      </Cell>
    </Section>
  );
};
