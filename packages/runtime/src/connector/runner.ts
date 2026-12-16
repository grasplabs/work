export const httpRunnerBusy = "x-grasp-http-runner-busy";

// A provider response and its parsed and encoded copies can take most of
// an isolate's memory. Claim it before reading even the MCP message.
// A cancelled invocation may never resume. Its claim cannot outlive
// the call's egress deadline, and late cleanup cannot release a newer claim.
let busyUntil = 0;

export const runExclusive = async (
  expiresAt: number,
  run: () => Promise<Response>
): Promise<Response> => {
  const now = Date.now();
  if (expiresAt <= now) {
    return new Response(null, { status: 504 });
  }
  if (busyUntil > now) {
    return new Response(null, {
      status: 503,
      headers: { [httpRunnerBusy]: "1" },
    });
  }
  busyUntil = expiresAt;
  try {
    return await run();
  } finally {
    if (busyUntil === expiresAt) {
      busyUntil = 0;
    }
  }
};
