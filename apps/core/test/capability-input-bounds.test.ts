import { describe, expect, it } from "vite-plus/test";

import { chatOf, codeResults, codeStep, says } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { liveNotes } from "./notes-app.ts";
import { signedInApi } from "./sign-in.ts";

// Input to the agent's capabilities built to cost far more than the
// message that carries it: a list of millions of holes is a few bytes, a
// million numbers a few megabytes, and a string of control characters
// writes as JSON at six times its length. Each is refused where it
// crosses, by how many values it holds (the bridge's and the boundary's
// node bound, as a session's: rpc-accounting.ts) or by its JSON text as it
// is measured (`jsonTextWithin`), before anything walks it whole or
// writes its text: never by running out of memory.

const idp = mockIdp();

/** What the code returned: each case, with how its call ended. */
const returnedOf = (text: string | undefined): Record<string, string> => {
  const result: unknown = JSON.parse(text ?? "{}");
  const returned: unknown =
    typeof result === "object" && result !== null
      ? Reflect.get(result, "returned")
      : undefined;
  return typeof returned === "object" && returned !== null
    ? Object.fromEntries(
        Object.entries(returned).map(([name, how]) => [name, String(how)])
      )
    : {};
};

describe("input to the agent's capabilities", () => {
  it("is refused, plainly, when it holds more values than a message may, holes in a list, or text past a call's bound", async () => {
    const builder = await signedInApi(idp, "builder");
    const { app } = await liveNotes(builder);
    const q = JSON.stringify;
    const call = `{ reference: { name: "notes.titles", kind: "query" }, args: ARGS }`;
    const appCall = (args: string) =>
      `env.appsCall({ app: ${q(app)}, request: ${call.replace("ARGS", args)} })`;
    const chat = await chatOf(
      builder.userId,
      codeStep(`export default async (self, env) => {
  const tried = async (call) => { try { await call(); return "answered"; } catch (error) { return String(error?.message ?? error); } };
  const control = "\\u0001".repeat(14_000_000);
  return {
    holes: await tried(() => ${appCall("{ list: new Array(14_000_000) }")}),
    dense: await tried(() => ${appCall("{ list: Array.from({ length: 1_000_000 }, (_, at) => at) }")}),
    hole: await tried(() => ${appCall("{ list: [1, , 2] }")}),
    appText: await tried(() => ${appCall("{ pad: control }")}),
    buildText: await tried(() => env.buildCall({ app: ${q(app)}, method: "notes.titles", args: { pad: control } })),
  };
};`),
      says("Refused.")
    );
    await requestGranted(idp, builder, {
      subject: chat.agent,
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "NOTES",
    });

    await chat.ask("Send them.");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    // The bridge's refusal past its node bound (request.too_large), and a
    // function's past the bytes of its request (contract.input_too_large).
    const tooMany = "A value in the request holds more than a request may.";
    const tooLarge = "The arguments are larger than a function accepts.";
    expect(returnedOf(result?.text)).toStrictEqual({
      holes: tooMany,
      dense: tooMany,
      hole: "appsCall refused its input:\n- /request/args/list/1: a hole in a list, which JSON has none of",
      appText: tooLarge,
      buildText: tooLarge,
    });
  });
});
