import { Button } from "@grasp-os/ui/components/button";
import { ArrowLeftIcon, ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { useWorkspaceSearch, versionSearch } from "../apps/workspace-search.ts";
import { panelFoot } from "../frame/panels/open-margin.stylex.ts";
import { showOwnChat, showPageChat, useActiveChat } from "./active-chat.ts";
import type { ShownPage } from "./active-chat.ts";
import { subjectOf } from "./chat-subject.ts";
import { useHasNewDraft } from "./composer/drafts.ts";
import { useGlobalChat } from "./global-chat.tsx";
import { useChatList } from "./list/chat-list.ts";
import { readingStyles } from "./reading.stylex.ts";

// The one quiet line at the top of the dock beside an App or a workflow the
// person builds, between its two chats (active-chat.ts `showPage`): back to
// their own once the dock turned to the subject's; from their own, to where
// Grasp changes what they look at, or to its chat where they are there
// already. Nothing beside what they only use, nor where there is only one
// chat to show.

const styles = stylex.create({
  // Its words start where the head's title and the box do, its own room
  // (a small button's) out past them.
  row: {
    display: "flex",
    minWidth: 0,
    flexShrink: 0,
    paddingInline: `calc(${panelFoot.room} - ${space["3"]})`,
  },
  // Full screen, in the chat's column, as the box stands in it (chat-body.tsx).
  rowInColumn: { paddingInline: `calc(${space["4"]} - ${space["3"]})` },
  action: { maxWidth: "100%" },
});

/**
 * Back to the person's own chat `chatId`, by its title where the list has
 * it; none: to what they typed or picked for a new one.
 */
const BackToOwn = ({ chatId }: { chatId: string | undefined }) => {
  const { t } = useLingui();
  // Not from further down the list (`past`): a rename during a drop could be missed there.
  const title = useChatList().chats.find(({ id }) => id === chatId)?.title;
  return (
    <Button
      onClick={showOwnChat}
      size="xs"
      style={styles.action}
      truncate
      variant="ghost"
    >
      <Icon icon={ArrowLeftIcon} />
      {title === undefined ? t`Back to your chat` : t`Back to ${title}`}
    </Button>
  );
};

/** Where `page`'s subject is built, from a page of it that only shows it. */
const BuilderLink = ({
  page,
  ...props
}: Omit<ComponentProps<"a">, "href"> & { page: ShownPage }) => {
  const held = useWorkspaceSearch();
  const subject = subjectOf(page.slot);
  if (subject === undefined) {
    return null;
  }
  return subject.kind === "app" ? (
    <Link
      {...props}
      params={{ app: subject.id }}
      search={versionSearch(held, "draft")}
      to="/apps/$app"
    />
  ) : (
    <Link
      {...props}
      params={{ workflow: subject.id }}
      search={{}}
      to="/workflows/$workflow"
    />
  );
};

/**
 * The dock's way between the person's own chat and the page's; `inColumn`
 * full screen, in the chat's reading column.
 */
export const DockSwitch = ({ inColumn }: { inColumn: boolean }) => {
  const { t } = useLingui();
  const { slot, page, home } = useGlobalChat();
  const own = useActiveChat("chat");
  const { identity } = useRouteContext({ from: "/_shell" });
  const drafted = useHasNewDraft(identity.userId, "chat");
  const row = stylex.props(
    styles.row,
    inColumn && readingStyles.column,
    inColumn && styles.rowInColumn
  );
  if (page === undefined || page.at === "reading") {
    return null;
  }
  if (slot === page.slot) {
    const back = own === undefined ? drafted : own !== home.chatId;
    return back ? (
      <div {...row}>
        <BackToOwn chatId={own} />
      </div>
    ) : null;
  }
  const { name } = page;
  return (
    <div {...row}>
      {page.at === "live" ? (
        <Button
          asChild
          size="xs"
          style={styles.action}
          truncate
          variant="ghost"
        >
          <BuilderLink page={page}>
            {t`Edit with Grasp`}
            <Icon icon={ArrowRightIcon} />
          </BuilderLink>
        </Button>
      ) : (
        <Button
          onClick={() => {
            showPageChat(page.slot);
          }}
          size="xs"
          style={styles.action}
          truncate
          variant="ghost"
        >
          {t({
            message: `Open ${name} chat`,
            comment:
              "At the top of the chat beside an App or workflow: turns from the person's own chat to the one that builds it. {name} is its name.",
          })}
          <Icon icon={ArrowRightIcon} />
        </Button>
      )}
    </div>
  );
};
