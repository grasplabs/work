import { isRudeName, nameTrouble } from "@grasp-os/shared/soul-names";
import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input as TextInput } from "@grasp-os/ui/components/input";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect } from "react";

import { Why } from "../../components/why-tooltip.tsx";
import { SoulHead } from "../../souls/soul-head.tsx";
import { LookPicker } from "../look-picker.tsx";
import { look } from "../look-styles.ts";
import { Failed } from "../parts.tsx";
import { ofTeammate, useKept } from "../unsent-drafts.ts";
import { useChange } from "../use-change.ts";
import { keyOf, profileOf } from "./profile.ts";
import { section } from "./section-styles.ts";

const styles = stylex.create({
  face: { alignSelf: "center" },
});

/** Its face, name and role, seen here as they are changed and saved as one. */
export const Looks = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const { busy, failure, change } = useChange();
  const { teammateId, name, role, shape, hue } = teammate;
  const was = { name, role, shape, hue };
  /** Only what the person changed: the rest is saved as it is by then. */
  const [begun, setBegun] = useKept<Partial<typeof was>>(
    ofTeammate(teammateId, "look")
  );
  const now = { ...was, ...begun };
  /** Core has all of it already: saved, though its answer was lost, or changed alike elsewhere. */
  const saved =
    begun !== undefined &&
    now.name === name &&
    now.role === role &&
    now.shape === shape &&
    now.hue === hue;
  useEffect(() => {
    if (saved) {
      setBegun(undefined);
    }
  });
  /** Keeps what is changed; nothing once it is as it was, which leaving the page then doesn't ask about. */
  const begin = (changed: Partial<typeof was>) => {
    const next = { ...now, ...changed };
    const differs = {
      ...(next.name === name ? {} : { name: next.name }),
      ...(next.role === role ? {} : { role: next.role }),
      ...(next.shape === shape ? {} : { shape: next.shape }),
      ...(next.hue === hue ? {} : { hue: next.hue }),
    };
    setBegun(Object.keys(differs).length === 0 ? undefined : differs);
  };
  const same =
    now.name.trim() === name &&
    now.role.trim() === role &&
    now.shape === shape &&
    now.hue === hue;
  const held = (): string | undefined => {
    if (now.name.trim() === "") {
      return t`Give it a name first.`;
    }
    if (
      isRudeName(now.name) ||
      (now.name.trim() !== name && nameTrouble(now.name) !== undefined)
    ) {
      return t`Give it a name people can call it by.`;
    }
    // One with no set work yet can keep it so, and take another name or look.
    if (now.role.trim() === "" && role !== "") {
      return t`Say what it does first.`;
    }
    return undefined;
  };
  return (
    <SidePanelSection title={t`Name and look`}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (held() !== undefined || busy) {
            return;
          }
          // Shown as it is saved.
          const trimmed = { name: now.name.trim(), role: now.role.trim() };
          begin(trimmed);
          void (async () => {
            const changed = await change(
              async (session) =>
                await session.teammates.update({
                  ...keyOf(teammate),
                  profile: profileOf(teammate, { ...now, ...trimmed }),
                })
            );
            if (changed !== undefined) {
              setBegun(undefined);
            }
          })();
        }}
        {...stylex.props(look.stack, section.box)}
      >
        <span {...stylex.props(styles.face)}>
          <SoulHead look={now} size="lg" tried />
        </span>
        <LookPicker look={now} onLook={begin} />
        <Field>
          <FieldLabel>
            <Trans>Name</Trans>
          </FieldLabel>
          <TextInput
            autoComplete="off"
            maxLength={60}
            onValueChange={(next) => {
              begin({ name: next });
            }}
            readOnly={busy}
            value={now.name}
          />
        </Field>
        <Field>
          <FieldLabel>
            <Trans>What it does</Trans>
          </FieldLabel>
          <TextInput
            autoComplete="off"
            maxLength={120}
            onValueChange={(next) => {
              begin({ role: next });
            }}
            readOnly={busy}
            value={now.role}
          />
        </Field>
        {same ? null : (
          <div {...stylex.props(look.row)}>
            <Why why={held()}>
              <Button
                disabled={held() !== undefined || busy}
                focusableWhenDisabled
                size="sm"
                status={busy ? "loading" : "idle"}
                type="submit"
              >
                <Trans>Save</Trans>
              </Button>
            </Why>
            <Button
              disabled={busy}
              onClick={() => {
                setBegun(undefined);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        )}
        <Failed why={failure} />
      </form>
    </SidePanelSection>
  );
};
