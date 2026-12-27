import type { Profile } from "@grasp-os/shared/teammates";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { look } from "../look-styles.ts";
import { Failed } from "../parts.tsx";
import { Running } from "../pause-toggle.tsx";
import { useChange } from "../use-change.ts";
import { keyOf, profileOf } from "./profile.ts";
import { section } from "./section-styles.ts";

/** Whether it runs, and whom it may write to. */
export const Runs = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  /** Where the switch was put, until the page has it from core: it answers the press at once. */
  const [asked, setAsked] = useState<boolean>();
  const { name, ownerId, state, management } = teammate;
  const outside = management?.outsideMail === "review";
  if (asked === outside) {
    setAsked(undefined);
  }
  return (
    <SidePanelSection title={t`What it may do`}>
      <div {...stylex.props(look.stack, section.box)}>
        <div {...stylex.props(look.row, look.small, section.line)}>
          <span>
            <Trans>Write to people outside the company</Trans>
          </span>
          <Switch
            aria-label={t`Write to people outside the company`}
            checked={failure === undefined ? (asked ?? outside) : outside}
            disabled={busy}
            onCheckedChange={(on) => {
              setAsked(on);
              void change(
                async (session) =>
                  await session.teammates.update({
                    ...keyOf(teammate),
                    profile: profileOf(teammate, {
                      outsideMail: on ? "review" : "off",
                    }),
                  })
              );
            }}
          />
        </div>
        <Failed why={failure} />
        {ownerId === null ? null : (
          <>
            <Text as="p" color="muted" size="sm">
              {state === "paused" ? (
                <Trans>{name} is paused. Nothing runs.</Trans>
              ) : (
                <Trans>While {name} is paused, nobody can give it work.</Trans>
              )}
            </Text>
            <Running teammate={teammate} />
          </>
        )}
      </div>
    </SidePanelSection>
  );
};
