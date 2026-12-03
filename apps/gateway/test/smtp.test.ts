import type { Mail } from "@grasp-os/mail/sender";
import { smtpTransport } from "@grasp-os/mail/smtp";
import type { SmtpConnect, SmtpSocket } from "@grasp-os/mail/smtp";
import { describe, expect, it } from "vite-plus/test";

// The sender's SMTP transport (@grasp-os/mail/smtp, mime.ts) against a fake
// submission server on an in-memory socket, as `connect()` gives one. The
// ways it can fail, tried here:
// 1. Anything said in plaintext: a 587 server without STARTTLS, a login
//    before the upgrade.
// 2. A mail sent without logging in: no AUTH offered, a login refused.
// 3. A message a server reads otherwise than meant: a line that ends DATA
//    early, a line past the limit, a header a value adds.
// 4. A refusal core sorts wrongly: a passing one ended, a final one tried
//    again; a server that stops answering holds the gateway.

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** How the fake server behaves. */
interface Behaviour {
  /** What the server offers: STARTTLS (on 587), and these AUTH mechanisms. */
  startTls?: boolean;
  auth?: string[];
  password?: string;
  /** Its reply to RCPT TO and to the message. */
  rcpt?: number;
  message?: number;
  /** After this command, the server answers nothing more. */
  silentAfter?: string;
}

/** What the fake server saw. */
interface Seen {
  /** How each connection was opened. */
  options: string[];
  commands: string[];
  /** Whether the connection was encrypted, at each command. */
  secure: boolean[];
  /** The message's lines, as DATA brought them. */
  message: string[];
}

/** Where a fake server's conversation stands. */
interface ServerState {
  inData: boolean;
  /** Which line of AUTH LOGIN comes next, if one does. */
  login: "user" | "password" | null;
  secure: boolean;
}

/** Whether `password` is the one the fake server takes. */
const takes = (behaviour: Behaviour, password: string | undefined): boolean =>
  password === (behaviour.password ?? "secret");

/** What the fake server says to EHLO. */
const ehloReply = (behaviour: Behaviour, secure: boolean): string[] => [
  "250-fake.test",
  ...(behaviour.startTls === true && !secure ? ["250-STARTTLS"] : []),
  ...((behaviour.auth ?? []).length === 0
    ? []
    : [`250-AUTH ${(behaviour.auth ?? []).join(" ")}`]),
  "250 8BITMIME",
];

/** What the fake server says to `line`, a command (its `verb`) or a line of AUTH LOGIN. */
const replyTo = (
  line: string,
  verb: string,
  state: ServerState,
  behaviour: Behaviour
): string[] => {
  if (state.login !== null) {
    const user = state.login === "user";
    state.login = user ? "password" : null;
    if (user) {
      return ["334 UGFzc3dvcmQ6"];
    }
    return [takes(behaviour, atob(line)) ? "235 ok" : "535 no"];
  }
  if (line.startsWith("AUTH PLAIN ")) {
    const [, user, password] = atob(line.slice(11)).split("\u0000");
    return [
      user === "grasp" && takes(behaviour, password) ? "235 ok" : "535 no",
    ];
  }
  if (line === "AUTH LOGIN") {
    state.login = "user";
    return ["334 VXNlcm5hbWU6"];
  }
  if (verb === "DATA") {
    state.inData = true;
  }
  const replies: Record<string, string[]> = {
    EHLO: ehloReply(behaviour, state.secure),
    STARTTLS: ["220 go ahead"],
    MAIL: ["250 ok"],
    RCPT: [`${behaviour.rcpt ?? 250} rcpt`],
    DATA: ["354 go"],
    QUIT: ["221 bye"],
  };
  return replies[verb] ?? ["500 what"];
};

