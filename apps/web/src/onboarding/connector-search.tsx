import { isAppNamed } from "@grasp-os/shared/app-names";
import {
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type { CommandItemData } from "@grasp-os/ui/components/command";
import { PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { ConnectorLogo } from "../connections/connector-logo.tsx";
import { find } from "../connections/connectors.ts";
import type { Connector } from "../connections/connectors.ts";

// "Something else" on the documents step, and "Another platform" on the HR
// step: a search over the apps Grasp connects through Connectors, over
// the page, instead of a field that opened in its tile and pushed the grid
// about. A name the
// catalog doesn't hold is still asked for, as the last row, as typed.

/**
 * One row an app: the catalog can hold one twice (a built-in and one made from a URL), and the
 * search shows it once, as the one with a logo where only one has, in the first one's place.
 */
const oncePerName = (all: readonly Connector[]): Connector[] => {
  const kept = new Map<string, Connector>();
  for (const each of all) {
    const name = each.name.toLocaleLowerCase();
    const first = kept.get(name);
    if (first === undefined || (first.logo === null && each.logo !== null)) {
      kept.set(name, each);
    }
  }
  return [...kept.values()];
};

/** The value of the row that asks for what was typed. */
const askValue = "ask";

export const ConnectorSearch = ({
  open,
  onOpenChange,
  connectors,
  onPick,
  onAsk,
  placeholder,
}: {
  /** The search field's words, with an example of what to look for. */
  placeholder: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectors: readonly Connector[];
  /** One of the catalog's apps was chosen. */
  onPick: (connector: Connector) => Promise<void>;
  /** A name the catalog doesn't hold, asked for as typed. */
  onAsk: (name: string) => Promise<void>;
}) => {
  const { t } = useLingui();
  const [typed, setTyped] = useState("");
  const offered = oncePerName(find(connectors.filter((each) => each.offered)));
  const byKey = new Map(offered.map((each) => [each.key, each]));
  const name = typed.trim();
  // One the catalog holds, by its name or a product it reaches, is not asked for.
  const held = offered.some((each) => isAppNamed(each, name));
  const items: CommandItemData[] = offered.map((connector) => ({
    value: connector.key,
    label: connector.name,
    // A product a suite reaches finds it: "Gmail" finds Google Workspace.
    keywords: [
      connector.id,
      ...(connector.products ?? []),
      ...connector.categories,
    ],
    media: (
      <ConnectorLogo logo={connector.logo} name={connector.name} size="xs" />
    ),
  }));
  if (name !== "" && !held) {
    items.push({
      value: askValue,
      label: t`Ask for “${name}”`,
      // Always found by what was typed, whatever its words become in another language.
      keywords: [name],
      icon: PlusIcon,
    });
  }
  return (
    <CommandDialog
      aria-label={t`Search apps`}
      inputValue={typed}
      items={items}
      onAction={async (value) => {
        if (value === askValue) {
          await onAsk(name);
        } else {
          const connector = byKey.get(value);
          if (connector !== undefined) {
            await onPick(connector);
          }
        }
        setTyped("");
      }}
      onInputValueChange={setTyped}
      onOpenChange={(next) => {
        if (!next) {
          setTyped("");
        }
        onOpenChange(next);
      }}
      open={open}
      shortcut={null}
      size="lg"
      trigger={null}
    >
      <CommandInput aria-label={t`Search apps`} placeholder={placeholder} />
      <CommandEmpty>{t`Nothing matches. Type its name to ask for it.`}</CommandEmpty>
      <CommandList />
    </CommandDialog>
  );
};
