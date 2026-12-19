import type { TeammateHandoverItem } from "@grasp-os/shared/waiting";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { Running } from "../teammates/running.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { layout } from "./home-mail-styles.ts";

/** A teammate that changed hands: what waits with its new owner, or for an admin that it needs one. */
export const HomeHandoverBody = ({
  teammate,
}: {
  teammate: TeammateHandoverItem["teammate"];
}) => {
  const { teammateId, generation, name, ownerId, waiting } = teammate;
  const count = waiting ?? 0;
  const left = plural(count, {
    0: `Nothing waits to be checked. ${name} is paused until you wake it up.`,
    one: `# reply waits to be checked. ${name} is paused until you wake it up.`,
    other: `# replies wait to be checked. ${name} is paused until you wake it up.`,
  });
  return (
    <>
      <div {...stylex.props(cardStyles.parts, layout.edge)}>
        <Text as="p" size="sm">
          {ownerId === null ? (
            <Trans>
              Nobody can give {name} work, and nobody checks what it wrote.
            </Trans>
          ) : (
            left
          )}
        </Text>
      </div>
      <div {...stylex.props(layout.foot)}>
        {ownerId === null ? null : (
          <Running
            teammate={{ teammateId, generation, name, state: "paused" }}
          />
        )}
        <Button
          asChild
          size="sm"
          variant={ownerId === null ? "outline" : "ghost"}
        >
          <Link search={{ item: teammateId }} to="/teammates">
            {ownerId === null ? (
              <Trans>Choose an owner</Trans>
            ) : (
              <Trans>Open {name}</Trans>
            )}
          </Link>
        </Button>
      </div>
    </>
  );
};
