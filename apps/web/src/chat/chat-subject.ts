import { chatSubjectKinds } from "@grasp-os/shared/subject";
import type {
  ChatAbout,
  ChatSubject,
  ChatSubjectKind,
} from "@grasp-os/shared/subject";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { setActiveChat, useAfresh } from "./active-chat.ts";
import type { ChatSlot } from "./active-chat.ts";
import { useFollowedChat } from "./chat-watch.ts";
import { giveNewDraft } from "./composer/drafts.ts";
import type { ChatView } from "./follow-chat.ts";

// What Grasp's one chat is about on a page (global-chat.tsx): by default
// the person's open chat, carried from page to page; where an App or a
// workflow is built, that thing's own chat, as an App's workspace has the
// chat that builds the App and a workflow's canvas the chat that draws it.
// A page says which it is about and how the person stands to it
// (`PageStance`, global-chat.tsx `useChatAbout`): where they only look at
// it or use it, their own chat stays, told what they have open, and the
// chat's head leads to the subject's own and back (chat-panel.tsx). Each
// kind of subject says, here, how core
// finds the person's chat for one, if it has one; what the chat says
// there is the same for both. The chat is an ordinary one, in the person's list, held in
// a slot of the tab's own (active-chat.ts), so their other chats stay as
// they were. Only a chat about the subject is ever put there, as core
// keeps it (`ChatBinding.about`): one handed over in an address
// (`?chat=`, `useHandedOver`) is checked first.
//
// The question that starts a chat there makes it about the subject, for
// good (`ChatQuestion.about`): core finds it by that from then on, and
// tells the agent, by name, what "this" and "it" mean.
//
//   useChatAbout({ kind: "app", id: app.id }, app.name, { at: "building" });

/**
 * What the chat is called and says on a subject's page: the same for an
 * App and a workflow, whose draft its builders share until they share
 * it with their team.
 */
export const subjectWords = {
  title: msg`Ask for a change`,
  placeholder: msg`Say what should change`,
} satisfies Record<string, MessageDescriptor>;

/** New app has its own draft and chat before there is an App to be its subject. */
export const newAppSlot = "make:app";
export const newWorkflowSlot = "make:workflow";

/** The tab's slot for `subject`'s chat. */
export const slotOf = ({ kind, id }: ChatSubject): ChatSlot => `${kind}:${id}`;

const isKind = (kind: string): kind is ChatSubjectKind =>
  chatSubjectKinds.some((each) => each === kind);

/** The subject whose chat `slot` holds; none for the person's own. */
export const subjectOf = (slot: ChatSlot): ChatSubject | undefined => {
  if (slot === "chat") {
    return undefined;
  }
  const at = slot.indexOf(":");
  const kind = slot.slice(0, at);
  return isKind(kind) ? { kind, id: slot.slice(at + 1) } : undefined;
};

/**
 * The App or workflow a chat works on, of what core says it is about
 * (`ChatBinding.about`): none for a chat with a teammate, whom it is with
 * but never changes.
 */
export const workedOn = (
  about: ChatAbout | null | undefined
): ChatSubject | undefined =>
  about === null || about === undefined || about.kind === "teammate"
    ? undefined
    : about;

/**
 * Whether a chat is about `slot`'s subject, as core says now (`view`): one
 * about nothing isn't, with nothing asked in it yet either. None before
 * core said: what the tab last saw of it is no answer.
 */
export const isAbout = (
  slot: ChatSlot,
  { stale, binding }: ChatView
): boolean | undefined => {
  if (stale === true || binding === undefined) {
    return undefined;
  }
  const about = workedOn(binding.about);
  return about !== undefined && slotOf(about) === slot;
};

/**
 * Asks core for the subject's chat while its slot (`slot`) holds none
 * (`chatId`), and keeps it there: whether it is looking, why not when core
 * couldn't say, and a way to ask again. Nothing for the person's own
 * slot, one left to start afresh, or a subject core has no chat about yet:
 * its next question starts one. Nor yet while a chat that may be the one
 * is checked (`checking`): handed over by the address, or kept by the tab.
 * What was typed for the subject meanwhile goes to the chat found.
 */
export const useSubjectChat = (
  slot: ChatSlot,
  chatId: string | undefined,
  checking: boolean
): {
  searching: boolean;
  failure: Loaded<unknown> | undefined;
  retry: () => void;
} => {
  const core = useCore();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { userId } = identity;
  // What core answered without a chat: that it has none yet, or why it
  // couldn't say (`failure`). It stands only until core is asked again:
  // back on a page left since, its subject may have a chat by now.
  const [answer, setAnswer] = useState<{
    slot: ChatSlot;
    failure?: Loaded<unknown>;
  }>();
  // Asked again (Try again) after core gave no chat.
  const [attempt, setAttempt] = useState(0);
  // Left to start afresh: the next question starts its chat.
  const afresh = useAfresh(slot);
  useEffect(() => {
    const subject = subjectOf(slot);
    if (subject === undefined || chatId !== undefined || afresh || checking) {
      return () => {
        // Nothing asked.
      };
    }
    let live = true;
    const find = async (): Promise<void> => {
      const found = await loadFromCore(
        core,
        async (session) => await session.chats.listForSubject(subject)
      );
      if (!live) {
        return;
      }
      if (found.state !== "ready") {
        setAnswer({ slot, failure: found });
        return;
      }
      // The one they were in last.
      const [last] = found.data;
      if (last === undefined) {
        setAnswer({ slot });
      } else {
        giveNewDraft(userId, slot, last.id);
        setActiveChat(last.id, slot);
      }
    };
    void find();
    return () => {
      live = false;
      setAnswer(undefined);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `attempt` says when to ask again
  }, [core, userId, slot, chatId, afresh, checking, attempt]);
  const lacking =
    subjectOf(slot) !== undefined && chatId === undefined && !afresh;
  const answered = lacking && !checking && answer?.slot === slot;
  return {
    searching: lacking && !answered,
    failure: answered ? answer.failure : undefined,
    retry: () => {
      setAttempt(attempt + 1);
    },
  };
};

/**
 * Takes the chat `handedOver`, which the address brought to the page
 * (`?chat=`), where it belongs: the slot of what core says it is about
 * (`ChatBinding.about`), or the person's own for a chat about nothing or
 * with a teammate, which never becomes an App's or a workflow's by a link.
 * One core has none of, or won't say now, goes nowhere. The address lets go
 * of it then. Whether that is still being found out.
 */
export const useHandedOver = (handedOver: string | undefined): boolean => {
  const navigate = useNavigate();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { userId } = identity;
  const { view, failure, gone } = useFollowedChat(handedOver);
  // As core has it now, never as the tab last saw it: a chat about nothing
  // then may have made something since.
  const told = view.loaded && view.stale !== true;
  const about = workedOn(view.binding?.about);
  const home = about === undefined ? "chat" : slotOf(about);
  const settled = told || failure !== undefined || gone === true;
  useEffect(() => {
    if (handedOver === undefined || !settled) {
      return;
    }
    if (told) {
      if (home !== "chat") {
        giveNewDraft(userId, home, handedOver);
      }
      setActiveChat(handedOver, home);
    }
    void navigate({
      to: ".",
      search: (held: Record<string, unknown>) => ({ ...held, chat: undefined }),
      replace: true,
    });
  }, [navigate, userId, handedOver, settled, told, home]);
  return handedOver !== undefined && !settled;
};
