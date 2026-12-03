/**
 * Keeps `work` running past the request that started it, where a request
 * can be cancelled under it: in workerd (outlive.workerd.ts). Anywhere
 * else (Node, a browser) nothing cancels work a caller stops waiting for,
 * so there is nothing to keep.
 */
export const outlive = (work: Promise<unknown>): void => {
  // Runs on by itself.
  void work;
};
