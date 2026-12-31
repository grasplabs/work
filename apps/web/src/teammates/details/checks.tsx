import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { look } from "../look-styles.ts";
import type { Listed } from "../pages.tsx";
import { Failed } from "../parts.tsx";
import { PersonSelect } from "../person-select.tsx";
import { useChange } from "../use-change.ts";
import type { Person, Whom } from "../whom.ts";
import { keyOf } from "./profile.ts";
import { section } from "./section-styles.ts";

/** What a backup sees and may do, before one is chosen and after. */
const BackupMeans = ({
  backup,
  chosen,
  name,
}: {
  backup: string | undefined;
  /** Chosen, and not yet saved. */
  chosen: boolean;
  name: string;
}) => {
  if (backup === undefined) {
    return <Trans>A backup checks for you when you’re away.</Trans>;
  }
  return chosen ? (
    <Trans>
      {backup} will read everything {name} was asked and wrote, the older work
      too, and can copy and finish it.
    </Trans>
  ) : (
    <Trans>
      {backup} reads everything {name} is asked and writes, the older work too.
    </Trans>
  );
};

/** The owner's choice of who checks when they are away, with what that person then sees said before it is made. */
const Backup = ({
  teammate,
  people,
}: {
  teammate: Profile;
  people: Listed<Person>;
}) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  const { name, ownerId, management } = teammate;
  const backupId = management?.backupId ?? null;
  const backupName = management?.backupName ?? null;
  const now: Whom | null =
    backupId === null ? null : { userId: backupId, name: backupName ?? "" };
  /** Chosen, not saved; none while nothing else is. */
  const [next, setNext] = useState<{ person: Whom | null; told: string }>();
  const shown = next === undefined ? now : next.person;
  const changes =
    next !== undefined && (next.person?.userId ?? null) !== backupId;
  const whom = next?.told ?? "";
  return (
    <>
      <Field>
        <FieldLabel>
          <Trans>Backup</Trans>
        </FieldLabel>
        <PersonSelect
          chosen={shown}
          disabled={busy}
          none={t`Nobody`}
          onChoose={(person, told) => {
            setNext({ person, told });
          }}
          people={people}
          without={[ownerId]}
        />
      </Field>
      <Text as="p" color="muted" size="sm">
        <BackupMeans
          backup={changes && shown !== null ? whom : shown?.name}
          chosen={changes}
          name={name}
        />
      </Text>
      {changes ? (
        <div {...stylex.props(look.row)}>
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              void (async () => {
                const saved = await change(
                  async (session) =>
                    await session.teammates.update({
                      ...keyOf(teammate),
                      backupId: next.person?.userId ?? null,
                    })
                );
                if (saved !== undefined) {
                  setNext(undefined);
                }
              })();
            }}
            size="sm"
            status={busy ? "loading" : "idle"}
          >
            {next.person === null ? (
              <Trans>Remove {backupName}</Trans>
            ) : (
              <Trans>Let {whom} check</Trans>
            )}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setNext(undefined);
            }}
            size="sm"
            variant="ghost"
          >
            <Trans>Cancel</Trans>
          </Button>
        </div>
      ) : null}
      <Failed why={failure} />
    </>
  );
};

/** Who checks what it writes: whose it is, and who does when they are away. */
export const Checks = ({
  teammate,
  people,
  owns,
}: {
  teammate: Profile;
  people: Listed<Person>;
  /** The person is its owner, who alone chooses the backup. */
  owns: boolean;
}) => {
  const { t } = useLingui();
  const { ownerName, management } = teammate;
  const backupName = management?.backupName ?? null;
  return (
    <SidePanelSection title={t`Who checks`}>
      <div {...stylex.props(look.stack, section.box)}>
        <div {...stylex.props(look.row, look.small, section.line)}>
          <span {...stylex.props(look.muted)}>
            <Trans>Owner</Trans>
          </span>
          <span>{ownerName ?? t`No owner`}</span>
        </div>
        {owns ? <Backup people={people} teammate={teammate} /> : null}
        {!owns && backupName !== null ? (
          <div {...stylex.props(look.row, look.small, section.line)}>
            <span {...stylex.props(look.muted)}>
              <Trans>Backup</Trans>
            </span>
            <span>{backupName}</span>
          </div>
        ) : null}
      </div>
    </SidePanelSection>
  );
};
