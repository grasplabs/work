import {
  firstLineOf,
  brainQuestionMaxLength,
} from "@grasp-os/shared/brain-sources";
import type {
  BrainSearchPack,
  BrainSharedUploadsAfter,
  BrainSharedWithMePage,
  BrainSourcePage,
  BrainSourceRef,
  BrainSourcesAfter,
  BrainUploadMaker,
} from "@grasp-os/shared/brain-sources";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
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
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import {
  FileDocIcon,
  FileIcon,
  FilePdfIcon,
  FilePenIcon,
  Icon,
  ImageIcon,
  PlusIcon,
  SearchIcon,
  SheetIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

import { NewSourceDocument } from "../brain/source-artifact.tsx";
import { sourceFormat } from "../brain/source-card/source-mark.tsx";
import {
  SourcePanel,
  keyOf,
  readFrom,
  useCreateNew,
  useScopeLabel,
} from "../brain/sources-page.tsx";
import type { Read } from "../brain/sources-page.tsx";
import { ErrorText } from "../error-text.tsx";
import {
  formatDate,
  formatDateTime,
  formatDayMonth,
  formatTime,
} from "../format.ts";
import { useCore } from "../use-core.ts";
import type { DocumentsShelf, DocumentsView } from "./documents-view.ts";

// Documents: where people make, write and find their working files,
// beside the Brain, which is where they see what the company knows and
// what AI uses. A document is an upload of the Brain's, read by exactly
// whom its readers say: this page reads the uploads the person may read
// (`list`, newest first), finds among them (`search`, which is recall
// itself for that person), and makes new ones through the same upload
// as Brain › Sources imports one. New → Document opens a blank page with
// the cursor in its title; New → Spreadsheet makes an empty workbook only
// they read and opens it, its first cell chosen. A document opens in the
// Artifact workspace, written in place by whoever may write it. Under
// the search, two lists, each its own address: Recent, what changed
// last, and Shared with me, what others shared with them (core's
// `sharedWithMe`), a line each with who may read it, who made it and
// when. Folders and pins come once they are real (build-plan.md,
// outside the repo).

const styles = stylex.create({
  // The page's own pane that scrolls, round its column.
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // One calm column: the head, the search, then the shelf.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    width: "100%",
    maxWidth: "56rem",
    marginInline: "auto",
    boxSizing: "border-box",
    paddingInline: space["6"],
    paddingTop: space["7"],
    paddingBottom: space["24"],
  },
  section: { display: "flex", flexDirection: "column", gap: space["2"] },
  shelf: { display: "flex", flexDirection: "column", gap: space["3"] },
  start: { alignSelf: "flex-start" },
  gone: { display: "none" },
  // A list of documents: lines on hairlines, nothing round them.
  lines: { listStyle: "none", margin: 0, padding: 0 },
  lineItem: {
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  // One line: name, who may read it, who made it, when; narrow, the name
  // and when alone. Its quiet words turn ink while a pointer is on it.
  line: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) 9rem 9rem 6.5rem",
      [media.maxMd]: "minmax(0, 1fr) auto",
    },
    alignItems: "center",
    columnGap: space["4"],
    minHeight: "3rem",
    color: {
      default: colors.mutedForeground,
      [media.hover]: {
        default: colors.mutedForeground,
        ":hover": colors.foreground,
      },
    },
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textDecorationLine: "none",
    transitionProperty: "color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
    outlineOffset: space["1"],
  },
  name: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  mark: { display: "flex", flexShrink: 0, color: colors.mutedForeground },
  cut: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  wide: { display: { default: "block", [media.maxMd]: "none" } },
  when: {
    textAlign: "end",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
});

/** A team the person is in, whom a new document may be for. */
interface Team {
  id: string;
  name: string;
}

/** Only what makes a document of the page's: an upload, a file someone made or added. */
const documentsOnly = { producers: ["upload"] } as const;

/** A document's name as a row shows it: its file's name without the kind its mark says. */
const nameOf = (firstLine: string): string =>
  firstLine.replace(/\.(?:md|markdown|txt|docx|xlsx|xls|csv|pptx|pdf)$/iu, "");

/**
 * The icon of each kind of file a document may be, in the row's muted ink
 * rather than its maker's coloured mark, so a list of them stays calm.
 */
