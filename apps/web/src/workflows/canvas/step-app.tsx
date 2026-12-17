import { catalogLogoPath } from "@grasp-os/shared/connect";
import type { CatalogEntry } from "@grasp-os/shared/connect";
import type {
  DiagramApp,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { tileEdge } from "@grasp-os/ui/lib/styles";
import { colors, radius, size } from "@grasp-os/ui/lib/tokens.stylex";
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
import type { Loaded } from "../../load-from-core.tsx";

// The app a step acts in, as its card and its panel show it: core says
// which (`DiagramTask.app`, a connection's catalog entry or an App's
// title, as far as the reader may know it); its name and logo are the
// catalog's, as Integrations shows them. A logo is the product's own mark
// for that app, else the one the web app ships or core serves, else
// none: the step's kind then shows, as it does while the image loads or
// when it doesn't. Nothing is ever fetched from outside.

/** An app's logo: an image the deployment serves, or a mark the product draws. */
type Logo = { src: string } | { mark: IconData };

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

/**
 * The mark of a catalog entry: the product's own by its ID, else its logo,
 * of those core lists only one from its own route, else none.
 */
const markOf = ({ id, logo }: CatalogEntry): Logo | undefined => {
  if (isBrand(id)) {
    return { mark: brands[id].logo };
  }
  const src = logoOf(
    id,
    logo?.startsWith(`${catalogLogoPath}/`) === true ? logo : null
  );
  return src === null ? undefined : { src };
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
        setCatalog(loaded.data);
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
  // The logo, half its tile, as BrandIcon's mark is.
  logo: (tile: string) => ({
    display: "grid",
    placeItems: "center",
    width: `calc(${tile} / 2)`,
    height: `calc(${tile} / 2)`,
  }),
  image: { width: "100%", height: "100%", objectFit: "contain" },
  ink: { display: "inline-flex", color: colors.foreground },
  // At the head of the step's panel: a served logo on BrandIcon's tile.
  headTile: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    width: size.avatarDefault,
    height: size.avatarDefault,
    borderRadius: `min(${radius.xl}, calc(${size.avatarDefault} / 2))`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.mintDeep,
  },
});

/**
 * A step's logo on a tile of `tile`'s size (`sm` 32px, `default` 40px):
 * the app's own mark; an image core serves, shown once it has loaded,
 * the kind's `icon` until then and for good if it doesn't; or the icon.
 */
export const StepMark = ({
  app,
  icon,
  tile,
}: {
  app: StepApp | undefined;
  icon: IconData;
  tile: "sm" | "default";
}) => {
  const logo = app?.logo;
  if (logo === undefined) {
    return <Icon icon={icon} />;
  }
  if ("mark" in logo) {
    return (
      // A mark's ink is the text's, not the kind icon's tone.
      <span {...stylex.props(styles.ink)}>
        <BrandIcon
          decorative
          logo={logo.mark}
          name={app?.name ?? ""}
          size={tile}
          tile={false}
        />
      </span>
    );
  }
  const side = tile === "sm" ? size.avatarSm : size.avatarDefault;
  return (
    <LogoFrame aria-hidden {...stylex.props(styles.logo(side))}>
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

/** The app's logo at the head of its step's panel, on BrandIcon's tile. */
export const HeadLogo = ({ app, icon }: { app: StepApp; icon: IconData }) =>
  app.logo !== undefined && "mark" in app.logo ? (
    <BrandIcon decorative logo={app.logo.mark} name={app.name} />
  ) : (
    <span
      aria-hidden="true"
      {...stylex.props(
        styles.headTile,
        tileEdge,
        app.logo !== undefined && logoGround.tile
      )}
    >
      <StepMark app={app} icon={icon} tile="default" />
    </span>
  );
