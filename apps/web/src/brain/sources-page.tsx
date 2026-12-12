import type { Source as BrainSource } from "@grasp-os/shared/brain";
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
  BrainSourceScope,
  BrainSourceText,
  BrainSourceVersionPage,
  BrainSharedUploadPage,
  BrainSyncStatus,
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
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CableIcon,
  Icon,
  LinkIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { i18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, ReactNode } from "react";

import { brands } from "../connections/brands.ts";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { formatDate, formatDay, formatList } from "../format.ts";
import { evictBinaryPrefix } from "../frame/artifact-viewer/binary-cache.ts";
import {
  preloadViewer,
  viewerKindOfFormat,
} from "../frame/artifact-viewer/viewer-preload.ts";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { given } from "./brain.ts";
import { LearnedSection } from "./learned-section.tsx";
import { OwnExportSection } from "./own-export.tsx";
import { SourceArtifact } from "./source-artifact.tsx";
import type { SourceSaid } from "./source-artifact.tsx";
import { SourceCard, SourceCardGrid } from "./source-card/source-card.tsx";
import { sourceFormat } from "./source-card/source-mark.tsx";
import type { SourceOrigin } from "./source-card/source-mark.tsx";
import {
  markdownFileName,
  markdownOfDocument,
  stemOf,
} from "./source-document.ts";
import { SourceItemParts } from "./source-item.tsx";
import type { Source, SourceKind } from "./source-item.tsx";
import { onShelf, shelfFilter, shelves } from "./sources-view.ts";
import type { Shelf, SourcesView } from "./sources-view.ts";
import { UploadFilesDialog, uploadAccept } from "./upload-files-dialog.tsx";

// The Brain's sources, on a shelf per who the Brain may answer with each
// for (All, Company, Teams, Only you), as the Skills and Memories pages
// sort theirs: the interviews, documents, chats, imports and run logs the
// Brain learned from (each opens its own page), and what the new Brain
// keeps that the person may read (GRA-1734), a page at a time, newest
// first, each marked with who else it answers for as core says it (an
// item synced from a connected system is read by whoever may read it
// there, never labelled the company's); the connected systems the Brain
// syncs that the person may see, each with how its sync stands and what
// to do when it stopped; one source's versions and text, in the Artifact
// workspace that takes the whole page while it is open
// (source-artifact.tsx), its source and version in the address so a
// link opens it; search, which is recall as that person, shown as recall packs it (no
// ranking of the page's own), its memories each with where it came from,
// and everything the pack holds shown, as its budget was spent on it.
// Core answers each from what they may read alone. Texts are shown as
// text, never markup. A file uploaded here goes straight into the Brain,
// for who the person chooses: only them, a team of theirs, or everyone
// (GRA-1824); its uploader adds its next version. Its uploader deletes
// one for only them, erasing it; one shared with a team or everyone its
// uploader removes, out of use for everyone with its history kept
// (GRA-1877), and an admin erases, from the shared uploads behind the
// page's "…", removed ones among them. What each may do to an upload,
// and what their Delete does, is core's to say (`uploadOf`). At the foot
// of Only you, the person's own export of what only they may read
// (own-export.tsx).

/** A team the person is in. */
interface Team {
  id: string;
  name: string;
}

type CoreSources = Session["brainSources"];

/** What a read from core came to. */
export type Read<T> =
  | { state: "loading" }
  | { state: "refused"; message: string; code?: string }
  | { state: "ready"; data: T };

/**
 * What `read` answers on the person's session, or why not, as every read
 * from core is (`loadFromCore`): within its deadline, and out of reach or
 * not found said in the person's language, with the reference to quote.
 */
