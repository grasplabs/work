export const httpRunnerBusy = "x-grasp-http-runner-busy";

// A provider response and its parsed and encoded copies can take most of
// an isolate's memory. Claim it before reading even the MCP message.
// A cancelled invocation may never resume. Its claim cannot outlive
// the call's egress deadline. The prior request may still be unwinding
// after expiry, but its cleanup cannot release a newer claim.
let active: { expiresAt: number } | undefined;

export const runExclusive = async (
  expiresAt: number,
  run: () => Promise<Response>
): Promise<Response> => {
  const now = Date.now();
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    return new Response(null, { status: 504 });
  }
  if (active && active.expiresAt > now) {
    return new Response(null, {
      status: 503,
      headers: { [httpRunnerBusy]: "1" },
    });
  }
  const claim = { expiresAt };
  active = claim;
  try {
    return await run();
  } finally {
    if (active === claim) {
      active = undefined;
    }
  }
};
