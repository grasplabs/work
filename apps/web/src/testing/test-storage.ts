// A browser's storage that is full, for tests of what gives way then.

/**
 * `stored` as a browser's that is full with `most` things in it: with that
 * many there, whatever is written is refused.
 */
export const withRoomFor = (most: number, stored: Storage): Storage => ({
  length: stored.length,
  key: (at) => stored.key(at),
  getItem: (key) => stored.getItem(key),
  removeItem: (key) => {
    stored.removeItem(key);
  },
  clear: () => {
    stored.clear();
  },
  setItem: (key, value) => {
    if (stored.length >= most) {
      throw new DOMException("Full", "QuotaExceededError");
    }
    stored.setItem(key, value);
  },
});
