/**
 * The package builder's stand-in for local development and the e2e tests
 * (builder.wrangler.jsonc): each request core's `PACKAGE_BUILDER` sends,
 * passed on as it is to the builder at `BUILDER_URL`, a Node process
 * (packages/builder/src/serve.ts), and its answer passed back as it is.
 * The builder answers its version and names it on each answer itself, as
 * the gateway does on Cloudflare, so this adds nothing.
 */
interface BuilderStandInEnv {
  BUILDER_URL: string;
}

export default {
  async fetch(request: Request, env: BuilderStandInEnv): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    return await fetch(
      new Request(new URL(`${pathname}${search}`, env.BUILDER_URL), request)
    );
  },
} satisfies ExportedHandler<BuilderStandInEnv>;
