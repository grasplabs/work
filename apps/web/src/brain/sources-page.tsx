import type { Connection, Source as BrainSource } from "@grasp-os/shared/brain";
import type {
  BrainConnectedSource,
  BrainSourceListed,
  BrainSourcePage,
  BrainSourceProducer,
  BrainSourceRef,
  BrainSourcesAfter,
} from "@grasp-os/shared/brain-sources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Icon, UploadIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, ReactNode } from "react";

import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDate, formatDay } from "../format.ts";
import { PagePanel } from "../frame/page-panel.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { EmptySoul } from "../souls/empty-soul.tsx";
import { brainStyles } from "./brain-styles.ts";
import { given } from "./brain.ts";
import {
  ConnectionFeeds,
  SharedConnectionReads,
  connectionOfSource,
} from "./connection-feeds.tsx";
import { OwnExportSection } from "./own-export.tsx";
import { PageSkeletonCards } from "./page-skeletons.tsx";
import { useProducerLabel } from "./producer-label.ts";
import { SourcesMore } from "./shared-uploads.tsx";
import { SourcesHead } from "./shelf-head.tsx";
import { shelfStyles } from "./shelf-parts.tsx";
import { keyOf, readFrom } from "./source-calls.ts";
import type { Read } from "./source-calls.ts";
import { SourceCard, SourceCardGrid } from "./source-card/source-card.tsx";
import { sourceFormat } from "./source-card/source-mark.tsx";
import type { SourceOrigin } from "./source-card/source-mark.tsx";
import { SourcePanel } from "./source-inspector.tsx";
import { SearchBox, SearchPart, useSearch } from "./source-search.tsx";
import { UploadDialog } from "./source-upload.tsx";
import type { Importing } from "./source-upload.tsx";
import { onShelf } from "./sources-view.ts";
import type { Shelf, SourcesView } from "./sources-view.ts";
import { droppedFiles } from "./upload-files-dialog.tsx";
import type { UploadTeam } from "./upload-files-dialog.tsx";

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
//
// The shelf and its page are here; search (source-search.tsx), the inspector
// (source-inspector.tsx), uploads (source-upload.tsx, shared-uploads.tsx) and
// the connections (connection-feeds.tsx) each have a file of their own.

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
  list: { display: "flex", flexDirection: "column", gap: space["3"] },
  start: { alignSelf: "flex-start" },
  // The shelf's cards, or a search's answer in their place.
  listed: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
});

/** The same source, by its producer and id. */
const sameSource = (one: BrainSourceRef, other: BrainSourceRef): boolean =>
  one.producer === other.producer && one.id === other.id;

/** Files over the shelf: says they are imported into Sources when dropped. */
const DropVeil = ({ shown }: { shown: boolean }) =>
  shown ? (
    <div aria-hidden="true" {...stylex.props(styles.veil, fadeIn)}>
      <Icon icon={UploadIcon} />
      <Trans>Drop files to import into Sources</Trans>
    </div>
  ) : null;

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
  record: "foundation",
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
    saved: {
      title: <Trans>No saved results</Trans>,
      description: (
        <Trans>
          Choose Save privately on a workflow result to find it here.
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
        <EmptySoul mood="nothing" />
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
    { value: "saved", label: t`Saved results` },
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
const useKept = (revision: number, savedOnly: boolean) => {
  const listing = `${revision}:${savedOnly}`;
  const core = useCore();
  const [listed, setListed] = useState<{
    listing: string;
    read: Read<BrainSourcePage>;
    more?: Read<BrainSourcePage>;
  }>();
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (kept) => await kept.list(undefined, savedOnly)
      );
      if (!left) {
        setListed({ listing, read: answer });
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core, listing, savedOnly]);
  const current: Read<BrainSourcePage> =
    listed?.listing === listing ? listed.read : { state: "loading" };
  const loadMore = (next: BrainSourcesAfter) => {
    if (listed === undefined || listed.read.state !== "ready") {
      return;
    }
    // A round trip through another shelf can return to the same URL.
    // Only the request that still owns this page may extend it or finish it.
    const pending = { ...listed, more: { state: "loading" as const } };
    setListed(pending);
    void (async () => {
      const answer = await readFrom(
        core,
        async (read) => await read.list(next, savedOnly)
      );
      setListed((before) => {
        if (before !== pending || before.read.state !== "ready") {
          return before;
        }
        if (answer.state !== "ready") {
          return { ...before, more: answer };
        }
        return {
          listing,
          read: {
            state: "ready",
            data: {
              sources: [...before.read.data.sources, ...answer.data.sources],
              next: answer.data.next,
            },
          },
        };
      });
    })();
  };
  return {
    current,
    more: listed?.listing === listing ? listed.more : undefined,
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

const ShelfFoot = ({
  shelf,
  connected,
  connections,
}: {
  shelf: Shelf;
  connected: Read<BrainConnectedSource[]>;
  connections: Connection[];
}) => {
  if (shelf === "own") {
    return <OwnExportSection />;
  }
  if (shelf === "saved") {
    return null;
  }
  return (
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
  );
};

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
  teams: UploadTeam[];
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
  const { current, more, loadMore } = useKept(listing, shelf === "saved");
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
              open(each.source, shelf === "saved" ? each.version : undefined);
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

  // A global search may finish after the person opens Saved results.
  const searchResult = shelf === "saved" ? undefined : searching.result;
  const foot =
    searchResult === undefined ? (
      <ShelfFoot
        shelf={shelf}
        connected={connected}
        connections={connections}
      />
    ) : null;
  // The shelf, or recall's pack in its place while there is a search.
  const shelfBody = (
    <div {...stylex.props(shelfStyles.shelf)}>
      <div ref={listedPart} {...stylex.props(styles.listed)}>
        {searchResult === undefined ? (
          <>
            {current.state === "refused" ? (
              <ErrorText>{current.message}</ErrorText>
            ) : null}
            {current.state === "loading" ? <PageSkeletonCards /> : null}
            {empty ? <ShelfEmpty shelf={shelf} /> : null}
            {current.state !== "loading" && !empty ? (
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
            result={searchResult}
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
      {...stylex.props(brainStyles.pillsPane, styles.dropArea)}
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
            onBookmarkChange={relist}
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
      <div {...stylex.props(brainStyles.wideColumn, shelfStyles.page)}>
        <SourcesHead heading={heading} />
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
              {shelf === "saved" ? null : (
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
              )}
              <div {...stylex.props(shelfStyles.toolbar)}>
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
