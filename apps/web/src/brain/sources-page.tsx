import type { Connection, Source as BrainSource } from "@grasp-os/shared/brain";
import type {
  BrainFoundBy,
  BrainMemoryFoundBy,
  BrainConnectedSource,
  BrainSearchMemory,
  BrainSearchPack,
  BrainSourceListed,
  BrainSourcePage,
  BrainSourceProducer,
  BrainSourceRef,
  BrainSourcesAfter,
  BrainSourceText,
  BrainSourceVersionPage,
  BrainSharedUploadPage,
  BrainUpload,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import {
  brainQuestionMaxLength,
  brainUploadErrors,
  firstLineOf,
} from "@grasp-os/shared/brain-sources";
import { uploadErrors, uploadMaxBytes } from "@grasp-os/shared/uploads";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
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
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
  SidePanelText,
} from "@grasp-os/ui/components/side-panel";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  CableIcon,
  Icon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { i18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, ReactNode } from "react";

import { brands } from "../connections/brands.ts";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { formatDate, formatDay, formatList } from "../format.ts";
import { PagePanel, PagePanelHeader } from "../frame/page-panel.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { brainStyles } from "./brain-styles.ts";
import { given } from "./brain.ts";
import { LearnedSection } from "./learned-section.tsx";
import { OwnExportSection } from "./own-export.tsx";
import { SourceCard, SourceCardGrid } from "./source-card/source-card.tsx";
import { sourceFormat } from "./source-card/source-mark.tsx";
import type { SourceOrigin } from "./source-card/source-mark.tsx";
import { kindIcons } from "./source-item.tsx";
import type { SourceKind } from "./source-item.tsx";
import { onShelf } from "./sources-view.ts";
import type { Shelf, SourcesView } from "./sources-view.ts";
import {
  UploadFilesDialog,
  droppedFiles,
  uploadAccept,
} from "./upload-files-dialog.tsx";

// The Brain's sources, on a shelf per who the Brain may answer with each
// for (All, Only you), each source a miniature-sheet card: the interviews,
// documents, chats, imports and run logs the Brain learned from (each
// opens its own page), and what the new Brain keeps that the person may
// read (GRA-1734), a page at a time, newest first, each marked when only
// they may read it; one kept source's versions and text, in an inspector
// beside the shelf, its source and version in the address so a link opens
// it; search, which is recall as that person, shown as recall packs it (no
// ranking of the page's own) in place of the shelf, its memories each with
// where it came from, and everything the pack holds shown, as its budget
// was spent on it; and, on All, how each of their connections feeds the
// Brain today. Core answers each from what they may read alone. Texts are
// shown as text, never markup. Files chosen in Import files, or dropped on
// the page, go straight into the Brain, for who the person chooses: only
// them, a team of theirs, or everyone (GRA-1824); its uploader adds its
// next version. Its uploader deletes one for only them, erasing it; one
// shared with a team or everyone its uploader removes, out of use for
// everyone with its history kept (GRA-1877), and an admin erases, from the
// shared uploads behind the page's "…", removed ones among them. What each
// may do to an upload, and what their Delete does, is core's to say
// (`uploadOf`). At the foot of Only you, the person's own export of what
// only they may read (own-export.tsx).

/** A team the person is in. */
interface Team {
  id: string;
  name: string;
}

type CoreSources = Session["brainSources"];

/** What a read from core came to. */
type Read<T> =
  | { state: "loading" }
  | { state: "refused"; message: string; code?: string }
  | { state: "ready"; data: T };

/**
 * What `read` answers on the person's session, or why not, as every read
 * from core is (`loadFromCore`): within its deadline, and out of reach or
 * not found said in the person's language, with the reference to quote.
 */
const readFrom = async <T,>(
  core: CoreConnection,
  read: (sources: CoreSources) => Promise<T>
): Promise<Read<T>> => {
  const loaded = await loadFromCore(
    core,
    async (session) => await read(session.brainSources)
  );
  return loaded.state === "ready"
    ? loaded
    : { state: "refused", message: notLoadedText(loaded, i18n) ?? "" };
};

/**
 * What `change` answers on the person's session, or why not, with core's
 * code for an upload it refused. Outside the components, as the React
 * Compiler can't compile `try`.
 */
const changeIn = async <T,>(
  core: CoreConnection,
  change: (sources: CoreSources) => Promise<T>
): Promise<Read<T>> => {
  try {
    const data = await core.withSession(
      async (session) => await change(session.brainSources)
    );
    return { state: "ready", data };
  } catch (error) {
    const code = brainUploadErrors.codeOf(error);
    return {
      state: "refused",
      message: changeFailureText(error),
      ...(code === undefined ? {} : { code }),
    };
  }
};

/**
 * A file as core takes it: its name and its bytes. Refused here, as core
 * would, before reading and sending it all: the size the browser reports
 * only saves the trip. Core checks the bytes that arrive.
 */
const fileOf = async (file: File) => {
  if (file.size > uploadMaxBytes) {
    throw uploadErrors.create("upload.too_large");
  }
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
};

/**
 * Whether `answer` is a delete refused as not found: one done before, its
 * answer lost, or one they may no longer make (an admin no longer one).
 * The page reads again what is there, rather than say which.
 */
const notFound = (answer: Read<unknown>): boolean =>
  answer.state === "refused" && answer.code === "brain.upload_not_found";

/** The same source, by its producer and id. */
const sameSource = (one: BrainSourceRef, other: BrainSourceRef): boolean =>
  one.producer === other.producer && one.id === other.id;

/** A source's key, for React. */
const keyOf = ({ producer, id }: BrainSourceRef): string => `${producer}:${id}`;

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
  connected: "record",
  sync: "record",
};

// The Sources header by its own width, which the page's panel narrows
// whatever the window's: the pills, a 21rem search, Import files and the
// "…" on one line from 48rem; under 26rem not even the pills and Import
// files share a row.
const ONE_LINE = "@container (width >= 48rem)";
const STACKED = "@container (width < 26rem)";

