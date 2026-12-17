import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { pixel } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { StephenSpot } from "./stephen-spot.tsx";
import type { WelcomeWords } from "./welcome-direction.ts";
import { Title } from "./welcome-title.tsx";

// The welcome's four bolder directions, beside the first three
// (welcome-layouts.tsx):
//   4 Pine room: a deep pine panel on the light page, Stephen the light in it.
//   5 Quiet strip: no panel at all; he waits in his own light, and the
//     presses stand in one pill as a call's controls do.
//   6 Studio poster: a page of a magazine, the title across it over a thin rule.
//   7 Soft block: one tinted block, the words on its lighter half and the
//     answer in the band under them.

/** A laptop's low window: the gaps draw in, so the whole of it is seen at once. */
const low = "@media (max-height: 720px)";

/**
 * What Stephen's box has under the ground he stands on: the rest of `stephenGround`
 * (stephen-actor.tsx), written out as StyleX reads no value of another module's.
 */
const underFeet = 0.145;
const onGround = (box: string) => `calc(${box} * ${-underFeet})`;

const shared = stylex.create({
  // The room under the header, its one thing in the window's middle, scrolled in its own room
  // when the window is low.
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    paddingBlockStart: space["3"],
    paddingBlockEnd: {
      default: space["6"],
      [media.sm]: { default: "6rem", [low]: space["5"] },
    },
  },
  // Larger than the product's own titles: here the page is the title. In Damsko's serif, as they are.
  title: {
    margin: 0,
    color: colors.foreground,
    fontFamily: font.serif,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    overflowWrap: "break-word",
    textWrap: "balance",
  },
});

// ---- 4. Pine room ----

const inPine = "min(56vw, 25svh, 14rem)";
const inPineBeside = "min(30vw, 46svh, 22rem)";

const pine = stylex.create({
  // Night in both modes.
  panel: {
    position: "relative",
    isolation: "isolate",
    flexShrink: 0,
    overflow: "hidden",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "66rem",
    paddingInline: { default: space["6"], [media.sm]: space["12"] },
    borderRadius: `calc(${radius["2xl"]} * 1.5)`,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklab, ${colors.brandPine} 34%, ${colors.brandNight})`,
    boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${colors.brandMint} 14%, transparent)`,
  },
  // What stands here takes Damsko's dark values.
  upper: {
    colorScheme: "dark",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "minmax(0, 1fr) auto",
    },
    columnGap: space["8"],
  },
  // His light in the room: it falls through the system's pixel, strongest round him.
  stephen: {
    position: "relative",
    gridRow: "1",
    gridColumn: { default: "1", [media.lg]: "2" },
    alignSelf: "end",
    justifySelf: { default: "center", [media.lg]: "end" },
    "::before": {
      content: '""',
      position: "absolute",
      zIndex: -1,
      inset: "-70%",
      backgroundImage: `radial-gradient(closest-side, color-mix(in oklab, ${colors.brandMint} 46%, transparent), color-mix(in oklab, ${colors.brandMint} 16%, transparent) 46%, transparent)`,
    },
    "::after": {
      content: '""',
      position: "absolute",
      zIndex: -1,
      inset: "-70%",
      backgroundImage: `radial-gradient(closest-side, ${colors.brandSea}, transparent 70%)`,
      maskImage: pixel.mask,
      maskSize: "3px 3px",
      opacity: `calc(${size.textureStrength} * 0.55)`,
    },
  },
  spot: {
    width: { default: inPine, [media.lg]: inPineBeside },
    height: { default: inPine, [media.lg]: inPineBeside },
    marginBlockStart: { default: space["4"], [media.lg]: space["16"] },
    // His feet on the line over the last words.
    marginBlockEnd: {
      default: onGround(inPine),
      [media.lg]: onGround(inPineBeside),
    },
  },
  words: {
    alignSelf: "center",
    paddingBlock: {
      default: space["7"],
      [media.lg]: { default: space["12"], [low]: space["10"] },
    },
  },
  title: {
    fontSize: {
      default: "clamp(2rem, 9vw, 2.75rem)",
      [media.lg]: "clamp(2.75rem, min(4.2vw, 8svh), 3.75rem)",
    },
    lineHeight: 1.08,
  },
  lead: { maxWidth: "30rem", marginBlockStart: space["5"], textWrap: "pretty" },
  reply: { marginBlockStart: { default: space["7"], [media.lg]: space["8"] } },
  // In the page's own scheme, as the dialog its link opens is drawn inside it: the words and the
  // link's line take the night's colours by hand.
  base: {
    "--damsko-link-underline": `color-mix(in oklab, ${colors.brandPaper} 40%, transparent)`,
    paddingBlock: space["5"],
    color: `color-mix(in oklab, ${colors.brandPaper} 72%, transparent)`,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    borderBlockStartWidth: "1px",
    borderBlockStartStyle: "solid",
    borderBlockStartColor: `color-mix(in oklab, ${colors.brandMint} 22%, transparent)`,
    textWrap: "pretty",
  },
});

