/**
 * Research's places, as tabs under each page's title: the results, the
 * interviews, the personas and the settings. Every page says when
 * interviews are paused, and offers a retry when the service can't be
 * reached.
 */
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatchRoute } from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";

import { AdminPage } from "../admin/page.tsx";
import type { Crumb } from "../admin/page.tsx";
import { useRefresh } from "./load.ts";
import type { Loaded } from "./load.ts";

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    gap: { default: space["8"], [media.maxSm]: space["4"] },
  },
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
});

export const researchCrumb: Crumb = { label: "Interviews", to: "/research" };

const places = [
  { to: "/research", label: "Results" },
  { to: "/research/interviews", label: "All interviews" },
  { to: "/research/personas", label: "Personas" },
  { to: "/research/settings", label: "Settings" },
] as const;

const ResearchNav = () => {
  const matchRoute = useMatchRoute();
  const shown =
    places.find(
      ({ to }) => matchRoute({ to, fuzzy: to !== "/research" }) !== false
    )?.to ?? "/research";
  return (
    <TabsNav aria-label="Interviews" variant="line">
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
          <AlertTitle>Interviews are paused</AlertTitle>
          <AlertDescription>
            Participants can’t join, sign up, or receive invitations right now.
            Completed interviews and results remain available. Resume interviews
            in <Link to="/research/settings">Settings</Link>.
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
export const ResearchLoad = <Data,>({
  loaded,
  title,
  children,
}: {
  loaded: Loaded<Data>;
  title: string;
  children: (data: Data, refresh: () => void) => ReactElement;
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
