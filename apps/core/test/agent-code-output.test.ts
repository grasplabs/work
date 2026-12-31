import { utf8Bytes } from "@grasp-os/shared/encoding";
import { redact } from "@grasp-os/shared/redact";
import { describe, expect, it } from "vite-plus/test";

import { codeLimits } from "../src/chat/assistant/code-mode.ts";
import { cutToBytes } from "../src/chat/assistant/run-result.ts";
import { codeResults, codeStep, readResult, says } from "./agent-chat.ts";
import { chatsWith } from "./agent-code-runs.ts";
import { mockIdp } from "./idp.ts";

// A chat's agent, through the Workspace object: the loop, the code it runs
// in isolates of their own, and the model gateway, all real (agent-chat.ts).

const idp = mockIdp();

const { newChat } = chatsWith(idp);

describe("chat agent code output", () => {
  it("redacts a private key the code logs line by line, for the model", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        "for (const line of ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'BKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj', '-----END PRIVATE KEY-----', 'done']) { console.log(line); }"
      ),
      says("Done.")
    );

    await ask("Log it.");

    const [result] = await codeResults(stub, chat.id);
    const { returned } = readResult(result?.text);
    expect({
      redacted: String(returned).includes("[redacted]\ndone"),
      key: String(returned).includes("MIIEvQ"),
    }).toStrictEqual({ redacted: true, key: false });
  });

  it("redacts whole credential values in what is kept", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        `console.log("authorization: Basic dXNlcjpwYXNz"); console.log('password: "correct horse battery staple"'); return 'done';`
      ),
      says("Done.")
    );

    await ask("Log it.");

    const [result] = await codeResults(stub, chat.id);
    const { returned } = readResult(result?.text);
    expect(
      [
        "authorization: [redacted]",
        'password: "[redacted]"',
        "done",
        "dXNlcjpwYXNz",
        "correct horse",
      ].map((part) => String(returned).includes(part))
    ).toStrictEqual([true, true, true, false, false]);
  });

  it("keeps a flood of output within one budget, and room for how the run ended", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        "for (let i = 0; i < 5_000; i++) console.log('é'.repeat(200)); throw new Error('the end');"
      ),
      says("Done.")
    );

    await ask("Flood it.");

    const [result] = await codeResults(stub, chat.id);
    const text = result?.text ?? "";
    const { cut, status, error } = readResult(text);
    expect({
      within: utf8Bytes(text) <= codeLimits.outputBytes,
      cut,
      ending: status === "threw" && error?.includes("Error: the end") === true,
    }).toStrictEqual({ within: true, cut: true, ending: true });
  });

  it("redacts a whole credential value: a short Basic one, and a quoted one with spaces", () => {
    expect(
      [
        "authorization: Basic dXNlcjpwYXNz",
        "Authorization: Basic YQ==",
        'password: "correct horse battery staple"',
        "secret='two words' and more",
        '{"password":"a b c","user":"ann"}',
        'token: "never closed',
        '{"access_token":"ya29.abc","client_secret":"shh"}',
        String.raw`"{\"password\":\"hunter2\",\"user\":\"ann\"}"`,
        String.raw`"{\"refresh_token\":\"1//abc def\"}"`,
        String.raw`password=abc\def next`,
      ].map(redact)
    ).toStrictEqual([
      "authorization: [redacted]",
      "Authorization: [redacted]",
      'password: "[redacted]"',
      "secret='[redacted]' and more",
      '{"password":"[redacted]","user":"ann"}',
      'token: "[redacted]',
      '{"access_token":"[redacted]","client_secret":"[redacted]"}',
      String.raw`"{\"password\":\"[redacted]\",\"user\":\"ann\"}"`,
      String.raw`"{\"refresh_token\":\"[redacted]\"}"`,
      "password=[redacted] next",
    ]);
  });

  it("redacts adversarial floods of every credential shape in linear time", () => {
    const units = [
      "eyJ-",
      "eyJ--",
      "eyJ.",
      "bearer ",
      ["sk_", "live_"].join(""),
      "sk-",
      "ghp_",
      ["github", "_pat_"].join(""),
      ["xo", "xb-"].join(""),
      "AIza-",
      "AKIA",
      "token:",
      "access_token:",
      'password: "',
      String.raw`password\":\"`,
      String.raw`password=abc\def`,
      "secret='\\",
      "authorization: Basic ",
      "-----BEGIN PRIVATE KEY-----",
    ];
    // One link of many pairs, each holding a reference, ending in a
    // signature: every pair is read, and only by its offset.
    const pairs = Math.ceil((2 * codeLimits.outputBytes) / 8);
    const link = `https://h.example/x?${"a=&#59;&".repeat(pairs)}sig=S`;
    const linkStarted = performance.now();
    redact(link);
    const linkTook = performance.now() - linkStarted;
    const slowest = Math.max(
      linkTook,
      ...units.flatMap((unit) =>
        ["", "x", "-", "."].map((tail) => {
          const flood = `${unit}${tail}`.repeat(
            Math.ceil(
              (2 * codeLimits.outputBytes) / (unit.length + tail.length)
            )
          );
          const started = performance.now();
          redact(flood);
          return performance.now() - started;
        })
      )
    );

    // About 128K characters each: a quadratic pattern takes seconds.
    expect(slowest).toBeLessThan(250);
  });

  it("cuts text by UTF-8 bytes, never inside a character, and redacts credentials", () => {
    expect({
      cut: cutToBytes("é".repeat(10), 5),
      short: cutToBytes("abc", 10),
      emoji: cutToBytes("😀😀", 5),
      redacted: redact(
        "Authorization: Bearer abcdefghijklmnop1234 key sk-abcdefghijklmnop1234 jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2Q aws AKIAABCDEFGHIJKLMNOP plain words"
      ),
      // Put together here, so the repository holds no token-shaped text.
      more: [
        ["sk_", "live_abcdefghij1234"].join(""),
        ["rk_", "test_abcdefghij1234"].join(""),
        ["ghp", "_abcdefghijklmnopqrstuvwxyz0123"].join(""),
        ["github", "_pat_abcdefghijklmnopqrstuv_0123"].join(""),
        ["xo", "xb-1234567890-abcdefghij"].join(""),
        ["AI", "zaSyA1234567890abcdefghijklmnopqrstuv"].join(""),
        "api_key=abc123",
        'password: "hunter2"',
        "token=xyz",
        "the secret is safe",
      ].map(redact),
    }).toStrictEqual({
      cut: "éé",
      short: "abc",
      emoji: "😀",
      redacted:
        "Authorization: [redacted] key [redacted] jwt [redacted] aws [redacted] plain words",
      more: [
        "[redacted]",
        "[redacted]",
        "[redacted]",
        "[redacted]",
        "[redacted]",
        "[redacted]",
        "api_key=[redacted]",
        'password: "[redacted]"',
        "token=[redacted]",
        "the secret is safe",
      ],
    });
  });
});
