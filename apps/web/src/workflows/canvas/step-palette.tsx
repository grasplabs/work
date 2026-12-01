import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { AppWindowIcon, Icon, SearchIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { markOf } from "./app-marks.ts";
import { STEP_DRAG } from "./flow-connect.tsx";
import { addGroups } from "./flow-graph.tsx";
import type { LabSample } from "./sample-lab.ts";
import { stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// The steps to add, beside the canvas (concept/workflow-canvas only), as
// a side panel of Damsko's own: a search over everything in it with its
// close beside it, and its sections, their rows flat on the panel (no box
// round them), each lit under the pointer. Two looks to
// compare (`?pal=`):
//
// - `list`: every kind of step in the groups a person thinks in, each row
//   its icon in its tile, its name and what it does in a few words.
// - `apps`: the apps this workflow can use first, each with its own mark
//   (a step in that app is one press away), then the kinds in a quieter
//   list under them, as a menu.
//
// A press adds the step after the open one, or at the end. The canvas
// narrows for the panel rather than lying under it, and it folds away to
// its button in the canvas's foot. Grasp's chat stays the main way to
// build; this is for the step someone knows they want.

/** The palette's two looks, to compare. */
export type PaletteLook = "list" | "apps";

/** An app the workflow can use: its name, and whether it has an account yet. */
export interface PaletteApp {
  name: string;
  missing: boolean;
}

/** The apps a sample's steps use, each once, in the order they first come. */
export const appsOf = (sample: LabSample): PaletteApp[] => {
  const apps = new Map<string, boolean>();
  for (const detail of Object.values(sample.details)) {
    const named = [
      ...(detail.app === undefined ? [] : [detail.app.name]),
      ...(detail.uses ?? []),
    ];
    for (const name of named) {
      apps.set(name, (apps.get(name) ?? false) || detail.missing === true);
    }
  }
  return [...apps].map(([name, missing]) => ({ name, missing }));
};

const styles = stylex.create({
  // As wide as the app's own sidebar, and as tall as the canvas.
  palette: {
    flexShrink: 0,
    width: size.sidebarWidth,
    height: "100%",
  },
  search: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlockStart: space["4"],
  },
  field: { flexGrow: 1 },
  // The rows of a section, flat on the panel.
  rows: { display: "grid" },
  // The card a dragged row shows under the pointer: drawn out of sight, for the drag's picture.
  ghost: {
    position: "fixed",
    insetBlockStart: "-100vh",
    insetInlineStart: 0,
    width: size.sidebarWidth,
  },
});

/** Whether `words` hold what was searched for, as typed, in any case. */
const holds = (query: string, ...words: string[]): boolean =>
  query.trim() === "" ||
  words.some((each) =>
    each.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  );

/** A kind of step as a row: its icon in its tile, its name and what it does; dragged, a card. */
const KindRow = ({
  kind,
  tile,
  onAdd,
}: {
  kind: StepKindName;
  /** In its tile, with what it does under it; else a menu's row, its icon bare. */
  tile: boolean;
  onAdd: (kind: StepKindName) => void;
}) => {
  const { i18n } = useLingui();
  const each = stepKinds[kind];
  return (
    // A press adds it after the open step; dragged, it goes on the line it is let go over.
    <div
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(STEP_DRAG, kind);
        event.dataTransfer.effectAllowed = "copy";
        // What is dragged is the step's card, as it will stand on the canvas.
        const ghost = event.currentTarget.querySelector("[data-ghost]");
        if (ghost !== null) {
          event.dataTransfer.setDragImage(ghost, 24, 24);
        }
      }}
    >
      <Item
        onClick={() => {
          onAdd(kind);
        }}
        size="xs"
      >
        <ItemMedia align="center">
          {tile ? (
            <IconTile icon={each.icon} size="sm" />
          ) : (
            <Icon icon={each.icon} />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{i18n._(each.word)}</ItemTitle>
          {tile ? <ItemDescription>{i18n._(each.add)}</ItemDescription> : null}
        </ItemContent>
      </Item>
      <span aria-hidden="true" data-ghost {...stylex.props(styles.ghost)}>
        <Item variant="outline">
          <ItemMedia align="center">
            <IconTile icon={each.icon} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{i18n._(each.add)}</ItemTitle>
            <ItemDescription>{i18n._(each.word)}</ItemDescription>
          </ItemContent>
        </Item>
      </span>
    </div>
  );
};

/** The kinds in their groups, each group its section, what the search leaves of them. */
const KindSections = ({
  query,
  tile,
  onAdd,
}: {
  query: string;
  tile: boolean;
  onAdd: (kind: StepKindName) => void;
}) => {
  const { i18n } = useLingui();
  return addGroups.map((group) => {
    const kinds = group.kinds.filter((kind) =>
      holds(query, i18n._(stepKinds[kind].word), i18n._(stepKinds[kind].add))
    );
    const title = i18n._(group.label);
    return kinds.length === 0 ? null : (
      <SidePanelSection card={false} key={group.kinds.join(",")} title={title}>
        <span {...stylex.props(styles.rows)}>
          {kinds.map((kind) => (
            <KindRow key={kind} kind={kind} onAdd={onAdd} tile={tile} />
          ))}
        </span>
      </SidePanelSection>
    );
  });
};

/** The apps the workflow can use, each with its own mark: a step in it is a press away. */
const AppSection = ({
  apps,
  query,
  onAdd,
}: {
  apps: readonly PaletteApp[];
  query: string;
  onAdd: (kind: StepKindName) => void;
}) => {
  const { t } = useLingui();
  const found = apps.filter((app) => holds(query, app.name));
  if (found.length === 0) {
    return null;
  }
  const title = t({ message: "Apps", context: "the step palette's apps" });
  return (
    <SidePanelSection card={false} title={title}>
      <ItemGroup aria-label={title}>
        {found.map((app) => {
          const mark = markOf(app.name);
          return (
            <Item
              key={app.name}
              onClick={() => {
                onAdd("call");
              }}
              size="xs"
            >
              <ItemMedia align="center">
                {mark === undefined ? (
                  <IconTile icon={AppWindowIcon} size="sm" />
                ) : (
                  <BrandIcon
                    decorative
                    logo={mark}
                    name={app.name}
                    size="xs"
                    tile
                  />
                )}
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{app.name}</ItemTitle>
                {/* Only what is worth saying: an app with no account yet. */}
                {app.missing ? (
                  <ItemDescription>
                    <Badge dot size="sm" variant="warning">
                      {t`Not connected`}
                    </Badge>
                  </ItemDescription>
                ) : null}
              </ItemContent>
            </Item>
          );
        })}
      </ItemGroup>
    </SidePanelSection>
  );
};

/** The steps to add, by group, each a press away, with the apps first in the `apps` look. */
export const StepPalette = ({
  look,
  apps,
  onAdd,
  onClose,
}: {
  look: PaletteLook;
  apps: readonly PaletteApp[];
  onAdd: (kind: StepKindName) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const kinds = (
    <KindSections onAdd={onAdd} query={query} tile={look === "list"} />
  );
  return (
    <SidePanel aria-label={t`Add a step`} style={styles.palette}>
      <SidePanelContent>
        {/* No title over it: the search says what it is for, its close beside it. */}
        <span {...stylex.props(styles.search)}>
          <InputGroup style={styles.field}>
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={t`Find a step or an app`}
              onValueChange={setQuery}
              placeholder={t`Find a step or an app`}
              type="search"
              value={query}
            />
          </InputGroup>
          <Button
            aria-label={t`Close steps`}
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </span>
        {look === "apps" ? (
          <>
            <AppSection apps={apps} onAdd={onAdd} query={query} />
            {kinds}
          </>
        ) : (
          kinds
        )}
        <Text color="muted" size="sm">
          {t`Or ask Grasp in the chat below.`}
        </Text>
      </SidePanelContent>
    </SidePanel>
  );
};
