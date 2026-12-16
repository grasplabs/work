/**
 * A persona revision's facts as staff read them: one quiet row a topic,
 * its name and how many facts it holds, each opening to its facts one a
 * line, each with its depth. A revision of many facts can be searched and
 * opened whole. Older revisions have no topics or depths: their facts open
 * as one list, and their interviews keep the raw score only.
 * DepthMix keeps how a revision's facts spread over the depths, and how
 * much each depth counts, behind one quiet "Score weights by depth (1× to 3×)".
 * The fact search here serves the editor too.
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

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

export const depthNames: Record<FactDepth, string> = {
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

// From this many facts a search over them is offered: fewer read at a glance.
export const searchFrom = 8;

const styles = stylex.create({
  facts: { display: "grid", gap: space["3"] },
  tools: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Narrow enough to keep Expand all beside it in a phone's dialog.
  search: { flexGrow: 1, flexBasis: "9rem", minWidth: 0 },
  // At the row's end, beside the search or alone.
  every: { marginInlineStart: "auto" },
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
  depths: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingBlockStart: space["2"],
    paddingInlineStart: space["5"],
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

const factsWords = (count: number) =>
  `${whole(count)} ${plural(count, "fact", "facts")}`;

/**
 * How a guided revision's facts spread over the depths and what each counts
 * in the weighted score, folded away until asked for; nothing for an older one.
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
    <Collapsible variant="plain" fitContent>
      <CollapsibleTrigger>Score weights by depth (1× to 3×)</CollapsibleTrigger>
      <CollapsibleContent>
        <ul {...stylex.props(styles.depths, styles.figure)}>
          {counts.map(({ depth, count }) => (
            <li key={depth}>
              {`${whole(count)} ${depthNames[depth].toLocaleLowerCase()} ${plural(count, "fact, counted", "facts, each counted")} ${factWeights[depth]}×`}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
};

/** A fact a search can find: its key, the topic it sits under, and its words. */
export interface Findable {
  key: string;
  section: string;
  text: string;
}

const wordsOf = (query: string) =>
  query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);

/** Whether the fact holds every word of the search. */
const matches = (fact: string, words: string[]) => {
  const text = fact.toLocaleLowerCase();
  return words.every((word) => text.includes(word));
};

/**
 * A search over facts filed in topics. It opens the topics that hold what it
 * found; staff can still open and close topics while it runs, and clearing it
 * gives back the topics open before it. What it found is fixed when the words
 * change, so a fact edited while found stays in view.
 */
export const useFactSearch = () => {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  const [browsing, setBrowsing] = useState<string[]>([]);
  const [searched, setSearched] = useState<string[]>([]);
  const inputId = useId();
  const searching = found !== null;
  const end = () => {
    setQuery("");
    setFound(null);
  };
  return {
    query,
    /** The keys of the facts found, or null when nothing is searched. */
    found,
    /** The search field's id, to put focus back in it. */
    inputId,
    /** The topics open now: the search's while it runs, otherwise staff's own. */
    open: searching ? searched : browsing,
    setOpen: searching ? setSearched : setBrowsing,
    search: (next: string, facts: readonly Findable[]) => {
      setQuery(next);
      const words = wordsOf(next);
      if (words.length === 0) {
        setFound(null);
        return;
      }
      const hits = facts.filter((fact) => matches(fact.text, words));
      setFound(hits.map((fact) => fact.key));
      setSearched([...new Set(hits.map((fact) => fact.section))]);
    },
    /** Ends the search, with focus in its field to search again. */
    clear: () => {
      end();
      const field = document.querySelector(`#${CSS.escape(inputId)}`);
      if (field instanceof HTMLElement) {
        field.focus();
      }
    },
    /** Starts afresh: no search, these topics open. */
    reset: (open: string[]) => {
      end();
      setBrowsing(open);
    },
    /** Keeps a fact in view while searching, as one just added. */
    keep: (key: string) => {
      setFound((current) => (current === null ? null : [...current, key]));
    },
    /**
     * Brings a fact, or a topic, into view: ends a search that hides it and
     * opens its topic.
     */
    reveal: (section: string | undefined, key?: string) => {
      const hidden = searching && (key === undefined || !found.includes(key));
      if (hidden) {
        end();
      }
      if (section !== undefined) {
        (searching && !hidden ? setSearched : setBrowsing)((current) => [
          ...new Set([...current, section]),
        ]);
      }
    },
  };
};