export const PineRoom = ({ lines, lead, reply, answers }: WelcomeWords) => (
  <div {...stylex.props(shared.page)}>
    <div {...stylex.props(pine.panel)}>
      <div {...stylex.props(pine.upper)}>
        <div {...stylex.props(pine.stephen)}>
          <StephenSpot
            id="welcome:pine"
            layer="over"
            step="welcome"
            style={pine.spot}
          />
        </div>
        <div {...stylex.props(pine.words)}>
          <h1 {...stylex.props(shared.title, pine.title)}>{lines.join(" ")}</h1>
          <div {...stylex.props(pine.lead)}>
            <Text as="div" size="lg">
              {lead}
            </Text>
          </div>
          <div {...stylex.props(pine.reply)}>{reply}</div>
        </div>
      </div>
      <div {...stylex.props(pine.base)}>{answers}</div>
    </div>
  </div>
);

// ---- 5. Quiet strip ----

const inHalo = "min(44vw, 24svh, 13rem)";

const strip = stylex.create({
  page: { textAlign: "center" },
  // Two rings round him, thinning out as a voice does in a room, and his light inside them, clear
  // of the title under him.
  halo: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    marginBlockStart: space["4"],
    marginBlockEnd: { default: space["12"], [low]: space["8"] },
    "::before": {
      content: '""',
      position: "absolute",
      zIndex: -1,
      inset: "-16%",
      borderRadius: radius.circle,
      backgroundImage: [
        `radial-gradient(closest-side, light-dark(white, color-mix(in oklab, ${colors.brandMint} 34%, transparent)) 30%, transparent 96%)`,
        `radial-gradient(closest-side, transparent 73%, color-mix(in oklab, ${colors.mintDeep} 30%, transparent) 73.6%, transparent 74.6%)`,
        `radial-gradient(closest-side, transparent 98%, color-mix(in oklab, ${colors.mintDeep} 16%, transparent) 98.6%, transparent 99.6%)`,
      ].join(", "),
    },
  },
  spot: { width: inHalo, height: inHalo },
  title: {
    maxWidth: "17em",
    fontSize: "clamp(2.125rem, min(5.2vw, 8svh), 4rem)",
    lineHeight: 1.08,
  },
  lead: {
    maxWidth: "34rem",
    marginBlockStart: space["4"],
    textWrap: "balance",
  },
  // One line of short promises, a dot between them; on a phone they wrap whole, with room between
  // them instead, as a dot would start a line.
  facts: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: { default: space["5"], [media.sm]: "0" },
    rowGap: space["1"],
    margin: 0,
    marginBlockStart: { default: space["7"], [low]: space["5"] },
    padding: 0,
    listStyleType: "none",
  },
  fact: {
    whiteSpace: "nowrap",
    "::before": {
      content: '"·"',
      display: {
        default: "none",
        [media.sm]: { default: "inline", ":first-child": "none" },
      },
      marginInline: space["3"],
      color: colors.mintDeep,
    },
  },
  reply: {
    width: { default: "100%", [media.sm]: "auto" },
    marginBlockStart: { default: space["7"], [low]: space["5"] },
  },
  answers: { marginBlockStart: space["6"], textWrap: "balance" },
});

export const QuietStrip = ({
  lines,
  lead,
  facts,
  reply,
  answers,
}: WelcomeWords) => (
  <div {...stylex.props(shared.page, strip.page)}>
    <div {...stylex.props(strip.halo)}>
      <StephenSpot
        id="welcome:strip"
        layer="over"
        step="welcome"
        style={strip.spot}
      />
    </div>
    <h1 {...stylex.props(shared.title, strip.title)}>{lines.join(" ")}</h1>
    <div {...stylex.props(strip.lead)}>
      <Text as="div" size="lg">
        {lead}
      </Text>
    </div>
    <ul {...stylex.props(strip.facts)}>
      {facts.map((fact) => (
        <li key={fact} {...stylex.props(strip.fact)}>
          <Text as="span" size="sm" weight="medium">
            {fact}
          </Text>
        </li>
      ))}
    </ul>
    <div {...stylex.props(strip.reply)}>{reply}</div>
    <div {...stylex.props(strip.answers)}>
      <Text as="div" color="muted" size="sm">
        {answers}
      </Text>
    </div>
  </div>
);

// ---- 6. Studio poster ----

const inColumn = "9rem";
const onPress = "6rem";

