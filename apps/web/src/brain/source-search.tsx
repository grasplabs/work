import { brainQuestionMaxLength } from "@grasp-os/shared/brain-sources";
import type {
  BrainFoundBy,
  BrainMemoryFoundBy,
  BrainSearchMemory,
  BrainSearchPack,
  BrainSourceProducer,
  BrainSourceRef,
} from "@grasp-os/shared/brain-sources";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { colors, size as sizes, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatList } from "../format.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { given } from "./brain.ts";
import { useProducerLabel } from "./producer-label.ts";
import { shelfStyles } from "./shelf-parts.tsx";
import { keyOf, readFrom } from "./source-calls.ts";
import type { Read } from "./source-calls.ts";
import { kindIcons } from "./source-item.tsx";
import type { SourceKind } from "./source-item.tsx";

// The sources page's search: recall as the person, shown as recall packs it
// (no ranking of the page's own), its memories each with where it came from.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  group: { display: "flex", flexDirection: "column", gap: space["2"] },
  start: { alignSelf: "flex-start" },
  // A row's facts: its kind, how it was found, its version.
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The words of its source a memory rests on, set off by a line.
  quote: {
    margin: 0,
    marginBlockStart: space["2"],
    paddingInlineStart: space["3"],
    borderInlineStartWidth: sizes.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // Texts are shown as text, with their own line breaks.
  plain: { whiteSpace: "pre-wrap" },
});

/** The library's kind for what added a source to the new Brain. */
const producerKind: Record<BrainSourceProducer, SourceKind> = {
  upload: "file",
  chat: "message",
  channel: "message",
  run: "workflow",
  capture: "record",
  interview: "meeting",
  claim: "person",
  drawing: "file",
  opinion: "person",
  kickoff: "meeting",
  roster: "table",
  record: "record",
  connected: "record",
  sync: "record",
};

/** How recall found a passage, in a few words. */
const useFoundLabel = () => {
  const { t } = useLingui();
  return (found: BrainFoundBy): string =>
    ({
      exact: t({
        message: "Exact match",
        context: "how search found a passage",
      }),
      words: t({
        message: "By its words",
        context: "how search found a passage",
      }),
      "stop words": t({
        message: "By common words only",
        context: "how search found a passage",
      }),
      meaning: t({
        message: "By meaning",
        context: "how search found a passage",
      }),
    })[found];
};

const MemoryFoundBadge = ({ found }: { found: BrainMemoryFoundBy }) => {
  const { t } = useLingui();
  const foundLabel = useFoundLabel();
  const label = {
    meaning: foundLabel("meaning"),
    words: t({
      message: "By its words",
      context: "how search found a memory",
    }),
    entities: t({
      message: "Through what you asked about",
      context: "how search found a memory",
    }),
    contested: t({
      message: "Another side of a disputed fact",
      context: "how search found a memory",
    }),
  }[found];
  return (
    <Badge size="sm" variant="outline">
      {label}
    </Badge>
  );
};

/** Whose word a memory is, as its producer said it. */
const SaidBadge = ({ said }: { said: BrainSearchMemory["said"] }) => {
  const { t } = useLingui();
  const label = {
    you: t`Your own word`,
    person: t`Someone's word`,
    outside: t`An outside party's word`,
    agent: t`An agent's word`,
    system: t`A system's word`,
  }[said];
  return (
    <Badge size="sm" variant="secondary">
      {label}
    </Badge>
  );
};

/**
 * A memory of the pack: what it says, the words of its source it rests on
 * and the passage around them when the pack holds them, and where it came
 * from: a source's version, which opens it, or someone's word.
 */
