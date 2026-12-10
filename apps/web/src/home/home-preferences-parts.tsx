import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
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

import { descriptionOf } from "../connections/descriptions.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";
import type {
  HomeRecommendedSource,
  HomeSourceConnection,
} from "./home-sources.ts";

// The parts of Home's preferences (home-preferences-dialog.tsx): each a
// title, with a mark before it, and one short line, over what it holds;
// and the connections the person uses, each on or off, with a way to add
// one. None chosen is all of them, as core keeps it
// (`enabledConnectionIds`), and one at least stays on. To a person who
// uses none, it suggests a few the catalog offers them, each a link to
// connect it, and every connector after them.

const styles = stylex.create({
  part: { display: "grid", rowGap: space["3"] },
  said: { display: "grid", rowGap: space["1"] },
  // The title with its mark before it, in the list's colour.
  titled: { display: "flex", alignItems: "center", gap: space["2"] },
  // The quiet link under the list, at its start, its icon on the words' line.
  more: { justifySelf: "start" },
  moreRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    whiteSpace: "nowrap",
  },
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

/** The connectors suggested to a person who uses none, each with its Connect. */
const Recommended = ({
  title,
  recommended,
  onClose,
}: {
  title: string;
  recommended: readonly HomeRecommendedSource[];
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Card padding="none" variant="outline">
      <ItemGroup aria-label={title} separated>
        {recommended.map(({ key, entry, source }) => {
          // Read as it renders, in the page's language.
          const description = descriptionOf(entry);
          const { name } = source;
          return (
            <Item key={key} size="xs">
              <ItemMedia>
                <HomeSourceBadge source={source} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                {description === null ? null : (
                  <ItemDescription>{description}</ItemDescription>
                )}
              </ItemContent>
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
          );
        })}
      </ItemGroup>
    </Card>
  );
};

/** The connections the person uses, each with its mark, its name and its switch. */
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
}) => {
  const all = sources.map(({ id }) => id);
  const on =
    enabled.length === 0 ? all : all.filter((id) => enabled.includes(id));
  return (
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
  );
};

/**
 * The connections the brief reads, each on or off, and Add source; to a
 * person who uses none, the connectors suggested to them, else a line.
 * `onClose` closes the dialog as a link leaves it.
 */
export const Sources = ({
  sources,
  recommended,
  enabled,
  onChange,
  onClose,
}: {
  sources: readonly HomeSourceConnection[];
  recommended: readonly HomeRecommendedSource[];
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
