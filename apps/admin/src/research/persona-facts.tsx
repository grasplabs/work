/**
 * A persona revision's facts as staff read them: grouped by topic, each with
 * its depth, when the revision has guides. Older revisions have none and
 * show their facts as saved; their interviews keep the raw score only.
 */
import { factWeights, personaTopics } from "@grasp-os/shared/interview-lab";
import type {
  FactDepth,
  FactGuide,
  PersonaTopic,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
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
});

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
          No topics or depths: results show the raw score only.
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
