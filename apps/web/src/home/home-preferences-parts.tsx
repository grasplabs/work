import type { HomeItemSource } from "@grasp-os/shared/waiting";
import { Button } from "@grasp-os/ui/components/button";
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
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowRightIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { ReactNode } from "react";

import type { Integration } from "../connections/integrations.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// The parts of Home's preferences (home-preferences-dialog.tsx): each a
// title, with a mark before it, and one short line, over what it holds;
// and the connections the person may choose for Home, each on or off as
// core keeps it (`enabledConnectionIds`: only a connection named there is
// read), with a way to add one. To a person who uses none, it suggests the
// work accounts they could connect, each a link to connect it, and every
// connector after them.

const styles = stylex.create({
  part: { display: "grid", rowGap: space["3"] },
  said: { display: "grid", rowGap: space["1"] },
  // The title with its mark before it, in the list's colour.
  titled: { display: "flex", alignItems: "center", gap: space["2"] },
  // A row stays on one line: the name gives way first, cut with an
  // ellipsis that shows it whole on hover.
  words: { flexBasis: 0 },
  line: { display: "block" },
  // The quiet link under the list, at its start, its icon on the words' line.
  more: { justifySelf: "start" },
  moreRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    whiteSpace: "nowrap",
  },
});

/** A connection the person may choose for Home, as its app is marked. */
export interface HomeSourceConnection {
  id: string;
  source: HomeItemSource;
}

/** A part of the dialog: its title (with a mark before it), its line, and what it holds. */
export const Part = ({
  title,
  line,
  mark,
  busy = false,
  children,
}: {
  title: string;
  line: string;
  mark?: ReactNode;
  /** While what it holds is being read. */
  busy?: boolean;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section
      aria-busy={busy || undefined}
      aria-labelledby={id}
      {...stylex.props(styles.part)}
    >
      <div {...stylex.props(styles.said)}>
        <div {...stylex.props(styles.titled)}>
          {mark}
          <Heading id={id} level={3} size="2xs">
            {title}
          </Heading>
        </div>
        <Text color="muted" size="sm" truncate>
          {line}
        </Text>
      </div>
      {children}
    </section>
  );
};

/** A row's name on one line, whole on hover where it is cut. */
const Name = ({ children }: { children: string }) => (
  <ItemContent style={styles.words}>
    <ItemTitle>
      <Text
        as="span"
        color="default"
        size="sm"
        style={styles.line}
        truncate
        weight="medium"
      >
        {children}
      </Text>
    </ItemTitle>
  </ItemContent>
);

/** A quiet link to Connectors under the list, with its icon; it closes the dialog. */
const ToConnectors = ({
  onClose,
  adding,
}: {
  onClose: () => void;
  /** Adds a source (a plus before it), else leads to every connector (an arrow after it). */
  adding: boolean;
}) => {
  const { t } = useLingui();
  return (
    <TextLink asChild style={styles.more} variant="plain">
      <Link onClick={onClose} to="/connectors">
        <span {...stylex.props(styles.moreRow)}>
          {adding ? <Icon icon={PlusIcon} /> : null}
          {adding
            ? t({ message: "Add source", context: "an app for Home to read" })
            : t`All connectors`}
          {adding ? null : <Icon icon={ArrowRightIcon} />}
        </span>
      </Link>
    </TextLink>
  );
};

/** The work accounts suggested to a person who uses none, each with its Connect. */
const Recommended = ({
  title,
  recommended,
  onClose,
}: {
  title: string;
  recommended: readonly Integration[];
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Card padding="none" variant="outline">
      <ItemGroup aria-label={title} separated>
        {recommended.map(({ key, id, name, logo }) => (
          <Item key={key} size="xs">
            <ItemMedia>
              <HomeSourceBadge source={{ id, name, logo }} />
            </ItemMedia>
            <Name>{name}</Name>
            <ItemActions>
              <Button asChild size="xs" variant="outline">
                <Link
                  aria-label={t`Connect ${name}`}
                  onClick={onClose}
                  params={{ integration: key }}
                  to="/connectors/$integration"
                >
                  {t({ message: "Connect", context: "connects an app" })}
                </Link>
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </Card>
  );
};

/** The connections the person may choose, each with its mark, its name and its switch. */
const Switches = ({
  title,
  sources,
  enabled,
  onChange,
}: {
  title: string;
  sources: readonly HomeSourceConnection[];
  enabled: readonly string[];
  onChange: (enabled: string[]) => void;
}) => (
  <Card padding="none" variant="outline">
    <ItemGroup aria-label={title} separated>
      {sources.map(({ id, source }) => {
        const name =
          source.account === null || source.account === undefined
            ? source.name
            : `${source.name} (${source.account})`;
        return (
          <Item key={id} size="xs">
            <ItemMedia>
              <HomeSourceBadge source={source} />
            </ItemMedia>
            <Name>{name}</Name>
            <ItemActions>
              <Switch
                aria-label={name}
                checked={enabled.includes(id)}
                onCheckedChange={(next) => {
                  onChange(
                    next
                      ? [...enabled, id]
                      : enabled.filter((each) => each !== id)
                  );
                }}
              />
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  </Card>
);

/**
 * The connections Home may read, each on or off, and Add source; to a
 * person who uses none, the work accounts suggested to them, and every
 * connector. `onClose` closes the dialog as a link leaves it.
 */
export const Sources = ({
  sources,
  recommended,
  enabled,
  onChange,
  onClose,
}: {
  sources: readonly HomeSourceConnection[];
  recommended: readonly Integration[];
  enabled: readonly string[];
  onChange: (enabled: string[]) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const title = t({ message: "Sources", context: "the apps Home reads" });
  if (sources.length > 0) {
    return (
      <Part line={t`The apps Grasp reads for you.`} title={title}>
        <Switches
          enabled={enabled}
          onChange={onChange}
          sources={sources}
          title={title}
        />
        <ToConnectors adding onClose={onClose} />
      </Part>
    );
  }
  return (
    <Part line={t`Connect an app, and Grasp reads it for you.`} title={title}>
      {recommended.length === 0 ? null : (
        <Recommended
          onClose={onClose}
          recommended={recommended}
          title={title}
        />
      )}
      <ToConnectors adding={false} onClose={onClose} />
    </Part>
  );
};
