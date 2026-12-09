import { AppShellHeader } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { media, size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ReactElement, ReactNode } from "react";

import type { RegionId } from "../brain/brain-atlas.ts";
import { useOwnSidebarTrigger } from "./header-presence.tsx";
import { UnmarkedLink } from "./unmarked-link.tsx";

const styles = stylex.create({
  // The bar's line stops inside the card's own edge line, as the chat's
  // head line does (panels.tsx `headLine`): run to the card's edge, the two
  // lines cross and the pixel where they meet reads darker. A phone's card
  // has no edge line, so there it runs edge to edge.
  bar: { marginInline: { default: size.hairline, [media.maxSm]: 0 } },
});

/** A step on the way to the page; the last one is the page itself. */
export type Crumb =
  | {
      label: string;
      /**
       * The page's own name only: renamed in a small popup under it
       * (AppShellHeader's rename). A promise holds the
       * popup open while it works, and open with the words typed if it
       * rejects, saying `renameErrorText`.
       */
      onRename?: (name: string) => unknown;
      /** The most a new name may hold. */
      renameMaxLength?: number;
      /** Said under the field when the rename fails. */
      renameErrorText?: string;
      /** Whether its rename is open, when a menu's Rename opens it. */
      renaming?: boolean;
      onRenamingChange?: (renaming: boolean) => void;
    }
  | {
      label: string;
      to: "/" | "/brain" | "/apps" | "/workflows" | "/agents" | "/connectors";
    }
  | {
      label: string;
      to: "/brain";
      search: { region?: RegionId; group?: string; note?: string };
    }
  | { label: string; to: "/brain/$noteId"; params: { noteId: string } }
  | {
      label: string;
      to: "/brain/sections/$sectionId";
      params: { sectionId: string };
    }
  | { label: string; to: "/apps/$app"; params: { app: string } }
  | {
      label: string;
      to: "/workflows/$workflow";
      params: { workflow: string };
    };

type CrumbLinkProps = Omit<ComponentPropsWithRef<"a">, "href" | "ref">;

/** Where a crumb leads, as a router link without `aria-current="page"`: the bar or inline crumbs give it its look and words. */
export const crumbLink = (
  crumb: Extract<Crumb, { to: string }>,
  props?: CrumbLinkProps
): ReactElement<Record<string, unknown>> => {
  // A place on the brain's atlas: a region, a folder in it, a note there.
  if ("search" in crumb) {
    return <UnmarkedLink {...props} search={crumb.search} to="/brain" />;
  }
  if (!("params" in crumb)) {
    return <UnmarkedLink {...props} to={crumb.to} />;
  }
  if (crumb.to === "/workflows/$workflow") {
    return (
      <UnmarkedLink
        {...props}
        params={crumb.params}
        to="/workflows/$workflow"
      />
    );
  }
  if (crumb.to === "/brain/$noteId") {
    return (
      <UnmarkedLink {...props} params={crumb.params} to="/brain/$noteId" />
    );
  }
  if (crumb.to === "/brain/sections/$sectionId") {
    return (
      <UnmarkedLink
        {...props}
        params={crumb.params}
        to="/brain/sections/$sectionId"
      />
    );
  }
  return <UnmarkedLink {...props} params={crumb.params} to="/apps/$app" />;
};

/**
 * The top bar for full-canvas item views (App viewer/workspace and
 * Workflow editor): Damsko's AppShellHeader, with the page's crumbs
 * (the last is the page itself, renamed in a small popup where it may
 * be), where its subject stands after them (`trailing`), and at its end
 * the page's actions.
 */
export const SiteHeader = ({
  crumbs,
  actions,
  trailing,
}: {
  crumbs: readonly Crumb[];
  actions?: ReactNode;
  /**
   * Where its subject stands, an item of the row after the crumbs: one
   * that gives way where the bar is narrow takes no room, nor the gap
   * before it, once it has (`display: none`), so the crumbs keep it.
   */
  trailing?: ReactNode;
}) => {
  useOwnSidebarTrigger();
  const page = crumbs.at(-1);
  const rename =
    page !== undefined && "onRename" in page && page.onRename !== undefined
      ? {
          onRename: page.onRename,
          ...(page.renameMaxLength === undefined
            ? {}
            : { renameMaxLength: page.renameMaxLength }),
          ...(page.renameErrorText === undefined
            ? {}
            : { renameErrorText: page.renameErrorText }),
          ...(page.renaming === undefined ? {} : { renaming: page.renaming }),
          ...(page.onRenamingChange === undefined
            ? {}
            : { onRenamingChange: page.onRenamingChange }),
        }
      : {};
  return (
    <AppShellHeader
      actions={actions}
      breadcrumb={crumbs
        .slice(0, -1)
        .map((crumb) =>
          "to" in crumb
            ? { label: crumb.label, render: crumbLink(crumb) }
            : { label: crumb.label }
        )}
      style={styles.bar}
      title={page?.label}
      trailing={trailing}
      {...rename}
    />
  );
};
