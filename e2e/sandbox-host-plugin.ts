/**
 * A Miniflare plugin that binds core's `SANDBOX_HOST`, under wrangler dev,
 * to the sandbox supervisor's Unix socket (scripts/workerd-sandbox.ts), as
 * on-prem binds it in its workerd config (scripts/workerd-smoke-config.ts)
 * and core's on-prem tests in their pool (apps/core/vite.config.ts). A
 * wrangler config can't name a socket outside the Workers it runs, so the
 * e2e stack's config gives the binding to this plugin instead
 * (e2e/sandboxed-core.ts):
 *
 *   { "binding": "SANDBOX_HOST", "service": "grasp-sandbox-host",
 *     "dev": { "plugin": { "package": "<this file>", "name": "GRASP_SANDBOX_HOST" },
 *              "options": { "socket": "<the supervisor's socket>" } } }
 *
 * Wrangler hands such a binding to Miniflare as `unsafe:service`, which
 * loads this file's `plugins` and asks each for its bindings and services.
 */
import { z } from "zod";

/** The plugin's name, as the config's `dev.plugin.name` gives it. */
export const sandboxHostPlugin = "GRASP_SANDBOX_HOST";

/** The workerd service the binding reaches: the supervisor's socket. */
const sandboxHostService = "grasp-sandbox-host";

/** A binding given to this plugin, as Miniflare holds it in a Worker's env. */
const bindingSchema = z.object({
  type: z.literal("unsafe:service"),
  dev: z.object({
    plugin: z.object({ name: z.literal(sandboxHostPlugin) }),
    options: z.object({ socket: z.string().min(1) }),
  }),
});

/** What this plugin reads of a Worker's options. */
const workerSchema = z.object({
  config: z.object({ env: z.record(z.string(), z.unknown()).optional() }),
});

/** The bindings of `options`'s Worker given to this plugin, by name. */
const boundOf = (options: unknown): [string, string][] =>
  Object.entries(workerSchema.parse(options).config.env ?? {}).flatMap(
    ([name, binding]) => {
      const parsed = bindingSchema.safeParse(binding);
      return parsed.success ? [[name, parsed.data.dev.options.socket]] : [];
    }
  );

export const plugins = {
  [sandboxHostPlugin]: {
    getBindings: (options: unknown) =>
      boundOf(options).map(([name]) => ({
        name,
        service: { name: sandboxHostService },
      })),
    // Nothing for Node: the binding is core's alone.
    getNodeBindings: () => ({}),
    getServices: ({ options }: { options: unknown }) => {
      const [first] = boundOf(options);
      return first === undefined
        ? undefined
        : [
            {
              name: sandboxHostService,
              external: { address: `unix:${first[1]}`, http: {} },
            },
          ];
    },
  },
};
