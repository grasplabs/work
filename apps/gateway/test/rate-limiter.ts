/**
 * Cloudflare's rate limiter as the gateway binds it (`MAIL_LIMIT`,
 * `BUILD_LIMIT`): `limit` calls a key passes per window, and `nextWindow`
 * starts the next one, so no test waits for a minute to pass.
 */
export const rateLimiter = (limit: number) => {
  const counts = new Map<string, number>();
  return {
    limit: async ({ key }: { key: string }) => {
      const count = counts.get(key) ?? 0;
      if (count >= limit) {
        return await Promise.resolve({ success: false });
      }
      counts.set(key, count + 1);
      return await Promise.resolve({ success: true });
    },
    nextWindow: () => {
      counts.clear();
    },
  };
};
