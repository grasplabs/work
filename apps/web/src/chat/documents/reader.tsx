import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { Button } from "@grasp-os/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Dialog, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { createContext, use, useState } from "react";
import type { ReactNode } from "react";

import { ArtifactWorkspace } from "../../frame/artifact-viewer/artifact-workspace.tsx";
import { useNarrow } from "../../hooks/use-narrow.ts";
import { ChangesView } from "./changes-view.tsx";
import { DocumentMark } from "./document-mark.tsx";
import { OfficeView } from "./office-view.tsx";
import { SaveButtons } from "./save-buttons.tsx";
import { isSlides } from "./work-files.ts";
import { WorkView } from "./work-view.tsx";
import { isSameVersion, titleKey, versionsIn } from "./written.ts";
import type { Version } from "./written.ts";

// Where what an agent wrote is read: over the whole window, as the file it
// is (office-view.tsx), a Word file's pages, a deck's slides, a
// spreadsheet's grid, with the chat's other documents as tabs beside it. It
// shows any version the chat has, what is different in it, and saves it as a
// file. A phone is too narrow for a page as it prints: there its words and
// cells stand as wide as the phone does (work-view.tsx). It is UI SDK's
// dialog, as a sent picture opens (picture-view.tsx).

const ARRIVING = "@starting-style";
const LEAVING = ":is([data-ending-style])";

const styles = stylex.create({
  view: {
    position: "fixed",
    insetInline: 0,
    insetBlockStart: 0,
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
    backgroundColor: colors.background,
    color: colors.foreground,
    fontFamily: font.sans,
    "::backdrop": { backgroundColor: "transparent" },
    opacity: { default: 1, [ARRIVING]: 0, [LEAVING]: 0 },
    transitionProperty: "opacity",
    transitionDuration: { default: motionVars.ui, [LEAVING]: motionVars.leave },
    transitionTimingFunction: duration.ease,
  },
  versions: { width: "auto" },
  // A page to read, on the muted ground: as wide as is read well, a phone's whole width.
  desk: {
    boxSizing: "border-box",
    minHeight: "100%",
    paddingBlockStart: { default: space["8"], [media.maxSm]: 0 },
    paddingBlockEnd: `max(${space["8"]}, env(safe-area-inset-bottom))`,
    paddingInline: { default: space["6"], [media.maxSm]: 0 },
  },
  page: {
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["4"],
    width: "100%",
    maxWidth: "50rem",
    marginInline: "auto",
    paddingBlock: { default: space["12"], [media.maxSm]: space["6"] },
    paddingInline: { default: space["16"], [media.maxSm]: space["4"] },
    borderRadius: { default: radius.lg, [media.maxSm]: 0 },
    backgroundColor: colors.card,
    boxShadow: { default: shadow.sm, [media.maxSm]: "none" },
  },
});

interface Documents {
  /** `document` as this chat has it, with the pages it cites; none where its message isn't here. */
  versionOf: (document: ChatDocumentWritten) => Version | undefined;
  open: (document: ChatDocumentWritten) => void;
}

const DocumentsContext = createContext<Documents | undefined>(undefined);

/** The documents of the chat this stands in. */
export const useDocuments = (): Documents | undefined => use(DocumentsContext);

/** What the reader shows of a document, by its first version. */
interface Opened {
  first: ChatDocumentWritten;
  /** The version picked: none for the newest, whichever comes. */
  picked?: ChatDocumentWritten;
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
    <div {...stylex.props(styles.desk)}>
      <div {...stylex.props(styles.page)}>
        {before === undefined ? (
          <WorkView onTab={onTab} tab={tab} version={version} />
        ) : (
          <ChangesView after={version} before={before} />
        )}
      </div>
    </div>
  );
};

/** One of the chat's `documents` open to read. */
const Reading = ({
  documents,
  versions,
  opened,
  onOpened,
  onClose,
}: {
  documents: readonly (readonly Version[])[];
  /** The versions of the one that is open. */
  versions: readonly Version[];
  opened: Opened;
  onOpened: (opened: Opened) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const narrow = useNarrow();
  const { picked, changes, tab, first } = opened;
  const at =
    picked === undefined
      ? -1
      : versions.findIndex(({ document }) => isSameVersion(document, picked));
  const shown = at === -1 ? versions.length - 1 : at;
  const version = versions[shown];
  const before = changes ? versions[shown - 1] : undefined;
  if (version === undefined) {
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
      backLabel={t`Back to the chat`}
      notice={shown > 0 ? document.changed : undefined}
      onClose={onClose}
      onTab={(id) => {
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
      tabs={documents.flatMap((all) => {
        const [one] = all;
        const newest = all.at(-1);
        return one === undefined || newest === undefined
          ? []
          : [
              {
                id: keyOf(one.document),
                title: newest.document.title,
                icon: <DocumentMark document={newest.document} small />,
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
              const { picked: _, ...newest } = opened;
              const older = versions[next]?.document;
              onOpened(
                next === versions.length - 1 || older === undefined
                  ? newest
                  : { ...newest, picked: older }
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

/** The chat's documents for the cards in `children`, and the one that is open, over the whole window. */
export const ChatDocuments = ({
  messages,
  children,
}: {
  messages: readonly ChatMessage[];
  children: ReactNode;
}) => {
  const documents = versionsIn(messages);
  const [opened, setOpened] = useState<Opened>();
  const [open, setOpen] = useState(false);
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
      }}
    >
      {children}
      <Dialog onOpenChange={setOpen} open={open && versions !== undefined}>
        <DialogContent {...stylex.props(styles.view)}>
          <DialogTitle {...stylex.props(visuallyHidden)}>{title}</DialogTitle>
          {opened === undefined || versions === undefined ? null : (
            <Reading
              documents={documents}
              onClose={() => {
                setOpen(false);
              }}
              onOpened={setOpened}
              opened={opened}
              versions={versions}
            />
          )}
        </DialogContent>
      </Dialog>
    </DocumentsContext>
  );
};
