/**
 * Where tests read each search connect's sample vendor whose every tool is
 * paid (apps/connect/test/fixtures/sample-mcp-paid-connector.ts) was sent,
 * oldest first: GET, as JSON, each what it searched for. Each costs money
 * at such a vendor.
 */
export const sampleLookupControlUrl =
  "https://sample-lookup-control.test/searched";

/**
 * The sample vendor's MCP server, as connect reaches it: one tool, the paid
 * search (`search_people`), which finds one person for any key. Each search
 * is kept.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const sampleLookupFake = () => {
  const searched: string[] = [];
  const tool = {
    name: "search_people",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
  };
  return {
    control: (): Response => Response.json(searched),
    /** The server's answer to `request`, if it is one of its own. */
    answer: async (
      request: Request,
      url: URL
    ): Promise<Response | undefined> => {
      if (url.hostname !== "mcp.sample-lookup.test") {
        return undefined;
      }
      if (request.headers.get("x-api-key") === null) {
        return new Response(null, { status: 401 });
      }
      const { id, method, params } = await request.json<{
        id?: number;
        method: string;
        params?: { arguments?: { query?: string } };
      }>();
      if (method === "tools/list") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: { resultType: "complete", ttlMs: 300_000, tools: [tool] },
        });
      }
      searched.push(params?.arguments?.query ?? "");
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          content: [{ type: "text", text: "person-1" }],
        },
      });
    },
  };
};
