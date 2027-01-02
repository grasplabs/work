import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useState } from "react";

import { SoulHead } from "../souls/soul-head.tsx";
import { useRoleWords } from "../teammates/jobs.ts";
import { FieldHead } from "./field-parts.tsx";
import type { Soul } from "./souls.ts";
import { settled, useActions } from "./workflow-actions.ts";

// Which Soul a step asks, chosen from those that take work now.

const styles = stylex.create({
  // Its head and its name on one line, as the closed trigger shows them too.
  named: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
});

export const SoulPicker = ({
  asked,
  known,
  refused,
  locked,
  onSoul,
}: {
  /** The Soul the step asks now, by ID. */
  asked: string | undefined;
  /** Its name, as the step was drawn, until the Souls are read. */
  known: string | undefined;
  /** It takes no work now, as core found when it checked the draft. */
  refused: boolean;
  locked: boolean;
  onSoul: (soul: Soul) => void;
}) => {
  const { t } = useLingui();
  const actions = useActions();
  const roleWords = useRoleWords();
  const [souls, setSouls] = useState<readonly Soul[] | "failed">();
  const onRead = useEffectEvent(
    async () => await settled(async () => (await actions?.souls()) ?? [])
  );
  useEffect(() => {
    let left = false;
    const load = async (): Promise<void> => {
      const answer = await onRead();
      if (!left) {
        setSouls("error" in answer ? "failed" : answer.value);
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, []);
  // Until these are read, those read last.
  const choices =
    souls === undefined || souls === "failed"
      ? (actions?.soulsSeen() ?? [])
      : souls;
  const chosen = choices.find(({ teammateId }) => teammateId === asked);
  let problem: string | undefined;
  if (souls === "failed") {
    problem = t`Your Souls couldn't be loaded. Open this step again.`;
  } else if (souls !== undefined && refused) {
    problem =
      choices.length === 0
        ? t`No Soul takes work now.`
        : t`This Soul doesn't take work now. Choose another.`;
  }
  return (
    <Field data-invalid={problem !== undefined}>
      <FieldHead
        info={t`The Soul does this step in its own voice, with what it knows.`}
        label={t({ message: "Soul", context: "who writes" })}
      >
        <FieldLabel>{t({ message: "Soul", context: "who writes" })}</FieldLabel>
      </FieldHead>
      <Select
        disabled={locked}
        items={[
          ...choices.map(({ teammateId, name }) => ({
            value: teammateId,
            label: name,
          })),
          ...(chosen !== undefined || asked === undefined || known === undefined
            ? []
            : [{ value: asked, label: known }]),
        ]}
        onValueChange={(value) => {
          const soul = choices.find(({ teammateId }) => teammateId === value);
          if (soul !== undefined && value !== asked) {
            onSoul(soul);
          }
        }}
        value={asked ?? null}
      >
        <SelectTrigger truncate>
          {/* Closed, it shows who is asked as the list does: their face, then their name. */}
          {chosen === undefined ? null : (
            <SoulHead
              look={{ hue: chosen.hue, shape: chosen.shape }}
              pointable={false}
              size="sm"
            />
          )}
          <SelectValue placeholder={t`Choose a Soul`} />
        </SelectTrigger>
        <SelectContent>
          {choices.map(({ teammateId, name, role, hue, shape }) => (
            <SelectItem
              description={roleWords(role)}
              key={teammateId}
              label={name}
              value={teammateId}
            >
              <span {...stylex.props(styles.named)}>
                <SoulHead look={{ hue, shape }} size="sm" />
                {name}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {problem === undefined ? null : <FieldError match>{problem}</FieldError>}
    </Field>
  );
};
