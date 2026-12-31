import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
  PagePanel,
  PagePanelHeader,
  useHasPagePanel,
} from "../../frame/page-panel.tsx";
import { ChangesView } from "./changes-view.tsx";
import { SaveButtons } from "./save-buttons.tsx";
import { WorkView } from "./work-view.tsx";
import { isSameVersion, versionsIn } from "./written.ts";
import type { Version } from "./written.ts";

// Where what an agent wrote is read whole: beside its chat, so the person
// says what to change while they look at it, and sees the next version come
// in its place; over the page where the chat is itself beside a page. It
// shows any version the chat has, what is different in it, and saves it as
// a file.

const styles = stylex.create({
  tools: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  versions: { width: "auto" },
  body: { display: "grid", gap: space["4"], minWidth: 0 },
  // A page's width, as a skill opens (brain/skill-doc-dialog.tsx).
  dialog: {
    width: {
      default: `min(40rem, 100% - 2 * ${size.dialogGutter})`,
      [media.maxSm]: "100%",
    },
  },
});

/** How wide a page is read beside the chat, in pixels, where the chat leaves it the room. */
const readingWidth = 640;

interface Documents {
  /** `document` as this chat has it, with the pages it cites; none where its message isn't here. */
  versionOf: (document: ChatDocumentWritten) => Version | undefined;
  open: (document: ChatDocumentWritten) => void;
}

const DocumentsContext = createContext<Documents | undefined>(undefined);

/** The documents of the chat this stands in. */
export const useDocuments = (): Documents | undefined => use(DocumentsContext);

/** What the reader shows: a document, by its first version, and the version picked of it: none for the newest, whichever comes. */
interface Opened {
  first: ChatDocumentWritten;
  picked?: ChatDocumentWritten;
}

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
    <div {...stylex.props(styles.tools)}>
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
    </div>
  );
};

/** One document open to read; `children` seats its words and how it is saved. */
const Reading = ({
  versions,
  opened: { picked },
  onPick,
  children,
}: {
  versions: readonly Version[];
  opened: Opened;
  /** Another version picked; none for the newest. */
  onPick: (document?: ChatDocumentWritten) => void;
  children: (parts: { body: ReactNode; save: ReactNode }) => ReactElement;
}): ReactElement | null => {
  const [changes, setChanges] = useState(false);
  const [tab, setTab] = useState(0);
  const at =
    picked === undefined
      ? -1
      : versions.findIndex(({ document }) => isSameVersion(document, picked));
  const shown = at === -1 ? versions.length - 1 : at;
  const version = versions[shown];
  const before = versions[shown - 1];
  if (version === undefined) {
    return null;
  }
  const { document } = version;
  // A later version may have fewer tabs.
  const tabs = isChatSheet(document) ? document.tabs.length : 1;
  const tabShown = Math.min(tab, tabs - 1);
  return children({
    body: (
      <div {...stylex.props(styles.body)}>
        {versions.length > 1 ? (
          <VersionTools
            changes={changes}
            onChanges={setChanges}
            onPick={(next) => {
              onPick(
                next === versions.length - 1
                  ? undefined
                  : versions[next]?.document
              );
            }}
            shown={shown}
            versions={versions}
          />
        ) : null}
        {document.changed === undefined || before === undefined ? null : (
          <Text as="p" color="muted" size="sm">
            {document.changed}
          </Text>
        )}
        {changes && before !== undefined ? (
          <ChangesView after={document} before={before.document} />
        ) : (
          <WorkView onTab={setTab} tab={tabShown} version={version} />
        )}
      </div>
    ),
    save: <SaveButtons tab={tabShown} version={version} />,
  });
};

/** The chat's documents for the cards in `children`, and the one that is open. */
export const ChatDocuments = ({
  messages,
  children,
}: {
  messages: readonly ChatMessage[];
  children: ReactNode;
}) => {
  const documents = versionsIn(messages);
  const beside = useHasPagePanel();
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
  const reading =
    opened === undefined || versions === undefined
      ? undefined
      : {
          versions,
          opened,
          onPick: (picked?: ChatDocumentWritten) => {
            setOpened({
              first: opened.first,
              ...(picked === undefined ? {} : { picked }),
            });
          },
        };
  const shows = open && reading !== undefined;
  const key = opened?.first.callId;
  return (
    <DocumentsContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
      value={{
        versionOf: (document) =>
          versionsOf(document)?.find((each) =>
            isSameVersion(each.document, document)
          ),
        open: (document) => {
          const all = versionsOf(document) ?? [];
          const [first] = all;
          const newest = all.at(-1);
          if (first === undefined || newest === undefined) {
            return;
          }
          setOpened({
            first: first.document,
            ...(isSameVersion(newest.document, document)
              ? {}
              : { picked: document }),
          });
          setOpen(true);
        },
      }}
    >
      {children}
      {beside ? (
        <PagePanel
          byRequest
          label={title}
          onOpenChange={setOpen}
          open={shows}
          width={readingWidth}
        >
          <SidePanel aria-label={title}>
            {reading === undefined ? null : (
              <Reading key={key} {...reading}>
                {({ body, save }) => (
                  <>
                    <PagePanelHeader
                      actions={save}
                      onClose={() => {
                        setOpen(false);
                      }}
                      title={title}
                    />
                    <SidePanelContent>{body}</SidePanelContent>
                  </>
                )}
              </Reading>
            )}
          </SidePanel>
        </PagePanel>
      ) : (
        <Dialog onOpenChange={setOpen} open={shows}>
          <DialogContent style={styles.dialog}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            {reading === undefined ? null : (
              <Reading key={key} {...reading}>
                {({ body, save }) => (
                  <>
                    <DialogBody>{body}</DialogBody>
                    <DialogFooter>{save}</DialogFooter>
                  </>
                )}
              </Reading>
            )}
          </DialogContent>
        </Dialog>
      )}
    </DocumentsContext>
  );
};