/**
 * The search field over facts, with its clear button. Enter never sends the
 * form round it, and Escape clears the search before it closes a dialog.
 */
export const FactSearchField = ({
  search,
  facts,
  style,
}: {
  search: ReturnType<typeof useFactSearch>;
  facts: readonly Findable[];
  style?: LayoutStyle;
}) => (
  <InputGroup size="sm" style={style}>
    <InputGroupAddon>
      <Icon icon={SearchIcon} />
    </InputGroupAddon>
    <InputGroupInput
      id={search.inputId}
      type="search"
      aria-label="Search facts"
      placeholder="Search facts"
      value={search.query}
      onValueChange={(next: string) => {
        search.search(next, facts);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
        }
        if (event.key === "Escape" && search.query !== "") {
          event.preventDefault();
          search.clear();
        }
      }}
    />
    <InputGroupClear aria-label="Clear search" />
  </InputGroup>
);

/**
 * The tools over a list of topics, the same wherever facts are read or
 * edited: the search, from `searchFrom` facts or while it holds words, and
 * opening or closing every topic shown, on one row that wraps when narrow.
 */
export const FactTools = ({
  search,
  facts,
  sections,
}: {
  search: ReturnType<typeof useFactSearch>;
  facts: readonly Findable[];
  /** The topics shown now, which Expand all opens. */
  sections: readonly string[];
}) => {
  const searchable = facts.length >= searchFrom || search.query !== "";
  const allOpen = sections.every((section) => search.open.includes(section));
  return searchable || sections.length > 1 ? (
    <div {...stylex.props(styles.tools)}>
      {searchable ? (
        <FactSearchField search={search} facts={facts} style={styles.search} />
      ) : null}
      {sections.length > 1 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          style={styles.every}
          onClick={() => {
            search.setOpen(allOpen ? [] : [...sections]);
          }}
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </Button>
      ) : null}
    </div>
  ) : null;
};

/** How many facts a search found, or, when none, the way back to all of them. */
export const FactSearchStatus = ({
  search,
  found,
  total,
}: {
  search: ReturnType<typeof useFactSearch>;
  found: number;
  total: number;
}) => (
  <div {...stylex.props(styles.tools)}>
    <Text size="sm" color="muted">
      <output {...stylex.props(styles.figure)}>
        {found === 0
          ? `No facts match “${search.query.trim()}”.`
          : `${whole(found)} of ${factsWords(total)} ${plural(found, "matches", "match")}`}
      </output>
    </Text>
    {found === 0 ? (
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          search.clear();
        }}
      >
        Show all facts
      </Button>
    ) : null}
  </div>
);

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

export const PersonaFacts = ({
  persona,
  headingLevel = 3,
}: {
  persona: Pick<PersonaVersion, "facts" | "factGuides">;
  /** The topics' heading level, to fit the page's outline. */
  headingLevel?: 3 | 4 | 5;
}) => {
  const search = useFactSearch();
  const sections = sectionsOf(persona);
  const total = persona.facts.length;
  const facts = sections.flatMap((section) =>
    section.facts.map((fact) => ({
      key: String(fact.index),
      section: section.key,
      text: fact.text,
    }))
  );
  const { found } = search;
  const shown = sections
    .map((section) => ({
      ...section,
      found:
        found === null
          ? section.facts
          : section.facts.filter((fact) => found.includes(String(fact.index))),
    }))
    .filter((section) => section.found.length > 0);
  return (
    <div {...stylex.props(styles.facts)}>
      <FactTools
        search={search}
        facts={facts}
        sections={shown.map((section) => section.key)}
      />
      {found === null ? null : (
        <FactSearchStatus search={search} found={found.length} total={total} />
      )}
      {shown.length === 0 ? null : (
        <Accordion
          multiple
          headingLevel={headingLevel}
          value={search.open}
          onValueChange={(value) => {
            search.setOpen(value);
          }}
        >
          {shown.map((section) => {
            const count =
              found === null
                ? factsWords(section.facts.length)
                : `${whole(section.found.length)} of ${factsWords(section.facts.length)}`;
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
