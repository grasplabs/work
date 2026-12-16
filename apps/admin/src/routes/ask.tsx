import { Button } from "@grasp-os/ui/components/button";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  getRouteApi,
  rootRouteId,
} from "@tanstack/react-router";
import { useState } from "react";

import { WithAdmins } from "../admin/admins.tsx";
import { AskChat } from "../admin/ask-chat.tsx";
import type { AskCoverage } from "../admin/ask-chat.tsx";
import { documentOf } from "../admin/ask-document.ts";
import { loadEveryAdmin } from "../admin/org-loads.ts";
import { freshMs } from "../admin/org-reads.ts";
import { AdminHeader } from "../admin/page.tsx";
import type { ListedAdmin } from "../clients/admin.ts";

const styles = stylex.create({
  // The chat, as tall as the page under the bar: the conversation scrolls
  // inside it, the box stays at its foot.
  page: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 },
});

/** Every organization, as the admin's layout read them. */
const adminRoute = getRouteApi(rootRouteId);

/** Today in the browser's own calendar, as the digest names it: YYYY-MM-DD. */
const localToday = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

/** What the chat reads of `admins`: the organizations whose core answered, as the document holds them. */
const coverageOf = (admins: readonly ListedAdmin[]): AskCoverage => {
  const unread = admins.filter(({ state }) => state !== "answered");
  return {
    answered: admins.length - unread.length,
    total: admins.length,
    unread: unread.map(({ client }) => client.name),
  };
};

/**
 * Ask Grasp: a chat over every organization (src/admin/ask-chat.tsx), held
 * to the window as the platform's chat page is, so a tall box makes the
 * conversation shorter, never the page longer. "New chat" starts over.
 */
const AskPage = () => {
  const { clients } = adminRoute.useLoaderData();
  const { about } = Route.useSearch();
  const { admins } = Route.useLoaderData();
  const [chat, setChat] = useState(0);
  // Its name, while the frame could read the organizations.
  const name =
    about === undefined || clients.status === "rejected"
      ? undefined
      : clients.value.find(({ id }) => id === about)?.name;
  return (
    <>
      <AdminHeader
        actions={
          <Button
            onClick={() => {
              setChat((each) => each + 1);
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
            New chat
          </Button>
        }
        page="Ask Grasp"
      />
      <div {...stylex.props(styles.page)}>
        <h1 {...stylex.props(visuallyHidden)}>Ask Grasp</h1>
        {/* Asked over every organization as its core answered, once they are in. */}
        <WithAdmins admins={admins}>
          {(read) => (
            <AskChat
              about={name}
              coverage={coverageOf(read)}
              document={() => documentOf(read, localToday())}
              key={chat}
              onStartOver={() => {
                setChat((each) => each + 1);
              }}
            />
          )}
        </WithAdmins>
      </div>
    </>
  );
};

/** The chat over every organization; `about` names the organization whose call it offers to prepare. */
export const Route = createFileRoute("/ask")({
  validateSearch: (search: Record<string, unknown>): { about?: string } =>
    typeof search.about === "string" ? { about: search.about } : {},
  loader: loadEveryAdmin,
  staleTime: freshMs,
  // A preload reads nothing: opened, the page loads anew and reads them.
  preloadStaleTime: 0,
  component: AskPage,
});