const kindIcons: Readonly<Record<string, IconData>> = {
  markdown: FileDocIcon,
  text: FileDocIcon,
  word: FileDocIcon,
  document: FileDocIcon,
  excel: SheetIcon,
  pdf: FilePdfIcon,
  image: ImageIcon,
};

/** The icon of a document's kind, by its file's name; any other kind a plain file. */
const markOf = (firstLine: string): IconData => {
  const { id } = sourceFormat({ title: firstLine, origin: "document" });
  return kindIcons[id] ?? FileIcon;
};

/**
 * The uploads the person may read, newest first, a page at a time: read
 * from the start for each `listing`, and the next page on asking. A page
 * that answers once they were read again (a document made meanwhile)
 * belongs to the list before it, and is dropped.
 */
const useRecent = (listing: number) => {
  const core = useCore();
  const [listed, setListed] = useState<{
    listing: number;
    read: Read<BrainSourcePage>;
  }>();
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    let left = false;
    void (async () => {
      const read = await readFrom(
        core,
        async (sources) => await sources.list(null, documentsOnly)
      );
      if (!left) {
        setListed({ listing, read });
      }
    })();
    return () => {
      left = true;
    };
  }, [core, listing]);
  const current: Read<BrainSourcePage> =
    listed?.listing === listing ? listed.read : { state: "loading" };
  const loadMore = (next: BrainSourcesAfter) => {
    setLoadingMore(true);
    void (async () => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.list(next, documentsOnly)
      );
      setLoadingMore(false);
      setListed((before) =>
        before?.listing === listing &&
        before.read.state === "ready" &&
        answer.state === "ready"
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
  return { current, loadingMore, loadMore };
};

/**
 * When a line says something changed, as of `now`: the time alone today,
 * the day and month this year, the date before.
 */
const shortWhen = (at: string, now: Date = new Date()): string => {
  const then = new Date(at);
  if (then.toDateString() === now.toDateString()) {
    return formatTime(at);
  }
  return then.getFullYear() === now.getFullYear()
    ? formatDayMonth(at)
    : formatDate(at);
};

/** When a line says something changed, short; whole on hover, and to a screen reader as the time it is. */
const When = ({ at }: { at: string }) => (
  <time dateTime={at} title={formatDateTime(at)} {...stylex.props(styles.when)}>
    {shortWhen(at)}
  </time>
);

/**
 * One document as one line: its kind and name, who may read it, who made
 * it and when, the whole line its link. Narrow, the name and when alone.
 */
const DocumentLine = ({
  id,
  fileName,
  audience,
  madeBy,
  at,
}: {
  id: string;
  /** Its file's name, as its first line says it. */
  fileName: string;
  audience: string;
  /** Who made it, as the list names them: empty where core can't say. */
  madeBy: string;
  at: string;
}) => {
  const { t } = useLingui();
  return (
    <li {...stylex.props(styles.lineItem)}>
      <Link search={{ id }} to="/documents" {...stylex.props(styles.line)}>
        <span {...stylex.props(styles.name)}>
          <span {...stylex.props(styles.mark)}>
            <Icon icon={markOf(fileName)} />
          </span>
          <span {...stylex.props(styles.cut)}>
            {fileName === "" ? t`Untitled document` : nameOf(fileName)}
          </span>
        </span>
        <span {...stylex.props(styles.cut, styles.wide)}>{audience}</span>
        <span {...stylex.props(styles.cut, styles.wide)}>{madeBy}</span>
        <When at={at} />
      </Link>
    </li>
  );
};

/** Who made a listed document, as its line names them. */
const useMadeBy = () => {
  const { t } = useLingui();
  return (madeBy: BrainUploadMaker | undefined): string => {
    if (madeBy === undefined) {
      return "";
    }
    return madeBy.kind === "you"
      ? t({
          message: "You",
          context: "who made a document: the person reading",
        })
      : madeBy.name;
  };
};

/** A list's lines, or what to say while it has none, and Show more while there is more. */
const Lines = ({
  lines,
  empty,
  more,
}: {
  lines: ReactNode[];
  empty: ReactNode;
  more: { onMore: () => void; loading: boolean } | undefined;
}) => (
  <>
    {lines.length === 0 ? (
      <Text color="muted" size="sm">
        {empty}
      </Text>
    ) : (
      <ul {...stylex.props(styles.lines)}>{lines}</ul>
    )}
    {more === undefined ? null : (
      <Button
        disabled={more.loading}
        onClick={() => {
          more.onMore();
        }}
        size="sm"
        style={styles.start}
        variant="ghost"
      >
        <Trans>Show more</Trans>
      </Button>
    )}
  </>
);

/** What changed last among the documents the person may read, newest first. */
const Recent = ({ listing }: { listing: number }) => {
  const { current, loadingMore, loadMore } = useRecent(listing);
  const scopeLabel = useScopeLabel();
  const madeByOf = useMadeBy();
  if (current.state === "loading") {
    return null;
  }
  if (current.state === "refused") {
    return <ErrorText>{current.message}</ErrorText>;
  }
  const { sources, next } = current.data;
  return (
    <Lines
      empty={
        <Trans>
          No documents yet. Start one with New, or import files in Brain ›
          Sources.
        </Trans>
      }
      lines={sources.map((listed) => (
        <DocumentLine
          at={listed.addedAt}
          audience={scopeLabel(listed.scope)}
          fileName={listed.firstLine}
          id={listed.source.id}
          key={keyOf(listed.source)}
          madeBy={madeByOf(listed.madeBy)}
        />
      ))}
      more={
        next === null
          ? undefined
          : {
              loading: loadingMore,
              onMore: () => {
                loadMore(next);
              },
            }
      }
    />
  );
};

/**
 * What others shared with the person, newest first, a page at a time:
 * read from the start for each `listing`, the next page on asking, and a
 * page that answers once they were read again dropped, as Recent does.
 */
const useSharedWithMe = (listing: number) => {
  const core = useCore();
  const [listed, setListed] = useState<{
    listing: number;
    read: Read<BrainSharedWithMePage>;
  }>();
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    let left = false;
    void (async () => {
      const read = await readFrom(
        core,
        async (sources) => await sources.sharedWithMe(null)
      );
      if (!left) {
        setListed({ listing, read });
      }
    })();
    return () => {
      left = true;
    };
  }, [core, listing]);
  const current: Read<BrainSharedWithMePage> =
    listed?.listing === listing ? listed.read : { state: "loading" };
  const loadMore = (next: BrainSharedUploadsAfter) => {
    setLoadingMore(true);
    void (async () => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.sharedWithMe(next)
      );
      setLoadingMore(false);
      setListed((before) =>
        before?.listing === listing &&
        before.read.state === "ready" &&
        answer.state === "ready"
          ? {
              listing,
              read: {
                state: "ready",
                data: {
                  uploads: [
                    ...before.read.data.uploads,
                    ...answer.data.uploads,
                  ],
                  next: answer.data.next,
                },
              },
            }
          : before
      );
    })();
  };
  return { current, loadingMore, loadMore };
};

