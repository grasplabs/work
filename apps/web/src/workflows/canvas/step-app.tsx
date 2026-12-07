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
import * as stylex from "@stylexjs/stylex";
import {
  Avatar as LogoFrame,
  AvatarFallback as LogoFallback,
  AvatarImage as LogoImage,
} from "@ui-sdk/react/avatar";
import { useEffect, useState } from "react";

import { brands, isBrand } from "../../connections/brands.ts";
import { loadFromCore } from "../../load-from-core.tsx";
import { useCore } from "../../use-core.ts";

// The app a step acts in, as its card and its panel show it: core says
// which (`DiagramTask.app`, a connection's catalog entry or an App's
// title, as far as the reader may know it); its name and logo are the
// catalog's, as Integrations shows them. A logo is the one core serves
// from its own origin, else the product's own mark for that app, else
// none: the step's kind then shows, as it does while the image loads or
// when it doesn't. Nothing is ever fetched from outside.

/** An app's logo: an image core serves, or a mark the product draws. */
type Logo = { src: string } | { mark: IconData };

/** The app a step acts in: its name, and its logo if it has one. */
export interface StepApp {
  name: string;
  logo: Logo | undefined;
}

/** Each step's app, as `stepAppOf` reads it from the catalog. */
export type StepAppOf = (task: DiagramTask) => StepApp | undefined;

/** The logo of a catalog entry: the one core serves, else the product's own mark by its ID. */
const logoOf = (entry: CatalogEntry): Logo | undefined => {
  // Served: only a Composio toolkit has one (connect's logos.ts).
  if (entry.logo !== null) {
    return { src: entry.logo };
  }
  return isBrand(entry.id) ? { mark: brands[entry.id].logo } : undefined;
};

/**
 * The app `app` names, as `entries`, the catalog, shows it; none for a
 * connection's entry the catalog doesn't list to this reader, or hasn't
 * yet.
 */
export const stepAppOf = (
  app: DiagramApp | null,
  entries: readonly CatalogEntry[]
): StepApp | undefined => {
  if (app?.kind === "app") {
    return { name: app.title, logo: undefined };
  }
  const entry =
    app === null
      ? undefined
      : entries.find(
          ({ source, id }) => source === app.source && id === app.id
        );
  return entry === undefined
    ? undefined
    : { name: entry.name, logo: logoOf(entry) };
};

/**
 * The catalog's entries, as Integrations reads them: none until they are
 * read, and none where core can't say, so steps show their kind.
 */
export const useCatalogEntries = (): readonly CatalogEntry[] => {
  const core = useCore();
  const [entries, setEntries] = useState<readonly CatalogEntry[]>([]);
  useEffect(() => {
    const left = new AbortController();
    const readNow = async (): Promise<void> => {
      const read = await loadFromCore(
        core,
        async (session) => await session.connections.catalog(),
        left.signal
      );
      if (read.state === "ready") {
        setEntries(read.data.entries);
      }
    };
    void readNow();
    return () => {
      left.abort();
    };
  }, [core]);
  return entries;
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
  // At the head of the step's panel: a logo on BrandIcon's tile.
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
      <LogoImage
        alt=""
        decoding="async"
        src={logo.src}
        {...stylex.props(styles.image)}
      />
      <LogoFallback>
        <Icon icon={icon} />
      </LogoFallback>
    </LogoFrame>
  );
};

/** The app's logo at the head of its step's panel, on BrandIcon's tile. */
export const HeadLogo = ({ app, icon }: { app: StepApp; icon: IconData }) => (
  <span aria-hidden="true" {...stylex.props(styles.headTile, tileEdge)}>
    <StepMark app={app} icon={icon} tile="default" />
  </span>
);
