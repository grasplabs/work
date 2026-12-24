import { startTransition, useOptimistic } from "react";

/**
 * A switch that shows its new state at once while `save` runs, then what
 * core holds: `checked` as read again, so a refused change goes back.
 */
export const useSavedSwitch = (
  checked: boolean,
  save: (next: boolean) => Promise<unknown>
) => {
  const [shown, show] = useOptimistic(checked);
  return {
    checked: shown,
    onCheckedChange: (next: boolean): void => {
      // Begun outside the transition, which would hold back what `save` shows
      // of itself (that it runs) until it is done.
      const saved = save(next);
      startTransition(async () => {
        show(next);
        await saved;
      });
    },
  };
};
