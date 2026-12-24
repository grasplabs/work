import { chatPlatformName as placeName } from "@grasp-os/shared/chat";
import type {
  StephenPlaceSetting,
  StephenReach,
} from "@grasp-os/shared/stephen-reach";
import type { StephenWeek } from "@grasp-os/shared/stephen-requests";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { Switch } from "@grasp-os/ui/components/switch";
import { Icon, MessageCircleIcon, PlusIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { placeMarks } from "../frame/brands.ts";
import { useSavedSwitch } from "../use-saved-switch.ts";
import { AgentFailure } from "./agent-failure.tsx";
import { SettingRow, SettingsGroup } from "./section.tsx";
import {
  AudienceControl,
  chosenOf,
  placeAudienceOf,
} from "./stephen-audience.tsx";
import { StephenCard } from "./stephen-card.tsx";
import { useAgentChange } from "./use-agent-change.ts";
import type { Change } from "./use-agent-change.ts";

// Settings › Chat apps, for admins: whether Stephen answers in the
// company's chat apps and who can talk to him there (stephen-card.tsx),
// then the places people reach him, each managed in a sheet. A place only
// narrows the card over it; core holds him to both from the next message
// (stephen-reach.ts). Every control saves at once, and only what it sets.

const styles = stylex.create({
  // On a phone a place's state and "Manage" stay beside its name.
  words: { flexBasis: "8rem" },
});

/** The chat apps Stephen can be added to. */
const addable = ["teams", "slack"] as const;

const placeIcon = (place: string): IconData =>
  placeMarks[place] ?? MessageCircleIcon;

/** One place in its sheet: on or off there, who can talk to him there, and whether he acts there. */
const PlacePanel = ({
  place,
  off,
  teams,
  can,
  change: save,
}: {
  place: StephenPlaceSetting;
  /** Whether he answers nobody in any chat app, so nothing here has effect yet. */
  off: boolean;
  teams: StephenReach["teams"];
  can: boolean;
  change: Change;
}) => {
  const { t } = useLingui();
  const [failure, setFailure] = useState<string>();
  const change: Change = async (action) => {
    setFailure(undefined);
    return await save(action, setFailure);
  };
  const name = placeName(place.place);
  const answer = useSavedSwitch(
    place.audience.who !== "nobody",
    async (on) =>
      await change(async (session) => {
        await session.connections.setStephenPlace(
          place.place,
          { who: on ? "asStephen" : "nobody" },
          undefined
        );
      })
  );
  const act = useSavedSwitch(
    place.acts,
    async (acts) =>
      await change(async (session) => {
        await session.connections.setStephenPlace(place.place, undefined, acts);
      })
  );
  return (
    <>
      <SheetHeader>
        <SheetTitle>{name}</SheetTitle>
        {off ? (
          <SheetDescription>
            {t`Stephen answers nobody in any chat app now.`}
          </SheetDescription>
        ) : null}
      </SheetHeader>
      <SheetBody>
        <AgentFailure>{failure}</AgentFailure>
        <FieldGroup controls="fit">
          <SettingRow label={t`Answer in ${name}`}>
            <Switch {...answer} disabled={!can} />
          </SettingRow>
          <SettingRow
            help={t`Never more people than in all chat apps.`}
            label={t`Who can talk to Stephen here`}
          >
            <AudienceControl
              editable={can}
              key={JSON.stringify(place.audience)}
              label={t`Who can talk to Stephen here`}
              offers={["same", "teams", "nobody"]}
              same={t`Same as all chat apps`}
              teams={teams}
              value={chosenOf(place.audience)}
              onSave={async (chosen) => {
                await change(async (session) => {
                  await session.connections.setStephenPlace(
                    place.place,
                    placeAudienceOf(chosen),
                    undefined
                  );
                });
              }}
            />
          </SettingRow>
          <SettingRow
            help={t`When off, Stephen only answers questions.`}
            label={t`Allow actions here`}
          >
            <Switch {...act} disabled={!can} />
          </SettingRow>
        </FieldGroup>
      </SheetBody>
    </>
  );
};

/** The chat apps he can still be added to, in a menu at the head of their list. */
const AddPlace = ({
  places,
  disabled,
  change,
}: {
  places: readonly string[];
  disabled: boolean;
  change: Change;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild disabled={disabled}>
      <Button size="xs" variant="outline">
        <Icon icon={PlusIcon} />
        <Trans>Add chat app</Trans>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {places.map((place) => (
        <DropdownMenuItem
          icon={placeIcon(place)}
          key={place}
          onSelect={() => {
            void change(async (session) => {
              await session.connections.setStephenPlace(
                place,
                { who: "asStephen" },
                true
              );
            });
          }}
        >
          {placeName(place)}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** One place in the list: its mark and name, on or off, and what is narrower there. */
const PlaceRow = ({
  icon,
  name,
  note,
  on,
  children,
}: {
  icon: IconData;
  name: string;
  note: string | undefined;
  on: boolean;
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <Item size="xs">
      <ItemMedia align="center">
        <Icon icon={icon} />
      </ItemMedia>
      <ItemContent style={styles.words}>
        <ItemTitle>{name}</ItemTitle>
        {note === undefined ? null : <ItemDescription>{note}</ItemDescription>}
      </ItemContent>
      <ItemActions>
        <Badge size="sm" variant={on ? "success" : "secondary"}>
          {on ? t`On` : t`Off`}
        </Badge>
        {children}
      </ItemActions>
    </Item>
  );
};

export const ChatAppsSettings = ({
  reach,
  week,
}: {
  reach: StephenReach;
  week: StephenWeek | null;
}) => {
  const { t } = useLingui();
  const { busy, change, failure } = useAgentChange();
  const can = !busy;
  const [opened, setOpened] = useState<string | null>(null);
  const toAdd = addable.filter(
    (one) => !reach.places.some(({ place }) => place === one)
  );
  const off = !reach.on || reach.audience.who === "nobody";
  const openPlace = reach.places.find(({ place }) => opened === place);
  /** What is narrower in a place than in every chat app; nothing for one that is off. */
  const noteOf = ({
    audience: { who },
    acts,
  }: StephenPlaceSetting): string | undefined => {
    if (who === "teams") {
      return acts ? t`Selected teams only` : t`Selected teams only, no actions`;
    }
    return who === "nobody" || acts ? undefined : t`No actions`;
  };
  return (
    <>
      <AgentFailure>{failure}</AgentFailure>
      <StephenCard can={can} change={change} reach={reach} week={week} />
      <SettingsGroup
        actions={
          toAdd.length > 0 ? (
            <AddPlace change={change} disabled={!can} places={toAdd} />
          ) : undefined
        }
        flush
        title={t`Where people can reach Stephen`}
      >
        <ItemGroup separated aria-label={t`Where people can reach Stephen`}>
          <PlaceRow
            icon={MessageCircleIcon}
            key="grasp"
            name={t`Grasp chat`}
            note={t`Always on for everyone with Grasp`}
            on
          />
          {reach.places.map((place) => {
            const name = placeName(place.place);
            return (
              <PlaceRow
                icon={placeIcon(place.place)}
                key={place.place}
                name={name}
                note={noteOf(place)}
                on={!off && place.audience.who !== "nobody"}
              >
                <Button
                  aria-label={t`Manage ${name}`}
                  onClick={() => {
                    setOpened(place.place);
                  }}
                  size="sm"
                  variant="ghost"
                >
                  {t`Manage`}
                </Button>
              </PlaceRow>
            );
          })}
        </ItemGroup>
      </SettingsGroup>
      <Sheet
        onOpenChange={(open, details) => {
          if (!can) {
            details.cancel();
            return;
          }
          if (!open) {
            setOpened(null);
          }
        }}
        open={openPlace !== undefined}
      >
        <SheetContent size="lg">
          {openPlace === undefined ? null : (
            <PlacePanel
              can={can}
              change={change}
              off={off}
              place={openPlace}
              teams={reach.teams}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
};
