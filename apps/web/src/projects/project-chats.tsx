import type { ChatSummary } from "@grasp-os/shared/chat";
import type { Project } from "@grasp-os/shared/projects";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Empty,
  EmptyHeader,
  EmptyDescription,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import {
  Icon,
  MessageCircleIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { useChatList } from "../chat/chat-list.ts";
import { moreOf, useChatPages } from "../chat/chat-pages.ts";
import { MoreChats } from "../chat/more-chats.tsx";
import { useSaidSearch } from "../chat/said-search.ts";
import { SearchShortLine } from "../chat/search-short-line.tsx";
import { ErrorText } from "../error-text.tsx";
import { useCoreAction } from "../use-core-action.ts";

// A project's chats: the person's own that they put in it, and nobody
// else's (core's `chats.setProject`, kept in their own Workspace). They
// add one of their chats, or take one out; the chat itself stays theirs,
// in their own list, either way.

const styles = stylex.create({
  // The search over the list, the list under it.
  picker: { display: "grid", gap: space["2"] },
  // The list scrolls inside, so the dialog keeps its size with many chats.
  list: { height: "18rem" },
});

/** Whether `chat` is what `query` names. */
const matches = (chat: ChatSummary, query: string): boolean => {
  const words = query.trim().toLocaleLowerCase();
  return words === "" || chat.title.toLocaleLowerCase().includes(words);
};

/** A chat's row: its link, and taking it out of the project. */
const ChatRow = ({
  chat,
  onTakeOut,
  busy,
}: {
  chat: ChatSummary;
  onTakeOut?: () => void;
  busy: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Item size="sm">
      <ItemMedia variant="default">
        <Icon icon={MessageCircleIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <TextLink asChild>
            <Link params={{ chatId: chat.id }} to="/chats/$chatId">
              {chat.title}
            </Link>
          </TextLink>
        </ItemTitle>
      </ItemContent>
      {onTakeOut === undefined ? null : (
        <ItemActions>
          <Button disabled={busy} onClick={onTakeOut} size="sm" variant="ghost">
            <Icon icon={MinusIcon} />
            {t`Take out`}
          </Button>
        </ItemActions>
      )}
    </Item>
  );
};

/**
 * Adding one of the person's chats that isn't in the project yet: core
 * reads only those (`notInProject`), a page at a time and in its search,
 * so however many are in it, every other one can be found and none in it
 * is offered.
 */
export const AddChat = ({ project }: { project: Project }) => {
  const { t } = useLingui();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Theirs not in it, a page at a time, read again for each opening.
  const mine = useChatPages({ notInProject: project.id });
  const adding = useCoreAction();
  const add = async (chatId: string): Promise<void> => {
    const added = await adding.run(async (session) => {
      await session.chats.setProject(chatId, project.id);
      return true;
    });
    if (added !== true) {
      // The dialog stays open, with core's reason in it.
      return;
    }
    setOpen(false);
    await router.invalidate({ sync: true });
  };
  // Typing finds any of theirs, by title and by what was said
  // (`chats.search`): by title among those read at once, then as core
  // found them, none archived or in the project.
  const said = useSaidSearch({ notInProject: project.id, archived: false });
  // What its search doesn't find yet, as the person's list says it.
  const { searchComplete } = useChatList();
  const typed = query.trim();
  const answered = said.found?.query === typed ? said.found : undefined;
  const offered = mine.chats;
  const typedFor = (): ChatSummary[] =>
    answered === undefined
      ? (offered ?? []).filter((chat) => matches(chat, typed))
      : answered.hits.map(({ chat }) => chat);
  const found = typed === "" ? (offered ?? []) : typedFor();
  return (
    <>
      <Button
        onClick={() => {
          // What to offer is read for each opening.
          setQuery("");
          said.search("");
          setOpen(true);
          mine.reload(true);
        }}
        variant="outline"
      >
        <Icon icon={PlusIcon} />
        {t`Add a chat`}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Add a chat`}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {offered !== undefined && offered.length === 0 ? (
              <Empty size="sm">
                <EmptyHeader>
                  <EmptyDescription>{t`You have no chats to add.`}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div {...stylex.props(styles.picker)}>
                <InputGroup>
                  <InputGroupAddon>
                    <Icon icon={SearchIcon} />
                  </InputGroupAddon>
                  <InputGroupInput
                    aria-label={t`Find a chat`}
                    onValueChange={(value) => {
                      setQuery(value);
                      said.search(value);
                    }}
                    placeholder={t`Find a chat`}
                    type="search"
                    value={query}
                  />
                </InputGroup>
                {typed !== "" && !searchComplete ? <SearchShortLine /> : null}
                <ScrollArea aria-label={t`Your chats`} style={styles.list}>
                  {offered !== undefined && found.length === 0 ? (
                    <Empty size="sm">
                      <EmptyHeader>
                        <EmptyDescription>{t`No chat has that.`}</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <ItemGroup separated aria-label={t`Your chats`}>
                      {found.map((chat) => (
                        <Item key={chat.id} size="sm">
                          <ItemMedia variant="default">
                            <Icon icon={MessageCircleIcon} />
                          </ItemMedia>
                          <ItemContent>
                            <ItemTitle>{chat.title}</ItemTitle>
                          </ItemContent>
                          <ItemActions>
                            <Button
                              disabled={adding.busy}
                              onClick={() => {
                                void add(chat.id);
                              }}
                              size="sm"
                              variant="outline"
                            >
                              <Icon icon={PlusIcon} />
                              {t({
                                message: "Add",
                                context: "put in a project",
                              })}
                            </Button>
                          </ItemActions>
                        </Item>
                      ))}
                      {typed === "" && moreOf(mine).more ? (
                        <MoreChats state={moreOf(mine)} />
                      ) : null}
                    </ItemGroup>
                  )}
                </ScrollArea>
              </div>
            )}
            <ErrorText>
              {(moreOf(mine).more && typed === "" ? undefined : mine.failure) ??
                said.failure ??
                adding.failure}
            </ErrorText>
          </DialogBody>
          <DialogFooter>
            <DialogClose>{t`Close`}</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

/**
 * The person's own chats in the project, each with Take out: from its
 * first page, `chats`, the rest a page at a time as they scroll to its
 * end.
 */
export const ProjectChatList = ({
  project,
  chats: first,
}: {
  project: Project;
  chats: readonly ChatSummary[];
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const pages = useChatPages({ project: project.id }, first);
  const chats = pages.chats ?? first;
  const takeOut = async (chatId: string): Promise<void> => {
    const taken = await run(async (session) => {
      await session.chats.setProject(chatId, null);
      return true;
    });
    // Out of the list where it stands, the person's place in it kept.
    if (taken === true) {
      pages.drop(chatId);
    }
    await router.invalidate({ sync: true });
  };
  return (
    <>
      <ItemGroup separated aria-label={t`Your chats`}>
        {chats.map((chat) => (
          <ChatRow
            busy={busy}
            chat={chat}
            key={chat.id}
            onTakeOut={() => {
              void takeOut(chat.id);
            }}
          />
        ))}
        {moreOf(pages).more ? <MoreChats state={moreOf(pages)} /> : null}
      </ItemGroup>
      {/* A page that couldn't be read says so on the last row alone. */}
      <ErrorText>
        {failure ?? (moreOf(pages).more ? undefined : pages.failure)}
      </ErrorText>
    </>
  );
};
