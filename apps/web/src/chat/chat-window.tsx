import { chatTitleSchema } from "@grasp-os/shared/chat";
import type { ChatSearchHit, ChatSummary } from "@grasp-os/shared/chat";
import { hasEvery } from "@grasp-os/shared/chat-search";
import { AgentIndicator } from "@grasp-os/ui/components/agent-indicator";
import { Button } from "@grasp-os/ui/components/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandHighlight,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type {
  CommandItemData,
  CommandItems,
} from "@grasp-os/ui/components/command";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  TrashIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useId, useState } from "react";
import type { ReactNode } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { useMinute } from "../use-minute.ts";
import { useActiveChat } from "./active-chat.ts";
import { retitle } from "./chat-details.ts";
import { groupChats, whenShort } from "./chat-history.ts";
import type { ChatPeriod } from "./chat-history.ts";
import { useGoToChat } from "./chat-link.ts";
import { useChatList, useMoreChats } from "./chat-list.ts";
import { moreOf as pagesMoreOf, useChatPages } from "./chat-pages.ts";
import { DeleteChatDialog } from "./delete-chat-dialog.tsx";
import { FailureLine } from "./failure-line.tsx";
import { moreChatsRetryValue, useMoreChatsRow } from "./more-chats.tsx";
import type { MoreChatsState } from "./more-chats.tsx";
import { useSaidSearch } from "./said-search.ts";
import type { Found } from "./said-search.ts";
import { SearchShortLine } from "./search-short-line.tsx";

// The person's chats in one window, ⌘K away on every page and loaded the
// first time it opens (`ChatSwitcherProvider` in chat-switcher.tsx), as
// Damsko's Command dialog and its chats window pattern make it: "New chat"
// first, then the chats by when they were last used, each with its time at
// the end (or the working mark while its agent answers), the open one
// marked as current, its actions on the row's arrow: Rename, Archive or
// Restore, Delete; "Archived" last, which lists the archived chats. Typing
// narrows the chats by their titles at once and asks core what was said
// (`chats.search`), whose chats show where the words were, marked.
// Renaming takes the window's place with a dialog of its own; as it goes,
// by Escape, Cancel or once renamed, the window comes back on the list it
// was in with the chat's row highlighted.
//
// Delete still asks first: core deletes a chat for good, with nothing to
// bring it back, so an Undo after it could not keep its word.

const periodLabel: Record<ChatPeriod, MessageDescriptor> = {
  today: msg({ message: "Today", context: "chats from today" }),
  week: msg({ message: "Last 7 days", context: "chats from the past week" }),
  earlier: msg({ message: "Earlier", context: "older chats" }),
};

/**
 * The person's chats: the rest as core pushes them (chat-list.ts), with
 * how many they archived, as #2503 counts them for the Archived row; the
 * archived ones read from core a page at a time (chat-pages.ts), again
 * from the start on each `reload`.
 */
const useListed = () => {
  const live = useChatList();
  const readMore = useMoreChats();
  const archived = useChatPages({ archived: true });
  return { live, readMore, archived };
};

/** How the last row of the list asked for stands (more-chats.tsx). */
const moreOf = (
  listing: ReturnType<typeof useListed>,
  archived: boolean
): MoreChatsState =>
  archived
    ? pagesMoreOf(listing.archived)
    : {
        more: listing.live.more,
        loading: listing.live.loadingMore,
        failed: listing.live.moreFailure !== undefined,
        readMore: listing.readMore,
      };

/**
 * The last row of the list asked for while older chats come a page at a
 * time, as the person scrolls to its end: none before its first page
 * (`listed`), nor for a search, whose chats are core's.
 */
const useMoreRow = (
  listing: ReturnType<typeof useListed>,
  archived: boolean,
  listed: readonly ChatSummary[] | undefined
): CommandItemData | null => {
  const row = useMoreChatsRow(moreOf(listing, archived));
  return listed === undefined ? null : row;
};

/**
 * Why the list asked for stopped: following the rest, or reading the
 * archived ones, unless its last row says so (a page that couldn't be
 * read, which it tries again).
 */
