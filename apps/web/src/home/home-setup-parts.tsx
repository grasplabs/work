import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { setupStyles } from "./home-setup-styles.ts";

// The pieces every part of Home's setup (home-setup.tsx) is drawn with:
// a part's title and one line, a row that didn't load, a row on its way.

/** A part of the setup: its title, its one line, and its rows. */
export const Part = ({
  title,
  line,
  busy = false,
  children,
}: {
  title: string;
  line: string;
  /** While what its rows show is being read. */
  busy?: boolean;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section
      aria-busy={busy || undefined}
      aria-labelledby={id}
      {...stylex.props(setupStyles.part)}
    >
      <div {...stylex.props(setupStyles.said)}>
        <Heading id={id} level={3} size="2xs">
          {title}
        </Heading>
        <Text color="muted" size="sm" truncate>
          {line}
        </Text>
      </div>
      {children}
    </section>
  );
};

/** Its apps didn't load: one quiet line, and asking again. */
export const NotLoaded = ({
  title,
  busy,
  again,
}: {
  title: string;
  /** Read again now: its button keeps focus, and waits. */
  busy: boolean;
  again: () => void;
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={title} separated>
      <Item size="xs">
        <ItemContent style={setupStyles.words}>
          <Text color="muted" size="sm" style={setupStyles.line} truncate>
            {t`This didn't load`}
          </Text>
        </ItemContent>
        <ItemActions>
          <Button
            onClick={again}
            size="xs"
            status={busy ? "loading" : "idle"}
            variant="ghost"
          >
            {t`Try again`}
          </Button>
        </ItemActions>
      </Item>
    </ItemGroup>
  );
};

/** While the dialog's first read is on its way: one row's boxes, waiting. */
export const Waiting = ({ title }: { title: string }) => (
  <ItemGroup aria-label={title} separated>
    <Item loading size="xs">
      <ItemMedia align="center" />
      <ItemContent>
        <ItemTitle />
      </ItemContent>
    </Item>
  </ItemGroup>
);