/** The documents others shared with the person, newest first, by who made each. */
const SharedWithMe = ({ listing }: { listing: number }) => {
  const { current, loadingMore, loadMore } = useSharedWithMe(listing);
  const scopeLabel = useScopeLabel();
  if (current.state === "loading") {
    return null;
  }
  if (current.state === "refused") {
    return <ErrorText>{current.message}</ErrorText>;
  }
  const { uploads, next } = current.data;
  return (
    <Lines
      empty={<Trans>Nothing has been shared with you yet.</Trans>}
      lines={uploads.map((upload) => (
        <DocumentLine
          at={upload.uploadedAt}
          audience={scopeLabel(upload.scope)}
          fileName={upload.name}
          id={upload.source.id}
          key={keyOf(upload.source)}
          madeBy={upload.madeBy ?? ""}
        />
      ))}
      more={
        next === null
          ? undefined
          : {
              loading: loadingMore,
              onMore: () => {
                loadMore(next);
              },
            }
      }
    />
  );
};

/** Recent or Shared with me, each its own address, and the list it names. */
const Shelf = ({
  shelf,
  listing,
}: {
  shelf: DocumentsShelf;
  listing: number;
}) => {
  const { t } = useLingui();
  return (
    <section {...stylex.props(styles.shelf)}>
      <TabsNav aria-label={t`Documents`} variant="line">
        <TabsLink asChild current={shelf === "recent"}>
          <Link search={{}} to="/documents">
            {t({ message: "Recent", context: "the documents changed last" })}
          </Link>
        </TabsLink>
        <TabsLink asChild current={shelf === "shared"}>
          <Link search={{ shelf: "shared" }} to="/documents">
            {t`Shared with me`}
          </Link>
        </TabsLink>
      </TabsNav>
      {shelf === "recent" ? (
        <Recent listing={listing} />
      ) : (
        <SharedWithMe listing={listing} />
      )}
    </section>
  );
};

