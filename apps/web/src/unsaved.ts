import { useEffect, useEffectEvent, useId } from "react";

// What a person wrote and nobody has yet is in the tab's memory alone, so a
// reload or a closed tab loses it: the browser asks first, on every page, as
// it is kept while they are on another. Going elsewhere in Grasp asks
// nothing. Once their session ends nothing is asked either: what was theirs
// goes with it.

/** Whether something would be lost with the tab, by the name of what says so. */
const unsaved = new Map<string, () => boolean>();

const going = (event: BeforeUnloadEvent) => {
  if ([...unsaved.values()].some((loses) => loses())) {
    event.preventDefault();
  }
};

/** Has the browser ask before the page goes while `loses` says so, in place of what `name` said before. */
export const askBeforeGoing = (name: string, loses: () => boolean): void => {
  unsaved.set(name, loses);
  // Adding the same listener again changes nothing.
  window.addEventListener("beforeunload", going);
};

/** Asks nothing for `name` any more; without one, for nothing: the session ended. */
export const forgetUnsaved = (name?: string): void => {
  if (name === undefined) {
    unsaved.clear();
  } else {
    unsaved.delete(name);
  }
};

/** Has the browser ask before the page goes, while this is shown and `when` says so. */
export const useAsksBeforeGoing = (when: () => boolean): void => {
  const name = useId();
  const loses = useEffectEvent(when);
  useEffect(() => {
    askBeforeGoing(name, () => loses());
    return () => {
      forgetUnsaved(name);
    };
  }, [name]);
};
