import { readFileSync } from "node:fs";
import path from "node:path";

import {
  functionArgsMaxBytes,
  functionResultMaxBytes,
  invocationMaxReads,
  waitedCallWallMs,
} from "@grasp-os/shared/function-limits";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { commitMaxWrites } from "@grasp-os/shared/stores";
import { describe, expect, it } from "vite-plus/test";

import {
  callMaxDepth,
  callMaxNested,
  callMaxResourceRequests,
} from "../core/src/call-limits.ts";
import { guidesDir } from "./agent-guides.ts";

// The limits the guides tell a builder, and the chat's agent that builds
// for them, held to what the platform enforces: a limit changed in code
// and not in its guide fails here.

/** Each row of the table under "## Limits" in `guide`: its limit and its maximum. */
const limitsIn = (guide: string): Record<string, string> => {
  const page = readFileSync(path.join(guidesDir, guide), "utf-8");
  const [, section = ""] = page.split("\n## Limits\n");
  return Object.fromEntries(
    section
      .split("\n")
      .filter((line) => line.startsWith("| "))
      .slice(2)
      .map((line) => {
        const [, limit = "", maximum = ""] = line.split("|");
        return [limit.trim(), maximum.trim()];
      })
  );
};

const count = (value: number): string => value.toLocaleString("en-US");
const kib = (bytes: number): string => `${bytes / 1024} KiB`;
const mib = (bytes: number): string => `${bytes / 1024 ** 2} MiB`;
const seconds = (ms: number): string => `${ms / 1000} seconds`;
const minutes = (ms: number): string => `${ms / 60_000} minutes`;
const days = (ms: number): string => `${ms / 86_400_000} days`;

describe("the limits in the guides", () => {
  it("are those a server function is held to", () => {
    expect(limitsIn("server-functions.md")).toStrictEqual({
      "Arguments of one function, as JSON": kib(functionArgsMaxBytes),
      "Result of one function, as JSON": kib(functionResultMaxBytes),
      "Time for one call from a Page or a chat, nested functions included":
        seconds(waitedCallWallMs),
      "Time for a streaming action, or for a call from a workflow": seconds(
        platformLimits.serverInvocationWallMs
      ),
      "CPU time of one call, nested functions included": seconds(
        platformLimits.serverInvocationCpuMs
      ),
      "Reads, nested calls, and permission requests by one function": count(
        platformLimits.invocationHostCalls
      ),
      "Reads by one call, nested functions included": count(invocationMaxReads),
      "Functions nested in one call, at any depth": count(callMaxNested),
      "Levels of functions nested in each other": count(callMaxDepth),
      "Permission requests by one call, nested functions included": count(
        callMaxResourceRequests
      ),
      "Writes staged by one mutation": count(commitMaxWrites),
    });
  });

  it("are those a workflow's run is held to", () => {
    expect(limitsIn("workflows.md")).toStrictEqual({
      "Input or result of one step, as JSON": mib(
        platformLimits.stepPayloadBytes
      ),
      "Time for one attempt at a step": seconds(
        platformLimits.workflowAttemptWallMs
      ),
      "CPU time of one attempt": seconds(platformLimits.workflowAttemptCpuMs),
      "Failed attempts at one step": count(
        platformLimits.workflowAttemptsPerStep
      ),
      "Steps in one run": count(platformLimits.workflowSteps),
      "Items in one `forEach` list": count(
        platformLimits.workflowCollectionItems
      ),
      "Items visited across all loops": count(
        platformLimits.workflowLoopIterations
      ),
      "Model calls in one run": count(platformLimits.lineageModelRequests),
      "Runs started below the first run, at any depth": count(
        platformLimits.workflowDescendantRuns
      ),
      "Levels of runs starting runs, the first included": count(
        platformLimits.workflowNestingLevels
      ),
      "Working time of the first run and all runs below it": minutes(
        platformLimits.workflowActiveMs
      ),
      "Age of the first run and all runs below it": days(
        platformLimits.workflowAgeMs
      ),
    });
  });
});
