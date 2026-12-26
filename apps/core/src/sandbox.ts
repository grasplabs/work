import { platformLimits } from "@grasp-os/shared/platform-limits";
import { isolateBase } from "@grasp-os/shared/runtime";

/**
 * How App code runs (its server, apps/app.ts, and a draft's in its preview,
 * apps/drafts/preview.ts; and its workflows, workflows/sealed-isolate.ts): no
 * network, no importable env, and a CPU limit per call, enforced by
 * Cloudflare's runtime (a busy loop ends there; memory is the runtime's
 * limit per isolate). Plain workerd (tests, local development) doesn't
 * enforce `cpuMs`, so there a busy loop holds its process until it ends.
 * On-prem each call runs in a session whose supervisor ends its process at
 * the same limit (sandbox-session.ts). Its env is only what its loader
 * gives it.
 */
export const sandbox = {
  ...isolateBase,
  globalOutbound: null,
  // No `subRequests` cap: its only way out is the stubs in its env.
  // A server invocation's CPU time (spec 18.1).
  limits: { cpuMs: platformLimits.serverInvocationCpuMs },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;
