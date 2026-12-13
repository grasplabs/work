import { useState } from "react";

/** Only an untouched suggestion in this box can replace another. Restored
 * drafts, even with the same words as a suggestion, are the person's. */
export const useIdeaPicker = (
  { text, onText }: { text: string; onText: (next: string) => void },
  scope: string | undefined
) => {
  const [picked, setPicked] = useState<{
    scope: string | undefined;
    text: string;
  }>();
  const canPick =
    text.trim() === "" || (picked?.text === text && picked.scope === scope);
  const pick = (next: string) => {
    setPicked({ scope, text: next });
    onText(next);
  };
  return {
    handlePick: canPick ? pick : undefined,
    handleText: (next: string) => {
      setPicked(undefined);
      onText(next);
    },
  };
};
