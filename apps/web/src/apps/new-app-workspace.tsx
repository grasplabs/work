import { Badge } from "@grasp-os/ui/components/badge";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { activeChat, setActiveChat } from "../chat/active-chat.ts";
import { focusChatBox } from "../chat/chat-panel.tsx";
import { makeSlotOf } from "../chat/chat-subject.ts";
import { useChatMaking } from "../chat/global-chat.tsx";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { starterIdeaOf } from "../make/examples.ts";
import { AppBlueprintCanvas } from "./app-blueprint-canvas.tsx";
import { markMade } from "./made-tip.ts";

// New app (routes/_shell.apps.new.tsx): the App's workspace before there
// is an App, in the same shell as one (app-workspace.tsx): the bar with
// the way back to Apps and "New app", the canvas where the App will
// stand, the whole room, with Grasp's cursors calmly laying out a plain
// App on it (app-blueprint-canvas.tsx), and Grasp's chat docked beside it
// in a slot of its own (chat/chat-subject.ts `makeSlotOf`), the ideas to
// start from above its box (chat/chat-panel.tsx `StarterIdeas`), and the
// box already holding a first sentence to change and send: an idea's,
// from the address (`idea`), or the first idea's. Its first question
// starts the chat with what to make (`ChatMake`), as Make something's
// does; the chat's address joins the page's (`chat`), so a reload keeps
// it. Once the chat builds an App, the person lands on that App's
// workspace with this chat docked beside it.

const styles = stylex.create({
  // The canvas the App will stand on, edge to edge.
  place: {
    display: "flex",
    flexGrow: 1,
    minHeight: 0,
  },
});

/** The bar: the way back to Apps, "New app", and where it stands: a draft. */
const NewAppBar = ({ name }: { name: string }) => {
  const { t } = useLingui();
  return (
    <ItemBar
      back={{ label: t`Apps`, to: "/apps" }}
      name={name}
      state={
        <Badge size="sm" variant="secondary">
          {t`Draft`}
        </Badge>
      }
    />
  );
};

/**
 * Keeps the chat's slot and the page's address as one: coming here, the
 * slot holds the chat the address names, or none, so New app starts
 * afresh; once a question here starts a chat, the address names it.
 */
const useChatInAddress = (
  /** The chat the address names. */
  chat: string | undefined,
  /** The chat the slot shows now. */
  held: string | undefined
): void => {
  const navigate = useNavigate();
  const slot = makeSlotOf("app");
  const entered = useRef(false);
  useEffect(() => {
    if (!entered.current) {
      entered.current = true;
      if (activeChat(slot) !== chat) {
        setActiveChat(chat, slot);
      }
      return;
    }
    // Read from the tab, not the render: never one it held before.
    const now = activeChat(slot);
    if (now !== undefined && now !== chat) {
      void navigate({
        to: "/apps/new",
        search: (before: Record<string, unknown>) => ({ ...before, chat: now }),
        replace: true,
      });
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `held` says when to look again
  }, [navigate, slot, chat, held]);
};

/** New app: the workspace's shell, the canvas, and the chat beside it with a first sentence. */
export const NewAppWorkspace = ({
  idea,
  chat,
}: {
  /** The idea whose sentence the box starts with (make/examples.ts). */
  idea: string | undefined;
  /** The chat a question here started, kept over a reload. */
  chat: string | undefined;
}) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const name = t`New app`;
  const { composer, chatId, builds } = useChatMaking("app", name);
  useChatInAddress(chat, chatId);
  // An idea picked on the way here fills the box; otherwise the box opens
  // empty with the starter ideas stacked above it, ready to send in one click.
  const picked = starterIdeaOf("app", idea);
  const first = picked === undefined ? "" : i18n._(picked.idea);
  const filled = useRef(false);
  useEffect(() => {
    if (
      composer === undefined ||
      chat !== undefined ||
      chatId !== undefined ||
      filled.current
    ) {
      return;
    }
    filled.current = true;
    if (picked !== undefined) {
      composer.onText(first);
    }
    focusChatBox();
  }, [composer, chat, chatId, picked, first]);
  // The App the chat builds, once it is there: built after the person
  // came, so coming back to this chat never takes them off again.
  const since = useRef<string | null>(null);
  useEffect(() => {
    const after = since.current ?? new Date().toISOString();
    since.current = after;
    const built = builds?.worked.find(
      ({ kind, id, updatedAt }) =>
        kind === "app" &&
        updatedAt >= after &&
        builds.apps.some((app) => app.id === id)
    )?.id;
    if (built === undefined || chatId === undefined) {
      return;
    }
    markMade(built);
    void navigate({
      to: "/apps/$app",
      params: { app: built },
      search: { chat: chatId },
    });
  }, [navigate, builds, chatId]);
  return (
    <ItemShell bar={<NewAppBar name={name} />}>
      <section aria-labelledby="new-app" {...stylex.props(styles.place)}>
        {/* What the canvas is for, for a screen reader: the picture holds nothing to read. */}
        <h2 id="new-app" {...stylex.props(visuallyHidden)}>
          {t`What should your App do?`}
        </h2>
        <p {...stylex.props(visuallyHidden)}>
          {t`Describe it in the chat, and Grasp builds it here as you talk.`}
        </p>
        <AppBlueprintCanvas />
      </section>
    </ItemShell>
  );
};
