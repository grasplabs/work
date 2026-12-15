/**
 * A persona revision's facts as staff read them: grouped by topic, each with
 * its depth, when the revision has guides. Older revisions have none and
 * show their facts as saved; their interviews keep the raw score only.
 * DepthMix shows how a revision's facts spread over the depths, in a bar
 * and in words, so staff see at a glance how hard the persona is to read.
 */
import {
  factDepths,
  factWeights,
  personaTopics,
} from "@grasp-os/shared/interview-lab";
import type {
  FactDepth,
  FactGuide,
  PersonaTopic,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const topicWords: Record<PersonaTopic, string> = {
  responsibilities: "Responsibilities",
  workflow: "Workflow",
  tools: "Tools",
  handoffs: "Handoffs",
  exceptions: "Exceptions",
  workarounds: "Workarounds",
  knowledge: "Knowledge",
  friction: "Friction",
  improvements: "Improvements",
};

const depthNames: Record<FactDepth, string> = {
  surface: "Surface",
  operational: "Operational",
  hidden: "Hidden",
};

/** What each topic holds, to prompt the facts staff write under it. */
export const topicHints: Record<PersonaTopic, string> = {
  responsibilities: "What they own, decide, and answer for.",
  workflow: "The steps of their work, in order.",
  tools: "The systems, files, and apps they use.",
  handoffs: "Who they get work from, and who they pass it to.",
  exceptions: "What happens when things don’t go to plan.",
  workarounds: "Unofficial fixes and shortcuts.",
  knowledge: "What only they know, and where it lives.",
  friction: "What slows them down or gets in the way.",
  improvements: "What they would change if they could.",
};

/** What it takes to uncover a fact of each depth. */
export const depthHints: Record<FactDepth, string> = {
  surface: "Comes up in almost any interview.",
  operational: "Takes questions about how the work really runs.",
  hidden: "Takes follow-up questions and probing.",
};

/** A depth and how much a fact of it counts: "Hidden · 3×". */
export const depthWords = (depth: FactDepth) =>
  `${depthNames[depth]} · ${factWeights[depth]}×`;

/** The revision's guides, one per fact, or none when it has no full set. */
export const guidesOf = (
  persona: Pick<PersonaVersion, "facts" | "factGuides">
): FactGuide[] | null =>
  persona.factGuides?.length === persona.facts.length
    ? persona.factGuides
    : null;

const styles = stylex.create({
  topics: { display: "grid", gap: space["4"] },
  topic: { display: "grid", gap: space["1"] },
  list: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  fact: { overflowWrap: "anywhere" },
  guided: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // The depth beside the fact, under it when the row is narrow.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  mix: { display: "grid", gap: space["2"] },
  // One bar, a segment a depth, each as wide as its share of the facts.
  bar: {
    display: "flex",
    gap: "2px",
    height: space["2"],
    overflow: "hidden",
    borderRadius: radius.full,
  },
  segment: {
    minWidth: space["1"],
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
  },
  share: (count: number) => ({ flexGrow: count }),
  legend: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["4"],
    rowGap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  key: { display: "inline-flex", alignItems: "center", gap: space["1"] },
  swatch: {
    display: "inline-block",
    width: space["2"],
    height: space["2"],
    borderRadius: radius.full,
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
  },
  figure: { fontVariantNumeric: "tabular-nums", color: colors.foreground },
});

// The mint ramp, lightest for what is easiest to find.
const tones = stylex.create({
  surface: { backgroundColor: colors.mint },
  operational: { backgroundColor: colors.mintDeep },
  hidden: { backgroundColor: colors.pine },
});

/** How a guided revision's facts spread over the depths; nothing for an older one. */
export const DepthMix = ({
  persona,
}: {
  persona: Pick<PersonaVersion, "facts" | "factGuides">;
}) => {
  const guides = guidesOf(persona);
  if (guides === null || guides.length === 0) {
    return null;
  }
  const counts = factDepths.map((depth) => ({
    depth,
    count: guides.filter((guide) => guide.depth === depth).length,
  }));
  return (
    <div {...stylex.props(styles.mix)}>
      <div aria-hidden="true" {...stylex.props(styles.bar)}>
        {counts.map(({ depth, count }) =>
          count === 0 ? null : (
            <span
              key={depth}
              {...stylex.props(
                styles.segment,
                tones[depth],
                styles.share(count)
              )}
            />
          )
        )}
      </div>
      <ul aria-label="Facts by depth" {...stylex.props(styles.legend)}>
        {counts.map(({ depth, count }) => (
          <li key={depth} {...stylex.props(styles.key)}>
            <span
              aria-hidden="true"
              {...stylex.props(styles.swatch, tones[depth])}
            />
            {`${depthWords(depth)}: `}
            <span {...stylex.props(styles.figure)}>{count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

export const PersonaFacts = ({
  persona,
}: {
  persona: Pick<PersonaVersion, "facts" | "factGuides">;
}) => {
  const guides = guidesOf(persona);
  if (guides === null) {
    return (
      <div {...stylex.props(styles.topic)}>
        <ol {...stylex.props(styles.list)}>
          {persona.facts.map((fact, index) => (
            <li key={`${index}-${fact}`} {...stylex.props(styles.fact)}>
              {fact}
            </li>
          ))}
        </ol>
        <Text size="xs" color="muted">
          No topics or depths assigned — results for this revision show raw
          scores only.
        </Text>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.topics)}>
      {personaTopics.map((topic) => {
        const facts = persona.facts.flatMap((fact, index) =>
          guides[index]?.topic === topic
            ? [{ fact, index, depth: guides[index].depth }]
            : []
        );
        return facts.length === 0 ? null : (
          <section
            key={topic}
            aria-label={topicWords[topic]}
            {...stylex.props(styles.topic)}
          >
            <Text size="xs" weight="medium" color="muted">
              {`${topicWords[topic]} · ${facts.length}`}
            </Text>
            <ul {...stylex.props(styles.guided)}>
              {facts.map(({ fact, index, depth }) => (
                <li key={`${index}-${fact}`} {...stylex.props(styles.row)}>
                  <span {...stylex.props(styles.fact)}>{fact}</span>
                  <Badge variant="outline" size="sm">
                    {depthWords(depth)}
                  </Badge>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
};