const poster = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflowX: "hidden",
    overflowY: "auto",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "100rem",
    marginInline: "auto",
    // The header's own edges: the words start under Grasp's mark.
    paddingInline: { default: space["5"], [media.sm]: space["10"] },
    paddingBlockStart: { default: space["4"], [media.sm]: space["8"] },
    paddingBlockEnd: {
      default: `max(${space["6"]}, env(safe-area-inset-bottom))`,
      [media.sm]: { default: space["12"], [low]: space["6"] },
    },
  },
  title: {
    flexShrink: 0,
    marginBlockStart: "auto",
    paddingBlock: { default: space["8"], [low]: space["5"] },
    fontSize: {
      default: "clamp(2.5rem, 11.5vw, 4.5rem)",
      [media.md]: {
        default: "clamp(3.5rem, min(7.6vw, 14.5svh), 8rem)",
        [low]: "clamp(3rem, min(6vw, 11svh), 5rem)",
      },
    },
    lineHeight: 0.98,
  },
  // The thinnest line the screen can draw, in the words' own ink.
  rule: {
    flexShrink: 0,
    height: "1px",
    margin: 0,
    borderWidth: 0,
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 60%, transparent)`,
  },
  columns: {
    display: "grid",
    flexShrink: 0,
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "minmax(0, 1fr) minmax(0, 1fr)",
    },
    columnGap: space["12"],
    rowGap: { default: "0", [media.sm]: space["8"] },
    paddingBlockStart: { default: space["6"], [media.sm]: space["8"] },
  },
  words: { display: "grid", rowGap: space["4"], alignContent: "start" },
  lead: { maxWidth: "32rem", textWrap: "pretty" },
  answers: { maxWidth: "32rem", textWrap: "balance" },
  // Beside the presses; on a phone he stands on the edge of the yes, at its end.
  answer: {
    display: "flex",
    flexDirection: { default: "column", [media.sm]: "row" },
    alignItems: { default: "stretch", [media.sm]: "center" },
    justifyContent: { default: null, [media.lg]: "end" },
    gap: { default: "0", [media.sm]: space["6"] },
  },
  spot: {
    alignSelf: { default: "end", [media.sm]: "center" },
    width: { default: onPress, [media.sm]: inColumn },
    height: { default: onPress, [media.sm]: inColumn },
    marginInlineEnd: { default: space["4"], [media.sm]: "0" },
    marginBlockEnd: { default: onGround(onPress), [media.sm]: "0" },
  },
  reply: { flexShrink: 0 },
});

export const StudioPoster = ({
  kicker,
  lines,
  lead,
  reply,
  answers,
}: WelcomeWords) => (
  <div {...stylex.props(poster.page)}>
    <Text as="div" size="sm" weight="medium">
      {kicker}
    </Text>
    <h1 {...stylex.props(shared.title, poster.title)}>{lines.join(" ")}</h1>
    <hr {...stylex.props(poster.rule)} />
    <div {...stylex.props(poster.columns)}>
      <div {...stylex.props(poster.words)}>
        <div {...stylex.props(poster.lead)}>
          <Text as="div" size="lg">
            {lead}
          </Text>
        </div>
        <div {...stylex.props(poster.answers)}>
          <Text as="div" color="muted" size="sm">
            {answers}
          </Text>
        </div>
      </div>
      <div {...stylex.props(poster.answer)}>
        <StephenSpot
          id="welcome:poster"
          layer="over"
          step="welcome"
          style={poster.spot}
        />
        <div {...stylex.props(poster.reply)}>{reply}</div>
      </div>
    </div>
  </div>
);

// ---- 7. Soft block ----

const inBlock = "min(36vw, 19svh, 9.5rem)";

const block = stylex.create({
  // One tint of the page's own green; no shadow under it.
  tray: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "50rem",
    padding: space["2"],
    borderRadius: `calc(${radius["2xl"]} + ${space["2"]})`,
    cornerShape: radius.shape,
    backgroundColor: `light-dark(color-mix(in oklab, ${colors.brandPine} 5%, color-mix(in oklab, ${colors.brandSea} 40%, ${colors.background})), color-mix(in oklab, ${colors.brandPine} 42%, ${colors.background}))`,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    paddingInline: { default: space["5"], [media.sm]: space["12"] },
    paddingBlockStart: { default: space["6"], [low]: space["4"] },
    paddingBlockEnd: { default: space["10"], [low]: space["7"] },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: `light-dark(color-mix(in oklab, ${colors.brandPine} 2%, ${colors.card}), color-mix(in oklab, ${colors.brandPine} 16%, ${colors.background}))`,
    textAlign: "center",
  },
  spot: {
    width: inBlock,
    height: inBlock,
    marginBlockEnd: space["3"],
  },
  lead: {
    maxWidth: "32rem",
    marginBlockStart: space["4"],
    textWrap: "balance",
  },
  band: {
    display: "flex",
    flexDirection: { default: "column", [media.md]: "row" },
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["8"],
    rowGap: space["5"],
    paddingBlock: space["5"],
    paddingInline: { default: space["4"], [media.sm]: space["6"] },
  },
  answers: { textWrap: "pretty" },
});

export const SoftBlock = ({ lines, lead, reply, answers }: WelcomeWords) => (
  <div {...stylex.props(shared.page)}>
    <div {...stylex.props(block.tray)}>
      <div {...stylex.props(block.words)}>
        <StephenSpot
          id="welcome:block"
          layer="over"
          step="welcome"
          style={block.spot}
        />
        <Title lines={lines} />
        <div {...stylex.props(block.lead)}>
          <Text as="div" size="lg">
            {lead}
          </Text>
        </div>
      </div>
      <div {...stylex.props(block.band)}>
        <div {...stylex.props(block.answers)}>
          <Text as="div" color="muted" size="sm">
            {answers}
          </Text>
        </div>
        {reply}
      </div>
    </div>
  </div>
);
