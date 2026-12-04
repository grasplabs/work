import { useSyncExternalStore } from "react";

// The sample's own state for as long as the page is open: what the person
// changed in a draft, sent, moved or added stays when the card closes, the
// view changes or another board shows the same card, and is gone on a
// reload. A preview's stand-in for what core will keep: one store per
// kind of thing, one value per key in it.

/** A store of one kind of value, by key, for the session. */
export const sessionStore = <T>() => {
  const values = new Map<string, T>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  /** A key's value: the given one until something changed it; the first read keeps it, so every later read is the same value. */
  const read = (key: string, initial: T): T => {
    const value = values.get(key);
    if (value !== undefined) {
      return value;
    }
    values.set(key, initial);
    return initial;
  };
  /** Changes a key's value from what it is now, and tells every reader. */
  const change = (key: string, initial: T, update: (was: T) => T) => {
    values.set(key, update(read(key, initial)));
    for (const listener of listeners) {
      listener();
    }
  };
  /** A key's value for the session, a way to change it from what it is now, and its value now, after an await. */
  const useValue = (
    key: string,
    initial: T
  ): [T, (update: (was: T) => T) => void, () => T] => {
    const value = useSyncExternalStore(
      subscribe,
      () => read(key, initial),
      () => initial
    );
    return [
      value,
      (update) => {
        change(key, initial, update);
      },
      () => read(key, initial),
    ];
  };
  /** A key's value for the session, or none while nothing has read it yet; reading it here keeps nothing. */
  const usePeek = (key: string): T | undefined => {
    const peek = () => values.get(key);
    return useSyncExternalStore(subscribe, peek, peek);
  };
  return { useValue, usePeek };
};
