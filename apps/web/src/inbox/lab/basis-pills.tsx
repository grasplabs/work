import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
} from "@grasp-os/ui/components/avatar";
import { Card } from "@grasp-os/ui/components/card";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { GmailLogo } from "../../connections/brand-logos.ts";
import { Pill } from "../pill.tsx";
import type { PillTone } from "../pill.tsx";
import type { BasisDay, BasisPerson } from "./basis-data.ts";
import { Cell, InMode, Section } from "./basis-parts.tsx";

// Basis 3: pills, round two. Pills of more than one colour, pills that
// answer a pointer, the contrast of their words, and people as one pill
// of faces that says who they are when rested on. Each variant in light
// and in dark, side by side.

// A face beside two lines stands on the lines' middle (basis-rows.tsx's rule).
const centred = stylex.create({ media: { alignSelf: "center" } });

// A trigger round a pill: a box of its own, so the link's line adds no
// room under the pill and it stays centred where it stands.
const inline = stylex.create({ trigger: { display: "inline-flex" } });

const styles = stylex.create({
  both: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: space["2"],
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Two pills as one: touching, the second's start over the first's end.
  joined: { display: "inline-flex", alignItems: "center" },
  join: { display: "inline-flex", marginInlineStart: "-6px" },
  split: { display: "inline-flex", alignItems: "center", gap: space["1"] },
  divider: { display: "inline-flex", alignSelf: "stretch" },
});

/** A variant in light and in dark, side by side. */
const Both = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.both)}>
    <InMode mode="light">
      <Card size="sm">
        <div {...stylex.props(styles.row)}>{children}</div>
      </Card>
    </InMode>
    <InMode mode="dark">
      <Card size="sm">
        <div {...stylex.props(styles.row)}>{children}</div>
      </Card>
    </InMode>
  </div>
);

/** A pill that deepens or turns to another tone while a pointer is on it. */
const Answering = ({
  rest,
  over,
  children,
}: {
  rest: PillTone;
  over: PillTone;
  children: ReactNode;
}) => {
  const [on, setOn] = useState(false);
  return (
    <span
      onPointerEnter={() => {
        setOn(true);
      }}
      onPointerLeave={() => {
        setOn(false);
      }}
    >
      <Pill tone={on ? over : rest}>{children}</Pill>
    </span>
  );
};

/** People as one pill: their faces, and words; rested on, who each is. */
const People = ({
  people,
  words,
}: {
  people: readonly BasisPerson[];
  words?: string;
}) => {
  const { t } = useLingui();
  const names = people.map(({ name }) => name);
  return (
    <HoverCard>
      <HoverCardTrigger
        href="https://app.attio.com/"
        style={inline.trigger}
        variant="default"
      >
        {words === undefined ? (
          <AvatarGroup
            aria-label={names.join(", ")}
            items={names.map((name) => ({ name }))}
            max={3}
            size="xs"
          />
        ) : (
          <Pill lead={{ people: names }}>{words}</Pill>
        )}
      </HoverCardTrigger>
      <HoverCardContent>
        <ItemGroup aria-label={t`Who`}>
          {people.map((person) => (
            <Item key={person.name} size="xs">
              <ItemMedia style={centred.media}>
                <Avatar decorative name={person.name} size="xs">
                  <AvatarFallback />
                </Avatar>
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{person.name}</ItemTitle>
                <ItemDescription>
                  {person.role}, {person.company} · {person.last}
                </ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </HoverCardContent>
    </HoverCard>
  );
};

const first = (person: BasisPerson | undefined): string =>
  person?.name.split(" ")[0] ?? "";

/** Basis 3: pills, round two. */
export const PillsSection = ({ day }: { day: BasisDay }) => {
  const { t } = useLingui();
  const { people } = day;
  const two = people.slice(0, 2);
  const threePeople = people.slice(0, 3);
  const many = people.slice(0, 6);
  const lead = first(people[0]);
  const rest = 2;
  const others = many.length - 1;
  return (
    <Section
      about={t`Pills of more than one colour, pills that answer a pointer, the contrast of their words, and people as one pill. Each in light and in dark.`}
      id="basis-pills"
      title={t`3. Pills, round two`}
      wide
    >
      <Cell
        letter="A"
        note={t`Two tones: the key on the hue's tint, the value on the neutral one, joined.`}
      >
        <Both>
          <span {...stylex.props(styles.joined)}>
            <Pill tone="info">{t`Stage`}</Pill>
            <span {...stylex.props(styles.join)}>
              <Pill>
                <strong>{day.record.stage}</strong>
              </Pill>
            </span>
          </span>
        </Both>
      </Cell>
      <Cell
        letter="B"
        note={t`The brand's tint with its mark, then a neutral value.`}
      >
        <Both>
          <span {...stylex.props(styles.joined)}>
            <Pill lead={{ logo: GmailLogo, name: "Gmail" }} tone="destructive">
              Gmail
            </Pill>
            <span {...stylex.props(styles.join)}>
              <Pill>
                <strong>{t`6 messages`}</strong>
              </Pill>
            </span>
          </span>
        </Both>
      </Cell>
      <Cell letter="C" note={t`One pill split by a divider: key, then value.`}>
        <Both>
          <Pill>
            <span {...stylex.props(styles.split)}>
              {t`Deal`}
              <span {...stylex.props(styles.divider)}>
                <Separator orientation="vertical" />
              </span>
              <strong>€36K</strong>
            </span>
          </Pill>
        </Both>
      </Cell>
      <Cell
        letter="D"
        note={t`Rest on it: the neutral pill takes the hue's tint.`}
      >
        <Both>
          <Answering over="info" rest="default">
            {t`Stage`} <strong>{day.record.stage}</strong>
          </Answering>
        </Both>
      </Cell>
      <Cell
        letter="E"
        note={t`Rest on it: the tint turns to the next tone (done to neutral).`}
      >
        <Both>
          <Answering over="default" rest="success">
            {t`Won`}
          </Answering>
        </Both>
      </Cell>
      <Cell
        letter="F"
        note={t`A muted key, a strong value, on the neutral tint.`}
      >
        <Both>
          <Pill>
            <Text as="span" color="muted" size="sm">
              {t`Seats`}
            </Text>{" "}
            <strong>12</strong>
          </Pill>
        </Both>
      </Cell>
      <Cell
        letter="G"
        note={t`Hue on tint: key and value in the hue, the value stronger.`}
      >
        <Both>
          <Pill tone="info" value="12">
            {t`Seats`}
          </Pill>
        </Both>
      </Cell>
      <Cell
        letter="H"
        note={t`Ink on tint: the words in the text's colour on the hue's tint.`}
      >
        <Both>
          <Pill tone="info">
            <Text as="span" size="sm">
              {t`Seats`} <strong>12</strong>
            </Text>
          </Pill>
        </Both>
      </Cell>
      <Cell letter="I" note={t`People: two faces and both first names.`}>
        <Both>
          <People people={two} words={two.map(first).join(", ")} />
        </Both>
      </Cell>
      <Cell
        letter="J"
        note={t`People: three faces, the first name and the rest counted.`}
      >
        <Both>
          <People people={threePeople} words={t`${lead} +${rest}`} />
        </Both>
      </Cell>
      <Cell letter="K" note={t`People: six, three faces and +N in the group.`}>
        <Both>
          <People people={many} words={t`${lead} +${others}`} />
        </Both>
      </Cell>
      <Cell
        letter="L"
        note={t`People: faces only, no words; their names on rest.`}
      >
        <Both>
          <People people={threePeople} />
        </Both>
      </Cell>
    </Section>
  );
};