const MemoryResult = ({
  memory,
  onOpen,
}: {
  memory: BrainSearchMemory;
  onOpen: (source: BrainSourceRef, version: number) => void;
}) => {
  const { t } = useLingui();
  const producerLabel = useProducerLabel();
  const { source, context } = memory;
  const version = source?.version;
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{memory.statement}</ItemTitle>
        {memory.quote === null ? null : (
          <blockquote {...stylex.props(styles.quote)}>
            <Text size="sm" color="muted">
              <span {...stylex.props(styles.plain)}>{memory.quote}</span>
            </Text>
          </blockquote>
        )}
        {context === null ? null : (
          <Collapsible fitContent>
            <CollapsibleTrigger>{t`The passage around it`}</CollapsibleTrigger>
            <CollapsibleContent>
              <Text color="muted" size="sm">
                <span {...stylex.props(styles.plain)}>{context.text}</span>
              </Text>
            </CollapsibleContent>
          </Collapsible>
        )}
        <ItemDescription>
          <span {...stylex.props(styles.facts)}>
            <SaidBadge said={memory.said} />
            {source === null ? null : (
              <>
                <Badge size="sm" variant="secondary">
                  {producerLabel(source.source.producer)}
                </Badge>
                <Button
                  onClick={() => {
                    onOpen(source.source, source.version);
                  }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t`Open version ${version}`}
                </Button>
              </>
            )}
            {memory.store === "own" ? (
              <Badge size="sm" variant="outline">
                <Trans context="a memory nobody else may read">Only you</Trans>
              </Badge>
            ) : null}
            {/* A saved memory is taken as correct: a confirmation is shown
                only where it settled a disagreement. */}
            {memory.confirmed && memory.contested ? (
              <Badge size="sm" variant="success">
                <Trans context="a memory a person confirmed">Confirmed</Trans>
              </Badge>
            ) : null}
            {memory.contested ? (
              <Badge size="sm" variant="warning">
                <Trans>Sources disagree</Trans>
              </Badge>
            ) : null}
            <MemoryFoundBadge found={memory.found} />
          </span>
        </ItemDescription>
      </ItemContent>
    </Item>
  );
};

/** A kept source's parts as a row: its kind's mark in a tile, its title, and the line under it. */
const SourceParts = ({
  kind,
  title,
  detail,
  children,
}: {
  kind: SourceKind;
  title: string;
  /** Where it came from and when, quiet under the title. */
  detail: string;
  /** What follows the line under the title: a passage. */
  children?: ReactNode;
}) => (
  <>
    <ItemMedia variant="icon">
      <Icon icon={kindIcons[kind]} />
    </ItemMedia>
    <ItemContent>
      <ItemTitle>{title}</ItemTitle>
      {detail === "" ? null : <ItemDescription>{detail}</ItemDescription>}
      {children}
    </ItemContent>
  </>
);

/** Out of the search, to the list of sources. */
const BackToSources = ({
  onPress,
  style,
}: {
  onPress: () => void;
  style?: LayoutStyle;
}) => (
  <BackPill
    label={<Trans>Back to sources</Trans>}
    render={(words) => (
      <button onClick={onPress} type="button">
        {words}
      </button>
    )}
    style={style}
  />
);

/**
 * The pack, as recall gave it, in place of the shelf: its memories and passages in its order, each
 * part on its card, what it didn't find, and whether it was cut short; and the way back to the
 * shelf.
 */
const SearchResults = ({
  asked,
  pack,
  titleOf,
  onOpen,
  onClear,
}: {
  /** The question asked. */
  asked: string;
  pack: BrainSearchPack;
  /** A kept source's first line, once the list has read it. */
  titleOf: (source: BrainSourceRef) => string | undefined;
  onOpen: (source: BrainSourceRef, version: number) => void;
  /** Back to the shelf. */
  onClear: () => void;
}) => {
  const { t } = useLingui();
  const producerLabel = useProducerLabel();
  const foundLabel = useFoundLabel();
  const heading = useId();
  const memoriesHeading = useId();
  const passagesHeading = useId();
  const missing = formatList(pack.notFound);
  const nothing = pack.items.length === 0 && pack.memories.length === 0;
  const remembers = pack.memories.length > 0;
  const passages = pack.items.map((item) => {
    const { version } = item;
    const producer = producerLabel(item.source.producer);
    const first = titleOf(item.source);
    return {
      item,
      title: given(first) ? first : producer,
      detail: [
        given(first) ? producer : undefined,
        t`Version ${version}`,
        foundLabel(item.found),
        item.whole ? undefined : t`The best part of its passage`,
      ]
        .filter(given)
        .join(" · "),
    };
  });
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.stack)}>
      <SectionHeader
        actions={<BackToSources onPress={onClear} />}
        description={<Trans>What you may read about “{asked}”</Trans>}
        id={heading}
        title={<Trans>Results</Trans>}
        variant="group"
      />
      {nothing ? (
        <Card padding="lg">
          <Text size="sm" color="muted">
            <Trans>Nothing you may read matched.</Trans>
          </Text>
        </Card>
      ) : null}
      {remembers ? (
        <section
          aria-labelledby={memoriesHeading}
          {...stylex.props(styles.group)}
        >
          <Heading id={memoriesHeading} level={3} size="2xs">
            <Trans>What the Brain remembers</Trans>
          </Heading>
          <Card padding="none">
            <ItemGroup separated>
              {pack.memories.map((memory) => (
                <MemoryResult
                  key={`${memory.store}:${memory.id}`}
                  memory={memory}
                  onOpen={onOpen}
                />
              ))}
            </ItemGroup>
          </Card>
        </section>
      ) : null}
      {passages.length === 0 ? null : (
        <section
          aria-labelledby={remembers ? passagesHeading : undefined}
          {...stylex.props(styles.group)}
        >
          {remembers ? (
            <Heading id={passagesHeading} level={3} size="2xs">
              <Trans>Passages</Trans>
            </Heading>
          ) : null}
          <Card padding="none">
            <ItemGroup separated>
              {passages.map(({ item, title, detail }) => {
                const { version } = item;
                return (
                  <Item
                    key={`${keyOf(item.source)}@${version}#${item.position}`}
                    size="sm"
                  >
                    <SourceParts
                      detail={detail}
                      kind={producerKind[item.source.producer]}
                      title={title}
                    >
                      <blockquote {...stylex.props(styles.quote)}>
                        <Text size="sm" color="muted">
                          <span {...stylex.props(styles.plain)}>
                            {item.text}
                          </span>
                        </Text>
                      </blockquote>
                    </SourceParts>
                    <ItemActions>
                      <Button
                        onClick={() => {
                          onOpen(item.source, version);
                        }}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        {t`Open version ${version}`}
                      </Button>
                    </ItemActions>
                  </Item>
                );
              })}
            </ItemGroup>
          </Card>
        </section>
      )}
      {nothing || pack.notFound.length === 0 ? null : (
        <Text size="sm" color="muted">
          <Trans>Nothing you may read holds {missing}.</Trans>
        </Text>
      )}
      {pack.truncated ? (
        <Text size="sm" color="muted">
          <Trans>More was found than fits: these are the best of it.</Trans>
        </Text>
      ) : null}
    </section>
  );
};