/** A document a search found: the version and passage it was found by. */
interface FoundDocument {
  source: BrainSourceRef;
  version: number;
  passage: string;
}

/** The documents a search found, as recall found them, each once, in its order. */
const documentsFound = (pack: BrainSearchPack): FoundDocument[] => {
  const found = new Map<string, FoundDocument>();
  for (const item of pack.items) {
    if (item.source.producer !== "upload") {
      continue;
    }
    const key = keyOf(item.source);
    if (!found.has(key)) {
      found.set(key, {
        source: item.source,
        version: item.version,
        passage: item.text,
      });
    }
  }
  return [...found.values()];
};

/**
 * The names of the documents found: the version found read once each,
 * its first line, as its row would show it. A passage is any part of a
 * document, so it never says the name.
 */
const useNames = (unnamed: readonly FoundDocument[]) => {
  const core = useCore();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  // By value: the search gives the same documents anew on every render.
  // Each as `<version> <id>`, a line each: an upload's ID is a UUID.
  const wanted = unnamed
    .map(({ source, version }) => `${version} ${source.id}`)
    .join("\n");
  useEffect(() => {
    let left = false;
    const missing = wanted === "" ? [] : wanted.split("\n");
    void (async () => {
      const read = await Promise.all(
        missing.map(async (line) => {
          const gap = line.indexOf(" ");
          const version = Number(line.slice(0, gap));
          const source: BrainSourceRef = {
            producer: "upload",
            id: line.slice(gap + 1),
          };
          const answer = await readFrom(
            core,
            async (each) => await each.read(source, version)
          );
          return answer.state === "ready" && answer.data !== null
            ? ([keyOf(source), firstLineOf(answer.data.text)] as const)
            : undefined;
        })
      );
      if (!left) {
        setNames(new Map(read.filter((each) => each !== undefined)));
      }
    })();
    return () => {
      left = true;
    };
  }, [core, wanted]);
  return names;
};

/** What a search found: each document once, by its name, with the passage it was found by. */
const Found = ({ pack }: { pack: BrainSearchPack }) => {
  const { t } = useLingui();
  const heading = useId();
  const found = documentsFound(pack);
  const names = useNames(found);
  if (found.length === 0) {
    return (
      <Text color="muted" size="sm">
        <Trans>No document you may read matched.</Trans>
      </Text>
    );
  }
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>Results</Trans>
      </Heading>
      <ItemGroup separated>
        {found.map(({ source, passage }) => {
          const name = names.get(keyOf(source)) ?? "";
          return (
            <Item asChild key={keyOf(source)} showChevron={false} size="sm">
              <Link search={{ id: source.id }} to="/documents">
                <ItemMedia>
                  <Icon icon={markOf(name)} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {name === "" ? t`Untitled document` : nameOf(name)}
                  </ItemTitle>
                  <ItemDescription>{passage}</ItemDescription>
                </ItemContent>
              </Link>
            </Item>
          );
        })}
      </ItemGroup>
      {pack.truncated ? (
        <Text color="muted" size="sm">
          <Trans>More was found than fits: these are the best of it.</Trans>
        </Text>
      ) : null}
    </section>
  );
};

/**
 * One search field over the documents the person may read: recall, as
 * that person, on Search or Enter; what it found in Recent's place until
 * the field is cleared.
 */