const styles = stylex.create({
  // The page, under files dragged over it: the veil that says they are
  // imported when dropped stands over it.
  dropArea: { position: "relative" },
  veil: {
    position: "absolute",
    inset: space["3"],
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["3"],
    borderWidth: "2px",
    borderStyle: "dashed",
    borderColor: colors.brandPine,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklch, ${colors.background} 78%, transparent)`,
    backdropFilter: "blur(6px)",
    pointerEvents: "none",
    color: colors.pine,
    fontFamily: font.sans,
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightMedium,
    [iconVars.size]: "1.5rem",
  },
  // The page's parts a calm step apart.
  page: { gap: space["6"] },
  // The title, and the line under it close below.
  head: { display: "grid", rowGap: space["1"] },
  // Import files and the "…", side by side always: the "…" never alone.
  // Beside the search on one line; at the pills' row's end when the search
  // takes a row of its own; under the search where the pills leave them no
  // room.
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    marginInlineStart: { default: "auto", [ONE_LINE]: 0, [STACKED]: 0 },
  },
  // The search: on one line with the pills where it has at least what the
  // longest placeholder (French) and the Search button need, growing to a
  // field's width; otherwise a row of its own across the whole header, under
  // the pills and Import files (still before them in the tab order).
  search: {
    order: { default: 1, [ONE_LINE]: 0, [STACKED]: 0 },
    flexGrow: 1,
    flexBasis: { default: "100%", [ONE_LINE]: "21rem" },
    maxWidth: { default: "none", [ONE_LINE]: "32rem" },
    marginInlineStart: { default: 0, [ONE_LINE]: "auto" },
  },
  // A shelf: its sources first, then what else it holds, each part a step apart.
  shelf: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    paddingBlockStart: space["5"],
  },
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  list: { display: "flex", flexDirection: "column", gap: space["3"] },
  group: { display: "flex", flexDirection: "column", gap: space["2"] },
  versions: { display: "flex", flexDirection: "column", gap: space["1"] },
  start: { alignSelf: "flex-start" },
  // The new version's file across the panel, then its button at its own
  // width under it (`start`): the panel is never wide enough for both on
  // one line in every language.
  fields: { display: "flex", flexDirection: "column", gap: space["3"] },
  // The shelf's cards, or a search's answer in their place.
  listed: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  // What a section of the inspector holds, other than its rows and its
  // text: at the panel's own inset, as the text is.
  cardBody: {
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
  },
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

/** What added a source to the Brain, in a few words. */
const useProducerLabel = () => {
  const { t } = useLingui();
  return (producer: BrainSourceProducer): string =>
    ({
      upload: t({ message: "Upload", context: "a source of the Brain" }),
      chat: t({ message: "Chat", context: "a source of the Brain" }),
      channel: t({ message: "Chat app", context: "a source of the Brain" }),
      run: t({ message: "Workflow run", context: "a source of the Brain" }),
      capture: t({
        message: "Fetched from a connection",
        context: "a source of the Brain",
      }),
      interview: t({ message: "Interview", context: "a source of the Brain" }),
      claim: t({
        message: "What your team said",
        context: "a source of the Brain",
      }),
      drawing: t({
        message: "How a team works",
        context: "a source of the Brain",
      }),
      opinion: t({
        message: "What people across the company say",
        context: "a source of the Brain",
      }),
      kickoff: t({
        message: "The company's vision",
        context: "a source of the Brain",
      }),
      roster: t({
        message: "The company's teams",
        context: "a source of the Brain",
      }),
      connected: t({
        message: "Read from a shared connection",
        context: "a source of the Brain",
      }),
      sync: t({
        message: "Copied from a connected system",
        context: "a source of the Brain",
      }),
    })[producer];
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
  const label = {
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
        actions={
          <Button onClick={onClear} size="xs" type="button" variant="ghost">
            <Trans>Back to sources</Trans>
          </Button>
        }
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

/**
 * The page's Upload, in its head (upload-files-dialog.tsx), each file sent
 * to core on the person's session.
 */
const UploadDialog = ({
  importing,
  teams,
  onImportingChange,
  onUploaded,
}: {
  importing: Importing;
  teams: Team[];
  onImportingChange: (importing: Importing) => void;
  onUploaded: (source: BrainSourceRef, done: boolean) => void;
}) => {
  const core = useCore();
  return (
    <UploadFilesDialog
      files={importing.files}
      onOpenChange={(open) => {
        onImportingChange({ open, files: [] });
      }}
      onUploaded={onUploaded}
      open={importing.open}
      teams={teams}
      upload={async (file, readers, uploadId) => {
        const answer = await changeIn(
          core,
          async (sources) =>
            await sources.upload(await fileOf(file), readers, uploadId)
        );
        if (answer.state === "ready") {
          return { state: "ready", source: answer.data.source };
        }
        return {
          state: "refused",
          message: answer.state === "refused" ? answer.message : "",
        };
      }}
    />
  );
};

/** Import files open or not, and the files dropped on the page it starts with. */
interface Importing {
  open: boolean;
  files: readonly File[];
}
/** Files over the shelf: says they are imported into Sources when dropped. */
const DropVeil = ({ shown }: { shown: boolean }) =>
  shown ? (
    <div aria-hidden="true" {...stylex.props(styles.veil, fadeIn)}>
      <Icon icon={UploadIcon} />
      <Trans>Drop files to import into Sources</Trans>
    </div>
  ) : null;

/** Who may read an upload, in words. */
const ReadersLine = ({
  readers,
  teams,
}: {
  readers: BrainUploadReaders;
  teams: Team[];
}) => {
  if (readers.kind === "me") {
    return <Trans>Only you can read this upload.</Trans>;
  }
  if (readers.kind === "everyone") {
    return <Trans>Everyone can read this upload.</Trans>;
  }
  const team = teams.find(({ id }) => id === readers.teamId)?.name;
  return team === undefined ? (
    <Trans>A team can read this upload.</Trans>
  ) : (
    <Trans>Team {team} can read this upload.</Trans>
  );
};

/**
 * What the person may do to an upload, as core says: upload its next
 * version, and delete it: erase it for good, or remove it.
 */
const UploadActions = ({
  source,
  upload,
  teams,
  onChanged,
  onDeleted,
}: {
  source: BrainSourceRef;
  /** What core says the person may do to it. */
  upload: BrainUpload;
  teams: Team[];
  onChanged: (source: BrainSourceRef) => void;
  onDeleted: (source: BrainSourceRef) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  // The new version's id, minted for the file chosen and sent again when
  // it is retried, so a retry after a lost answer is the same version.
  const [file, setFile] = useState<{ chosen: File; versionId: string }>();
  const [acting, setActing] = useState<Read<unknown>>();
  // Which action is under way: a new version shows it uploads.
  const [uploading, setUploading] = useState(false);
  const { readers, mayAddVersion, deletes } = upload;
  const busy = acting?.state === "loading";
  // What waits for the other action under way says so; the one under
  // way shows it works.
  let versionWhy: string | undefined;
  if (busy && !uploading) {
    versionWhy = t`This upload is being deleted.`;
  } else if (!busy && file === undefined) {
    versionWhy = t`Choose a file first.`;
  }
  return (
    <div {...stylex.props(styles.stack, styles.cardBody)}>
      <Text size="sm" color="muted">
        <ReadersLine readers={readers} teams={teams} />
      </Text>
      {mayAddVersion ? (
        <form
          {...stylex.props(styles.fields)}
          onSubmit={(event) => {
            event.preventDefault();
            if (file === undefined || busy) {
              return;
            }
            setActing({ state: "loading" });
            setUploading(true);
            void (async () => {
              const answer = await changeIn(
                core,
                async (sources) =>
                  await sources.uploadVersion(
                    source.id,
                    await fileOf(file.chosen),
                    file.versionId
                  )
              );
              setUploading(false);
              setActing(answer);
              if (answer.state === "ready") {
                onChanged(source);
              }
            })();
          }}
        >
          <Field>
            <FieldLabel>
              <Trans>New version</Trans>
            </FieldLabel>
            <FileUpload
              accept={uploadAccept}
              onValueChange={([chosen]) => {
                setFile(
                  chosen === undefined
                    ? undefined
                    : { chosen, versionId: crypto.randomUUID() }
                );
              }}
              variant="button"
            />
          </Field>
          {/* Why it waits shows under it, never over the file chooser above
              or beside it, where a pointer moving to the chooser would rest
              on the tooltip and keep it open. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                style={styles.start}
                disabled={versionWhy !== undefined}
                focusableWhenDisabled
                loadingText={t`Uploading…`}
                status={uploading ? "loading" : "idle"}
                type="submit"
              >
                {t`Upload new version`}
              </Button>
            </TooltipTrigger>
            {versionWhy === undefined ? null : (
              <TooltipContent side="bottom">{versionWhy}</TooltipContent>
            )}
          </Tooltip>
        </form>
      ) : null}
      {deletes === null ? null : (
        <AlertDialog>
          <AlertDialogTrigger asChild style={styles.start}>
            <Button
              aria-label={t`Delete this upload`}
              disabled={uploading}
              focusableWhenDisabled
              size="sm"
              status={busy && !uploading ? "loading" : "idle"}
              tooltip={uploading ? t`A new version is uploading.` : undefined}
              variant="ghost"
            >
              <Icon icon={TrashIcon} />
              {t`Delete`}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Delete this upload?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {deletes === "erase"
                  ? t`Every version of it is erased from the Brain for everyone who could read it. This can't be undone. What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.`
                  : t`Nobody can find or read it from then on, you included, and it can't be brought back. The Brain keeps its history until an admin erases it.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel />
              <AlertDialogAction
                // It closes at once and confirms nothing while the delete
                // runs; what goes wrong shows under the actions.
                onClick={() => {
                  setActing({ state: "loading" });
                  void (async () => {
                    const answer = await changeIn(core, async (sources) => {
                      await sources.deleteUpload(source.id);
                    });
                    if (answer.state === "ready") {
                      setActing(undefined);
                      onDeleted(source);
                      return;
                    }
                    if (notFound(answer)) {
                      // Read again: gone, or still there without Delete.
                      setActing(undefined);
                      onChanged(source);
                      return;
                    }
                    setActing(answer);
                  })();
                }}
                variant="destructive"
              >
                {deletes === "erase" ? t`Delete for good` : t`Delete`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {acting?.state === "refused" ? (
        <ErrorText>{acting.message}</ErrorText>
      ) : null}
    </div>
  );
};

/** Search: the question, what was asked, and recall's pack for it, one search at a time. */
const useSearch = () => {
  const core = useCore();
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [result, setResult] = useState<Read<BrainSearchPack>>();
  const ask = () => {
    const words = question.trim();
    // One search at a time, so answers can't arrive out of order.
    if (words === "" || result?.state === "loading") {
      return;
    }
    setAsked(words);
    setResult({ state: "loading" });
    void (async () => {
      setResult(
        await readFrom(core, async (sources) => await sources.search(words))
      );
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
const SearchBox = ({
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
      {...stylex.props(styles.search)}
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
const SearchPart = ({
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
      <Button
        onClick={onClear}
        size="sm"
        style={styles.start}
        type="button"
        variant="ghost"
      >
        <Trans>Back to sources</Trans>
      </Button>
    </div>
  );
};

/** A letter or digit: what a whole word may not have beside it. */
const wordCharacter = /[\p{L}\p{N}]/u;

/** Whether `name` holds `brand` as a whole word ("Microsoft 365"). */
const namesBrand = (name: string, brand: string): boolean => {
  const at = name.indexOf(brand);
  if (at === -1) {
    return false;
  }
  const before = at === 0 ? " " : (name[at - 1] ?? " ");
  const after = name[at + brand.length] ?? " ";
  return !wordCharacter.test(before) && !wordCharacter.test(after);
};

/**
 * A connection's mark: the brand its name names as a whole word, of the
 * marks the product draws, else the cable. A guess is never drawn.
 */
const ConnectionMark = ({ name }: { name: string }) => {
  const lower = name.toLowerCase();
  const brand = Object.values(brands).find((each) =>
    namesBrand(lower, each.name.toLowerCase())
  );
  return (
    <ItemMedia>
      {brand === undefined ? (
        <Icon icon={CableIcon} />
      ) : (
        <BrandIcon
          decorative
          logo={brand.logo}
          name={brand.name}
          size="default"
          tile={false}
        />
      )}
    </ItemMedia>
  );
};

/**
 * How the person's connections feed the Brain. What an agent reads as one
 * item (a message, a page) through a connection of their own is kept in
 * their own Brain, for them alone (core's connection-capture.ts,
 * GRA-1730); everything else agents search live, and the Brain keeps
 * nothing of it. A full copy comes with native sync. These connections
 * don't say which are the person's own, so the rule is said once.
 */
const ConnectionFeeds = ({ connections }: { connections: Connection[] }) => {
  const heading = useId();
  // With no connection there is nothing to say how it feeds the Brain.
  if (connections.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>How your connections feed the Brain</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          When an agent reads for you through an account you connected yourself,
          the Brain keeps what it read for you alone, while that account stays
          connected: one Gmail message or attachment, one OneNote page, or the
          answer of a read in another app, the company’s records included.
          Everything else agents search live when you ask, and the Brain keeps
          nothing of it.
        </Trans>
      </Text>
      <ItemGroup>
        {connections.map(({ name, keepsReads, activityGap }, index) => (
          <Fragment key={name}>
            {index > 0 ? <ItemSeparator /> : null}
            <Item size="xs">
              <ConnectionMark name={name} />
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>
                  {keepsReads === true ? (
                    <Trans>
                      The Brain may keep, for you alone, some of what an agent
                      reads for you through this connection, while it stays
                      connected.
                    </Trans>
                  ) : (
                    <Trans>Searched live, nothing kept.</Trans>
                  )}
                </ItemDescription>
                {activityGap === true ? (
                  <Text size="sm" color="muted">
                    <Trans>
                      A gap: this connection can’t tell Grasp what changed in
                      it, so Grasp sees only what is done there through Grasp.
                    </Trans>
                  </Text>
                ) : null}
              </ItemContent>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
    </section>
  );
};

/**
 * The shared connections whose kept reads the person may read
 * (GRA-1831): what agents read through a connection an admin shared,
 * kept for the people the admin chose. One row a connection, not one a
 * record.
 */
const SharedConnectionReads = ({
  connected,
}: {
  connected: BrainConnectedSource[];
}) => {
  const heading = useId();
  if (connected.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>What agents read through shared connections</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          The Brain keeps what agents read through these connections an admin
          shared, for the people the admin chose. It is what each system said
          when it was read, not kept up to date.
        </Trans>
      </Text>
      <ItemGroup>
        {connected.map(
          ({ connectionId, name, account, records, lastReadAt }, index) => {
            const lastRead = formatDate(lastReadAt);
            return (
              <Fragment key={connectionId}>
                {index > 0 ? <ItemSeparator /> : null}
                <Item size="xs">
                  <ConnectionMark name={name} />
                  <ItemContent>
                    <ItemTitle>
                      {account === null ? name : `${name} (${account})`}
                    </ItemTitle>
                    <ItemDescription>
                      <span {...stylex.props(styles.facts)}>
                        <span>
                          <Plural
                            one="# record kept"
                            other="# records kept"
                            value={records}
                          />
                        </span>
                        <span>
                          <Trans>Last read {lastRead}</Trans>
                        </span>
                      </span>
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </Fragment>
            );
          }
        )}
      </ItemGroup>
    </section>
  );
};

/** The shared connection a kept read's source is under: the first part of its ID. */
const connectionOfSource = (source: BrainSourceRef): string | undefined =>
  source.producer === "connected" ? source.id.split("/")[0] : undefined;

/**
 * Where and when a kept read was read (a `connected` source): its
 * system's name, when known, and its version's time.
 */
const ReadFrom = ({
  connectionId,
  read,
  names,
}: {
  connectionId: string;
  read: BrainSourceText;
  names: ReadonlyMap<string, string>;
}) => {
  const name = names.get(connectionId);
  const readOn = formatDate(read.addedAt);
  return name === undefined ? (
    <Trans>Read from a shared connection on {readOn}</Trans>
  ) : (
    <Trans>
      Read from {name} on {readOn}
    </Trans>
  );
};

/** A source's versions, newest first, the one shown marked. */
const VersionList = ({
  page,
  shown,
  source,
  onChoose,
  onMore,
}: {
  page: BrainSourceVersionPage;
  shown: number | undefined;
  source: BrainSourceRef;
  onChoose: (version: number) => void;
  onMore: (page: BrainSourceVersionPage) => void;
}) => {
  const core = useCore();
  const [more, setMore] = useState<Read<BrainSourceVersionPage>>();
  const { before } = page;
  return (
    <div {...stylex.props(styles.versions)}>
      <ItemGroup>
        {page.versions.map(({ version, addedAt }) => {
          const added = formatDate(addedAt);
          return (
            <Item active={version === shown} asChild key={version} size="xs">
              {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the version and its date are its words, as the Item's children */}
              <button
                aria-pressed={version === shown}
                onClick={() => {
                  onChoose(version);
                }}
                type="button"
              >
                <ItemContent>
                  <ItemTitle>
                    <Trans>
                      Version {version}, added {added}
                    </Trans>
                  </ItemTitle>
                </ItemContent>
              </button>
            </Item>
          );
        })}
      </ItemGroup>
      {more?.state === "refused" || before !== null ? (
        <div {...stylex.props(styles.versions, styles.cardBody)}>
          {more?.state === "refused" ? (
            <ErrorText>{more.message}</ErrorText>
          ) : null}
          {before === null ? null : (
            <Button
              status={more?.state === "loading" ? "loading" : "idle"}
              style={styles.start}
              onClick={() => {
                setMore({ state: "loading" });
                void (async () => {
                  const answer = await readFrom(
                    core,
                    async (sources) => await sources.versions(source, before)
                  );
                  setMore(answer.state === "refused" ? answer : undefined);
                  if (answer.state === "ready") {
                    onMore(answer.data);
                  }
                })();
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Trans>Older versions</Trans>
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
};

/** What the panel says of a source it can't show, under its name: nothing for one it can. */
const aboutOf = (versions: Read<BrainSourceVersionPage>): ReactNode => {
  if (versions.state === "refused") {
    return <ErrorText>{versions.message}</ErrorText>;
  }
  return undefined;
};

/**
 * Whether core answered that no version of a source is the person's to
 * read: alike for one it hasn't and one they may not read.
 */
const noneReadable = (versions: Read<BrainSourceVersionPage>): boolean =>
  versions.state === "ready" && versions.data.versions.length === 0;

/** One section of a source's panel: its words, or what it holds. */
interface PanelPart {
  id: string;
  label: string;
  text?: ReactNode;
  content?: ReactNode;
}

/**
 * A source's panel, as Damsko's inspector-01 lays one out (SidePanel, its
 * head and its sections), with what that block lacks and the reference's
 * had: the head waiting while the source is read, and what the Brain
 * learned from the version after the sections (the registry gap
 * "inspector-01 has no loading state and nothing after its sections").
 */
const SourceInspector = ({
  title,
  description,
  meta,
  loading,
  sections,
  foot,
  onClose,
}: {
  title: string;
  description: ReactNode;
  meta: ReactNode[] | undefined;
  loading: boolean;
  sections: readonly PanelPart[];
  foot: ReactNode;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={title}>
      <PagePanelHeader
        description={description}
        loading={loading}
        meta={meta}
        onClose={onClose}
        title={title}
      />
      <SidePanelContent>
        {sections.map((section) => (
          <SidePanelSection key={section.id} title={section.label}>
            {section.text === undefined ? (
              section.content
            ) : (
              <SidePanelText aria-label={t`Show the whole text`}>
                {section.text}
              </SidePanelText>
            )}
          </SidePanelSection>
        ))}
        {foot}
      </SidePanelContent>
    </SidePanel>
  );
};

/** The version's text for its section, a placeholder while it is read, or why it isn't there. */
const saidOf = (
  text: Read<BrainSourceText | null>
): { text?: ReactNode; content?: ReactNode } => {
  if (text.state === "refused") {
    return {
      content: (
        <div {...stylex.props(styles.cardBody)}>
          <ErrorText>{text.message}</ErrorText>
        </div>
      ),
    };
  }
  if (text.state === "loading") {
    return {
      content: (
        <div {...stylex.props(styles.cardBody)}>
          <Skeleton />
        </div>
      ),
    };
  }
  return text.data === null
    ? {
        content: (
          <div {...stylex.props(styles.cardBody)}>
            <Text size="sm" color="muted">
              <Trans>You can&apos;t read this version.</Trans>
            </Text>
          </div>
        ),
      }
    : {
        text: <span {...stylex.props(styles.plain)}>{text.data.text}</span>,
      };
};

/**
 * What the person may do to an upload, as core says, as the panel's
 * section: none for any other source, or an upload they may not change.
 */
const useUploadSection = (
  source: BrainSourceRef,
  {
    teams,
    onChanged,
    onDeleted,
  }: {
    teams: Team[];
    onChanged: (source: BrainSourceRef) => void;
    onDeleted: (source: BrainSourceRef) => void;
  }
): PanelPart[] => {
  const core = useCore();
  const producerLabel = useProducerLabel();
  const { producer, id } = source;
  const [upload, setUpload] = useState<Read<BrainUpload | null>>({
    state: "loading",
  });
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.uploadOf(id)
      );
      if (!left) {
        setUpload(answer);
      }
    };
    if (producer === "upload") {
      void read();
    }
    return () => {
      left = true;
    };
  }, [core, producer, id]);
  if (upload.state === "refused") {
    return [
      {
        id: "upload",
        label: producerLabel("upload"),
        content: (
          <div {...stylex.props(styles.cardBody)}>
            <ErrorText>{upload.message}</ErrorText>
          </div>
        ),
      },
    ];
  }
  if (upload.state === "loading" || upload.data === null) {
    return [];
  }
  return [
    {
      id: "upload",
      label: producerLabel("upload"),
      content: (
        <UploadActions
          onChanged={onChanged}
          onDeleted={onDeleted}
          source={source}
          teams={teams}
          upload={upload.data}
        />
      ),
    },
  ];
};

/**
 * One source, in an inspector: its first line, its versions the person may
 * read, the text of the one the address names (else the newest), and what
 * they may do to an upload. Choosing a version changes the address, so the
 * address and the panel never disagree. A source with no version the
 * person may read closes the panel: a link to one opens the shelf.
 */
const SourcePanel = ({
  source,
  version: asked,
  teams,
  connectedNames,
  onChoose,
  onChanged,
  onDeleted,
  onClose,
  onGone,
}: {
  source: BrainSourceRef;
  /** The version the address names: the newest they may read when left out. */
  version: number | undefined;
  /** Shows another of its versions. */
  onChoose: (version: number) => void;
  /** None of its versions is theirs to read, or core has no such source. */
  onGone: () => void;
  teams: Team[];
  /** The names of the shared connections whose kept reads they may read, by ID. */
  connectedNames: ReadonlyMap<string, string>;
  /** A new version of it was added. */
  onChanged: (source: BrainSourceRef) => void;
  /** It was deleted. */
  onDeleted: (source: BrainSourceRef) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const producerLabel = useProducerLabel();
  // Read by its producer and id: the address gives an equal source anew
  // on each step, such as choosing a version.
  const { producer, id } = source;
  const [versions, setVersions] = useState<Read<BrainSourceVersionPage>>({
    state: "loading",
  });
  // Each read is kept with the version it is of, so a version picked
  // after it shows as loading, never under the text of the one before.
  const [readOf, setReadOf] = useState<{
    version: number;
    answer: Read<BrainSourceText | null>;
  }>();
  const uploadSection = useUploadSection(source, {
    teams,
    onChanged,
    onDeleted,
  });
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.versions({ producer, id })
      );
      if (!left) {
        setVersions(answer);
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core, producer, id]);
  const newest =
    versions.state === "ready" ? versions.data.versions[0]?.version : undefined;
  const shown = asked ?? newest;
  const gone = noneReadable(versions);
  useEffect(() => {
    if (gone) {
      onGone();
    }
  }, [gone, onGone]);
  useEffect(() => {
    let left = false;
    const read = async (version: number): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.read({ producer, id }, version)
      );
      if (!left) {
        setReadOf({ version, answer });
      }
    };
    if (shown !== undefined) {
      void read(shown);
    }
    return () => {
      left = true;
    };
  }, [core, producer, id, shown]);

  const text: Read<BrainSourceText | null> =
    readOf !== undefined && readOf.version === shown
      ? readOf.answer
      : { state: "loading" };
  const read =
    text.state === "ready" && text.data !== null ? text.data : undefined;
  const version = read?.version;
  const connectionId = connectionOfSource(source);
  const said = saidOf(text);
  const sections: PanelPart[] = [];
  if (shown !== undefined) {
    sections.push({
      id: "text",
      label: t({ message: "Text", context: "a version of a source's text" }),
      ...said,
    });
  }
  if (versions.state === "ready" && versions.data.versions.length > 0) {
    sections.push({
      id: "versions",
      label: t`Versions`,
      content: (
        <VersionList
          onChoose={onChoose}
          page={versions.data}
          shown={shown}
          source={source}
          onMore={(page) => {
            setVersions({
              state: "ready",
              data: {
                versions: [...versions.data.versions, ...page.versions],
                before: page.before,
              },
            });
          }}
        />
      ),
    });
  }
  // A source whose versions core refused shows only why.
  if (versions.state !== "refused") {
    sections.push(...uploadSection);
  }
  const title =
    read === undefined
      ? producerLabel(source.producer)
      : firstLineOf(read.text) || t`No first line`;
  return (
    <SourceInspector
      description={aboutOf(versions)}
      foot={
        read === undefined ? undefined : (
          <LearnedSection
            key={`${keyOf(source)}#${read.version}`}
            source={source}
            version={read.version}
          />
        )
      }
      loading={
        versions.state === "loading" ||
        (shown !== undefined && text.state === "loading")
      }
      meta={
        read === undefined
          ? undefined
          : [
              t`Version ${version}`,
              ...(connectionId === undefined
                ? []
                : [
                    <ReadFrom
                      connectionId={connectionId}
                      key="read"
                      names={connectedNames}
                      read={read}
                    />,
                  ]),
            ]
      }
      onClose={onClose}
      sections={sections}
      title={title}
    />
  );
};

