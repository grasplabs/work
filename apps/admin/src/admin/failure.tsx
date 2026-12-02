/**
 * How every admin page fails, finds nothing and loads, the same as the
 * workspace's (apps/web/src/frame/page-states.tsx): an empty state with
 * its icon that says what happened, a way to try again or a way back,
 * and skeletons while a slow read comes. Never the router's own pages.
 * Every route takes `RouteFailure` (src/router.tsx), so a section that
 * fails shows it where the section would be, under its organization's
 * column and the admin's sidebar, which keep working. A part of a page
 * whose read failed while the rest came says so in its place
 * (`UnreadPart`). Only a frame that can't be drawn at all shows
 * `FrameFailure` in its place: its own reads never fail it
 * (src/routes/__root.tsx), so that is a fault in its code, or its code
 * that couldn't be fetched.
 */
import { AppShellPageSkeleton } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatch, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { AdminHeader } from "./page.tsx";
import type { Crumb } from "./page.tsx";

const styles = stylex.create({
  // The frame couldn't be read: the window, with the page's room round it.
  frameless: {
    display: "flex",
    boxSizing: "border-box",
    minHeight: "100svh",
    padding: space["6"],
  },
  // A state that is the whole page fills it, its words in the middle.
  whole: { flexGrow: 1 },
  buttons: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space["2"],
  },
  lines: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
  },
  line: { width: "100%" },
  lastLine: { width: "66%" },
});

/** Skeleton lines where a list or text will be, announced once as loading. */
export const LoadingLines = ({ lines = 3 }: { lines?: number }) => (
  <output
    aria-busy="true"
    aria-label="Loading…"
    {...stylex.props(styles.lines)}
  >
    {Array.from({ length: lines }, (_, line) => (
      <Skeleton
        key={line}
        size="default"
        style={line === lines - 1 ? styles.lastLine : styles.line}
      />
    ))}
  </output>
);

/**
 * Reads again what the route this renders in loaded, and with `below`
 * every route under it too: the part that failed, never the frame round
 * it unless it is the frame. (The router reads again, with any load, a
 * route whose answer is stale by its own `staleTime`.) Waits until the
 * answer is in (`sync`): what failed shows again only with what it read,
 * never before it. `busy` while it reads.
 */
export const useLoadAgain = (
  below: boolean
): { busy: boolean; again: () => void } => {
  const router = useRouter();
  const id = useMatch({ strict: false, select: (match) => match.id });
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const { matches } = router.state;
    const from = matches.findIndex((match) => match.id === id);
    const loaded = new Set(
      matches.slice(from, below ? undefined : from + 1).map((match) => match.id)
    );
    setBusy(true);
    // The router never throws for a load: one that fails shows where it would be.
    await router.invalidate({
      filter: (match) => loaded.has(match.id),
      sync: true,
    });
    setBusy(false);
  };
  return {
    busy,
    again: () => {
      void load();
    },
  };
};

/**
 * Reads the route that failed again, with every route under it, whose
 * reads may have failed with it; it shows anew once they are in (its
 * error page goes as its route's state changes).
 */
const TryAgain = () => {
  const { busy, again } = useLoadAgain(true);
  return (
    <Button disabled={busy} onClick={again}>
      <Icon icon={RefreshCwIcon} />
      {busy ? "Reading…" : "Try again"}
    </Button>
  );
};

/**
 * A part of a page whose read failed while the rest came: said in its
 * place, with a way to read its route again; the rest of the page stays
 * as it is.
 */
export const UnreadPart = () => {
  const { busy, again } = useLoadAgain(false);
  return (
    <Empty align="start" size="sm" variant="destructive">
      <EmptyHeader>
        <EmptyDescription>This couldn’t be read just now.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button disabled={busy} onClick={again} size="xs" variant="outline">
          <Icon icon={RefreshCwIcon} />
          {busy ? "Reading…" : "Try again"}
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/**
 * The way back from a page that isn't there or didn't load: a link that
 * looks like a button, announced as the link it is.
 */
const Back = ({ label, to }: { label: string; to: BackTo }) => (
  <Button asChild variant="outline">
    <Link to={to}>{label}</Link>
  </Button>
);

/** Where a page that isn't there leads back to. */
type BackTo = "/";

/**
 * The heading level of a failure's title, as the workspace's `ErrorState`
 * has it: 1 where it stands for the whole page (and fills it), 2 under a
 * section's own heading (an organization's, whose page keeps its title
 * and column).
 */
type FailureHeading = 1 | 2;

/** What failed, said plainly, with a way to try again. */
const FailureState = ({ heading = 2 }: { heading?: FailureHeading }) => (
  <Empty
    size={heading === 1 ? "lg" : "default"}
    style={heading === 1 ? styles.whole : undefined}
    variant="destructive"
  >
    <EmptyHeader>
      <EmptyMedia variant="icon" />
      <EmptyTitle level={heading}>This couldn’t be shown</EmptyTitle>
      <EmptyDescription>
        Reading it failed just now. The rest of the admin still works.
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent>
      <TryAgain />
    </EmptyContent>
  </Empty>
);

/** Where an organization's sections are: under its own page, which stays. */
const sectionRoutes = "/organizations/$clientId/";

/**
 * A route that failed, said plainly where it would be: in an
 * organization's section, under its page's title and column; any other,
 * a whole page, so under the bar with the sidebar's trigger, as its `h1`.
 */
export const RouteFailure = () => {
  const failed: string = useMatch({ strict: false }).routeId ?? "";
  if (failed.startsWith(sectionRoutes)) {
    return <FailureState />;
  }
  return (
    <>
      <AdminHeader page="This page didn’t load" />
      <FailureState heading={1} />
    </>
  );
};

/** The admin's frame itself couldn't be drawn: said plainly, with a way back. */
export const FrameFailure = () => (
  <main {...stylex.props(styles.frameless)}>
    <Empty size="lg" style={styles.whole} variant="destructive">
      <EmptyHeader>
        <EmptyMedia variant="icon" />
        <EmptyTitle level={1}>The admin couldn’t be read</EmptyTitle>
        <EmptyDescription>
          Reading it failed just now. Try again in a moment.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div {...stylex.props(styles.buttons)}>
          <TryAgain />
          <Back label="Back to the admin" to="/" />
        </div>
      </EmptyContent>
    </Empty>
  </main>
);

/**
 * What isn't there, under the bar with the pages above it (`parents`):
 * `title` says what wasn't found, and `back` leads to where it would be.
 */
export const NotFoundPage = ({
  title,
  description,
  parents,
  back,
}: {
  title: string;
  description: string;
  parents?: readonly Crumb[];
  back: { label: string; to: BackTo };
}) => (
  <>
    <AdminHeader page="Not found" parents={parents} />
    <Empty size="lg" style={styles.whole}>
      <EmptyHeader>
        <EmptyMedia illustration="lost" />
        <EmptyTitle level={1}>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Back label={back.label} to={back.to} />
      </EmptyContent>
    </Empty>
  </>
);

/** A page there isn't, in the admin's frame. */
export const NotFound = () => (
  <NotFoundPage
    back={{ label: "Back to the admin", to: "/" }}
    description="There's no such page. The address may be wrong, or the page was moved or removed."
    title="This page is not here"
  />
);

/**
 * What a page shows while a slow read comes: the bar, and the pages'
 * usual layout (a heading, a line under it, then its content) as
 * skeletons in the page's room, announced once as loading.
 */
export const PageLoading = () => (
  <>
    <AdminHeader page={undefined} />
    <AppShellPageSkeleton />
  </>
);
