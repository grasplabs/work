/**
 * A persona revision's facts as staff read them: one quiet row a topic,
 * its name and how many facts it holds, each opening to its facts one a
 * line, each with its depth. A revision of many facts can be searched and
 * opened whole. Older revisions have no topics or depths: their facts open
 * as one list, and their interviews keep the raw score only.
 * DepthMix says once, in one quiet line, how a revision's facts spread over
 * the depths and how much each depth counts.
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
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { plural, whole } from "../admin/words.ts";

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

// From this many facts a revision offers a search over them: fewer read at a glance.
const searchFrom = 8;

const styles = stylex.create({
  facts: { display: "grid", gap: space["3"] },
  tools: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  search: { flexGrow: 1, flexBasis: "14rem", minWidth: 0 },
  list: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // The fact on its line, its depth quietly after it, under it when the line is narrow.
  fact: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["3"],
    overflowWrap: "anywhere",
  },
  words: { flexGrow: 1, flexBasis: "16rem", minWidth: 0 },
  depth: {
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    whiteSpace: "nowrap",
  },
  quiet: { color: colors.mutedForeground },
  figure: { fontVariantNumeric: "tabular-nums" },
});

/**
 * How a guided revision's facts spread over the depths and what each counts
 * in the weighted score, in one quiet line; nothing for an older one.
 */
export const DepthMix = ({
  persona,
}: {
  persona: Pick<PersonaVersion, "facts" | "factGuides">;
}) => {
  const guides = guidesOf(persona);
  if (guides === null || guides.length === 0) {
    return null;
  }
  const counts = factDepths
    .map((depth) => ({
      depth,
      count: guides.filter((guide) => guide.depth === depth).length,
    }))
    .filter(({ count }) => count > 0);
  return (
    <Text size="xs" color="muted">
      <span {...stylex.props(styles.figure)}>
        {counts
          .map(
            ({ depth, count }) =>
              `${whole(count)} ${depthNames[depth].toLocaleLowerCase()} (${factWeights[depth]}×)`
          )
          .join(" · ")}
      </span>
    </Text>
  );
};

interface Fact {
  text: string;
  index: number;
  depth: FactDepth | null;
}

interface Section {
  key: string;
  name: string;
  facts: Fact[];
}

/** The revision's facts by topic, in the topics' order, or as one list when it has no topics. */
const sectionsOf = (
  persona: Pick<PersonaVersion, "facts" | "factGuides">
): Section[] => {
  const guides = guidesOf(persona);
  if (guides === null) {
    return [
      {
        key: "all",
        name: "Facts without topics",
        facts: persona.facts.map((text, index) => ({
          text,
          index,
          depth: null,
        })),
      },
    ];
  }
  return personaTopics.flatMap((topic) => {
    const facts = persona.facts.flatMap((text, index) => {
      const guide = guides[index];
      return guide?.topic === topic
        ? [{ text, index, depth: guide.depth }]
        : [];
    });
    return facts.length === 0
      ? []
      : [{ key: topic, name: topicWords[topic], facts }];
  });
};

const factsWords = (count: number) =>
  `${whole(count)} ${plural(count, "fact", "facts")}`;

/** Whether the fact holds every word of the search. */
const matches = (fact: string, words: string[]) => {
  const text = fact.toLocaleLowerCase();
  return words.every((word) => text.includes(word));
};

export const PersonaFacts = ({
  persona,
  headingLevel = 3,
}: {
  persona: Pick<PersonaVersion, "facts" | "factGuides">;
  /** The topics' heading level, to fit the page's outline. */
  headingLevel?: 3 | 4 | 5;
}) => {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string[]>([]);
  const sections = sectionsOf(persona);
  const total = persona.facts.length;
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const searching = words.length > 0;
  const shown = sections
    .map((section) => ({
      ...section,
      found: searching
        ? section.facts.filter((fact) => matches(fact.text, words))
        : section.facts,
    }))
    .filter((section) => section.found.length > 0);
  const found = shown.reduce((sum, section) => sum + section.found.length, 0);
  const allOpen = shown.every((section) => open.includes(section.key));
  const search = (next: string) => {
    setQuery(next);
    const nextWords = next
      .trim()
      .toLocaleLowerCase()
      .split(/\s+/u)
      .filter(Boolean);
    // A search opens every topic that holds what it found.
    if (nextWords.length > 0) {
      setOpen(
        sections
          .filter((section) =>
            section.facts.some((fact) => matches(fact.text, nextWords))
          )
          .map((section) => section.key)
      );
    }
  };
  return (
    <div {...stylex.props(styles.facts)}>
      {total >= searchFrom || sections.length > 1 ? (
        <div {...stylex.props(styles.tools)}>
          {total >= searchFrom ? (
            <Input
              type="search"
              size="sm"
              aria-label="Search facts"
              placeholder="Search facts"
              value={query}
              style={styles.search}
              onChange={(event) => {
                search(event.target.value);
              }}
            />
          ) : null}
          {shown.length > 1 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(allOpen ? [] : shown.map((section) => section.key));
              }}
            >
              {allOpen ? "Collapse all" : "Expand all"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {searching ? (
        <Text size="sm" color="muted">
          <output {...stylex.props(styles.figure)}>
            {`${whole(found)} of ${factsWords(total)} match`}
          </output>
        </Text>
      ) : null}
      {shown.length === 0 ? null : (
        <Accordion
          multiple
          headingLevel={headingLevel}
          value={open}
          onValueChange={setOpen}
        >
          {shown.map((section) => {
            const count = searching
              ? `${whole(section.found.length)} of ${factsWords(section.facts.length)}`
              : factsWords(section.facts.length);
            return (
              <AccordionItem key={section.key} value={section.key}>
                <AccordionTrigger>
                  {section.name}
                  <span {...stylex.props(styles.quiet, styles.figure)}>
                    {` · ${count}`}
                  </span>
                </AccordionTrigger>
                <AccordionContent>
                  <ul {...stylex.props(styles.list)}>
                    {section.found.map((fact) => (
                      <li
                        key={`${fact.index}-${fact.text}`}
                        {...stylex.props(styles.fact)}
                      >
                        <span {...stylex.props(styles.words)}>{fact.text}</span>
                        {fact.depth === null ? null : (
                          <span {...stylex.props(styles.depth)}>
                            {depthNames[fact.depth]}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>
      )}
      {guidesOf(persona) === null ? (
        <Text size="xs" color="muted">
          No topics or depths assigned — results for this revision show raw
          scores only.
        </Text>
      ) : null}
    </div>
  );
};