/** A fake submission server; what it was asked and what it read. */
const fakeServer = (behaviour: Behaviour = {}) => {
  const seen: Seen = { options: [], commands: [], secure: [], message: [] };
  const connect: SmtpConnect = (_address, options) => {
    seen.options.push(options.secureTransport);
    const toServer = new TransformStream<Uint8Array, Uint8Array>();
    const toClient = new TransformStream<Uint8Array, Uint8Array>();
    let secure = options.secureTransport === "on";
    const writer = toClient.writable.getWriter();
    const say = async (...lines: string[]): Promise<void> => {
      await writer.write(
        encoder.encode(lines.map((line) => `${line}\r\n`).join(""))
      );
    };
    const reader = toServer.readable.getReader();
    const serve = async (): Promise<void> => {
      let buffered = "";
      const state: ServerState = { inData: false, login: null, secure: false };
      let silent = false;
      await say("220 fake.test ESMTP");
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one read after another
        const { done, value } = await reader.read();
        if (done) {
          return;
        }
        buffered += decoder.decode(value);
        let end = buffered.indexOf("\r\n");
        while (end !== -1) {
          const line = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          end = buffered.indexOf("\r\n");
          state.secure = secure;
          if (state.inData) {
            if (line === ".") {
              state.inData = false;
              // oxlint-disable-next-line no-await-in-loop -- in order
              await say(`${behaviour.message ?? 250} queued`);
            } else {
              seen.message.push(line);
            }
            continue;
          }
          seen.commands.push(
            line.startsWith("AUTH PLAIN") ? "AUTH PLAIN" : line
          );
          seen.secure.push(secure);
          if (silent) {
            continue;
          }
          const verb = line.split(" ")[0]?.toUpperCase() ?? "";
          const reply = replyTo(line, verb, state, behaviour);
          if (behaviour.silentAfter === verb) {
            silent = true;
            continue;
          }
          // oxlint-disable-next-line no-await-in-loop -- in order
          await say(...reply);
        }
      }
    };
    void serve();
    const socket = (): SmtpSocket => ({
      readable: toClient.readable,
      writable: toServer.writable,
      startTls: () => {
        secure = true;
        return socket();
      },
      close: async () => {
        // The server stops reading, and the client's side ends.
        reader.cancel().catch(() => {});
        writer.abort().catch(() => {});
        await Promise.resolve();
      },
    });
    return socket();
  };
  return { connect, seen };
};

const mail = (more: Partial<Mail> = {}): Mail => ({
  from: { name: "Grasp", address: "onboarding@mail.grasp.test" },
  to: "oli@acme.test",
  subject: "Your personal link",
  text: "Hello Oli.\n.a line that starts with a dot\nBye.",
  html: "<p>Hello Oli.</p>",
  replyTo: "ada@acme.test",
  headers: { "Content-Language": "en" },
  ...more,
});

const settings = (port: 465 | 587) => ({
  host: "smtp.fake.test",
  port,
  username: "grasp",
  password: "secret",
});

/** The code a send failed with, or `sent`. */
const outcome = async (work: () => Promise<unknown>): Promise<string> => {
  try {
    await work();
    return "sent";
  } catch (error) {
    const code: unknown =
      typeof error === "object" && error !== null
        ? Reflect.get(error, "code")
        : undefined;
    return typeof code === "string" ? code : "no code";
  }
};

