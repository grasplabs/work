import { buildPages } from "../../src/apps/versions/builds.ts";
import { loadSealedIsolate } from "../../src/workflows/sealed-isolate.ts";

// An independent JSON workflow's run and the App compiler on plain
// workerd with no sandbox and no `SANDBOX_IN_PROCESS=unbounded`
// (scripts/workerd/workerd-unbounded-loaders.test.ts): core loads neither, as no
// sandbox bounds them here. Each is asked for with `SANDBOX_HOST`
// unbound, as by a deployment that forgot it.

/** Why `load` refused, or that it didn't. */
const refusal = async (load: () => unknown): Promise<string> => {
  try {
    await load();
    return "loaded";
  } catch (error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : "?";
  }
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/run") {
      return new Response(
        await refusal(() =>
          // A JSON run's build, in a sandbox session where one is bound:
          // here, none is.
          loadSealedIsolate(
            { ...env, SANDBOX_HOST: undefined },
            {
              owner: `workflow-resource:${crypto.randomUUID()}`,
              mainModule: "run.js",
              modules: async () => await Promise.resolve({}),
              attemptHostMethods: [],
            }
          )
        )
      );
    }
    if (pathname === "/pages") {
      return new Response(
        await refusal(
          async () =>
            await buildPages(
              { ...env, SANDBOX_HOST: undefined },
              {
                "src/routes/index.tsx":
                  'import { createFileRoute } from "@tanstack/react-router"; export const Route = createFileRoute("/")({ component: () => null });',
              },
              "app-test"
            )
        )
      );
    }
    return new Response("core answers");
  },
  // Typed as core's env, as such a deployment binds it: of it, only its
  // runtime profile is read before both loaders refuse.
} satisfies ExportedHandler<Env>;
