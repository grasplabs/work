import type { Connector } from "../../src/connector/connector.ts";

export const mcpRequest = (method: string, params: Record<string, unknown>) =>
  new Request("https://connector.internal/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

/** One invocation with its own vendor response, separate from global fetch. */
export const throughEgress = async (
  connector: Connector,
  request: Request,
  answer: Response
) => {
  const sent: string[] = [];
  const response = await connector.fetch(request, {
    expiresAt: Date.now() + 30_000,
    egress: {
      fetch: async (outgoing) => {
        sent.push(`${outgoing.method} ${outgoing.url}`);
        return await Promise.resolve(answer);
      },
    },
  });
  const message: unknown = await response.json();
  return { sent, message };
};