const listFailureOf = (
  listing: ReturnType<typeof useListed>,
  archived: boolean
): string | undefined => {
  if (!archived) {
    return listing.live.failure;
  }
  return moreOf(listing, true).more ? undefined : listing.archived.failure;
};

/** The chats of the list asked for, once there: the archived ones or the rest. */
const listedOf = (
  listing: ReturnType<typeof useListed>,
  archived: boolean
): ChatSummary[] | undefined => {
  if (archived) {
    return listing.archived.chats;
  }
  return listing.live.loaded ? listing.live.chats : undefined;
};

/**
 * The chats the list shows: all of them, and with a search, those whose
 * title holds every word until core has answered it; then what core
 * `found`, each chat as `chats` has it, so a rename made since shows, and
 * one further down than the pages read as core found it. A search finds
 * archived chats too: only those of the list asked for (`archived`), and
 * none that left it since (`left`).
 */
const shownChats = ({
  chats,
  query,
  found,
  archived,
  left,
}: {
  chats: readonly ChatSummary[];
  query: string;
  found: Found | undefined;
  archived: boolean;
  /** The chats that left the list asked for since core found them: never shown as found. */
  left: ReadonlySet<string>;
}): ChatSummary[] => {
  if (query === "") {
    return [...chats];
  }
  if (found === undefined) {
    return chats.filter((chat) => hasEvery(query, chat.title));
  }
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  return found.hits.flatMap(({ chat }) => {
    if (chat.archived !== archived || left.has(chat.id)) {
      return [];
    }
    return byId.get(chat.id) ?? chat;
  });
};

/** Where what was said in a chat holds the search's words, the words marked. */
const saidOf = (hit: ChatSearchHit | undefined): ReactNode => {
  const said = hit?.said ?? null;
  return said === null ? undefined : (
    <>
      {said.before}
      <CommandHighlight>{said.found}</CommandHighlight>
      {said.after}
    </>
  );
};

/**
 * Renames a chat, in a dialog of its own: Rename (or Enter in the field)
 * works with the dialog open and closes it once core has the name; while
 * it works, the dialog holds.
 */
