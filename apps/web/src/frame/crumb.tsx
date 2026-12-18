import type { ComponentPropsWithRef, ReactElement } from "react";

import type { LookSearch } from "../brain-v2/place.ts";
import { UnmarkedLink } from "./unmarked-link.tsx";

/** A step on the way to the page; the last one is the page itself. */
export type Crumb =
  | { label: string }
  | {
      label: string;
      to: "/" | "/brain" | "/apps" | "/workflows" | "/agents" | "/connectors";
    }
  | {
      label: string;
      to: "/brain";
      search: { space: string };
    }
  | { label: string; to: "/brain-look"; search: LookSearch }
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

/** A step that leads somewhere. */
export type LinkedCrumb = Extract<Crumb, { to: string }>;

/** Where a crumb leads, as a router link without `aria-current="page"`: the back pill or inline crumbs give it its look and words. */
export const crumbLink = (
  crumb: LinkedCrumb,
  props?: CrumbLinkProps
): ReactElement<Record<string, unknown>> => {
  if (crumb.to === "/brain-look") {
    return <UnmarkedLink {...props} search={crumb.search} to="/brain-look" />;
  }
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