describe("the SMTP transport", () => {
  it("sends one message on 465, encrypted from the start and logged in, dot-stuffed, and answers its message id", async () => {
    const server = fakeServer({ auth: ["PLAIN", "LOGIN"] });
    const { messageId } = await smtpTransport(
      server.connect,
      settings(465)
    ).send(mail());
    const { message } = server.seen;

    expect({
      options: server.seen.options,
      commands: server.seen.commands,
      secure: server.seen.secure.every(Boolean),
      id: message.includes(`Message-ID: ${messageId}`),
      // The line that starts with a dot goes with a second one, so DATA
      // doesn't end there.
      stuffed: message.includes("..a line that starts with a dot"),
      longest: Math.max(...message.map((line) => line.length)) <= 78,
      headers: message.filter((line) =>
        /^(?:From|To|Reply-To|Subject|Content-Language|MIME-Version):/u.test(
          line
        )
      ),
    }).toStrictEqual({
      options: ["on"],
      commands: [
        "EHLO grasp",
        "AUTH PLAIN",
        "MAIL FROM:<onboarding@mail.grasp.test>",
        "RCPT TO:<oli@acme.test>",
        "DATA",
        "QUIT",
      ],
      secure: true,
      id: true,
      stuffed: true,
      longest: true,
      headers: [
        'From: "Grasp" <onboarding@mail.grasp.test>',
        "To: <oli@acme.test>",
        "Reply-To: <ada@acme.test>",
        "Subject: Your personal link",
        "MIME-Version: 1.0",
        "Content-Language: en",
      ],
    });
  });

  it("upgrades a 587 connection before it logs in, and says nothing more to one that offers no STARTTLS", async () => {
    const upgraded = fakeServer({ startTls: true, auth: ["LOGIN"] });
    await smtpTransport(upgraded.connect, settings(587)).send(mail());
    const plain = fakeServer({ auth: ["PLAIN"] });
    const refused = await outcome(
      async () => await smtpTransport(plain.connect, settings(587)).send(mail())
    );

    expect({
      options: upgraded.seen.options,
      // Encrypted from the AUTH on, which LOGIN sends in three lines.
      atLogin:
        upgraded.seen.secure[upgraded.seen.commands.indexOf("AUTH LOGIN")],
      firstSecure: upgraded.seen.commands[upgraded.seen.secure.indexOf(true)],
      refused,
      plainCommands: plain.seen.commands,
    }).toStrictEqual({
      options: ["starttls"],
      atLogin: true,
      firstSecure: "EHLO grasp",
      refused: "E_SMTP_TLS",
      plainCommands: ["EHLO grasp"],
    });
  });

  it("sends nothing without logging in: none offered, or the login refused", async () => {
    const noAuth = fakeServer({ auth: [] });
    const wrong = fakeServer({ auth: ["PLAIN"], password: "other" });

    expect({
      noAuth: await outcome(
        async () =>
          await smtpTransport(noAuth.connect, settings(465)).send(mail())
      ),
      noAuthMailed: noAuth.seen.commands.some((line) =>
        line.startsWith("MAIL")
      ),
      wrong: await outcome(
        async () =>
          await smtpTransport(wrong.connect, settings(465)).send(mail())
      ),
      wrongMailed: wrong.seen.commands.some((line) => line.startsWith("MAIL")),
    }).toStrictEqual({
      noAuth: "E_SMTP_AUTH",
      noAuthMailed: false,
      wrong: "E_SMTP_AUTH",
      wrongMailed: false,
    });
  });

  it("answers a server's refusals with the codes core sorts, and gives up on one that stops answering", async () => {
    const send = async (behaviour: Behaviour, timeoutMs?: number) =>
      await outcome(
        async () =>
          await smtpTransport(
            fakeServer({ auth: ["PLAIN"], ...behaviour }).connect,
            settings(465),
            timeoutMs
          ).send(mail())
      );

    expect({
      recipient: await send({ rcpt: 550 }),
      busy: await send({ message: 452 }),
      rejected: await send({ message: 554 }),
      silent: await send({ silentAfter: "DATA" }, 20),
    }).toStrictEqual({
      recipient: "E_RECIPIENT_NOT_ALLOWED",
      busy: "E_DELIVERY_FAILED",
      rejected: "E_SMTP_REJECTED",
      silent: "E_DELIVERY_FAILED",
    });
  });

  it("encodes a name and a subject that aren't ASCII as words a header takes, and refuses one that would add a header", async () => {
    const server = fakeServer({ auth: ["PLAIN"] });
    await smtpTransport(server.connect, settings(465)).send(
      mail({
        from: {
          name: "Stéphane de Grasp",
          address: "onboarding@mail.grasp.test",
        },
        subject: `Jouw persoonlijke link — ${"é".repeat(60)}`,
        html: `<p>${"x".repeat(300)}</p>`,
      })
    );
    const { message } = server.seen;
    const words =
      message.join("\n").match(/[=]\?UTF-8\?B\?[A-Za-z0-9+/=]*\?=/gu) ?? [];
    const injected = fakeServer({ auth: ["PLAIN"] });

    expect({
      encoded: words.length > 2,
      wordsFit: words.every((word) => word.length <= 75),
      linesFit: message.every((line) => line.length <= 78),
      from: message
        .find((line) => line.startsWith("From:"))
        ?.startsWith("From: =?UTF-8?B?"),
      injected: await outcome(
        async () =>
          await smtpTransport(injected.connect, settings(465)).send(
            mail({ subject: "Hi\r\nBcc: someone@else.test" })
          )
      ),
      connected: injected.seen.options.length,
    }).toStrictEqual({
      encoded: true,
      wordsFit: true,
      linesFit: true,
      from: true,
      injected: "E_HEADER_VALUE_INVALID",
      connected: 0,
    });
  });
});
