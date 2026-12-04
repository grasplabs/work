import { isRecord } from "@grasp-os/shared/json";
import { vi } from "vite-plus/test";

/**
 * The line core writes for each App function run while `work` runs
 * (function-host.ts, `function.ran`): where it came from, its kind and
 * depth, without the request it was part of.
 */
export const functionRuns = async (
  work: () => Promise<unknown>
): Promise<Record<string, unknown>[]> => {
  const info = vi.spyOn(console, "info");
  try {
    await work();
    return info.mock.calls
      .map(([line]: unknown[]) => line)
      .filter(
        (line): line is Record<string, unknown> =>
          isRecord(line) && line.event === "function.ran"
      )
      .map(({ event: _event, requestId: _requestId, ...fields }) => fields);
  } finally {
    info.mockRestore();
  }
};

/** How many lines of `event` core writes, at any level, while `work` runs. */
export const timesLogged = async (
  event: string,
  work: () => Promise<unknown>
): Promise<number> => {
  const spies = [
    vi.spyOn(console, "info"),
    vi.spyOn(console, "warn"),
    vi.spyOn(console, "error"),
  ];
  try {
    await work();
    return spies
      .flatMap((spy) => spy.mock.calls)
      .filter(([line]: unknown[]) => isRecord(line) && line.event === event)
      .length;
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
};
