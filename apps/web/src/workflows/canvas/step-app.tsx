import { catalogLogoUrl } from "@grasp-os/shared/connector-catalog";
import type { CatalogEntry } from "@grasp-os/shared/connector-catalog";
import type {
  DiagramApp,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { className } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import {
  Avatar as LogoFrame,
  AvatarFallback as LogoFallback,
  AvatarImage as LogoImage,
} from "@ui-sdk/react/avatar";
import { useEffect, useState } from "react";

import { brands, isBrand } from "../../connections/brands.ts";
import { logoGround } from "../../connections/logo-ground.ts";
import { logoOf } from "../../connections/saved-logos.ts";
import type { Loaded } from "../../core/load-from-core.tsx";
import { SoulHead } from "../../souls/soul-head.tsx";
import type { Look } from "../../teammates/look.ts";

// The app a step acts in, as its card and its panel show it: core says
// which (`DiagramTask.app`, a connection's catalog entry or an App's
// title, as far as the reader may know it); its name and logo are the
// catalog's, as Connectors shows them. A Soul shows by its own name and
// face. Without a logo the step's kind
// shows, as it does while the image loads or
// when it doesn't. Nothing is ever fetched from outside.

/** An app's logo: an image the deployment serves, or a mark the product draws; a Soul's is its head. */
type Logo = { src: string } | { mark: IconData } | { soul: Look };

/** The app a step acts in: its name, and its logo if it has one. */
export interface StepApp {
  name: string;
  logo: Logo | undefined;
}

/** Each step's app, as `stepAppOf` reads it from the catalog. */
export type StepAppOf = (task: DiagramTask) => StepApp | undefined;

/** The catalog's entries, by their source and ID, as `catalogOf` indexes them. */
export type StepCatalog = ReadonlyMap<string, CatalogEntry>;

/** The key of the entry `id` of `source`. */
const keyOf = (source: string, id: string): string => `${source}:${id}`;

/** `entries`, the catalog as core lists it to the reader, by source and ID. */
export const catalogOf = (entries: readonly CatalogEntry[]): StepCatalog =>
  new Map(entries.map((entry) => [keyOf(entry.source, entry.id), entry]));

/** None yet: every step shows its kind. */
const noCatalog: StepCatalog = new Map();

/** Only take a served logo from core's own route. */
const markOf = ({ id, logo }: CatalogEntry): Logo | undefined => {
  const src = logoOf(
    id,
    logo !== null && logo === catalogLogoUrl(id) ? logo : null
  );
  if (src !== null) {
    return { src };
  }
  return isBrand(id) ? { mark: brands[id].logo } : undefined;
};

/**
 * The app `app` names, as `catalog` shows it; none for a connection's
 * entry the catalog doesn't list to this reader, or hasn't yet.
 */
export const stepAppOf = (
  app: DiagramApp | null,
  catalog: StepCatalog
): StepApp | undefined => {
  if (app?.kind === "app") {
    return { name: app.title, logo: undefined };
  }
  if (app?.kind === "teammate") {
    const { name, hue, shape } = app;
    return { name, logo: { soul: { hue, shape } } };
  }
  const entry =
    app === null ? undefined : catalog.get(keyOf(app.source, app.id));
  return entry === undefined
    ? undefined
    : { name: entry.name, logo: markOf(entry) };
};

/**
 * The catalog `read` brings, read beside the page rather than before it:
 * none until it comes, and none where core can't say, so steps show their
 * kind until then.
 */
export const useStepCatalog = (
  read: Promise<Loaded<StepCatalog>>
): StepCatalog => {
  const [catalog, setCatalog] = useState<StepCatalog>(noCatalog);
  useEffect(() => {
    let left = false;
    const settle = async (): Promise<void> => {
      const loaded = await read;
      if (!left && loaded.state === "ready") {
        // The same one where a later read lists the same: another has every
        // step on the canvas drawn again.
        setCatalog((before) =>
          JSON.stringify([...before]) === JSON.stringify([...loaded.data])
            ? before
            : loaded.data
        );
      }
    };
    void settle();
    return () => {
      left = true;
    };
  }, [read]);
  return catalog;
};

const styles = stylex.create({
  // A little larger than the kinds' icons (step-mark.tsx): it has no tile.
  logo: {
    display: "grid",
    placeItems: "center",
    width: size.iconDefault,
    height: size.iconDefault,
  },
  image: { width: "100%", height: "100%", objectFit: "contain" },
});

/**
 * What a step's mark shows: the app's own mark, a Soul's head; an image core serves, shown
 * once it has loaded, the kind's `icon` until then and for good if it
 * doesn't; or the icon.
 */
export const StepMark = ({
  app,
  icon,
}: {
  app: StepApp | undefined;
  icon: IconData;
}) => {
  const logo = app?.logo;
  if (logo === undefined) {
    return <Icon icon={icon} />;
  }
  if ("soul" in logo) {
    return <SoulHead look={logo.soul} size="sm" />;
  }
  if ("mark" in logo) {
    return (
      <BrandIcon
        decorative
        logo={logo.mark}
        name={app?.name ?? ""}
        tile={false}
      />
    );
  }
  return (
    <LogoFrame aria-hidden {...stylex.props(styles.logo)}>
      {/* The class only: the UI SDK hides the image with its own style until it has loaded. */}
      <LogoImage
        alt=""
        className={className(styles.image, logoGround.bare)}
        decoding="async"
        src={logo.src}
      />
      <LogoFallback>
        <Icon icon={icon} />
      </LogoFallback>
    </LogoFrame>
  );
};
