import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { Button } from "@grasp-os/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { createContext, use, useState } from "react";
import type { ReactNode } from "react";

import { ChangesView } from "./changes-view.tsx";
import { SaveButtons } from "./save-buttons.tsx";
import { isSlides } from "./work-files.ts";
import { WorkView } from "./work-view.tsx";
import { isSameVersion, titleKey, versionsIn } from "./written.ts";
import type { Version } from "./written.ts";

// Where what an agent wrote is read whole: over the whole window, as a page
// on a desk, slides one under another and a spreadsheet across it. It shows
// any version the chat has, what is different in it, and saves it as a file.
// It is UI SDK's dialog, as a sent picture opens (picture-view.tsx).

const ARRIVING = "@starting-style";
const LEAVING = ":is([data-ending-style])";

const styles = stylex.create({
  view: {
    position: "fixed",
    insetInline: 0,
    insetBlockStart: 0,
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    gridTemplateColumns: "minmax(0, 1fr)",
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
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["2"],
    paddingBlockStart: `max(${space["3"]}, env(safe-area-inset-top))`,
    paddingBlockEnd: space["3"],
    paddingLeft: `max(${space["4"]}, env(safe-area-inset-left))`,
    paddingRight: `max(${space["4"]}, env(safe-area-inset-right))`,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    backgroundColor: colors.card,
  },
  title: {
    flex: "1 1 0",
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightSemibold,
  },
  // On a phone a line of their own, under the title.
  tools: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    order: { default: 0, [media.maxSm]: 1 },
    width: { default: "auto", [media.maxSm]: "100%" },
  },
  versions: { width: "auto" },
  desk: {
    backgroundColor: { default: colors.muted, [media.maxSm]: colors.card },
    overflowY: "auto",
    overscrollBehavior: "contain",
    paddingBlockStart: { default: space["8"], [media.maxSm]: 0 },
    paddingBlockEnd: `max(${space["8"]}, env(safe-area-inset-bottom))`,
    paddingInline: { default: space["6"], [media.maxSm]: 0 },
  },
  // A page as wide as is read well, a phone's whole width.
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
  // Slides are their own pages.
  slides: {
    maxWidth: "60rem",
    paddingBlock: { default: 0, [media.maxSm]: space["4"] },
    paddingInline: { default: 0, [media.maxSm]: space["4"] },
    backgroundColor: "transparent",
    boxShadow: "none",
  },
  sheet: {
    width: { default: "fit-content", [media.maxSm]: "100%" },
    minWidth: { default: "min(100%, 50rem)", [media.maxSm]: 0 },
    maxWidth: "min(100%, 90rem)",
    paddingBlock: { default: space["6"], [media.maxSm]: space["4"] },
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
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

/** One document open to read: its versions, how it is saved, and its words. */
const Reading = ({
  title,
  versions,
  opened: { picked },
  onPick,
}: {
  title: string;
  versions: readonly Version[];
  opened: Opened;
  /** Another version picked; none for the newest. */
  onPick: (document?: ChatDocumentWritten) => void;
}) => {
  const { t } = useLingui();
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
  const isSheet = isChatSheet(document);
  const tabs = isSheet ? document.tabs.length : 1;
  const tabShown = Math.min(tab, tabs - 1);
  const changesShown = changes && before !== undefined;
  return (
    <>
      <div {...stylex.props(styles.bar)}>
        <DialogTitle {...stylex.props(styles.title)}>{title}</DialogTitle>
        {versions.length > 1 ? (
          <div {...stylex.props(styles.tools)}>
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
          </div>
        ) : null}
        <SaveButtons tab={tabShown} version={version} />
        <DialogClose
          render={
            <Button aria-label={t`Close`} size="icon-sm" variant="ghost">
              <Icon icon={XIcon} />
            </Button>
          }
        />
      </div>
      <div {...stylex.props(styles.desk)}>
        <div
          {...stylex.props(
            styles.page,
            !changesShown && !isSheet && isSlides(document) && styles.slides,
            isSheet && styles.sheet
          )}
        >
          {document.changed === undefined || before === undefined ? null : (
            <Text as="p" color="muted" size="sm">
              {document.changed}
            </Text>
          )}
          {changesShown ? (
            <ChangesView after={version} before={before} />
          ) : (
            <WorkView onTab={setTab} tab={tabShown} version={version} />
          )}
        </div>
      </div>
    </>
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
  const reading =
    opened === undefined || versions === undefined ? undefined : (
      <Reading
        // Another document may have the same call ID.
        key={`${opened.first.callId} ${titleKey(opened.first.title)}`}
        onPick={(picked) => {
          setOpened({
            first: opened.first,
            ...(picked === undefined ? {} : { picked }),
          });
        }}
        opened={opened}
        title={title}
        versions={versions}
      />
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
      <Dialog onOpenChange={setOpen} open={open && reading !== undefined}>
        <DialogContent {...stylex.props(styles.view)}>{reading}</DialogContent>
      </Dialog>
    </DocumentsContext>
  );
};
