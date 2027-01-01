import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { Button } from "@grasp-os/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { SidebarTrigger, useSidebar } from "@grasp-os/ui/components/sidebar";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Dialog, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import {
  createContext,
  use,
  useEffectEvent,
  useLayoutEffect,
  useState,
} from "react";
import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";

import { ArtifactWorkspace } from "../../frame/artifact-viewer/artifact-workspace.tsx";
import { AroundViewer } from "../../frame/artifact-viewer/viewers/viewer-parts.tsx";
import { useStage } from "../../frame/stage.tsx";
import { useNarrow } from "../../hooks/use-narrow.ts";
import { ChangesView } from "./changes-view.tsx";
import { DocumentMark } from "./document-mark.tsx";
import { OfficeView } from "./office-view.tsx";
import { SaveButtons } from "./save-buttons.tsx";
import { talkCovers, talkWide } from "./talk-over.tsx";
import { isSlides, referenceTo, referredTo, workFile } from "./work-files.ts";
import { WorkView } from "./work-view.tsx";
import { isSameVersion, titleKey, versionsIn } from "./written.ts";
import type { Version } from "./written.ts";

// Where what an agent wrote is read: in the whole room beside the sidebar,
// which stays (frame/stage.tsx), on a phone over the whole window, as the
// file it is (office-view.tsx), a Word file's words, a deck's slides, a
// spreadsheet's grid, the chat's other documents behind its name, and the
// chat itself going on over its foot (`over`, talk-over.tsx). It shows any
// version the chat has, what is different in it, and saves it as a file. A
// phone is too narrow for a page as it prints: there its words and cells
// stand as wide as the phone does (work-view.tsx). It is UI SDK's dialog,
// and it opens and closes at once: what is read is there right away.

const styles = stylex.create({
  view: {
    position: "fixed",
    insetInline: 0,
    insetBlockStart: 0,
    zIndex: 40,
    boxSizing: "border-box",
    width: "100%",
    height: "var(--visual-viewport-height, 100dvh)",
    maxWidth: "none",
    maxHeight: "none",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    overflow: "hidden",
    backgroundColor: colors.sidebar,
    color: colors.foreground,
    fontFamily: font.sans,
    "::backdrop": { backgroundColor: "transparent" },
  },
  // Beside the sidebar it is the page's own card: its room, edge and corners.
  beside: {
    position: { default: "fixed", [media.lg]: "absolute" },
    insetInline: { default: 0, [media.lg]: size.sidebarCardGap },
    insetBlockStart: { default: 0, [media.lg]: size.sidebarCardGap },
    insetBlockEnd: { default: null, [media.lg]: size.sidebarCardGap },
    width: { default: "100%", [media.lg]: "auto" },
    height: {
      default: "var(--visual-viewport-height, 100dvh)",
      [media.lg]: "auto",
    },
    borderWidth: { default: 0, [media.lg]: size.hairline },
    borderStyle: "solid",
    borderColor: colors.sidebarCardBorder,
    borderRadius: { default: 0, [media.lg]: radius.md },
    cornerShape: radius.shape,
  },
  versions: { width: "auto" },
  // A page to read: one column, as wide as is read well, a phone's whole
  // width, all of it to be read clear of what floats at the foot.
  page: {
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["4"],
    width: "100%",
    maxWidth: "47rem",
    marginInline: "auto",
    paddingBlockStart: { default: space["8"], [media.maxSm]: space["6"] },
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
  },
  clear: (covered: number) => ({
    paddingBlockEnd: `calc(${covered}px + ${space["8"]})`,
  }),
});

/** A document as the chat names it: by its newest version, which a change is made to, whichever shows. */
export interface NamedDocument {
  /** Which it is, whatever its versions are called. */
  id: string;
  /** Its file's name. */
  name: string;
  /** What a question calls it by, which no other document of the chat is (`referenceTo`). */
  reference: string;
  mark: ReactNode;
  /** Whether an older version of it shows. */
  older: boolean;
}

/** The document that is open, and whether the chat over it shows its thread. */
export interface OverDocument {
  file: NamedDocument;
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
}

interface Documents {
  /** `document` as this chat has it, with the pages it cites; none where its message isn't here. */
  versionOf: (document: ChatDocumentWritten) => Version | undefined;
  open: (document: ChatDocumentWritten) => void;
  /** The newest version of the document a question calls `reference`; none where that could be more than one. */
  referred: (reference: string) => ChatDocumentWritten | undefined;
}

const DocumentsContext = createContext<Documents | undefined>(undefined);

/** The documents of the chat this stands in. */
export const useDocuments = (): Documents | undefined => use(DocumentsContext);

/** What the reader shows of a document, by its first version. */
interface Opened {
  first: ChatDocumentWritten;
  /** The version picked, until the chat writes the next: none for the newest, whichever comes. */
  picked?: ChatDocumentWritten;
  /** How many versions it had then. */
  of: number;
  /** Whether what changed shows, in place of the whole. */
  changes: boolean;
  /** The tab of a spreadsheet that shows. */
  tab: number;
}

