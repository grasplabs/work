import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Switch } from "@grasp-os/ui/components/switch";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useState } from "react";
import type { ReactNode } from "react";

import { AppLogo } from "../../connections/app-logo.tsx";
import { apps } from "../canvas/app-mark.tsx";

// The node studio (concept/workflow-nodes only): the rows every step's
// Health panel (direction D) is made of, so each step reads the same.

/** A way to open a thing elsewhere: a row with its arrow. */
export const ActionRow = ({
  icon,
  title,
}: {
  icon: IconData;
  title: string;
}) => (
  <Item
    onClick={() => {
      // The studio opens nothing yet.
    }}
    size="sm"
  >
    <ItemMedia>
      <Icon icon={icon} />
    </ItemMedia>
    <ItemContent>
      <ItemTitle>{title}</ItemTitle>
    </ItemContent>
    <ItemActions>
      <Icon icon={ChevronRightIcon} />
    </ItemActions>
  </Item>
);

/** A fact: its name, and its value at the row's end. */
export const Fact = ({ label, value }: { label: string; value: ReactNode }) => (
  <Item size="sm">
    <ItemContent>
      <ItemDescription>{label}</ItemDescription>
    </ItemContent>
    <ItemActions>{value}</ItemActions>
  </Item>
);

/** A setting: what it does, a line on what that means, a switch at the edge. */
export const SwitchRow = ({
  title,
  line,
  start,
}: {
  title: string;
  line: string;
  start: boolean;
}) => {
  const [on, setOn] = useState(start);
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{line}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch aria-label={title} checked={on} onCheckedChange={setOn} />
      </ItemActions>
    </Item>
  );
};

/** Exact's logo on a tile, the picture the card on the canvas draws. */
export const ExactMark = ({ size }: { size: "sm" | "default" }) => (
  <AppLogo
    logo={`https://logos.hunter.io/${apps.exact.domain}`}
    name={apps.exact.name}
    size={size}
  />
);
