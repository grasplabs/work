// Core's static assets as far as an App function's run reads them: the
// call runtime (@grasp-os/compiler `callRuntimeSource`), here one that
// runs each call's work as it is and keeps none of its lines, for the
// stand-in cores that run an App's functions without the compiler's
// build. Everything in the isolate is untrusted, this module too.

/** The stand-in call runtime's source. */
const source = `export const installCallRuntime = () => async (start, work) => ({ answer: await work(), lines: [] });
`;

/** Serves the stand-in call runtime at whatever path it is read from. */
export const callRuntimeStandIn: Fetcher = {
  fetch: async () =>
    await Promise.resolve(
      new Response(source, { headers: { "content-type": "text/javascript" } })
    ),
  connect: () => {
    throw new Error("The stand-in assets take no connections.");
  },
};
