import { vi } from "vite-plus/test";
import { z } from "zod";

/**
 * How `event` about `about` (its log fields) is logged by `retry`, the
 * clock's try of an erasure that keeps failing: now, and two days on.
 */
export const loggedNowAndLater = async (
  event: string,
  about: Record<string, string>,
  retry: () => Promise<unknown>
): Promise<{ now: string[]; later: string[] }> => {
  const ours = z.object({
    event: z.literal(event),
    ...Object.fromEntries(
      Object.entries(about).map(([field, value]) => [field, z.literal(value)])
    ),
  });
  const levelsOf = async (): Promise<string[]> => {
    const spies = (["warn", "error"] as const).map((level) => ({
      level,
      spy: vi.spyOn(console, level),
    }));
    try {
      await retry();
      return spies.flatMap(({ level, spy }) =>
        spy.mock.calls
          .filter(([said]: unknown[]) => ours.safeParse(said).success)
          .map(() => level)
      );
    } finally {
      for (const { spy } of spies) {
        spy.mockRestore();
      }
    }
  };
  const now = await levelsOf();
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.now() + 2 * 24 * 60 * 60 * 1000,
  });
  try {
    return { now, later: await levelsOf() };
  } finally {
    vi.useRealTimers();
  }
};