/**
 * For an admin: the uploads shared with a team or everyone, newest first,
 * each by its file's name, who may read it, who uploaded it and when, and
 * when its uploader removed it, never its text, with Erase for good: a
 * shared upload only an admin erases, also one of a team they aren't in,
 * or one removed.
 */
const SharedUploads = ({ onErased }: { onErased: () => void }) => {
  const { t } = useLingui();
  const core = useCore();
  const heading = useId();
  const [listed, setListed] = useState<Read<BrainSharedUploadPage>>({
    state: "loading",
  });
  const [acting, setActing] = useState<Read<unknown>>();
  const [more, setMore] = useState<Read<BrainSharedUploadPage>>();
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.sharedUploads()
      );
      if (!left) {
        setListed(answer);
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core]);
  // The upload being erased, which shows it works; the others wait.
  const [erasing, setErasing] = useState<string>();
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>Shared uploads</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          Uploads shared with a team or everyone, which only an admin can erase.
        </Trans>
      </Text>
      {listed.state === "refused" ? (
        <ErrorText>{listed.message}</ErrorText>
      ) : null}
      {listed.state === "ready" && listed.data.uploads.length === 0 ? (
        <Text size="sm" color="muted">
          <Trans>No uploads are shared with a team or everyone.</Trans>
        </Text>
      ) : null}
      {listed.state === "ready" && listed.data.uploads.length > 0 ? (
        <ItemGroup>
          {listed.data.uploads.map((upload, index) => {
            const { uploaderName, teamName, readers } = upload;
            // Named only for an admin who may read it; else told apart by
            // its team, uploader and the day it was uploaded.
            const { name } = upload;
            const uploaded = formatDate(upload.uploadedAt);
            const removed =
              upload.removedAt === null ? null : formatDate(upload.removedAt);
            const waits = erasing !== undefined && erasing !== upload.source.id;
            let readBy = t`Everyone`;
            if (readers.kind === "team") {
              readBy =
                teamName === null ? t`A deleted team` : t`Team ${teamName}`;
            }
            return (
              <Fragment key={upload.source.id}>
                {index > 0 ? <ItemSeparator /> : null}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{name ?? t`An upload`}</ItemTitle>
                    <ItemDescription>
                      <span {...stylex.props(styles.facts)}>
                        <Badge size="sm" variant="outline">
                          {readBy}
                        </Badge>
                        <span>
                          <Trans>
                            Uploaded by {uploaderName}, {uploaded}
                          </Trans>
                        </span>
                        {removed === null ? null : (
                          <Badge size="sm" variant="secondary">
                            <Trans>Removed by its uploader, {removed}</Trans>
                          </Badge>
                        )}
                      </span>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          aria-label={
                            name === null
                              ? t`Erase this upload for good`
                              : t`Erase ${name} for good`
                          }
                          disabled={waits}
                          focusableWhenDisabled
                          size="sm"
                          status={
                            erasing === upload.source.id ? "loading" : "idle"
                          }
                          tooltip={
                            waits
                              ? t`Another upload is being erased.`
                              : undefined
                          }
                          variant="ghost"
                        >
                          {t`Erase for good`}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            {t`Erase this upload for good?`}
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            {t`Every version of it is erased from the Brain for everyone who could read it. This can't be undone. What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.`}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel />
                          <AlertDialogAction
                            // It closes at once; what goes wrong shows under the list.
                            onClick={() => {
                              setActing(undefined);
                              setErasing(upload.source.id);
                              void (async () => {
                                const answer = await changeIn(
                                  core,
                                  async (sources) => {
                                    await sources.deleteUpload(
                                      upload.source.id
                                    );
                                  }
                                );
                                setErasing(undefined);
                                // Not found: read the lists again, which show what
                                // is there (or that they may no longer list it).
                                if (
                                  answer.state !== "ready" &&
                                  !notFound(answer)
                                ) {
                                  setActing(answer);
                                  return;
                                }
                                onErased();
                              })();
                            }}
                            variant="destructive"
                          >
                            {t`Erase for good`}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </ItemGroup>
      ) : null}
      {acting?.state === "refused" ? (
        <ErrorText>{acting.message}</ErrorText>
      ) : null}
      {more?.state === "refused" ? <ErrorText>{more.message}</ErrorText> : null}
      {listed.state === "ready" && listed.data.next !== null ? (
        <Button
          variant="outline"
          status={more?.state === "loading" ? "loading" : "idle"}
          style={styles.start}
          onClick={() => {
            const { next, uploads } = listed.data;
            setMore({ state: "loading" });
            void (async () => {
              const answer = await readFrom(
                core,
                async (sources) => await sources.sharedUploads(next)
              );
              setMore(answer.state === "refused" ? answer : undefined);
              if (answer.state === "ready") {
                setListed({
                  state: "ready",
                  data: {
                    uploads: [...uploads, ...answer.data.uploads],
                    next: answer.data.next,
                  },
                });
              }
            })();
          }}
          type="button"
        >
          <Trans>Show more</Trans>
        </Button>
      ) : null}
    </section>
  );
};

/** An admin's "…" at the end of the toolbar: the shared uploads, to erase one. */
const SourcesMore = ({
  listing,
  onErased,
}: {
  /** How often the sources changed: the shared uploads read again on each. */
  listing: number;
  onErased: () => void;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuMore
        aria-label={t`More, sources`}
        items={[
          {
            label: t`Manage shared uploads…`,
            onSelect: () => {
              setOpen(true);
            },
          },
        ]}
      />
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>Shared uploads</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>
                Only an admin can erase an upload shared with a team or
                everyone.
              </Trans>
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <SharedUploads
              // Read again from the start whenever the sources are (an
              // upload, a new version, a delete), as the shelf is.
              key={`shared-${listing}`}
              onErased={onErased}
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
};

/** What wrote each kind of source, for the mark on its card when its title names no format. */
const originOf: Readonly<Record<BrainSourceProducer, SourceOrigin>> = {
  upload: "document",
  chat: "chat",
  channel: "chat",
  run: "run",
  capture: "document",
  interview: "interview",
  claim: "foundation",
  drawing: "foundation",
  opinion: "foundation",
  kickoff: "foundation",
  roster: "directory",
  connected: "document",
  sync: "document",
};

/**
 * One kept source as a miniature-sheet card: its kind and the connection
 * it came through, its first line, when it was last read, its versions,
 * when it was added and, on All, whether only the person may read it.
 */
const ShelfCard = ({
  listed,
  scoped,
  connectedNames,
  onOpen,
}: {
  listed: BrainSourceListed;
  /** Whether to say it is the person's alone: on All, where others' sit beside it. */
  scoped: boolean;
  /** The shared connections by ID, for the one a kept read came through. */
  connectedNames: ReadonlyMap<string, string>;
  onOpen: () => void;
}) => {
  const { t } = useLingui();
  const producerLabel = useProducerLabel();
  const { source, personal, versions } = listed;
  const lastRead =
    listed.readAt === undefined ? undefined : formatDate(listed.readAt);
  const connectionId = connectionOfSource(source);
  const channel =
    connectionId === undefined ? undefined : connectedNames.get(connectionId);
  // Where it came from, by name: the connection it came through, else what
  // produced it, as one mark stands for several (an upload and a capture
  // are both a document; every foundation source is one).
  const origin = channel ?? producerLabel(source.producer);
  const title = listed.firstLine === "" ? t`No first line` : listed.firstLine;
  return (
    <SourceCard
      actions={[
        {
          label: t({ message: "Open", context: "a source" }),
          onSelect: onOpen,
        },
        ...(versions > 1
          ? [{ label: t`View versions`, onSelect: onOpen }]
          : []),
      ]}
      format={sourceFormat({
        title,
        system: channel,
        origin: originOf[source.producer],
      })}
      id={keyOf(source)}
      lines={[
        origin,
        ...(lastRead === undefined ? [] : [t`Last read ${lastRead}`]),
        ...(versions > 1
          ? [t`${plural(versions, { one: "# version", other: "# versions" })}`]
          : []),
      ]}
      meta={[
        formatDate(listed.addedAt),
        scoped && personal
          ? t({ message: "Only you", context: "a source nobody else may read" })
          : undefined,
      ]
        .filter(given)
        .join(" · ")}
      open={{ onOpen }}
      personal={personal}
      title={title}
    />
  );
};

/** What wrote each kind of the Brain's own sources, for the mark on its card. */
const ownOrigin: Readonly<Record<BrainSource["kind"], SourceOrigin>> = {
  interview: "interview",
  chat: "chat",
  document: "document",
  import: "directory",
  runLog: "run",
};

/** One of the Brain's own sources as a miniature-sheet card, which opens its own page. */
const OwnSourceCard = ({ source }: { source: BrainSource }) => {
  const { t } = useLingui();
  const kindWord = {
    interview: t({ message: "Interview", context: "a source of the Brain" }),
    chat: t({ message: "Chat", context: "a source of the Brain" }),
    document: t({ message: "Document", context: "a source of the Brain" }),
    import: t({ message: "Import", context: "a source of the Brain" }),
    runLog: t({ message: "Run log", context: "a source of the Brain" }),
  }[source.kind];
  // What it is, then who added it and how, on one line: a transcript is
  // said as one, as its mark is a document's.
  const origin = [
    source.transcriptTurns === undefined
      ? kindWord
      : t({ message: "Transcript", context: "a source of the Brain" }),
    source.who,
    source.how,
  ]
    .filter(given)
    .join(" · ");
  return (
    <SourceCard
      actions={[
        {
          label: t({ message: "Open", context: "a source" }),
          // Its own page, in this tab, at its own address.
          render: <Link params={{ noteId: source.id }} to="/brain/$noteId" />,
        },
      ]}
      format={sourceFormat({
        title: source.title,
        origin: ownOrigin[source.kind],
      })}
      id={`note:${source.id}`}
      lines={[origin]}
      meta={formatDay(source.date)}
      open={{ noteId: source.id }}
      title={source.title}
    />
  );
};

/** A shelf with nothing on it: what would be there, and how it gets there. */
const ShelfEmpty = ({ shelf }: { shelf: Shelf }) => {
  const words = {
    all: {
      title: <Trans>Nothing in the Brain you may read yet</Trans>,
      description: (
        <Trans>
          Upload a file or connect a system, and what the Brain learns from it
          shows here.
        </Trans>
      ),
    },
    own: {
      title: <Trans>Nothing only you may read yet</Trans>,
      description: (
        <Trans>
          Upload a file just for you, or connect an account of your own.
        </Trans>
      ),
    },
  }[shelf];
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia illustration="nothing" />
        <EmptyTitle level={2}>{words.title}</EmptyTitle>
        <EmptyDescription>{words.description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
};

/** A shelf's cards in their grid, newest first, and its Show more while core has more. */
const ShelfList = ({
  rows,
  next,
  more,
  onMore,
}: {
  rows: readonly { key: string; row: ReactNode }[];
  next: BrainSourcesAfter | null;
  more: Read<BrainSourcePage> | undefined;
  onMore: (next: BrainSourcesAfter) => void;
}) => {
  const heading = useId();
  return (
    <div {...stylex.props(styles.list)}>
      {rows.length === 0 ? null : (
        // Named for a screen reader: the page's title and the pills say it to the eye.
        <section aria-labelledby={heading}>
          <h2 id={heading} {...stylex.props(visuallyHidden)}>
            <Trans>Sources you may read</Trans>
          </h2>
          <SourceCardGrid
            cards={rows.map(({ key, row }) => ({ key, card: row }))}
          />
        </section>
      )}
      {more?.state === "refused" ? <ErrorText>{more.message}</ErrorText> : null}
      {next === null ? null : (
        <Button
          status={more?.state === "loading" ? "loading" : "idle"}
          style={styles.start}
          onClick={() => {
            onMore(next);
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Trans>Show more</Trans>
        </Button>
      )}
    </div>
  );
};

/** While the shelf is read: rows waiting in their own shape. */
const ShelfWaiting = () => (
  <Card padding="none">
    <ItemGroup separated>
      {["first", "second", "third"].map((each) => (
        <Item key={each} loading>
          <ItemMedia variant="icon" />
          <ItemContent>
            <ItemTitle />
            <ItemDescription />
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  </Card>
);

/** The shelves, as the pills name them. */
const useShelfTabs = () => {
  const { t } = useLingui();
  return [
    {
      value: "all",
      label: t({ message: "All", context: "every source the person may read" }),
    },
    {
      value: "own",
      label: t({
        message: "Only you",
        context: "a source nobody else may read",
      }),
    },
  ] satisfies PillTab<Shelf>[];
};

/** Whether a drag carries files from outside the page. */
const carriesFiles = (event: DragEvent): boolean =>
  event.dataTransfer?.types.includes("Files") === true;

/**
 * Files dragged over an area and dropped there: whether they are over it
 * now, the handlers to spread on it, and `onFiles` with those dropped.
 */
const useFileDrop = (onFiles: (files: File[]) => void) => {
  const [over, setOver] = useState(false);
  const holding = (event: ReactDragEvent<HTMLElement>) => {
    if (!carriesFiles(event.nativeEvent)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  return {
    over,
    handlers: {
      onDragEnter: holding,
      onDragOver: holding,
      onDragLeave: (event: ReactDragEvent<HTMLElement>) => {
        // Only leaving the area itself, not moving between its parts.
        if (!(
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )) {
          setOver(false);
        }
      },
      onDrop: (event: ReactDragEvent<HTMLElement>) => {
        if (!carriesFiles(event.nativeEvent)) {
          return;
        }
        event.preventDefault();
        setOver(false);
        const files = droppedFiles(event.dataTransfer);
        if (files.length > 0) {
          onFiles(files);
        }
      },
    },
  };
};

/**
 * The sources core keeps that the person may read, newest first, a page
 * at a time: read from the start on each `listing` (an upload, a delete),
 * and the next page on asking. A page that answers once the list was read
 * again belongs to the list before it, and is dropped.
 */
const useKept = (listing: number) => {
  const core = useCore();
  const [listed, setListed] = useState<{
    listing: number;
    read: Read<BrainSourcePage>;
  }>();
  const [more, setMore] = useState<{
    listing: number;
    read: Read<BrainSourcePage>;
  }>();
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(core, async (kept) => await kept.list());
      if (!left) {
        setListed({ listing, read: answer });
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core, listing]);
  const current: Read<BrainSourcePage> =
    listed?.listing === listing ? listed.read : { state: "loading" };
  const loadMore = (next: BrainSourcesAfter) => {
    setMore({ listing, read: { state: "loading" } });
    void (async () => {
      const answer = await readFrom(
        core,
        async (read) => await read.list(next)
      );
      setMore((before) =>
        before?.listing === listing && answer.state === "refused"
          ? { listing, read: answer }
          : undefined
      );
      if (answer.state !== "ready") {
        return;
      }
      setListed((before) =>
        before?.listing === listing && before.read.state === "ready"
          ? {
              listing,
              read: {
                state: "ready",
                data: {
                  sources: [
                    ...before.read.data.sources,
                    ...answer.data.sources,
                  ],
                  next: answer.data.next,
                },
              },
            }
          : before
      );
    })();
  };
  return {
    current,
    more: more?.listing === listing ? more.read : undefined,
    loadMore,
  };
};

/** The shared connections whose kept reads the person may read, read once. */
const useConnected = (): Read<BrainConnectedSource[]> => {
  const core = useCore();
  const [connected, setConnected] = useState<Read<BrainConnectedSource[]>>({
    state: "loading",
  });
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (kept) => await kept.connections()
      );
      if (!left) {
        setConnected(answer);
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core]);
  return connected;
};

/** Where focus goes as a source closes: its place on the shelf, and what opened it. */
interface Back {
  /** Its card's place among the shelf's cards; -1 where it has none. */
  at: number;
  opener: Element | null;
}

/**
 * Where focus goes back to as a source closes (`back`): the shelf's card
 * in its place, the source's own or, where it went, the one that took its
 * place (the last where it was last); else what opened it, while still
 * there; else the page's heading.
 */
const backTarget = (
  back: Back,
  listed: HTMLElement | null,
  heading: HTMLElement | null
): HTMLElement | null => {
  const cards = [
    ...(listed?.querySelectorAll<HTMLElement>("[data-card-open]") ?? []),
  ];
  const card =
    back.at === -1 ? undefined : cards[Math.min(back.at, cards.length - 1)];
  const opener =
    back.opener instanceof HTMLElement && back.opener.isConnected
      ? back.opener
      : undefined;
  return card ?? opener ?? heading;
};

/**
 * The Brain's sources page: the title and a line under it; one row with
 * the shelves (All, Only you) at its start and the search, Import files
 * and an admin's "…" at its end; on the shelf its sources as cards, newest
 * first, a page at a time, then, on All, how the connections feed the
 * Brain, and on Only you the person's own export. A search shows recall's
 * pack in place of the shelf until it is cleared. Files dropped on the
 * page open Import files with them. A kept source opens in the inspector
 * beside the shelf, at the version the address names.
 */
export const SourcesPage = ({
  sources,
  connections,
  teams,
  admin,
  view,
  onView,
}: {
  /** The Brain's own sources, as `brain.read` gave them: on All alone. */
  sources: BrainSource[];
  /** The person's connections, each one they have connected. */
  connections: Connection[];
  /** The teams the person is in, whom they may upload for. */
  teams: Team[];
  /** Whether they are an admin, who erases shared uploads. */
  admin: boolean;
  /** What the address shows. */
  view: SourcesView;
  /**
   * Shows another shelf, or opens or closes a source; with `replace`, in
   * place of what the address showed, as for a link to nothing.
   */
  onView: (view: SourcesView, replace?: boolean) => void;
}) => {
  const { t } = useLingui();
  const { shelf, open: opened } = view;
  const tabs = useShelfTabs();
  const searching = useSearch();
  // What the address shows now, for an action that finishes later: the
  // person may have opened another source or shelf meanwhile, which stays.
  const shownNow = useRef(view);
  useEffect(() => {
    shownNow.current = view;
  }, [view]);
  // Each change to the sources counts, so the shelf and the shared
  // uploads read them again, and a page asked for before is dropped.
  const [listing, setListing] = useState(0);
  // Each opening of the source open again counts (a change to it, a
  // search's result citing a version), so its panel starts afresh at what
  // was asked.
  const [opening, setOpening] = useState(0);
  const [importing, setImporting] = useState<Importing>({
    open: false,
    files: [],
  });
  const drop = useFileDrop((files) => {
    setImporting({ open: true, files });
  });
  const { current, more, loadMore } = useKept(listing);
  const connected = useConnected();
  const relist = () => {
    setListing((before) => before + 1);
  };
  const connectedNames: ReadonlyMap<string, string> = new Map(
    (connected.state === "ready" ? connected.data : []).map(
      ({ connectionId, name }) => [connectionId, name]
    )
  );
  /** Whether `source` is the one open now. */
  const openNow = (source: BrainSourceRef): boolean => {
    const now = shownNow.current.open;
    return now !== undefined && sameSource(now.source, source);
  };
  // The shelf's cards, and what had focus as a source opened (a search's
  // result, a card where the browser focuses what is pressed), so closing
  // it gives focus back there.
  const listedPart = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const opener = useRef<Element | null>(null);
  // Where focus goes once the source open has closed, until it got there.
  const back = useRef<Back | undefined>(undefined);
  const open = (source: BrainSourceRef, version?: number) => {
    // Another opening: where focus was to go back to is past.
    back.current = undefined;
    if (openNow(source)) {
      setOpening((before) => before + 1);
    } else {
      opener.current = document.activeElement;
    }
    onView({
      shelf: shownNow.current.shelf,
      open: version === undefined ? { source } : { source, version },
    });
  };
  const kept: BrainSourceListed[] =
    current.state === "ready" ? current.data.sources : [];
  const next = current.state === "ready" ? current.data.next : null;
  const titleOf = (source: BrainSourceRef): string | undefined =>
    kept.find((each) => sameSource(each.source, source))?.firstLine;
  // Newest first, whoever added them. The Brain's own sources sit on All
  // alone, and wait, older than the last kept one given, while core has
  // older ones to give, so the shelf stays newest first as "Show more"
  // adds them. A source taken out of the brain is no longer one.
  const rows = [
    ...(shelf === "all" ? sources : [])
      .filter((source) => source.removedAt === undefined)
      .map((source) => ({
        at: source.date,
        key: `note:${source.id}`,
        row: <OwnSourceCard source={source} />,
      })),
    ...kept
      .filter((each) => onShelf(shelf, each.personal))
      .map((each) => ({
        at: each.addedAt,
        key: keyOf(each.source),
        row: (
          <ShelfCard
            connectedNames={connectedNames}
            listed={each}
            onOpen={() => {
              open(each.source);
            }}
            scoped={shelf === "all"}
          />
        ),
      })),
  ]
    .filter(({ at }) => next === null || at >= next.addedAt)
    .toSorted((a, b) => Number(a.at < b.at) - Number(a.at > b.at));
  const empty = current.state === "ready" && rows.length === 0 && next === null;
  const backOf = (source: BrainSourceRef): Back => ({
    at: rows.findIndex(({ key }) => key === keyOf(source)),
    opener: opener.current,
  });
  const close = () => {
    const was = shownNow.current.open;
    if (was !== undefined) {
      back.current = backOf(was.source);
    }
    onView({ shelf: shownNow.current.shelf });
  };
  // Focus back once nothing is open and the shelf has listed again, where
  // the panel took it with it, or the sheet gave it to the heading while
  // the shelf was listed again; never where the person moved on meanwhile.
  // On a phone the page is inert until the sheet lets it go, and the sheet
  // gives focus back itself (`sheetFocus`).
  const shelfState = current.state;
  useEffect(() => {
    if (
      back.current === undefined ||
      opened !== undefined ||
      shelfState === "loading"
    ) {
      return;
    }
    const target = backTarget(
      back.current,
      listedPart.current,
      heading.current
    );
    if (target === null || target.closest("[inert]") !== null) {
      return;
    }
    back.current = undefined;
    const active = document.activeElement;
    if (
      active === null ||
      !active.isConnected ||
      active === heading.current ||
      active.contains(target)
    ) {
      target.focus();
    }
  }, [opened, shelfState]);
  // Where the sheet gives focus as it closes, as often as it asks: the
  // page's heading while the shelf is listed again.
  const sheetFocus = (): HTMLElement | null =>
    back.current === undefined
      ? null
      : backTarget(back.current, listedPart.current, heading.current);
  // A version of the source open, chosen in its panel: only the address
  // changes, so back and forward step between the versions.
  const choose = (source: BrainSourceRef, version: number) => {
    onView({ shelf: shownNow.current.shelf, open: { source, version } });
  };
  // A source open that core has no readable version of: the shelf alone,
  // in place of the link to it.
  const gone = (source: BrainSourceRef) => {
    if (openNow(source)) {
      back.current = backOf(source);
      onView({ shelf: shownNow.current.shelf }, true);
    }
  };

  // What an action on `source` changed, once it finished: the shelf reads
  // again, and the source, if it is still the one open, shows afresh at
  // its newest version.
  const changed = (source: BrainSourceRef) => {
    relist();
    if (openNow(source)) {
      open(source);
    }
  };
  const deleted = (source: BrainSourceRef) => {
    relist();
    if (openNow(source)) {
      close();
    }
  };

  // Under the shelf, while no search stands in its place: on All how the
  // connections feed the Brain, on Only you the person's own export.
  let foot: ReactNode = null;
  if (searching.result === undefined) {
    foot =
      shelf === "all" ? (
        <>
          <ConnectionFeeds connections={connections} />
          {connected.state === "refused" ? (
            <ErrorText>{connected.message}</ErrorText>
          ) : (
            <SharedConnectionReads
              connected={connected.state === "ready" ? connected.data : []}
            />
          )}
        </>
      ) : (
        <OwnExportSection />
      );
  }
  // The shelf, or recall's pack in its place while there is a search.
  const shelfBody = (
    <div {...stylex.props(styles.shelf)}>
      <div ref={listedPart} {...stylex.props(styles.listed)}>
        {searching.result === undefined ? (
          <>
            {current.state === "refused" ? (
              <ErrorText>{current.message}</ErrorText>
            ) : null}
            {current.state === "loading" ? <ShelfWaiting /> : null}
            {empty ? <ShelfEmpty shelf={shelf} /> : null}
            {current.state !== "loading" && !empty && rows.length > 0 ? (
              <ShelfList
                more={more}
                next={next}
                onMore={loadMore}
                rows={rows}
              />
            ) : null}
          </>
        ) : (
          <SearchPart
            asked={searching.asked}
            onClear={() => {
              searching.clear();
            }}
            onOpen={open}
            result={searching.result}
            titleOf={titleOf}
          />
        )}
      </div>
      {foot}
    </div>
  );

  return (
    <div
      {...drop.handlers}
      {...stylex.props(brainStyles.pane, styles.dropArea)}
    >
      <DropVeil shown={drop.over} />
      {/* The source open, in the frame's page panel: beside the page in its
          card, outside the page's scroll, so it is in view wherever the
          shelf was scrolled to; in a sheet over it on a narrow card. */}
      <PagePanel
        byRequest
        finalFocus={sheetFocus}
        label={t`Source`}
        onOpenChange={(shown) => {
          if (!shown) {
            close();
          }
        }}
        open={opened !== undefined}
      >
        {opened === undefined ? null : (
          <SourcePanel
            connectedNames={connectedNames}
            key={`${keyOf(opened.source)}#${opening}`}
            onChanged={changed}
            onChoose={(version) => {
              choose(opened.source, version);
            }}
            onClose={close}
            onDeleted={deleted}
            onGone={() => {
              gone(opened.source);
            }}
            source={opened.source}
            teams={teams}
            version={opened.version}
          />
        )}
      </PagePanel>
      <div {...stylex.props(brainStyles.wideColumn, styles.page)}>
        <div {...stylex.props(styles.head)}>
          <PageHeader
            title={
              // Where focus lands when what had it went and nothing on
              // the shelf takes its place.
              <span ref={heading} tabIndex={-1}>
                <Trans context="the Brain's sources page">Sources</Trans>
              </span>
            }
          />
          <Text color="muted">
            <Trans>
              What the Brain learns from, and who it may answer with each for.
            </Trans>
          </Text>
        </div>
        <PillTabs
          label={t`Who the Brain answers for`}
          onChange={(chosen) => {
            // Another shelf: back from a search, to its sources.
            searching.clear();
            onView({
              shelf: chosen,
              ...(opened === undefined ? {} : { open: opened }),
            });
          }}
          tabs={tabs}
          trailing={
            <>
              <SearchBox
                onAsk={() => {
                  searching.ask();
                }}
                onCleared={() => {
                  searching.clear();
                }}
                onQuestion={(question) => {
                  searching.setQuestion(question);
                }}
                question={searching.question}
              />
              <div {...stylex.props(styles.toolbar)}>
                <UploadDialog
                  importing={importing}
                  onImportingChange={setImporting}
                  onUploaded={(source, done) => {
                    relist();
                    if (done) {
                      open(source);
                    }
                  }}
                  teams={teams}
                />
                {admin ? (
                  <SourcesMore listing={listing} onErased={relist} />
                ) : null}
              </div>
            </>
          }
          value={shelf}
          wrap
        >
          {shelfBody}
        </PillTabs>
      </div>
    </div>
  );
};
