import type { ListedSkill } from "@grasp-os/shared/skills";
import { useState } from "react";

import { useCore } from "../core/use-core.ts";
import { callSkills, composedText, emptyComposer } from "./compose-skill.ts";
import { ComposerView, SkillDocFrame } from "./skill-doc-dialog.tsx";

// The skills library's composer on its own, for a page that isn't the
// library: the chat's box (chat/composer/mention-panel.tsx). What is typed
// stays while the dialog is closed, until it is saved.

export const NewSkillDialog = ({
  open,
  onClose,
  onSaved,
  finalFocus,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (skill: ListedSkill) => void;
  finalFocus: () => HTMLElement | null | undefined;
}) => {
  const core = useCore();
  const [composer, setComposer] = useState(emptyComposer);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  return (
    <SkillDocFrame open={open} onClose={onClose} finalFocus={finalFocus}>
      <ComposerView
        busy={busy}
        composer={composer}
        failed={failed}
        onCompose={setComposer}
        onSave={(written) => {
          setBusy(true);
          setFailed(undefined);
          void (async () => {
            const text = composedText(written);
            const answer = await callSkills(
              core,
              async (skills) => await skills.save(text)
            );
            setBusy(false);
            if (answer.state === "refused") {
              setFailed(answer.message);
              return;
            }
            setComposer(emptyComposer);
            onSaved(answer.data);
          })();
        }}
      />
    </SkillDocFrame>
  );
};