/** Search: the question, what was asked, and recall's pack for it, one search at a time. */
export const useSearch = () => {
  const core = useCore();
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [result, setResult] = useState<Read<BrainSearchPack>>();
  const ask = () => {
    const words = question.trim();
    // Not asked while another is searched.
    if (words === "" || result?.state === "loading") {
      return;
    }
    const pending: Read<BrainSearchPack> = { state: "loading" };
    setAsked(words);
    setResult(pending);
    void (async () => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.search(words)
      );
      // Cleared meanwhile, or another asked since: its answer is dropped.
      setResult((now) => (now === pending ? answer : now));
    })();
  };
  const clear = () => {
    setQuestion("");
    setResult(undefined);
  };
  return { question, setQuestion, asked, result, ask, clear };
};

/**
 * The search box, at the scopes' end: its Search button or Enter asks (an
 * ask reads the Brain, so it is never sent as one types), and emptying it
 * goes back to the shelf.
 */
export const SearchBox = ({
  question,
  onQuestion,
  onAsk,
  onCleared,
}: {
  question: string;
  onQuestion: (question: string) => void;
  onAsk: () => void;
  /** It was emptied. */
  onCleared: () => void;
}) => {
  const { t } = useLingui();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onAsk();
      }}
      {...stylex.props(shelfStyles.search)}
    >
      <InputGroup>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Search the Brain`}
          maxLength={brainQuestionMaxLength}
          onValueChange={(value) => {
            onQuestion(value);
            if (value.trim() === "") {
              onCleared();
            }
          }}
          placeholder={t`Search the Brain`}
          type="search"
          value={question}
        />
        <InputGroupClear aria-label={t`Clear`} />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="submit">{t`Search`}</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
};

/** In place of the shelf while there is a search: recall's pack, it searching, or why not. */
export const SearchPart = ({
  asked,
  result,
  titleOf,
  onOpen,
  onClear,
}: {
  asked: string;
  result: Read<BrainSearchPack>;
  titleOf: (source: BrainSourceRef) => string | undefined;
  onOpen: (source: BrainSourceRef, version: number) => void;
  onClear: () => void;
}) => {
  if (result.state === "ready") {
    return (
      <SearchResults
        asked={asked}
        onClear={onClear}
        onOpen={onOpen}
        pack={result.data}
        titleOf={titleOf}
      />
    );
  }
  return (
    <div {...stylex.props(styles.stack)}>
      {result.state === "refused" ? (
        <ErrorText>{result.message}</ErrorText>
      ) : (
        <Text size="sm" color="muted">
          <Trans>Searching the Brain…</Trans>
        </Text>
      )}
      <BackToSources onPress={onClear} style={styles.start} />
    </div>
  );
};
