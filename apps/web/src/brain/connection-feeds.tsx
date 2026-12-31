import type { Connection } from "@grasp-os/shared/brain";
import type {
  BrainConnectedSource,
  BrainSourceRef,
} from "@grasp-os/shared/brain-sources";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { CableIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useId } from "react";

import { brands } from "../connections/brands.ts";
import { formatDate } from "../format.ts";

// How the person's connections feed the Brain today: their own, and the
// shared ones they may read.

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  // A row's facts, side by side.
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** A letter or digit: what a whole word may not have beside it. */
const wordCharacter = /[\p{L}\p{N}]/u;

/** Whether `name` holds `brand` as a whole word ("Microsoft 365"). */
const namesBrand = (name: string, brand: string): boolean => {
  const at = name.indexOf(brand);
  if (at === -1) {
    return false;
  }
  const before = at === 0 ? " " : (name[at - 1] ?? " ");
  const after = name[at + brand.length] ?? " ";
  return !wordCharacter.test(before) && !wordCharacter.test(after);
};

/**
 * A connection's mark: the brand its name names as a whole word, of the
 * marks the product draws, else the cable. A guess is never drawn.
 */
const ConnectionMark = ({ name }: { name: string }) => {
  const lower = name.toLowerCase();
  const brand = Object.values(brands).find((each) =>
    namesBrand(lower, each.name.toLowerCase())
  );
  return (
    <ItemMedia>
      {brand === undefined ? (
        <Icon icon={CableIcon} />
      ) : (
        <BrandIcon
          decorative
          logo={brand.logo}
          name={brand.name}
          size="default"
          tile={false}
        />
      )}
    </ItemMedia>
  );
};

/**
 * How the person's connections feed the Brain. What an agent reads as one
 * item (a message, a page) through a connection of their own is kept in
 * their own Brain, for them alone (core's connections/captures/capture.ts,
 * GRA-1730); everything else agents search live, and the Brain keeps
 * nothing of it. A full copy comes with native sync. These connections
 * don't say which are the person's own, so the rule is said once.
 */
export const ConnectionFeeds = ({
  connections,
}: {
  connections: Connection[];
}) => {
  const heading = useId();
  // With no connection there is nothing to say how it feeds the Brain.
  if (connections.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>How your connections feed the Brain</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          When an agent reads for you through an account you connected yourself,
          the Brain keeps what it read for you alone, while that account stays
          connected: one Gmail message or attachment, one OneNote page, or the
          answer of a read in another app, the company’s records included.
          Everything else agents search live when you ask, and the Brain keeps
          nothing of it.
        </Trans>
      </Text>
      <ItemGroup>
        {connections.map(({ name, keepsReads, activityGap }, index) => (
          <Fragment key={name}>
            {index > 0 ? <ItemSeparator /> : null}
            <Item size="xs">
              <ConnectionMark name={name} />
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>
                  {keepsReads === true ? (
                    <Trans>
                      The Brain may keep, for you alone, some of what an agent
                      reads for you through this connection, while it stays
                      connected.
                    </Trans>
                  ) : (
                    <Trans>Searched live, nothing kept.</Trans>
                  )}
                </ItemDescription>
                {activityGap === true ? (
                  <Text size="sm" color="muted">
                    <Trans>
                      A gap: this connection can’t tell Grasp what changed in
                      it, so Grasp sees only what is done there through Grasp.
                    </Trans>
                  </Text>
                ) : null}
              </ItemContent>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
    </section>
  );
};

/** The shared connection a kept read's source is under: the first part of its ID. */
export const connectionOfSource = (
  source: BrainSourceRef
): string | undefined =>
  source.producer === "connected" ? source.id.split("/")[0] : undefined;

/**
 * The shared connections whose kept reads the person may read
 * (GRA-1831): what agents read through a connection an admin shared,
 * kept for the people the admin chose. One row a connection, not one a
 * record.
 */
export const SharedConnectionReads = ({
  connected,
}: {
  connected: BrainConnectedSource[];
}) => {
  const heading = useId();
  if (connected.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>What agents read through shared connections</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          The Brain keeps what agents read through these connections an admin
          shared, for the people the admin chose. It is what each system said
          when it was read, not kept up to date.
        </Trans>
      </Text>
      <ItemGroup>
        {connected.map(
          ({ connectionId, name, account, records, lastReadAt }, index) => {
            const lastRead = formatDate(lastReadAt);
            return (
              <Fragment key={connectionId}>
                {index > 0 ? <ItemSeparator /> : null}
                <Item size="xs">
                  <ConnectionMark name={name} />
                  <ItemContent>
                    <ItemTitle>
                      {account === null ? name : `${name} (${account})`}
                    </ItemTitle>
                    <ItemDescription>
                      <span {...stylex.props(styles.facts)}>
                        <span>
                          <Plural
                            one="# record kept"
                            other="# records kept"
                            value={records}
                          />
                        </span>
                        <span>
                          <Trans>Last read {lastRead}</Trans>
                        </span>
                      </span>
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </Fragment>
            );
          }
        )}
      </ItemGroup>
    </section>
  );
};
