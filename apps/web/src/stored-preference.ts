import { useSyncExternalStore } from "react";

// A person's own UI preference, kept in this browser's storage as one
// word, one entry per person, as the theme is (frame/theme.ts), so someone
// else signing in here keeps theirs. Shown wherever it is drawn as soon as
// it is chosen, here or in another tab. The chat's box
// (chat/composer/composer-light.ts) is kept this way.

/** One kind of kept word: `name` keys it, `first` stands until a person chooses. */
export const keptWord = (name: string, first: string) => {
  const keyOf = (userId: string): string => `${name}:${userId}`;
  /** What the browser refused to keep: it holds for as long as the page is open. */
  const unkept = new Map<string, string>();
  const read = (userId: string): string => {
    const key = keyOf(userId);
    try {
      return unkept.get(key) ?? localStorage.getItem(key) ?? first;
    } catch {
      return first;
    }
  };
  const onChange = (changed: () => void): (() => void) => {
    const elsewhere = ({ key }: StorageEvent) => {
      // Another tab kept one since, or cleared them all.
      if (key === null) {
        unkept.clear();
      } else {
        unkept.delete(key);
      }
      changed();
    };
    document.addEventListener(name, changed);
    window.addEventListener("storage", elsewhere);
    return () => {
      document.removeEventListener(name, changed);
      window.removeEventListener("storage", elsewhere);
    };
  };
  return {
    /** Keeps `word` as `userId`'s choice, and shows it wherever it is drawn. */
    keep: (userId: string, word: string): void => {
      const key = keyOf(userId);
      try {
        localStorage.setItem(key, word);
        unkept.delete(key);
      } catch {
        unkept.set(key, word);
      }
      document.dispatchEvent(new Event(name));
    },
    /** The word `userId` chose, following a change made anywhere; `first` without one. */
    useWord: (userId: string | undefined): string =>
      useSyncExternalStore(
        onChange,
        () => (userId === undefined ? first : read(userId)),
        () => first
      ),
  };
};
