import type { Profile } from "@grasp-os/shared/teammates";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input as TextInput } from "@grasp-os/ui/components/input";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCore } from "../../core/use-core.ts";
import { isAddress } from "../../home/mail/recipients.ts";
import { Asks } from "../asks.tsx";
import { look } from "../look-styles.ts";
import { letGoOf } from "../sending.ts";
import { tellDesks } from "../sync.ts";
import { forget } from "../unsent-drafts.ts";
import { keyOf } from "./profile.ts";
import { section } from "./section-styles.ts";

/** The owner's: one customer's work, taken out for good. */
export const Customers = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const core = useCore();
  const { teammateId, name } = teammate;
  const [address, setAddress] = useState("");
  const whom = address.trim().toLowerCase();
  return (
    <SidePanelSection title={t`Remove a customer’s data`}>
      <div {...stylex.props(look.stack, section.box)}>
        <Field>
          <FieldLabel>
            <Trans>The customer’s email address</Trans>
          </FieldLabel>
          <TextInput
            autoCapitalize="none"
            autoComplete="off"
            inputMode="email"
            onValueChange={setAddress}
            placeholder={t`name@company.com`}
            value={address}
          />
        </Field>
        {isAddress(whom) ? (
          <Asks
            about={t`Everything ${name} was asked and wrote for this address goes. You can’t undo this, and ${name} can’t write to it again. What was said in a chat stays, and can still be used. Deleting that chat removes it there.`}
            ask={<Trans>Remove this customer</Trans>}
            onYes={async (session) => {
              await session.teammates.eraseContact({
                ...keyOf(teammate),
                address: whom,
              });
              // And what this tab still holds of them.
              forget(core, teammateId, whom);
              letGoOf(core, teammateId, whom);
              setAddress("");
              await tellDesks();
            }}
            title={t`Remove ${whom}?`}
            yes={t`Remove`}
          />
        ) : null}
      </div>
    </SidePanelSection>
  );
};
