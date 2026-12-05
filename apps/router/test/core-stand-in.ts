/**
 * A Worker standing in for a client's core, bound as CORE_STAND_IN in
 * vite.config.ts: the dispatch namespace's stand-in (test/fixtures.ts,
 * `fakeNamespace`) hands each script's requests to it. It answers with what
 * reached it and echoes WebSocket messages. Imported by vite.config.ts
 * (Node), so it only holds data.
 */
export const coreStandInScript = `
export default {
  async fetch(request) {
    if (request.headers.get("upgrade") === "websocket") {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.addEventListener("message", (event) => {
        server.send("echo: " + event.data);
      });
      return new Response(null, { status: 101, webSocket: client });
    }
    return Response.json({
      url: request.url,
      method: request.method,
      host: request.headers.get("host"),
      secret: request.headers.get("x-grasp-router-secret"),
      clientIp: request.headers.get("x-grasp-client-ip"),
      body: await request.text(),
    });
  },
};
`;
