import { playbookToShare } from "@grasp-os/shared/playbook-parts";
import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Why } from "../components/why-tooltip.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { useChange } from "./use-change.ts";

// Lets everyone in the company get their own copy of a Soul: its owner reads
// over what goes with it, and can take it back. Core keeps what was shared
// as it was then, and gives nothing of the Soul's work.

const styles = stylex.create({
  box: { gap: space["3"], padding: space["4"] },
  form: { gap: space["3"] },
});

/** As much as core takes of what it says it does. */
const DESCRIPTION = 120;

/** What of a Soul its owner shares. */
interface Going {
  description: string;
  playbook: string;
}

/** What goes with it, which its owner reads over first. */
const Goes = ({
  going,
  busy,
  onChange,
  onShare,
  onCancel,
}: {
  going: Going;
  busy: boolean;
  onChange: (going: Going) => void;
  onShare: () => void;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
  const lacks = going.description.trim() === "" || going.playbook.trim() === "";
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!lacks && !busy) {
          onShare();
        }
      }}
      {...stylex.props(look.stack, styles.form)}
    >
      <FieldGroup>
        <Field>
          <FieldLabel>
            <Trans>What colleagues see</Trans>
          </FieldLabel>
          <Input
            autoFocus
            maxLength={DESCRIPTION}
            onValueChange={(description) => {
              onChange({ ...going, description });
            }}
            readOnly={busy}
            value={going.description}
          />
        </Field>
        <Field>
          <FieldLabel>
            <Trans>How it works</Trans>
          </FieldLabel>
          <Textarea
            onValueChange={(playbook) => {
              onChange({ ...going, playbook });
            }}
            readOnly={busy}
            rows={6}
            value={going.playbook}
          />
        </Field>
      </FieldGroup>
      <span {...stylex.props(look.row)}>
        <Why why={lacks ? t`Fill in both first.` : undefined}>
          <Button
            disabled={lacks || busy}
            focusableWhenDisabled
            size="sm"
            status={busy ? "loading" : "idle"}
            type="submit"
          >
            <Trans>Share</Trans>
          </Button>
        </Why>
        <Button disabled={busy} onClick={onCancel} size="sm" variant="ghost">
          <Trans>Cancel</Trans>
        </Button>
      </span>
    </form>
  );
};

export const Share = ({
  teammate,
  owns,
}: {
  teammate: Profile;
  /** The person is its owner, who alone shares it. */
  owns: boolean;
}) => {
  const { t } = useLingui();
  const reading = useCoreAction();
  const { change, clear, ...changing } = useChange();
  const busy = reading.busy || changing.busy;
  const [going, setGoing] = useState<Going>();
  const { teammateId, generation, name, role, state, management } = teammate;
  const key = { teammateId, generation };
  const blueprint = management?.blueprintId ?? null;
  // One with no set work yet is nothing to share.
  if (blueprint === null && !(owns && state === "active" && role !== "")) {
    return null;
  }
  const read = async () => {
    const book = await reading.run(
      async ({ teammates }) => await teammates.playbook({ ...key, limit: 1 }),
      undefined,
      { repeatable: true }
    );
    if (book !== undefined) {
      // What its owner noted stays with them: they read over what really goes.
      setGoing({
        description: role,
        playbook: playbookToShare(book.items[0]?.body ?? ""),
      });
    }
  };
  const share = async (what: Going) => {
    const shared = await change(
      async ({ teammates }) =>
        await teammates.blueprints.mark({ ...key, ...what })
    );
    if (shared !== undefined) {
      setGoing(undefined);
    }
  };
  return (
    <SidePanelSection title={t`Company`}>
      <div {...stylex.props(look.stack, styles.box)}>
        {blueprint === null ? null : (
          <>
            <span {...stylex.props(look.small)}>
              <Trans>Colleagues can get their own {name}.</Trans>
            </span>
            <span>
              <Button
                disabled={busy}
                onClick={() => {
                  void change(async ({ teammates }) => {
                    await teammates.blueprints.unmark({ blueprint });
                  });
                }}
                size="sm"
                status={busy ? "loading" : "idle"}
                variant="outline"
              >
                <Trans>Stop sharing</Trans>
              </Button>
            </span>
          </>
        )}
        {blueprint === null && going === undefined ? (
          <span>
            <Button
              disabled={busy}
              onClick={() => {
                void read();
              }}
              size="sm"
              status={busy ? "loading" : "idle"}
              variant="outline"
            >
              <Trans>Share {name}</Trans>
            </Button>
          </span>
        ) : null}
        {blueprint === null && going !== undefined ? (
          <Goes
            busy={busy}
            going={going}
            onCancel={() => {
              clear();
              setGoing(undefined);
            }}
            onChange={setGoing}
            onShare={() => {
              void share(going);
            }}
          />
        ) : null}
        <Failed why={reading.failure ?? changing.failure} />
      </div>
    </SidePanelSection>
  );
};
