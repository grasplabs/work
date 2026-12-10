import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { HomeSourceBadge } from "./home-source-badge.tsx";
import type { HomeSourceConnection } from "./home-sources.ts";

// The parts of Home's preferences (home-preferences-dialog.tsx): each a
// title, with a mark before it, and a line, over what it holds; and the
// connections the person uses, each on or off. None chosen is all of
// them, as core keeps it (`enabledConnectionIds`), and one at least stays
// on.

const styles = stylex.create({
  part: { display: "grid", rowGap: space["3"] },
  said: { display: "grid", rowGap: space["1"] },
  // The title with its mark before it, in the list's colour.
  titled: { display: "flex", alignItems: "center", gap: space["2"] },
});

/** A part of the dialog: its title (with a mark before it), its line, and what it holds. */
export const Part = ({
  title,
  line,
  mark,
  children,
}: {
  title: string;
  line: string;
  mark?: ReactNode;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.part)}>
      <div {...stylex.props(styles.said)}>
        <div {...stylex.props(styles.titled)}>
          {mark}
          <Heading id={id} level={3} size="2xs">
            {title}
          </Heading>
        </div>
        <Text color="muted" size="sm">
          {line}
        </Text>
      </div>
      {children}
    </section>
  );
};

/** The connections the brief reads, each with its mark, its name and its switch. */
export const Sources = ({
  sources,
  enabled,
  onChange,
}: {
  sources: readonly HomeSourceConnection[];
  enabled: readonly string[];
  onChange: (enabled: string[]) => void;
}) => {
  const { t } = useLingui();
  const title = t({ message: "Sources", context: "the apps Home reads" });
  const all = sources.map(({ id }) => id);
  const on =
    enabled.length === 0 ? all : all.filter((id) => enabled.includes(id));
  return (
    <Part line={t`Grasp reads these when they involve you.`} title={title}>
      {sources.length === 0 ? (
        <Text color="muted" size="sm">
          {t`Connect your apps on Integrations, and Grasp reads them for you.`}
        </Text>
      ) : (
        <Card padding="none" variant="outline">
          <ItemGroup aria-label={title} separated>
            {sources.map(({ id, source }) => {
              const checked = on.includes(id);
              const name =
                source.account === null
                  ? source.name
                  : `${source.name} (${source.account})`;
              return (
                <Item key={id} size="xs">
                  <ItemMedia>
                    <HomeSourceBadge source={source} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{name}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-label={name}
                      checked={checked}
                      // The brief reads one at least: none chosen is all.
                      disabled={checked && on.length === 1}
                      onCheckedChange={(next) => {
                        const kept = next
                          ? [...on, id]
                          : on.filter((each) => each !== id);
                        onChange(kept.length === all.length ? [] : kept);
                      }}
                    />
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        </Card>
      )}
    </Part>
  );
};
