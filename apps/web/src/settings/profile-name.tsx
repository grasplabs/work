import { Input } from "@grasp-os/ui/components/input";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { SettingRow } from "./section.tsx";
import type { SettingRowState } from "./section.tsx";

// Settings › Profile's name: the person's own, as Grasp calls them
// everywhere (`session.setName`). Saved when the field is left, or on
// Enter; Escape puts it back. Their sign-in set it when they first came
// in and doesn't again, so what they give stays.

/** The longest name core takes (`personNameSchema`). */
const nameMaxLength = 100;

/** The person's own name, as a setting's row. */
export const ProfileName = ({ name }: { name: string }) => {
  const { t } = useLingui();
  const { busy, dropped, failure, run } = useCoreAction();
  const [draft, setDraft] = useState<string | null>(null);
  // How its last save stands, said in the row (Setting row's `state`).
  const [state, setState] = useState<SettingRowState>("idle");
  // The name a failed save tried, kept for Try again.
  const [tried, setTried] = useState<string>();
  // What core last took: the frame's word on who is signed in catches up
  // on a later page.
  const [saved, setSaved] = useState(name);
  const send = (next: string): void => {
    setState("saving");
    void (async () => {
      const done = await run(async (session) => {
        await session.setName(next);
        return true;
      });
      if (done === true) {
        setSaved(next);
        setDraft(null);
        setTried(undefined);
        setState("saved");
      } else {
        setTried(next);
        setState("failed");
      }
    })();
  };
  const save = (): void => {
    const next = draft?.trim();
    // What was typed stays in the field until core takes it, so a failed
    // save keeps it, as the row says.
    if (next === undefined || next === "" || next === saved) {
      setDraft(null);
      return;
    }
    send(next);
  };
  return (
    <SettingRow
      {...(failure === undefined ? {} : { error: failure })}
      failed={t`Could not save. Your name is kept.`}
      dropped={dropped}
      help={t`How Grasp and your colleagues see you`}
      label={t`Name`}
      onRetry={() => {
        if (tried !== undefined) {
          send(tried);
        }
      }}
      status={state}
    >
      <Input
        maxLength={nameMaxLength}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
          if (event.key === "Escape") {
            setDraft(null);
            setState("idle");
          }
        }}
        onValueChange={(value) => {
          setDraft(value);
          setState("idle");
        }}
        // Read-only while its save runs, not disabled: a disabled field drops the keyboard's focus.
        readOnly={busy}
        size="sm"
        value={draft ?? saved}
      />
    </SettingRow>
  );
};