/** A document's own key: another may have the same call ID. */
const keyOf = ({ callId, title }: ChatDocumentWritten): string =>
  `${callId} ${titleKey(title)}`;

/** `document` opened, at the newest of its `versions` or the one it is. */
const openedAt = (
  versions: readonly Version[] | undefined,
  document?: ChatDocumentWritten
): Opened | undefined => {
  const first = versions?.[0]?.document;
  const newest = versions?.at(-1)?.document;
  if (first === undefined || newest === undefined) {
    return undefined;
  }
  return {
    first,
    ...(document === undefined || isSameVersion(newest, document)
      ? {}
      : { picked: document }),
    of: versions?.length ?? 0,
    changes: false,
    tab: 0,
  };
};

const VersionTools = ({
  versions,
  shown,
  changes,
  onPick,
  onChanges,
}: {
  versions: readonly Version[];
  shown: number;
  /** Whether what changed shows, in place of the whole. */
  changes: boolean;
  onPick: (at: number) => void;
  onChanges: (changes: boolean) => void;
}) => {
  const { t } = useLingui();
  const nameOf = ({ document: { version } }: Version, at: number) => {
    const number = version ?? at + 1;
    return at === versions.length - 1
      ? t`Version ${number}, the newest`
      : t`Version ${number}`;
  };
  return (
    <>
      <NativeSelect
        aria-label={t`Version`}
        onChange={({ target }) => {
          onPick(Number(target.value));
        }}
        size="sm"
        style={styles.versions}
        value={String(shown)}
      >
        {versions.map((version, at) => (
          <NativeSelectOption key={nameOf(version, at)} value={String(at)}>
            {nameOf(version, at)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {shown > 0 ? (
        <Button
          aria-pressed={changes}
          onClick={() => {
            onChanges(!changes);
          }}
          size="sm"
          variant={changes ? "secondary" : "ghost"}
        >
          <Trans>What changed</Trans>
        </Button>
      ) : null}
    </>
  );
};

/** What a version is read as: its changes, a page on a phone, else the file itself. */
const Canvas = ({
  version,
  before,
  office,
  tab,
  onTab,
}: {
  version: Version;
  /** The version before it, where what changed shows. */
  before: Version | undefined;
  office: boolean;
  tab: number;
  onTab: (tab: number) => void;
}) => {
  const { covered } = use(AroundViewer);
  const { document } = version;
  if (office) {
    return (
      <OfficeView
        key={`${keyOf(document)} ${document.version ?? 1}`}
        onTab={onTab}
        tab={tab}
        version={version}
      />
    );
  }
  return (
    <div {...stylex.props(styles.page, styles.clear(covered))}>
      {before === undefined ? (
        <WorkView onTab={onTab} tab={tab} version={version} />
      ) : (
        <ChangesView after={version} before={before} />
      )}
    </div>
  );
};

/** The sidebar's button, where the sidebar is folded: its own is away with it. */
const FoldedSidebar = () => {
  const { state, isMobile } = useSidebar();
  return state === "collapsed" && !isMobile ? <SidebarTrigger /> : null;
};

/** One of the chat's `documents` open to read. */
const Reading = ({
  documents,
  versions,
  opened,
  onOpened,
  onClose,
  over,
  beside,
}: {
  documents: readonly (readonly Version[])[];
  /** The versions of the one that is open. */
  versions: readonly Version[];
  opened: Opened;
  onOpened: (opened: Opened) => void;
  onClose: () => void;
  /** The chat over it, by the file that is open. */
  over: ((file: NamedDocument) => ReactElement) | undefined;
  /** Whether it stands beside the sidebar. */
  beside: boolean;
}) => {
  const narrow = useNarrow();
  const { picked, changes, tab, first } = opened;
  const at =
    // What was asked for over an older version shows once it is there.
    picked === undefined || opened.of !== versions.length
      ? -1
      : versions.findIndex(({ document }) => isSameVersion(document, picked));
  const shown = at === -1 ? versions.length - 1 : at;
  const version = versions[shown];
  const before = changes ? versions[shown - 1] : undefined;
  const newest = versions.at(-1)?.document;
  if (version === undefined || newest === undefined) {
    return null;
  }
  const { document } = version;
  const isSheet = isChatSheet(document);
  const office =
    before === undefined && (!narrow || (!isSheet && isSlides(document)));
  // A later version may have fewer tabs.
  const tabShown = Math.min(tab, isSheet ? document.tabs.length - 1 : 0);
  const onTab = (next: number) => {
    onOpened({ ...opened, tab: next });
  };
  return (
    <ArtifactWorkspace
      actions={<SaveButtons tab={tabShown} version={version} />}
      start={beside ? <FoldedSidebar /> : null}
      notice={shown > 0 ? document.changed : undefined}
      onClose={onClose}
      over={
        over === undefined
          ? undefined
          : {
              covers: talkCovers,
              wide: talkWide,
              drawn: over({
                id: keyOf(first),
                name: workFile(newest),
                reference: referenceTo(newest, documents),
                mark: <DocumentMark document={newest} small />,
                older: shown < versions.length - 1,
              }),
            }
      }
      onFile={(id) => {
        // The one that shows stays as it is, at its version and its sheet.
        if (id === keyOf(first)) {
          return;
        }
        const next = openedAt(
          documents.find(
            ([one]) => one !== undefined && keyOf(one.document) === id
          )
        );
        if (next !== undefined) {
          onOpened(next);
        }
      }}
      searchable={!office || (!isSheet && !isSlides(document))}
      shown={keyOf(first)}
      files={documents.flatMap((all) => {
        const [one] = all;
        const last = all.at(-1);
        return one === undefined || last === undefined
          ? []
          : [
              {
                id: keyOf(one.document),
                name: workFile(last.document),
                icon: <DocumentMark document={last.document} small />,
              },
            ];
      })}
      tools={
        versions.length > 1 ? (
          <VersionTools
            changes={changes}
            onChanges={(next) => {
              onOpened({ ...opened, changes: next });
            }}
            onPick={(next) => {
              const { picked: _, ...rest } = opened;
              const latest = { ...rest, of: versions.length };
              const older = versions[next]?.document;
              onOpened(
                next === versions.length - 1 || older === undefined
                  ? latest
                  : { ...latest, picked: older }
              );
            }}
            shown={shown}
            versions={versions}
          />
        ) : null
      }
      viewer={office}
    >
      <Canvas
        before={before}
        office={office}
        onTab={onTab}
        tab={tabShown}
        version={version}
      />
    </ArtifactWorkspace>
  );
};

interface ChatDocumentsProps {
  messages: readonly ChatMessage[];
  /** The chat going on over the document that is open, where there is one to go on with. */
  over?: ((about: OverDocument) => ReactElement) | undefined;
  children: ReactNode;
}

const OwnDocuments = ({ messages, over, children }: ChatDocumentsProps) => {
  const documents = versionsIn(messages);
  const [opened, setOpened] = useState<Opened>();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const versionsOf = (
    document: ChatDocumentWritten | undefined
  ): Version[] | undefined =>
    document === undefined
      ? undefined
      : documents.find((versions) =>
          versions.some((each) => isSameVersion(each.document, document))
        );
  const versions = versionsOf(opened?.first);
  const title = versions?.at(-1)?.document.title ?? "";
  const close = () => {
    setOpen(false);
    setExpanded(false);
  };
  const stage = useStage();
  const beside = stage !== undefined && stage.place !== null;
  const reading = open && versions !== undefined;
  const coverPage = useEffectEvent(() => stage?.cover(close));
  // Before the dialog gives the focus back to the page, which is then in reach.
  useLayoutEffect(() => (reading ? coverPage() : undefined), [reading]);
  const content = (
    <DialogContent
      inline={beside}
      // Its keys scroll what is read, and open no keyboard on a phone.
      initialFocus="content"
      {...stylex.props(styles.view, beside && styles.beside)}
    >
      <DialogTitle {...stylex.props(visuallyHidden)}>{title}</DialogTitle>
      {opened === undefined || versions === undefined ? null : (
        <Reading
          beside={beside}
          documents={documents}
          onClose={close}
          onOpened={setOpened}
          opened={opened}
          over={
            over &&
            ((file) => over({ file, expanded, onExpanded: setExpanded }))
          }
          versions={versions}
        />
      )}
    </DialogContent>
  );
  return (
    <DocumentsContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
      value={{
        versionOf: (document) =>
          versionsOf(document)?.find((each) =>
            isSameVersion(each.document, document)
          ),
        open: (document) => {
          const next = openedAt(versionsOf(document), document);
          if (next !== undefined) {
            setOpened(next);
            setOpen(true);
          }
        },
        referred: (reference) => referredTo(reference, documents),
      }}
    >
      {children}
      <Dialog
        modal={!beside}
        onOpenChange={(next, { reason }) => {
          if (next) {
            setOpen(true);
          } else if (
            expanded &&
            (reason === "escape-key" || reason === "back")
          ) {
            // One step back at a time: the chat folds, then the document closes.
            setExpanded(false);
          } else {
            close();
          }
        }}
        open={reading}
      >
        {beside && stage.place !== null
          ? createPortal(content, stage.place)
          : content}
      </Dialog>
    </DocumentsContext>
  );
};

/**
 * The chat's documents for the cards in `children`, and the one that is
 * open, over the page. Inside another of these, in the chat over an
 * open document, the cards open theirs in that one's place.
 */
export const ChatDocuments = (props: ChatDocumentsProps): ReactNode =>
  use(DocumentsContext) === undefined ? (
    <OwnDocuments {...props} />
  ) : (
    props.children
  );