const useSearch = () => {
  const { t } = useLingui();
  const core = useCore();
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<Read<BrainSearchPack>>();
  const field = (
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
            await readFrom(core, async (sources) => await sources.search(asked))
          );
        })();
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Search documents`}
          maxLength={brainQuestionMaxLength}
          onValueChange={(value) => {
            setQuestion(value);
            if (value.trim() === "") {
              setResult(undefined);
            }
          }}
          placeholder={t`Search all documents`}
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
  );
  let found: ReactNode;
  if (result?.state === "refused") {
    found = <ErrorText>{result.message}</ErrorText>;
  } else if (result?.state === "ready") {
    found = <Found pack={result.data} />;
  }
  return { field, found, searching: result !== undefined };
};

/** New: a document or a spreadsheet, the page's one primary action. */
const NewMenu = ({
  onDocument,
  onSpreadsheet,
}: {
  onDocument: () => void;
  onSpreadsheet: () => void;
}) => {
  const { t } = useLingui();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Icon icon={PlusIcon} />
          {t({ message: "New", context: "make a new document" })}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem icon={FilePenIcon} onSelect={onDocument}>
          {t({ message: "Document", context: "a new document to write" })}
        </DropdownMenuItem>
        <DropdownMenuItem icon={SheetIcon} onSelect={onSpreadsheet}>
          {t({ message: "Spreadsheet", context: "a new spreadsheet to fill" })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * The Documents page: its first screen (New, the search, Recent), one
 * document open in the Artifact workspace in its place, or a new one
 * being written.
 */
export const DocumentsPage = ({
  view,
  onView,
  teams,
}: {
  view: DocumentsView;
  onView: (view: DocumentsView) => void;
  /** The teams the person is in, whom a new document may be for. */
  teams: Team[];
}) => {
  const { t } = useLingui();
  // Each document made or changed counts, so Recent reads them again.
  const [listing, setListing] = useState(0);
  const relist = () => {
    setListing((before) => before + 1);
  };
  const search = useSearch();
  // The shelf last shown, which closing a document goes back to.
  const [shelf, setShelf] = useState<DocumentsShelf>(
    view.kind === "home" ? view.shelf : "recent"
  );
  if (view.kind === "home" && view.shelf !== shelf) {
    setShelf(view.shelf);
  }
  const home = () => {
    onView({ kind: "home", shelf });
  };
  const create = useCreateNew((source) => {
    relist();
    onView({ kind: "open", id: source.id });
  });
  const startDocument = () => {
    onView({ kind: "new" });
  };
  const startSpreadsheet = () => {
    void create.spreadsheet();
  };
  // `+` in an open file's bar: the same New as the page's.
  const newMenu: DropdownMenuMoreItem[] = [
    {
      label: t({ message: "New document", context: "make a new document" }),
      icon: FilePenIcon,
      onSelect: startDocument,
    },
    {
      label: t({
        message: "New spreadsheet",
        context: "make a new spreadsheet",
      }),
      icon: SheetIcon,
      onSelect: startSpreadsheet,
    },
  ];
  const backLabel = t`Back to documents`;
  return (
    <>
      {view.kind === "new" ? (
        <NewSourceDocument
          backLabel={backLabel}
          create={create.document}
          newMenu={newMenu}
          onClose={home}
          teams={teams}
        />
      ) : null}
      {view.kind === "open" ? (
        <SourcePanel
          backLabel={backLabel}
          connectedNames={new Map()}
          editing
          key={`${view.id}#${listing}`}
          listed={undefined}
          newMenu={newMenu}
          onChanged={(source) => {
            relist();
            onView({ kind: "open", id: source.id });
          }}
          onChoose={(version) => {
            onView({ kind: "open", id: view.id, version });
          }}
          onClose={home}
          onDeleted={() => {
            relist();
            home();
          }}
          source={{ producer: "upload", id: view.id }}
          teams={teams}
          version={view.version}
        />
      ) : null}
      <div
        hidden={view.kind !== "home"}
        {...stylex.props(styles.pane, view.kind !== "home" && styles.gone)}
      >
        <div {...stylex.props(styles.page)}>
          <PageHeader
            actions={
              <NewMenu
                onDocument={startDocument}
                onSpreadsheet={startSpreadsheet}
              />
            }
            title={<Trans>Documents</Trans>}
          />
          {search.field}
          {search.searching ? (
            search.found
          ) : (
            <Shelf listing={listing} shelf={shelf} />
          )}
        </div>
      </div>
    </>
  );
};