const RenameChatDialog = ({
  chat,
  onDone,
}: {
  chat: ChatSummary;
  onDone: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const formId = useId();
  const { busy, failure, run } = useCoreAction();
  const [name, setName] = useState(chat.title);
  const trimmed = name.trim();
  const valid = chatTitleSchema.safeParse(trimmed).success;
  const rename = async (): Promise<void> => {
    const renamed = await run(async (session) => {
      await session.chats.rename(chat.id, trimmed);
      retitle(chat.id, trimmed);
      return true;
    });
    if (renamed === true) {
      await router.invalidate();
      onDone();
    }
  };
  return (
    <Dialog
      onOpenChange={(open, details) => {
        if (busy) {
          details.cancel();
        } else if (!open) {
          onDone();
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Rename chat</Trans>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (valid && trimmed !== chat.title) {
                void rename();
              }
            }}
          >
            <Field name="chat-name">
              <FieldLabel>{t`Chat name`}</FieldLabel>
              <Input onValueChange={setName} value={name} />
            </Field>
          </form>
          <FailureLine>{failure}</FailureLine>
        </DialogBody>
        <DialogFooter>
          <DialogClose>
            <Trans>Cancel</Trans>
          </DialogClose>
          <Button
            disabled={!valid || trimmed === chat.title || busy}
            form={formId}
            type="submit"
          >
            <Trans>Rename</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const styles = stylex.create({
  // When a chat was last used, at its row's end, as #2503's: quiet, at the
  // rows' size and weight, its figures each as wide and set to the end of
  // a column as wide as a time, so the times stand in one column and every
  // title ends where the others do.
  time: {
    minWidth: "4.5rem",
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    fontVariantNumeric: "tabular-nums",
    textAlign: "end",
  },
});

/**
 * A row's end: the working mark while its agent answers, that it waits
 * for its person while its answer waits on their OK of a change, else
 * when it was last used.
 */
const RowEnd = ({ chat, now }: { chat: ChatSummary; now: Date }) => {
  const { i18n, t } = useLingui();
  if (chat.running) {
    return <AgentIndicator />;
  }
  return chat.waiting ? (
    <span {...stylex.props(styles.time)}>{t`Waiting for you`}</span>
  ) : (
    <time dateTime={chat.lastAt} {...stylex.props(styles.time)}>
      {whenShort(chat.lastAt, now, i18n.locale)}
    </time>
  );
};

/** What a row offers on its arrow: rename it, archive it, delete it; to an archived one, less. */
const useRowActions = (archived: boolean): CommandItemData["actions"] => {
  const { t } = useLingui();
  const remove = {
    value: "delete",
    label: t`Delete`,
    icon: TrashIcon,
    variant: "destructive" as const,
  };
  return archived
    ? [{ value: "unarchive", label: t`Unarchive`, icon: UndoIcon }, remove]
    : [
        { value: "rename", label: t`Rename`, icon: PencilIcon },
        { value: "archive", label: t`Archive`, icon: ArchiveIcon },
        remove,
      ];
};

/**
 * The chats as rows: at rest in groups by when they were last used; a
 * search's as it found them, as #2503 lists them.
 */
const groupsOf = (
  chats: readonly ChatSummary[],
  searching: boolean,
  now: Date,
  rowOf: (chat: ChatSummary) => CommandItemData,
  i18n: I18n
): CommandItems =>
  searching
    ? chats.map(rowOf)
    : groupChats(chats, now).map(({ period, chats: inPeriod }) => ({
        type: "group" as const,
        label: i18n._(periodLabel[period]),
        items: inPeriod.map(rowOf),
      }));

/**
 * The list's items: New chat first where it offers one, the chats by
 * when they were last used, Archived last with how many, where there are;
 * in the archived list the way back first; a search that failed, the one
 * row that tries it again.
 */
const useListItems = ({
  groups,
  more,
  archived,
  archivedCount,
  searching,
  offersNew,
  searchFailure,
}: {
  groups: CommandItems;
  /** The last row while older chats come a page at a time (more-chats.tsx). */
  more: CommandItemData | null;
  archived: boolean;
  archivedCount: number;
  searching: boolean;
  offersNew: boolean;
  searchFailure: string | undefined;
}): CommandItems => {
  const { t } = useLingui();
  if (searchFailure !== undefined) {
    return [
      {
        value: "retry-search",
        label: t`Try the search again`,
        icon: RefreshCwIcon,
        description: searchFailure,
      },
    ];
  }
  const after = more === null ? [] : [more];
  if (archived) {
    return [
      { value: "back", label: t`All chats`, icon: ArrowLeftIcon },
      ...groups,
      ...after,
    ];
  }
  // A search lists chats alone: what it found, or the words that it found none.
  // New chat stands apart, first: an action, not one of the chats.
  return [
    ...(offersNew && !searching
      ? [
          { value: "new", label: t`New chat`, icon: PlusIcon },
          ...(groups.length > 0 ? [{ type: "separator" as const }] : []),
        ]
      : []),
    ...groups,
    ...after,
    ...(searching || archivedCount === 0
      ? []
      : [
          { type: "separator" as const },
          {
            value: "archived",
            label: t`Archived`,
            icon: ArchiveIcon,
            description: t`${plural(archivedCount, { one: "# chat", other: "# chats" })}`,
          },
        ]),
  ];
};

/** What a chat's row offers on its arrow. */
type RowAction = "rename" | "archive" | "unarchive" | "delete";

const isRowAction = (value: string): value is RowAction =>
  value === "rename" ||
  value === "archive" ||
  value === "unarchive" ||
  value === "delete";

/**
 * The person's chats as a Command's items, with what its search, its rows
 * and their actions do, for the window. Read each time it is `shown`, so
 * it shows what changed elsewhere.
 */
const useChatItems = ({
  shown,
  onOpen,
  onNew,
  onDialog,
  onRenamed,
}: {
  shown: boolean;
  onOpen: (chatId: string) => void;
  /** Where the list offers a new chat. */
  onNew?: () => void;
  /**
   * Before a row's dialog opens (Rename, Delete): the window it stands in
   * closes, so no dialog opens over another.
   */
  onDialog: () => void;
  /** Once the Rename dialog has gone, for the chat it renamed: the window comes back to its row. */
  onRenamed: (chatId: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const activeId = useActiveChat();
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [deleting, setDeleting] = useState<ChatSummary>();
  const [renaming, setRenaming] = useState<ChatSummary>();
  // Back from Rename: the window shows again on the list it was in.
  const [renamed, setRenamed] = useState(false);
  const said = useSaidSearch();
  const listing = useListed();
  const { failure, run } = useCoreAction();
  const [readWhenShown, setReadWhenShown] = useState(false);
  // Each time it shows: no search, and the chats in the list, not the archived.
  if (shown !== readWhenShown) {
    setReadWhenShown(shown);
    if (shown) {
      setSearch("");
      if (!renamed) {
        setArchived(false);
      }
      setRenamed(false);
    }
  }
  const readArchived = useEffectEvent(() => {
    listing.archived.reload();
  });
  useEffect(() => {
    if (shown && archived) {
      readArchived();
    }
  }, [shown, archived]);

  // Only the list asked for: the other's rows would take this one's actions.
  const listed = listedOf(listing, archived);
  const chats = listed ?? [];
  const query = search.trim();
  const searching = query !== "";
  const answered = said.found?.query === query ? said.found : undefined;
  const hits = new Map((answered?.hits ?? []).map((hit) => [hit.chat.id, hit]));
  const now = useMinute();
  const actions = useRowActions(archived);
  const rowOf = (chat: ChatSummary): CommandItemData => ({
    value: chat.id,
    label: chat.title,
    description: saidOf(hits.get(chat.id)),
    current: chat.id === activeId,
    end: <RowEnd chat={chat} now={now} />,
    actions,
  });
  // Left since core found them: deleted or archived, here or elsewhere, as
  // the list was pushed; out of the archive, back in the list.
  const left = archived
    ? new Set(listing.live.chats.map(({ id }) => id))
    : listing.live.gone;
  const inList = shownChats({
    chats,
    query,
    found: answered,
    archived,
    left,
  });
  const groups = groupsOf(inList, searching, now, rowOf, i18n);
  // Once core has answered a search, a screen reader hears how many chats
  // it found: the list changes under the field, where focus stays.
  const sayFound = useEffectEvent(() => {
    const count = inList.length;
    announce(
      count === 0
        ? t`No chat has that.`
        : t`${plural(count, { one: "# chat found", other: "# chats found" })}`
    );
  });
  useEffect(() => {
    if (shown && answered !== undefined) {
      sayFound();
    }
  }, [shown, answered]);
  const items = useListItems({
    groups,
    more: useMoreRow(listing, archived, searching ? undefined : listed),
    archived,
    archivedCount: listing.live.archived,
    searching,
    offersNew: onNew !== undefined,
    searchFailure: searching ? said.failure : undefined,
  });
  const onAction = (value: string): false | undefined => {
    if (value === "retry-search") {
      said.search(search);
      return false;
    }
    if (value === moreChatsRetryValue) {
      moreOf(listing, archived).readMore();
      return false;
    }
    if (value === "archived" || value === "back") {
      setArchived(value === "archived");
      setSearch("");
      return false;
    }
    if (value === "new") {
      onNew?.();
      return undefined;
    }
    onOpen(value);
    return undefined;
  };
  const onItemAction = async (value: string, action: string) => {
    const chat = inList.find(({ id }) => id === value);
    if (chat === undefined || !isRowAction(action)) {
      return;
    }
    if (action === "rename" || action === "delete") {
      onDialog();
      (action === "rename" ? setRenaming : setDeleting)(chat);
    } else {
      const done = await run(async (session) => {
        await (action === "archive"
          ? session.chats.archive(chat.id)
          : session.chats.unarchive(chat.id));
        return true;
      });
      if (done === true) {
        // The rest are pushed as they change; the archived ones read again,
        // and a search asked again, which finds it archived or back.
        if (archived) {
          listing.archived.reload();
        }
        if (searching) {
          said.search(search);
        }
        await router.invalidate();
      }
    }
  };
  const command = {
    items,
    onAction,
    onItemAction,
    inputValue: search,
    onInputValueChange: (value: string) => {
      setSearch(value);
      said.search(value);
    },
    // Core's answer is the list: Command filters only by what it shows.
    filter: false,
    loading: listed === undefined,
  };
  let empty = searching ? t`No chat has that.` : t`No chats here yet.`;
  if (archived) {
    empty = t`No archived chats.`;
  }
  const dialogs = (
    <>
      {deleting === undefined ? null : (
        <DeleteChatDialog
          active={deleting.id === activeId}
          chat={deleting}
          onOpenChange={(next) => {
            if (!next) {
              setDeleting(undefined);
              if (archived) {
                listing.archived.reload();
              }
            }
          }}
          open
        />
      )}
      {renaming === undefined ? null : (
        <RenameChatDialog
          chat={renaming}
          onDone={() => {
            setRenaming(undefined);
            setRenamed(true);
            onRenamed(renaming.id);
          }}
        />
      )}
    </>
  );
  // How many only once the list has come: until then, no count.
  let label = t`Search chats`;
  if (archived && listed === undefined) {
    label = t`Archived chats`;
  } else if (archived) {
    const count = listing.live.archived;
    label = t`${plural(count, { one: "# archived chat", other: "# archived chats" })}`;
  }
  return {
    command,
    empty,
    failure: listFailureOf(listing, archived) ?? failure,
    searchComplete: listing.live.searchComplete,
    dialogs,
    label,
  };
};

/** How many frames the window may take to list a chat it comes back to. */
const rowWaitFrames = 120;

/**
 * Highlights chat `chatId`'s row once the window lists it, as the arrows
 * would: Damsko's CommandDialog takes no row to highlight (a large one
 * opens on none), so the search field is given an arrow down a frame at
 * a time until it is that row. Then `done`.
 */
const useBackToRow = (
  chatId: string | undefined,
  listed: boolean,
  done: () => void
) => {
  useEffect(() => {
    if (chatId === undefined || !listed) {
      return () => {
        // Nothing to come back to yet.
      };
    }
    let frame = 0;
    let frames = 0;
    const step = (): void => {
      frames += 1;
      const row = document.querySelector<HTMLElement>(
        `[data-command-value="${CSS.escape(chatId)}"]`
      );
      const field = row
        ?.closest('[role="dialog"]')
        ?.querySelector<HTMLElement>('[role="combobox"]');
      if (row?.dataset.highlighted !== undefined || frames > rowWaitFrames) {
        done();
        return;
      }
      field?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        })
      );
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [chatId, listed, done]);
};

/** The window and what it shows, while it is open. */
export const ChatWindow = ({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  // A chat opens on its own page, a new one on Chat's start (chat-link.ts).
  const goToChat = useGoToChat();
  // The chat a Rename dialog was for, while the window comes back to it.
  const [backTo, setBackTo] = useState<string>();
  const { command, empty, failure, searchComplete, dialogs, label } =
    useChatItems({
      shown: open,
      onNew: () => {
        onOpenChange(false);
        goToChat();
      },
      onOpen: (chatId) => {
        onOpenChange(false);
        goToChat(chatId);
      },
      onDialog: () => {
        onOpenChange(false);
      },
      onRenamed: (chatId) => {
        setBackTo(chatId);
        onOpenChange(true);
      },
    });
  const backDone = useCallback(() => {
    setBackTo(undefined);
  }, []);
  useBackToRow(open ? backTo : undefined, !command.loading, backDone);
  return (
    <>
      <CommandDialog
        {...command}
        aria-label={t`Chats`}
        onOpenChange={onOpenChange}
        open={open}
        shortcut={null}
        // Large: a list read at length, in rows at the sidebar's text size.
        size="lg"
        trigger={null}
      >
        <CommandInput aria-label={label} placeholder={label} />
        <FailureLine>{failure}</FailureLine>
        {/* Searching while what was said as their storage held its most
            waits to be indexed: the one line that says what it doesn't find. */}
        {command.inputValue.trim() !== "" && !searchComplete ? (
          <SearchShortLine />
        ) : null}
        <CommandEmpty>{empty}</CommandEmpty>
        <CommandList />
      </CommandDialog>
      {dialogs}
    </>
  );
};
