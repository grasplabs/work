import type { Profile } from "@grasp-os/shared/teammates";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Asks } from "../asks.tsx";
import { look } from "../look-styles.ts";
import type { Listed } from "../pages.tsx";
import { PersonSelect } from "../person-select.tsx";
import { tellDesks } from "../sync.ts";
import type { Person, Whom } from "../whom.ts";
import { keyOf } from "./profile.ts";
import { section } from "./section-styles.ts";

/** An admin's: someone else looks after it from now on. */
export const Owner = ({
  teammate,
  people,
}: {
  teammate: Profile;
  people: Listed<Person>;
}) => {
  const { t } = useLingui();
  const [next, setNext] = useState<Whom | null>(null);
  const [whom, setWhom] = useState("");
  const { name, ownerId } = teammate;
  return (
    <SidePanelSection
      title={ownerId === null ? t`Choose an owner` : t`Change owner`}
    >
      <div {...stylex.props(look.stack, section.box)}>
        <PersonSelect
          chosen={next}
          label={t`New owner`}
          none={t`Choose someone`}
          onChoose={(person, told) => {
            setNext(person);
            setWhom(told);
          }}
          people={people}
          without={[ownerId]}
        />
        {next === null ? null : (
          <Asks
            about={t`${whom} will see everything ${name} was asked and wrote. ${name} is paused until ${whom} wakes it up, and has no backup any more.`}
            ask={<Trans>Give to {whom}</Trans>}
            onYes={async (session) => {
              await session.teammates.update({
                ...keyOf(teammate),
                ownerId: next.userId,
              });
              setNext(null);
              await tellDesks();
            }}
            title={t`Give ${name} to ${whom}?`}
            yes={ownerId === null ? t`Make owner` : t`Change owner`}
          />
        )}
      </div>
    </SidePanelSection>
  );
};
