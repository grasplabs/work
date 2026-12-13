/**
 * Research's places, as tabs under each page's title: the results, the
 * interviews, the personas, the published content and the settings. Every
 * page reads the same data, says when Research is paused, and offers a
 * retry when the service can't be reached.
 */
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatchRoute } from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";

import { AdminPage } from "../admin/page.tsx";
import type { Crumb } from "../admin/page.tsx";
import { useRefresh } from "./load.ts";
import type { Loaded, ResearchData } from "./load.ts";

const styles = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: space["8"] },
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
});

export const researchCrumb: Crumb = { label: "Research", to: "/research" };

const places = [
  { to: "/research", label: "Results" },
  { to: "/research/interviews", label: "Interviews" },
  { to: "/research/personas", label: "Personas" },
  { to: "/research/content", label: "Content" },
  { to: "/research/settings", label: "Settings" },
] as const;

const ResearchNav = () => {
  const matchRoute = useMatchRoute();
  const shown =
    places.find(
      ({ to }) => matchRoute({ to, fuzzy: to !== "/research" }) !== false
    )?.to ?? "/research";
  return (
    <TabsNav aria-label="Research" variant="line">
      {places.map(({ to, label }) => (
        <TabsLink asChild current={to === shown} key={to}>
          <Link activeOptions={{ exact: to === "/research" }} to={to}>
            {label}
          </Link>
        </TabsLink>
      ))}
    </TabsNav>
  );
};

/** A page of Research's: its header, its tabs, then its parts. */
export const ResearchPage = ({
  title,
  description,
  action,
  parents,
  paused = false,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  parents?: readonly Crumb[];
  paused?: boolean;
  children: ReactNode;
}) => (
  <AdminPage
    action={action}
    description={description}
    parents={parents}
    title={title}
  >
    <div {...stylex.props(styles.page)}>
      <ResearchNav />
      {paused ? (
        <Alert variant="warning">
          <AlertTitle>Research is paused</AlertTitle>
          <AlertDescription>
            No one can join, enroll or receive an invitation until you resume it
            in Settings. Finished interviews and results stay available.
          </AlertDescription>
        </Alert>
      ) : null}
      <div {...stylex.props(styles.parts)}>{children}</div>
    </div>
  </AdminPage>
);

/**
 * A Research page from its loader's data: `children` draws it, with a way
 * to read it again after a change; a failed read says why and offers a retry.
 */
export const ResearchLoad = ({
  loaded,
  title,
  children,
}: {
  loaded: Loaded;
  title: string;
  children: (data: ResearchData, refresh: () => void) => ReactElement;
}) => {
  const refresh = useRefresh();
  if (loaded.type === "ready") {
    return children(loaded.data, refresh);
  }
  return (
    <ResearchPage title={title}>
      <Alert variant="destructive">
        <AlertTitle>{loaded.message}</AlertTitle>
      </Alert>
      <Button variant="outline" onClick={refresh}>
        Try again
      </Button>
    </ResearchPage>
  );
};