export const readFrom = async <T,>(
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

/** A document titled `heading` as an upload's file: Markdown, its title its first heading. */
const documentFileOf = (heading: string, body: string, fallback: string) => ({
  name: markdownFileName(heading, fallback),
  bytes: new TextEncoder().encode(markdownOfDocument(heading, body)),
});

/**
 * A new workbook as an upload's file: one empty sheet, written as Excel
 * the way a saved spreadsheet is (workbook-bridge.ts); none when it
 * couldn't be written.
 */
const blankWorkbookOf = async (
  name: string,
  sheetName: string
): Promise<{ name: string; bytes: Uint8Array } | undefined> => {
  try {
    const [bridge, model] = await Promise.all([
      import("../frame/artifact-viewer/viewers/workbook-bridge.ts"),
      import("../frame/artifact-viewer/viewers/spreadsheet-model.ts"),
    ]);
    const snapshot = bridge.blankSnapshot(crypto.randomUUID(), sheetName);
    const bytes = await bridge.xlsxOfSnapshot(
      snapshot,
      await model.loadExcelJs()
    );
    return { name: `${name}.xlsx`, bytes };
  } catch {
    return undefined;
  }
};

/** Whether `answer` came, else says why in a toast. */
const answered = (answer: Read<unknown>): boolean => {
  if (answer.state === "ready") {
    return true;
  }
  toast.error(answer.state === "refused" ? answer.message : "");
  return false;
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
export const keyOf = ({ producer, id }: BrainSourceRef): string =>
  `${producer}:${id}`;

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

const styles = stylex.create({
  // A page of the brain: its own pane that scrolls, round the library's page column.
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // The shelf's place, under files dragged over it: the pane, and the
  // veil that says they are imported when dropped.
  dropArea: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  gone: { display: "none" },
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
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  list: { display: "flex", flexDirection: "column", gap: space["3"] },
  group: { display: "flex", flexDirection: "column", gap: space["2"] },
  versions: { display: "flex", flexDirection: "column", gap: space["1"] },
  grow: { flexGrow: 1, minWidth: 0 },
  start: { alignSelf: "flex-start" },
  // The upload's fields side by side where there is room, the button at their foot.
  fields: {
    display: "flex",
    flexDirection: { default: "column", [media.md]: "row" },
    alignItems: { default: "stretch", [media.md]: "flex-end" },
    gap: space["3"],
  },
  listed: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    flexGrow: 1,
    flexBasis: "24rem",
    minWidth: 0,
  },
  // The list's sections, one per kind.
  groups: { display: "flex", flexDirection: "column", gap: space["6"] },
  // Search's passages, each its source's row with the passage under it.
  passages: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  passage: { marginInline: space["4"] },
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
    <Item size="sm" variant="outline">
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

/** The pack, as recall gave it: its memories and passages in its order, what it didn't find, and whether it was cut short. */
const SearchResults = ({
  pack,
  titleOf,
  onOpen,
}: {
  pack: BrainSearchPack;
  /** A kept source's first line, once the list has read it. */
  titleOf: (source: BrainSourceRef) => string | undefined;
  onOpen: (source: BrainSourceRef, version: number) => void;
}) => {
  const { t } = useLingui();
  const producerLabel = useProducerLabel();
  const foundLabel = useFoundLabel();
  const heading = useId();
  const passagesHeading = useId();
  const missing = formatList(pack.notFound);
  if (pack.items.length === 0 && pack.memories.length === 0) {
    return (
      <Text size="sm" color="muted">
        <Trans>Nothing you may read matched.</Trans>
      </Text>
    );
  }
  const remembers = pack.memories.length > 0;
  const passages = pack.items.map((item) => {
    const { version } = item;
    const producer = producerLabel(item.source.producer);
    const first = titleOf(item.source);
    const source: Source = {
      kind: producerKind[item.source.producer],
      title: given(first) ? first : producer,
      origin: [
        given(first) ? producer : undefined,
        t`Version ${version}`,
        foundLabel(item.found),
        item.whole ? undefined : t`The best part of its passage`,
      ]
        .filter(given)
        .join(" · "),
    };
    return { item, source };
  });
  return (
    // With memories, the Results hold two parts: what the Brain remembers,
    // then the passages.
    <section
      aria-labelledby={remembers ? heading : undefined}
      {...stylex.props(styles.list)}
    >
      {remembers ? (
        <Heading id={heading} level={2} size="2xs">
          <Trans>Results</Trans>
        </Heading>
      ) : null}
      {remembers ? (
        <div {...stylex.props(styles.group)}>
          <Heading level={3} size="2xs">
            <Trans>What the Brain remembers</Trans>
          </Heading>
          <ItemGroup>
            {pack.memories.map((memory) => (
              <MemoryResult
                key={`${memory.store}:${memory.id}`}
                memory={memory}
                onOpen={onOpen}
              />
            ))}
          </ItemGroup>
        </div>
      ) : null}
      {passages.length === 0 ? null : (
        <section
          aria-labelledby={passagesHeading}
          {...stylex.props(styles.group)}
        >
          <Heading id={passagesHeading} level={remembers ? 3 : 2} size="2xs">
            {remembers ? <Trans>Passages</Trans> : <Trans>Results</Trans>}
          </Heading>
          <ul {...stylex.props(styles.passages)}>
            {passages.map(({ item, source }) => {
              const { version } = item;
              return (
                <li
                  key={`${keyOf(item.source)}@${version}#${item.position}`}
                  {...stylex.props(styles.group)}
                >
                  <Item size="sm">
                    <SourceItemParts source={source} />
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
                  <blockquote {...stylex.props(styles.quote, styles.passage)}>
                    <Text size="sm" color="muted">
                      <span {...stylex.props(styles.plain)}>{item.text}</span>
                    </Text>
                  </blockquote>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {pack.notFound.length === 0 ? null : (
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

/** Who may read a source (an upload's readers, or a source's scope), and what that means, said for Share. */
const useAccessWords = () => {
  const { t } = useLingui();
  return (who: BrainUploadReaders | BrainSourceScope): string => {
    switch (who.kind) {
      case "me":
      case "own": {
        return t`Only you can read it. Grasp answers with it in your own chats.`;
      }
      case "everyone":
      case "company": {
        return t`Everyone in your company can read it, and Grasp answers with it in their chats.`;
      }
      case "team": {
        return t`People in this team can read it, and Grasp answers with it in their chats.`;
      }
      case "synced": {
        return t`Whoever may open it where it lives can read it here too.`;
      }
      case "shared": {
        return t`Others can read it too: it was shared with them.`;
      }
      default: {
        return who satisfies never;
      }
    }
  };
};

/** Files over the shelf: says they are imported into Sources when dropped. */
const DropVeil = ({ shown }: { shown: boolean }) =>
  shown ? (
    <div aria-hidden="true" {...stylex.props(styles.veil, fadeIn)}>
      <Icon icon={UploadIcon} />
      <Trans>Drop files to import into Sources</Trans>
    </div>
  ) : null;

/** Who may read an upload, in a word or two. */
const ReadersLine = ({
  readers,
  teams,
}: {
  readers: BrainUploadReaders;
  teams: Team[];
}) => {
  if (readers.kind === "me") {
    return <Trans context="a source nobody else may read">Only you</Trans>;
  }
  if (readers.kind === "everyone") {
    return (
      <Trans context="a source everyone in the company may read">
        Everyone
      </Trans>
    );
  }
  const team = teams.find(({ id }) => id === readers.teamId)?.name;
  return team === undefined ? (
    <Trans>A team</Trans>
  ) : (
    <Trans>Team {team}</Trans>
  );
};

/**
 * What the person may do to an upload, as core says: upload its next
 * version, and delete it: erase it for good, or remove it.
 */
const UploadActions = ({
  source,
  upload,
  confirming,
  onConfirmingChange,
  onChanged,
  onDeleted,
}: {
  source: BrainSourceRef;
  /** What core says the person may do to it. */
  upload: BrainUpload;
  /** Whether Delete's confirmation is open: the tab's "…" opens it too. */
  confirming: boolean;
  onConfirmingChange: (open: boolean) => void;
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
  const { mayAddVersion, deletes } = upload;
  const busy = acting?.state === "loading";
  return (
    <div {...stylex.props(styles.stack)}>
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
          <Field style={styles.grow}>
            <FieldLabel>
              <Trans>Replace file</Trans>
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
          <Button
            variant="outline"
            disabled={file === undefined || busy}
            type="submit"
          >
            {uploading ? t`Uploading…` : t`Replace file`}
          </Button>
        </form>
      ) : null}
      {deletes === null ? null : (
        <AlertDialog onOpenChange={onConfirmingChange} open={confirming}>
          <AlertDialogTrigger asChild style={styles.start}>
            <Button
              aria-label={t`Delete this upload`}
              disabled={busy}
              size="sm"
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
                    // Its files kept in memory go with it, whatever the answer.
                    evictBinaryPrefix(source.id);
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

/** Search: the question, and recall's pack for it. */
const Search = ({
  titleOf,
  onOpen,
}: {
  titleOf: (source: BrainSourceRef) => string | undefined;
  onOpen: (source: BrainSourceRef, version: number) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<Read<BrainSearchPack>>();
  return (
    <div {...stylex.props(styles.stack)}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const asked = question.trim();
          // One search at a time, so answers can't arrive out of order.
          if (asked === "" || result?.state === "loading") {
            return;
          }
          setResult({ state: "loading" });
          void (async () => {
            setResult(
              await readFrom(
                core,
                async (sources) => await sources.search(asked)
              )
            );
          })();
        }}
      >
        <InputGroup>
          <InputGroupAddon>
            <Icon icon={SearchIcon} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t`Search the Brain`}
            maxLength={brainQuestionMaxLength}
            onValueChange={(value) => {
              setQuestion(value);
            }}
            placeholder={t`Ask what you're looking for`}
            type="search"
            value={question}
          />
          <InputGroupClear aria-label={t`Clear`} />
          <InputGroupButton
            disabled={result?.state === "loading" || question.trim() === ""}
            type="submit"
          >
            {t`Search`}
          </InputGroupButton>
        </InputGroup>
      </form>
      {result?.state === "refused" ? (
        <ErrorText>{result.message}</ErrorText>
      ) : null}
      {result?.state === "ready" ? (
        <SearchResults onOpen={onOpen} pack={result.data} titleOf={titleOf} />
      ) : null}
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

/** Who a source answers for, in a word or two. */
export const useScopeLabel = () => {
  const { t } = useLingui();
  return (scope: BrainSourceScope): string => {
    switch (scope.kind) {
      case "own": {
        return t({
          message: "Only you",
          context: "a source nobody else may read",
        });
      }
      case "company": {
        return t({
          message: "Everyone",
          context: "a source everyone in the company may read",
        });
      }
      case "team": {
        const { teamName } = scope;
        return teamName === null ? t`A deleted team` : t`Team ${teamName}`;
      }
      case "synced": {
        return t({
          message: "Shared as in its system",
          context: "a synced file whose readers follow where it lives",
        });
      }
      case "shared": {
        return t({
          message: "Shared",
          context: "a source others may read too",
        });
      }
      default: {
        return scope satisfies never;
      }
    }
  };
};

/** What wrote a source, for the mark on its card when its title and system name no format. */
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

/** Older versions of a source, a page at a time, while core has more: in the inspector. */
const OlderVersions = ({
  page,
  source,
  onMore,
}: {
  page: BrainSourceVersionPage;
  source: BrainSourceRef;
  onMore: (page: BrainSourceVersionPage) => void;
}) => {
  const core = useCore();
  const [more, setMore] = useState<Read<BrainSourceVersionPage>>();
  const { before } = page;
  if (more?.state !== "refused" && before === null) {
    return null;
  }
  return (
    <div {...stylex.props(styles.versions)}>
      {more?.state === "refused" ? <ErrorText>{more.message}</ErrorText> : null}
      {before === null ? null : (
        <Button
          disabled={more?.state === "loading"}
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
  );
};

/** Whether an upload is written in place: one they may add a version to, at its newest. */
const writableAt = (
  upload: BrainUpload | undefined,
  shown: number | undefined,
  newest: number | undefined
): boolean =>
  upload?.mayAddVersion === true && shown !== undefined && shown === newest;

/**
 * How a source the person may write (`writable`) is written: in place
 * where the page is for `editing` (Documents), else through the bar's one
 * action that opens it there (`onOpenElsewhere`). Nothing for one they
 * may only read.
 */
const writingOf = ({
  writable,
  editing,
  save,
  saveFile,
  onOpenElsewhere,
  elsewhereLabel,
}: {
  writable: boolean;
  editing: boolean;
  save: (heading: string, body: string) => Promise<boolean>;
  saveFile: (file: File) => Promise<boolean>;
  onOpenElsewhere: (() => void) | undefined;
  elsewhereLabel: string;
}) => {
  if (!writable) {
    return {};
  }
  if (editing) {
    return { save, saveFile };
  }
  return onOpenElsewhere === undefined
    ? {}
    : { elsewhere: { label: elsewhereLabel, onOpen: onOpenElsewhere } };
};

/**
 * Why the person can't save a source shown, in one line: one kept in sync
 * from a connected system (`system`, its name, when known), an older
 * version of an upload, or an upload they may not add a version to.
 * Nothing for one they may save, or any other source.
 */
const lockedOf = ({
  connected,
  system,
  upload,
  older,
}: {
  connected: boolean;
  system: string | undefined;
  upload: BrainUpload | undefined;
  older: boolean;
}): ReactNode => {
  if (connected) {
    return system === undefined ? (
      <Trans>
        This is kept in sync from another app, so it can&apos;t be edited here.
      </Trans>
    ) : (
      <Trans>
        This is kept in sync from {system}, so it can&apos;t be edited here.
      </Trans>
    );
  }
  if (upload === undefined) {
    return undefined;
  }
  if (older) {
    return (
      <Trans>
        This is an older version. Open the newest version to edit it.
      </Trans>
    );
  }
  return upload.mayAddVersion ? undefined : (
    <Trans>
      You can read this file, but you can&apos;t save a new version of it.
    </Trans>
  );
};

/** A source's name: as its row says it, else the first line of the version read, else what wrote it. */
const sourceTitleOf = ({
  listed,
  read,
  untitled,
  producer,
}: {
  listed: BrainSourceListed | undefined;
  read: BrainSourceText | undefined;
  untitled: string;
  producer: string;
}): string => {
  if (listed !== undefined && listed.firstLine !== "") {
    return listed.firstLine;
  }
  if (read !== undefined) {
    return firstLineOf(read.text) || untitled;
  }
  return producer;
};

/** When a version was added: its date, or when it was read from its connection. */
const AddedLine = ({
  connectionId,
  names,
  read,
}: {
  connectionId: string | undefined;
  names: ReadonlyMap<string, string>;
  read: BrainSourceText;
}) =>
  connectionId === undefined ? (
    formatDate(read.addedAt)
  ) : (
    <ReadFrom connectionId={connectionId} names={names} read={read} />
  );

/** What the workspace says of a source it can't show, in the canvas's place: nothing for one it can. */
const aboutOf = (versions: Read<BrainSourceVersionPage>): ReactNode => {
  if (versions.state === "refused") {
    return <ErrorText>{versions.message}</ErrorText>;
  }
  if (versions.state === "ready" && versions.data.versions.length === 0) {
    return (
      <Text color="muted" size="sm">
        <Trans>You can&apos;t read this source.</Trans>
      </Text>
    );
  }
  return undefined;
};

/** The version's text for its page, loading while it is read, or why it isn't there. */
const saidOf = (text: Read<BrainSourceText | null>): SourceSaid => {
  if (text.state === "refused") {
    return { state: "notice", notice: <ErrorText>{text.message}</ErrorText> };
  }
  if (text.state === "loading") {
    return { state: "loading" };
  }
  return text.data === null
    ? {
        state: "notice",
        notice: <Trans>You can&apos;t read this version.</Trans>,
      }
    : { state: "text", text: text.data.text };
};

/** What the person may do to an upload, for the inspector and the tab's "…". */
interface UploadSection {
  /** Its actions, for the inspector: none for any other source, or an upload they may not change. */
  section: ReactNode;
  /** What core says they may do to it, once read: undefined for any other source. */
  upload: BrainUpload | undefined;
  /** Opens Delete's confirmation. */
  confirmDelete: () => void;
}

/**
 * What the person may do to an upload, as core says, for the inspector
 * and the tab's "…": nothing for any other source.
 */
const useUploadSection = (
  source: BrainSourceRef,
  {
    onChanged,
    onDeleted,
  }: {
    onChanged: (source: BrainSourceRef) => void;
    onDeleted: (source: BrainSourceRef) => void;
  }
): UploadSection => {
  const core = useCore();
  const [upload, setUpload] = useState<Read<BrainUpload | null>>({
    state: "loading",
  });
  const [confirming, setConfirming] = useState(false);
  const confirmDelete = () => {
    setConfirming(true);
  };
  // By its producer and id: the address gives the same source anew on
  // every render, which is no reason to read it again.
  const { producer, id } = source;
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
    return {
      section: <ErrorText>{upload.message}</ErrorText>,
      upload: undefined,
      confirmDelete,
    };
  }
  if (upload.state === "loading" || upload.data === null) {
    return { section: undefined, upload: undefined, confirmDelete };
  }
  return {
    section: (
      <UploadActions
        confirming={confirming}
        onChanged={onChanged}
        onConfirmingChange={setConfirming}
        onDeleted={onDeleted}
        source={source}
        upload={upload.data}
      />
    ),
    upload: upload.data,
    confirmDelete,
  };
};

/**
 * The tab's "…" of a source open: its link, and what core says may be
 * done to an upload, each in the inspector (`showDetails`) where it is done.
 */
const useSourceMenu = (
  uploads: UploadSection,
  showDetails: () => void
): DropdownMenuMoreItem[] => {
  const { t } = useLingui();
  const { upload, confirmDelete } = uploads;
  const copy: DropdownMenuMoreItem = {
    label: t`Copy link`,
    icon: LinkIcon,
    onSelect: () => {
      void navigator.clipboard.writeText(window.location.href);
    },
  };
  if (upload === undefined) {
    return [copy];
  }
  const { mayAddVersion, deletes } = upload;
  return [
    copy,
    ...(mayAddVersion
      ? [
          {
            label: t`Replace file…`,
            icon: UploadIcon,
            onSelect: showDetails,
          },
        ]
      : []),
    ...(deletes === null
      ? []
      : [
          {
            label: deletes === "erase" ? t`Delete for good…` : t`Delete…`,
            icon: TrashIcon,
            variant: "destructive" as const,
            onSelect: () => {
              showDetails();
              confirmDelete();
            },
          },
        ]),
  ];
};

/**
 * Whom a source answers for (as core says of an upload, else as its row
 * does), and Share's words for it: that, and what it means.
 */
const useSourceAccess = (
  upload: BrainUpload | undefined,
  listed: BrainSourceListed | undefined,
  teams: Team[]
) => {
  const scopeLabel = useScopeLabel();
  const accessWords = useAccessWords();
  if (upload !== undefined) {
    const scope = <ReadersLine readers={upload.readers} teams={teams} />;
    return {
      scope,
      access: { audience: scope, explanation: accessWords(upload.readers) },
    };
  }
  if (listed === undefined) {
    return { scope: undefined, access: undefined };
  }
  const scope = scopeLabel(listed.scope);
  return {
    scope,
    access: { audience: scope, explanation: accessWords(listed.scope) },
  };
};

/**
 * One source, in the Artifact workspace: its first line, its versions the
 * person may read, the text of the one in hand, what the Brain learned
 * from it, and what they may do to an upload. Written in place where it
 * is `editing` (Documents); elsewhere (Brain › Sources) it opens to read,
 * with `onOpenElsewhere` the way to write it for whoever may.
 */
export const SourcePanel = ({
  source,
  version: asked,
  listed,
  teams,
  connectedNames,
  onChoose,
  onChanged,
  onDeleted,
  onClose,
  newMenu,
  editing,
  backLabel,
  onOpenElsewhere,
}: {
  source: BrainSourceRef;
  /** `+` in its bar: the new files the page offers. */
  newMenu?: readonly DropdownMenuMoreItem[];
  /** Whether it is written in place here, for whoever may write it. */
  editing: boolean;
  /** Back's words: to the page it was opened from. */
  backLabel: string;
  /** Opens it where it is written, for one opened to read that the person may write. */
  onOpenElsewhere?: () => void;
  /** The version to show: the newest they may read when left out. */
  version: number | undefined;
  /** A version was picked in its list. */
  onChoose: (version: number) => void;
  teams: Team[];
  /** The names of the shared connections whose kept reads they may read, by ID. */
  connectedNames: ReadonlyMap<string, string>;
  /**
   * Its row on the shelf, when listed: its title until its text is read,
   * and who else it answers for.
   */
  listed: BrainSourceListed | undefined;
  /** A new version of it was added. */
  onChanged: (source: BrainSourceRef) => void;
  /** It was deleted. */
  onDeleted: (source: BrainSourceRef) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const producerLabel = useProducerLabel();
  // Read by its producer and id: the address gives the same source anew
  // on every render, which is no reason to read it again.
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
  // The inspector, closed until asked for from the "…".
  const [details, setDetails] = useState(false);
  const uploads = useUploadSection(source, {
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
  const connectionId = connectionOfSource(source);
  const listedVersions =
    versions.state === "ready" ? versions.data.versions : [];
  // Its name as its card says it, so the tab names the file opened (its
  // format with it); else the first line of the version read.
  const title = sourceTitleOf({
    listed,
    read,
    untitled: t`No first line`,
    producer: producerLabel(source.producer),
  });
  const system =
    connectionId === undefined ? undefined : connectedNames.get(connectionId);
  const format = sourceFormat({
    title,
    system,
    origin: originOf[source.producer],
  });
  const added =
    read === undefined ? undefined : (
      <AddedLine
        connectionId={connectionId}
        names={connectedNames}
        read={read}
      />
    );
  const menu = useSourceMenu(uploads, () => {
    setDetails(true);
  });
  const { scope, access } = useSourceAccess(uploads.upload, listed, teams);
  const writable = writableAt(uploads.upload, shown, newest);
  const locked = lockedOf({
    connected: connectionId !== undefined,
    system,
    upload: uploads.upload,
    older: shown !== newest,
  });
  const save = async (heading: string, body: string): Promise<boolean> => {
    const saved = answered(
      await changeIn(
        core,
        async (sources) =>
          await sources.uploadVersion(
            source.id,
            documentFileOf(heading, body, stemOf(title)),
            crypto.randomUUID()
          )
      )
    );
    if (saved) {
      toast.success(t`Saved as a new version`);
      onChanged(source);
    }
    return saved;
  };
  // A file as edited in its viewer (a spreadsheet), saved as its next version.
  const saveFile = async (file: File): Promise<boolean> => {
    const saved = answered(
      await changeIn(
        core,
        async (sources) =>
          await sources.uploadVersion(
            source.id,
            await fileOf(file),
            crypto.randomUUID()
          )
      )
    );
    if (saved) {
      toast.success(t`Saved as a new version`);
      onChanged(source);
    }
    return saved;
  };
  return (
    <SourceArtifact
      access={access}
      added={added}
      details={details}
      // A version picked starts afresh: its own text, nothing typed over it.
      key={shown}
      foot={
        // A source whose versions core refused shows only why.
        versions.state === "refused" ? undefined : (
          <>
            {versions.state === "ready" ? (
              <OlderVersions
                onMore={(page) => {
                  setVersions({
                    state: "ready",
                    data: {
                      versions: [...versions.data.versions, ...page.versions],
                      before: page.before,
                    },
                  });
                }}
                page={versions.data}
                source={source}
              />
            ) : null}
            {uploads.section}
          </>
        )
      }
      format={format}
      locked={locked}
      learned={
        read === undefined ? undefined : (
          <LearnedSection
            key={`${keyOf(source)}#${read.version}`}
            // As core read it: the same while it is shown.
            source={read.source}
            version={read.version}
          />
        )
      }
      menu={menu}
      newMenu={newMenu}
      onChoose={onChoose}
      onClose={onClose}
      onDetailsChange={setDetails}
      originalFile={read?.originalFile}
      producer={producerLabel(source.producer)}
      said={shown === undefined ? { state: "loading" } : saidOf(text)}
      {...writingOf({
        writable,
        editing,
        save,
        saveFile,
        onOpenElsewhere,
        elsewhereLabel: t`Open in Documents`,
      })}
      backLabel={backLabel}
      scope={scope}
      shown={shown}
      tab={{ id: `source:${keyOf(source)}`, kind: "source" }}
      title={title}
      unavailable={aboutOf(versions)}
      upload={source.producer === "upload"}
      versions={listedVersions}
    />
  );
};

/**
 * For an admin, in a dialog opened from the page's "…": the uploads shared
 * with a team or everyone, newest first, each by its file's name, who may
 * read it, who uploaded it and when, and when its uploader removed it,
 * never its text, with Erase for good: a shared upload only an admin
 * erases, also one of a team they aren't in, or one removed.
 */
const SharedUploads = ({ onErased }: { onErased: () => void }) => {
  const { t } = useLingui();
  const core = useCore();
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
  const busy = acting?.state === "loading";
  return (
    <>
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
            const uploaded = formatDate(upload.uploadedAt);
            const removed =
              upload.removedAt === null ? null : formatDate(upload.removedAt);
            let readBy = t`Everyone`;
            if (readers.kind === "team") {
              readBy =
                teamName === null ? t`A deleted team` : t`Team ${teamName}`;
            }
            // Named only for an admin who may read it; else told apart by
            // its team, uploader and the day it was uploaded.
            const { name } = upload;
            let shown = name ?? t`An upload`;
            if (name === null && readers.kind === "team") {
              shown = t`Team upload`;
            }
            return (
              <Fragment key={upload.source.id}>
                {index > 0 ? <ItemSeparator /> : null}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{shown}</ItemTitle>
                    <ItemDescription>
                      <span {...stylex.props(styles.facts)}>
                        <Badge size="sm" variant="outline">
                          {readBy}
                        </Badge>
                        <span>
                          <Trans>
                            Uploaded by {uploaderName} · {uploaded}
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
                          disabled={busy}
                          size="sm"
                          variant="ghost"
                        >
                          <Icon icon={TrashIcon} />
                          {t({ message: "Erase", context: "an upload" })}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t`Erase this upload for good?`}</AlertDialogTitle>
                          <AlertDialogDescription>
                            {t`Every version of it is erased from the Brain for everyone who could read it. This can't be undone. What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.`}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel />
                          <AlertDialogAction
                            // It closes at once; what goes wrong shows under the list.
                            onClick={() => {
                              setActing({ state: "loading" });
                              void (async () => {
                                const answer = await changeIn(
                                  core,
                                  async (sources) => {
                                    await sources.deleteUpload(
                                      upload.source.id
                                    );
                                  }
                                );
                                evictBinaryPrefix(upload.source.id);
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
          disabled={more?.state === "loading"}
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
    </>
  );
};

/**
 * The page's "…", for an admin: Manage shared uploads, in a dialog that
 * reads them afresh each time it opens.
 */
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

/** The producers that wrote the company's foundation in onboarding, whose mark never names them. */
const foundationProducers: ReadonlySet<BrainSourceProducer> = new Set([
  "claim",
  "drawing",
  "opinion",
  "kickoff",
  "roster",
]);

/** The connected systems a shelf's cards name: each one's name, and those whose sync needs attention. */
interface Channels {
  names: ReadonlyMap<string, string>;
  attention: ReadonlySet<string>;
}

/**
 * One source of a shelf as a card: its kind and channel, first line, what
 * added it, when it was last read, its versions, when it was added and who
 * else it answers for; amber, with how it stands, when the connection it is
 * synced from needs attention.
 */
const ShelfCard = ({
  listed,
  scoped,
  channels,
  onOpen,
}: {
  listed: BrainSourceListed;
  /** Whether to say who else it answers for. */
  scoped: boolean;
  channels: Channels;
  onOpen: () => void;
}) => {
  const { t } = useLingui();
  const producerLabel = useProducerLabel();
  const scopeLabel = useScopeLabel();
  const { source, scope, versions } = listed;
  const lastRead =
    listed.readAt === undefined ? undefined : formatDate(listed.readAt);
  const connectionId =
    scope.kind === "synced" ? scope.connectionId : connectionOfSource(source);
  const channel =
    connectionId === undefined ? undefined : channels.names.get(connectionId);
  // Where it came from, by name, on its sheet: the connected system it
  // came through, or what wrote the company's foundation (whose mark is
  // one for all of it). A file's or a chat's own mark says it already.
  const origin =
    channel ??
    (foundationProducers.has(source.producer)
      ? producerLabel(source.producer)
      : undefined);
  const title = listed.firstLine === "" ? t`No first line` : listed.firstLine;
  const attention =
    scope.kind === "synced" && channels.attention.has(scope.connectionId)
      ? t({
          message: "Needs attention",
          context: "a connection whose sync stopped",
        })
      : undefined;
  const open = () => {
    onOpen();
  };
  const format = sourceFormat({
    title,
    system: channel,
    origin: originOf[source.producer],
  });
  // The viewer of its kind of file, loaded as the card is come to.
  const viewerKind = viewerKindOfFormat(format.id);
  return (
    <SourceCard
      actions={[
        { label: t({ message: "Open", context: "a source" }), onSelect: open },
        ...(versions > 1 ? [{ label: t`View versions`, onSelect: open }] : []),
      ]}
      attention={attention}
      format={format}
      id={keyOf(source)}
      lines={[
        ...(origin === undefined ? [] : [origin]),
        ...(lastRead === undefined ? [] : [t`Last read ${lastRead}`]),
        ...(versions > 1
          ? [t`${plural(versions, { one: "# version", other: "# versions" })}`]
          : []),
      ]}
      meta={[formatDate(listed.addedAt), scoped ? scopeLabel(scope) : undefined]
        .filter(given)
        .join(" · ")}
      onPreload={
        viewerKind === undefined
          ? undefined
          : () => {
              preloadViewer(viewerKind);
            }
      }
      open={{ onOpen: open }}
      personal={scope.kind === "own"}
      title={title}
    />
  );
};

/** How a connection's sync stands, in plain words, and what to do when it stopped. */
const SyncLine = ({ sync }: { sync: BrainSyncStatus }) => {
  const { attention, items, state, syncedAt } = sync;
  if (attention === "reconnect") {
    return (
      <Trans>
        Grasp can’t read this connection any more. Connect it again to pick up
        where it stopped.
      </Trans>
    );
  }
  if (attention === "service_off") {
    return (
      <Trans>
        This service isn’t switched on for Grasp yet, so nothing new is read.
        Contact Grasp support.
      </Trans>
    );
  }
  if (attention === "org_blocked") {
    return (
      <Trans>
        Your company’s settings for this service don’t allow Grasp to read it.
        Ask whoever manages it at your company to allow Grasp.
      </Trans>
    );
  }
  if (state === "listing") {
    return (
      <Plural
        one="Reading it for the first time: # item so far"
        other="Reading it for the first time: # items so far"
        value={items}
      />
    );
  }
  if (syncedAt === null) {
    return <Trans>Waiting for its first read.</Trans>;
  }
  const synced = formatDate(syncedAt);
  return (
    <span {...stylex.props(styles.facts)}>
      <span>
        <Trans>Synced {synced}</Trans>
      </span>
      <span>
        <Plural one="# item" other="# items" value={items} />
      </span>
    </span>
  );
};

/**
 * The connected systems the Brain syncs that a shelf holds, each with how
 * its sync stands: all of them on All, the person's own on Only you, the
 * shared ones on Company. None on Teams: a shared connection's files are
 * read by whoever may read them where they live, not by a team of Grasp's.
 */
const SyncChannels = ({
  shelf,
  syncs,
}: {
  shelf: Shelf;
  syncs: BrainSyncStatus[] | null;
}) => {
  const { t } = useLingui();
  const heading = useId();
  if (shelf === "teams") {
    return null;
  }
  if (syncs === null) {
    return (
      <ErrorText>
        {t`Couldn’t read how your connections sync. Reload the page to try again.`}
      </ErrorText>
    );
  }
  const shown = syncs.filter(
    ({ own }) => shelf === "all" || (shelf === "own") === own
  );
  if (shown.length === 0) {
    return null;
  }
  const title = {
    all: t`Connected systems`,
    company: t`Shared connections`,
    own: t`Your connections`,
  }[shelf];
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        {title}
      </Heading>
      <ItemGroup>
        {shown.map((sync, index) => (
          <Fragment key={sync.connectionId}>
            {index > 0 ? <ItemSeparator /> : null}
            <Item size="xs">
              <ConnectionMark name={sync.name} />
              <ItemContent>
                <ItemTitle>
                  {sync.account === null
                    ? sync.name
                    : `${sync.name} (${sync.account})`}
                </ItemTitle>
                <ItemDescription>
                  <SyncLine sync={sync} />
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {sync.attention === null ? null : (
                  <Badge size="sm" variant="warning">
                    <Trans context="a connection whose sync stopped">
                      Needs attention
                    </Trans>
                  </Badge>
                )}
                {sync.attention === "reconnect" ? (
                  <Button asChild size="sm" variant="outline">
                    <Link to="/connectors">
                      <Trans>Connect again</Trans>
                    </Link>
                  </Button>
                ) : null}
                {shelf === "all" && sync.own ? (
                  <Badge size="sm" variant="outline">
                    {t({
                      message: "Only you",
                      context: "a source nobody else may read",
                    })}
                  </Badge>
                ) : null}
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
    </section>
  );
};

/** What a shelf holds, in a sentence under the tabs. */
const ShelfLede = ({ shelf }: { shelf: Shelf }) => {
  const lede = {
    all: (
      <Trans>
        Everything the Brain may answer with for you, each marked with who else
        it answers for.
      </Trans>
    ),
    company: (
      <Trans>
        The Brain answers with these for everyone in the company. A file synced
        from a shared connection is read by whoever may read it where it lives.
      </Trans>
    ),
    teams: (
      <Trans>
        The Brain answers with these only for a team’s members. You see the
        teams you’re in.
      </Trans>
    ),
    own: <Trans>Only you. Nobody else sees these, admins included.</Trans>,
  }[shelf];
  return (
    <Text color="muted" size="sm">
      {lede}
    </Text>
  );
};

/** A shelf with nothing on it: what it would hold, and how to put something there. */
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
    company: {
      title: <Trans>Nothing is shared with everyone yet</Trans>,
      description: (
        <Trans>
          Upload a file for everyone, or ask an admin to share a connection with
          the company.
        </Trans>
      ),
    },
    teams: {
      title: <Trans>Nothing is shared with your teams yet</Trans>,
      description: (
        <Trans>
          Upload a file for a team you’re in, and the Brain answers with it for
          its members.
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
        <EmptyTitle level={2}>{words.title}</EmptyTitle>
        <EmptyDescription>{words.description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
};

/** A read of a shelf's list, with the shelf and the listing it is of. */
interface ShelfRead {
  key: string;
  read: Read<BrainSourcePage>;
}

/**
 * A shelf's sources as core lists them for it (`shelfFilter`), read from
 * the start for each shelf and each `listing`, and its next page on
 * asking: a page that answers once the shelf was read again (an upload,
 * a delete, another shelf) belongs to the list before it, and is dropped.
 */
const useShelf = (shelf: Shelf, listing: number) => {
  const core = useCore();
  const shelfKey = `${shelf}#${listing}`;
  const [listed, setListed] = useState<ShelfRead>();
  const [more, setMore] = useState<ShelfRead>();
  useEffect(() => {
    let left = false;
    const key = `${shelf}#${listing}`;
    const asked = shelfFilter[shelf];
    const read = async (): Promise<void> => {
      const answer = await readFrom(core, async (kept) =>
        asked === undefined ? await kept.list() : await kept.list(null, asked)
      );
      if (!left) {
        setListed({ key, read: answer });
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core, shelf, listing]);
  const current: Read<BrainSourcePage> =
    listed?.key === shelfKey ? listed.read : { state: "loading" };
  const loadMore = (next: BrainSourcesAfter) => {
    const key = shelfKey;
    const filter = shelfFilter[shelf];
    setMore({ key, read: { state: "loading" } });
    void (async () => {
      const answer = await readFrom(core, async (read) =>
        filter === undefined
          ? await read.list(next)
          : await read.list(next, filter)
      );
      setMore((before) =>
        before?.key === key && answer.state === "refused"
          ? { key, read: answer }
          : undefined
      );
      if (answer.state !== "ready") {
        return;
      }
      setListed((before) =>
        before?.key === key && before.read.state === "ready"
          ? {
              key,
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
    more: more?.key === shelfKey ? more.read : undefined,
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

/** What wrote each kind of the Brain's own sources, for the mark on its card. */
const ownOrigin: Readonly<Record<BrainSource["kind"], SourceOrigin>> = {
  interview: "interview",
  chat: "chat",
  document: "document",
  import: "directory",
  runLog: "run",
};

/** One of the Brain's own sources as a card, which opens its own page. */
const OwnSourceCard = ({ source }: { source: BrainSource }) => {
  const { t } = useLingui();
  const origin = [source.who, source.how].filter(given).join(" · ");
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
      lines={origin === "" ? [] : [origin]}
      meta={formatDay(source.date)}
      open={{ noteId: source.id }}
      title={source.title}
    />
  );
};

/** On Teams, the person's teams to narrow it to one: none for a person in one team or none. */
const TeamPicker = ({
  teams,
  team,
  onTeam,
}: {
  teams: Team[];
  team: string | undefined;
  onTeam: (team: string | undefined) => void;
}) => {
  const { t } = useLingui();
  if (teams.length < 2) {
    return null;
  }
  return (
    <ToggleGroup
      aria-label={t`Team`}
      onValueChange={([value]) => {
        // Pressing the team picked again keeps it.
        if (value !== undefined) {
          onTeam(value === "all" ? undefined : value);
        }
      }}
      size="sm"
      value={[team ?? "all"]}
    >
      <ToggleGroupItem value="all">
        <Trans>All teams</Trans>
      </ToggleGroupItem>
      {teams.map(({ id, name }) => (
        <ToggleGroupItem key={id} value={id}>
          {name}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** On Company, what agents read through the shared connections the person may read, or why not. */
const CompanyReads = ({
  connected,
}: {
  connected: Read<BrainConnectedSource[]>;
}) => {
  if (connected.state === "refused") {
    return <ErrorText>{connected.message}</ErrorText>;
  }
  return (
    <SharedConnectionReads
      connected={connected.state === "ready" ? connected.data : []}
    />
  );
};

/** A shelf's rows, newest first, and its Show more while core has more. */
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
    <div {...stylex.props(styles.listed)}>
      {rows.length === 0 ? null : (
        <section aria-labelledby={heading} {...stylex.props(styles.section)}>
          <Heading id={heading} level={2} size="2xs">
            <Trans>Sources you may read</Trans>
          </Heading>
          <SourceCardGrid
            cards={rows.map(({ key, row }) => ({ key, card: row }))}
          />
        </section>
      )}
      {more?.state === "refused" ? <ErrorText>{more.message}</ErrorText> : null}
      {next === null ? null : (
        <Button
          disabled={more?.state === "loading"}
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

/** The shelves, as the tabs name them. */
const ShelfTabs = () => {
  const { t } = useLingui();
  return (
    <TabsList aria-label={t`Who the Brain answers for`} variant="line">
      <TabsTrigger value="all">
        <Trans context="every source the person may read">All</Trans>
      </TabsTrigger>
      <TabsTrigger value="company">
        <Trans context="sources everyone in the company may read">
          Company
        </Trans>
      </TabsTrigger>
      <TabsTrigger value="teams">
        <Trans context="sources a team of the person's may read">Teams</Trans>
      </TabsTrigger>
      <TabsTrigger value="own">
        {t({ message: "Only you", context: "a source nobody else may read" })}
      </TabsTrigger>
    </TabsList>
  );
};

/** Whether a row on `shelf` says who else its source answers for: where the shelf holds more than one kind of reader. */
const scopedOn = (
  shelf: Shelf,
  team: string | undefined,
  scope: BrainSourceScope
): boolean =>
  shelf === "all" ||
  (shelf === "teams" && team === undefined) ||
  scope.kind === "synced";

/**
 * The page's head: Import files, and for an admin the page's "…". A new
 * document is written in Documents, where files are made and changed.
 */
const SourcesActions = ({
  admin,
  listing,
  teams,
  importing,
  onImportingChange,
  onUploaded,
  onErased,
}: {
  admin: boolean;
  listing: number;
  teams: Team[];
  importing: Importing;
  onImportingChange: (importing: Importing) => void;
  onUploaded: (source: BrainSourceRef, done: boolean) => void;
  onErased: () => void;
}) => (
  <>
    <UploadDialog
      importing={importing}
      onImportingChange={onImportingChange}
      onUploaded={onUploaded}
      teams={teams}
    />
    {admin ? <SourcesMore listing={listing} onErased={onErased} /> : null}
  </>
);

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
        const files = [...event.dataTransfer.files];
        if (files.length > 0) {
          onFiles(files);
        }
      },
    },
  };
};

/**
 * Adds a new file as an upload for the readers chosen, true once added:
 * says `created`, and tells `onCreated` the source it became.
 */
const useAddNewFile = (onCreated: (source: BrainSourceRef) => void) => {
  const core = useCore();
  return async (
    file: { name: string; bytes: Uint8Array },
    readers: BrainUploadReaders,
    created: string
  ): Promise<boolean> => {
    const answer = await changeIn(
      core,
      async (sources) =>
        await sources.upload(file, readers, crypto.randomUUID())
    );
    if (!answered(answer) || answer.state !== "ready") {
      return false;
    }
    toast.success(created);
    onCreated(answer.data.source);
    return true;
  };
};

/**
 * `+`'s new files: a document, as a Markdown upload for the readers
 * chosen; a spreadsheet, an empty Excel workbook only the person reads
 * until they share it, opened to be written in place.
 */
export const useCreateNew = (onCreated: (source: BrainSourceRef) => void) => {
  const { t } = useLingui();
  const add = useAddNewFile(onCreated);
  return {
    document: async (
      heading: string,
      body: string,
      readers: BrainUploadReaders
    ): Promise<boolean> =>
      await add(
        documentFileOf(heading, body, t`Untitled document`),
        readers,
        t`Document created`
      ),
    spreadsheet: async () => {
      const file = await blankWorkbookOf(
        t`Untitled spreadsheet`,
        t({ message: "Sheet1", context: "a new workbook's first sheet" })
      );
      if (file === undefined) {
        toast.error(
          t`Grasp couldn't write this spreadsheet. Try again in a moment.`
        );
        return;
      }
      await add(file, { kind: "me" }, t`Spreadsheet created`);
    },
  };
};

/**
 * The Brain's sources page, a shelf per who a source answers for (All,
 * Company, Teams, Only you), as the Skills and Memories pages are: Upload
 * and search in its head; on each shelf, the connected systems it holds
 * with how their sync stands, then its sources, newest first, a page at a
 * time; one opened in the Artifact workspace in their place, at the version
 * the address names. The person's own export sits at the foot of Only you, and an
 * admin erases shared uploads from the page's "…".
 */
export const SourcesPage = ({
  sources,
  syncs,
  teams,
  admin,
  view,
  onView,
}: {
  /** The Brain's own sources, as `brain.read` gave them: on All alone. */
  sources: BrainSource[];
  /** How each connection the person may see syncs: null when it couldn't be read. */
  syncs: BrainSyncStatus[] | null;
  /** The teams the person is in, whom they may upload for. */
  teams: Team[];
  /** Whether they are an admin, who erases shared uploads. */
  admin: boolean;
  /** What the address shows. */
  view: SourcesView;
  /** Shows another shelf, or opens or closes a source. */
  onView: (view: SourcesView) => void;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { shelf, team, open: opened } = view;
  // What the address shows now, for an action that finishes later: the
  // person may have opened another source or shelf meanwhile, which stays.
  const shownNow = useRef(view);
  useEffect(() => {
    shownNow.current = view;
  }, [view]);
  // Each change to the sources counts, so the shelf and the shared
  // uploads read them again, and a page asked for before is dropped.
  const [listing, setListing] = useState(0);
  // Each change to the source open counts, so its reader reads it afresh.
  const [opening, setOpening] = useState(0);
  const { current, more, loadMore } = useShelf(shelf, listing);
  const [importing, setImporting] = useState<Importing>({
    open: false,
    files: [],
  });
  const drop = useFileDrop((files) => {
    setImporting({ open: true, files });
  });
  const connected = useConnected();
  const relist = () => {
    setListing((before) => before + 1);
  };
  const connectedNames: ReadonlyMap<string, string> = new Map(
    (connected.state === "ready" ? connected.data : []).map(
      ({ connectionId, name }) => [connectionId, name]
    )
  );
  // The connected systems a card names, and those whose sync needs attention.
  const channels: Channels = {
    names: new Map([
      ...connectedNames,
      ...(syncs ?? []).map(
        ({ connectionId, name }) => [connectionId, name] as const
      ),
    ]),
    attention: new Set(
      (syncs ?? []).flatMap(({ connectionId, attention }) =>
        attention === null ? [] : [connectionId]
      )
    ),
  };
  /** The shelf and team shown now, without a source open. */
  const shelfNow = (): SourcesView => {
    const now = shownNow.current;
    return {
      shelf: now.shelf,
      ...(now.team === undefined ? {} : { team: now.team }),
    };
  };
  const open = (source: BrainSourceRef, version?: number) => {
    onView({
      ...shelfNow(),
      open: version === undefined ? { source } : { source, version },
    });
  };
  const close = () => {
    onView(shelfNow());
  };
  /** Whether `source` is the one open now. */
  const openNow = (source: BrainSourceRef): boolean => {
    const now = shownNow.current.open;
    return now !== undefined && sameSource(now.source, source);
  };
  // What an action on `source` changed, once it finished: the shelf reads
  // again, and the source, if it is still the one open, shows afresh at
  // its newest version.
  const changed = (source: BrainSourceRef) => {
    relist();
    if (openNow(source)) {
      setOpening((before) => before + 1);
      open(source);
    }
  };
  const deleted = (source: BrainSourceRef) => {
    relist();
    if (openNow(source)) {
      close();
    }
  };
  const kept: BrainSourceListed[] =
    current.state === "ready" ? current.data.sources : [];
  const next = current.state === "ready" ? current.data.next : null;
  const titleOf = (source: BrainSourceRef): string | undefined =>
    kept.find((each) => sameSource(each.source, source))?.firstLine;
  // Newest first, whoever added them. The Brain's own sources sit on All
  // alone (who reads each isn't a shelf's), and wait, older than the last
  // kept one given, while core has older ones to give, so the shelf stays
  // newest first as "Show more" adds them. A source taken out of the
  // brain is no longer one.
  const rows = [
    ...(shelf === "all" ? sources : [])
      .filter((source) => source.removedAt === undefined)
      .map((source) => ({
        at: source.date,
        key: `note:${source.id}`,
        row: <OwnSourceCard source={source} />,
      })),
    ...kept
      .filter((each) => onShelf(shelf, each.scope, team))
      .map((each) => ({
        at: each.addedAt,
        key: keyOf(each.source),
        row: (
          <ShelfCard
            channels={channels}
            listed={each}
            onOpen={() => {
              open(each.source);
            }}
            scoped={scopedOn(shelf, team, each.scope)}
          />
        ),
      })),
  ]
    .filter(({ at }) => next === null || at >= next.addedAt)
    .toSorted((a, b) => Number(a.at < b.at) - Number(a.at > b.at));
  const empty = current.state === "ready" && rows.length === 0 && next === null;
  // A source open takes the whole page.
  const away = opened !== undefined;
  const listShown = current.state !== "loading" && !empty;

  const shelfBody = (
    <div {...stylex.props(styles.stack)}>
      <ShelfLede shelf={shelf} />
      {shelf === "teams" ? (
        <TeamPicker
          onTeam={(picked) => {
            onView({
              shelf,
              ...(picked === undefined ? {} : { team: picked }),
            });
          }}
          team={team}
          teams={teams}
        />
      ) : null}
      <SyncChannels shelf={shelf} syncs={syncs} />
      {shelf === "company" ? <CompanyReads connected={connected} /> : null}
      {current.state === "refused" ? (
        <ErrorText>{current.message}</ErrorText>
      ) : null}
      {empty ? <ShelfEmpty shelf={shelf} /> : null}
      {listShown ? (
        <ShelfList more={more} next={next} onMore={loadMore} rows={rows} />
      ) : null}
      {shelf === "own" ? <OwnExportSection /> : null}
    </div>
  );

  return (
    <>
      {/* A source open takes the whole page, in the Artifact workspace, to
          read: Sources is where everything is seen and read, and files are
          made and written in Documents, so one the person may write opens
          there from its bar. Back and its × close it onto the shelf as it
          was left, its search and place kept. */}
      {opened === undefined ? null : (
        <SourcePanel
          backLabel={t`Back to sources`}
          connectedNames={connectedNames}
          editing={false}
          key={`${keyOf(opened.source)}#${opening}`}
          listed={kept.find((each) => sameSource(each.source, opened.source))}
          onOpenElsewhere={() => {
            void navigate({
              to: "/documents",
              search: { id: opened.source.id },
            });
          }}
          onChanged={changed}
          onChoose={(version) => {
            open(opened.source, version);
          }}
          onClose={close}
          onDeleted={deleted}
          source={opened.source}
          teams={teams}
          version={opened.version}
        />
      )}
      {/* A page of the brain: full width inside the Brain body (matching
          /apps). Files dropped anywhere on it open Import files with them. */}
      <div
        hidden={away}
        {...drop.handlers}
        {...stylex.props(styles.dropArea, away && styles.gone)}
      >
        <DropVeil shown={drop.over} />
        <div {...stylex.props(styles.pane)}>
          <PageHeader
            actions={
              <SourcesActions
                admin={admin}
                importing={importing}
                listing={listing}
                onImportingChange={setImporting}
                onErased={relist}
                onUploaded={(source, done) => {
                  relist();
                  if (done) {
                    open(source);
                  }
                }}
                teams={teams}
              />
            }
            description={
              <Trans>Who the Brain may answer with each source for.</Trans>
            }
            title={<Trans context="the Brain's sources page">Sources</Trans>}
          />
          <div {...stylex.props(styles.stack)}>
            <Search onOpen={open} titleOf={titleOf} />
            <Tabs
              onValueChange={(value) => {
                const chosen = shelves.find((each) => each === value);
                if (chosen !== undefined) {
                  onView({ shelf: chosen });
                }
              }}
              value={shelf}
            >
              <ShelfTabs />
              {shelves.map((each) => (
                <TabsContent key={each} value={each}>
                  {each === shelf ? shelfBody : null}
                </TabsContent>
              ))}
            </Tabs>
          </div>
        </div>
      </div>
    </>
  );
};
