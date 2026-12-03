import { mimeMessage } from "./mime.ts";
import { mailError } from "./sender.ts";
import type { Mail, MailTransport } from "./sender.ts";

// The sender's transport over SMTP submission (RFC 6409), to a provider
// (Scaleway, Resend) or a company's own relay: one message a connection,
// through `connect()` (cloudflare:sockets on Cloudflare and plain
// workerd). Only ever encrypted and logged in:
//
// - Port 465 is TLS from the first byte; 587 must offer STARTTLS, and the
//   connection is upgraded before anything else is said. A server that
//   doesn't offer it is refused (`E_SMTP_TLS`): never plaintext.
// - The server must offer AUTH PLAIN or LOGIN, and the login must take
//   (`E_SMTP_AUTH`): never a mail sent without it.
// - The message (mime.ts) goes dot-stuffed (RFC 5321, 4.5.2), its lines
//   within 998 characters.
// - Each reply is waited for `timeoutMs` at most. What the server answers
//   becomes Email Sending's codes, which core's outbox sorts: a passing
//   refusal (4xx), a timeout or a broken connection is tried again
//   (`E_DELIVERY_FAILED`); a recipient refused (5xx at RCPT) is
//   `E_RECIPIENT_NOT_ALLOWED`; any other 5xx `E_SMTP_REJECTED`. The error
//   keeps the server's reply code and the step it was refused at.

/** Where and how the sender logs in. */
export interface SmtpSettings {
  host: string;
  /** 465: TLS from the start; 587: STARTTLS, required. */
  port: 465 | 587;
  username: string;
  password: string;
}

/** What `connect()` takes and gives, as far as SMTP needs it. */
export interface SmtpSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  startTls: () => SmtpSocket;
  close: () => Promise<void>;
}
export type SmtpConnect = (
  address: { hostname: string; port: number },
  options: { secureTransport: "on" | "starttls"; allowHalfOpen: boolean }
) => SmtpSocket;

/** How long a reply is waited for, by default. */
const defaultTimeoutMs = 30_000;

/** The longest reply line taken: far past any real server's. */
const replyLineMax = 4096;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What a goodbye or a close that fails is worth: nothing, as the mail is settled. */
const ignored = (): void => undefined;

/** An error as Email Sending throws it, with the server's reply and the step. */
const refusal = (code: string, step: string, reply?: number): Error =>
  Object.assign(mailError(code, `SMTP ${step}: ${reply ?? "no reply"}`), {
    step,
    ...(reply === undefined ? {} : { reply }),
  });

/** The code a reply `reply` at `step` becomes. */
const codeOf = (reply: number, step: string): string => {
  if (reply >= 400 && reply < 500) {
    return "E_DELIVERY_FAILED";
  }
  if (step === "auth") {
    return "E_SMTP_AUTH";
  }
  return step === "rcpt" ? "E_RECIPIENT_NOT_ALLOWED" : "E_SMTP_REJECTED";
};

/** `text` as base64, as AUTH sends it. */
const base64 = (text: string): string =>
  btoa(String.fromCodePoint(...encoder.encode(text)));

/** The message's lines dot-stuffed, and the end of DATA after them. */
export const dotStuffed = (message: string): string =>
  `${message
    .replace(/\r\n$/u, "")
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n")}\r\n.\r\n`;

/** One conversation on a socket: lines out, replies in. */
const channel = (socket: SmtpSocket, timeoutMs: number) => {
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buffered = "";
  /** Ends a read that waits, so it answers as done. */
  const stopReading = async (): Promise<void> => {
    try {
      await reader.cancel();
    } catch {
      ignored();
    }
  };
  /** The next line the server sent, without its CRLF. */
  const line = async (step: string): Promise<string> => {
    for (;;) {
      const end = buffered.indexOf("\r\n");
      if (end !== -1) {
        const next = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        return next;
      }
      if (buffered.length > replyLineMax) {
        throw refusal("E_DELIVERY_FAILED", step);
      }
      // A server that stops answering: the read ends as done.
      const timer = setTimeout(() => {
        void stopReading();
      }, timeoutMs);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one read after another
        const read = await reader.read();
        if (read.done) {
          throw refusal("E_DELIVERY_FAILED", step);
        }
        buffered += decoder.decode(read.value, { stream: true });
      } finally {
        clearTimeout(timer);
      }
    }
  };
  return {
    /** The server's reply, its lines without their code: one of `expected`, or refused. */
    reply: async (
      step: string,
      expected: readonly number[]
    ): Promise<string[]> => {
      const lines: string[] = [];
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- a reply's lines in order
        const next = await line(step);
        const code = Number(next.slice(0, 3));
        lines.push(next.slice(4));
        if (next[3] !== "-") {
          if (!expected.includes(code)) {
            throw refusal(codeOf(code, step), step, code);
          }
          return lines;
        }
      }
    },
    send: async (text: string): Promise<void> => {
      await writer.write(encoder.encode(text));
    },
    /** Lets go of the socket's streams, for STARTTLS to take it over. */
    release: () => {
      reader.releaseLock();
      writer.releaseLock();
    },
  };
};

/**
 * Sends one message, `message` (mime.ts), from `from` to `to`, on a
 * connection of its own: encrypted, logged in, then closed.
 */
export const submit = async (
  connect: SmtpConnect,
  settings: SmtpSettings,
  envelope: { from: string; to: string },
  message: string,
  timeoutMs: number = defaultTimeoutMs
): Promise<void> => {
  let socket = connect(
    { hostname: settings.host, port: settings.port },
    {
      secureTransport: settings.port === 465 ? "on" : "starttls",
      allowHalfOpen: false,
    }
  );
  try {
    let io = channel(socket, timeoutMs);
    const hello = async (): Promise<Set<string>> => {
      await io.send("EHLO grasp\r\n");
      const lines = await io.reply("ehlo", [250]);
      return new Set(lines.map((capability) => capability.toUpperCase()));
    };
    await io.reply("greeting", [220]);
    let capabilities = await hello();
    if (settings.port === 587) {
      if (!capabilities.has("STARTTLS")) {
        throw refusal("E_SMTP_TLS", "starttls");
      }
      await io.send("STARTTLS\r\n");
      await io.reply("starttls", [220]);
      io.release();
      socket = socket.startTls();
      io = channel(socket, timeoutMs);
      capabilities = await hello();
    }
    const offered = new Set(
      [...capabilities]
        .filter((capability) => capability.startsWith("AUTH "))
        .flatMap((capability) => capability.slice(5).split(" "))
    );
    if (offered.has("PLAIN")) {
      await io.send(
        `AUTH PLAIN ${base64(`\u0000${settings.username}\u0000${settings.password}`)}\r\n`
      );
      await io.reply("auth", [235]);
    } else if (offered.has("LOGIN")) {
      await io.send("AUTH LOGIN\r\n");
      await io.reply("auth", [334]);
      await io.send(`${base64(settings.username)}\r\n`);
      await io.reply("auth", [334]);
      await io.send(`${base64(settings.password)}\r\n`);
      await io.reply("auth", [235]);
    } else {
      throw refusal("E_SMTP_AUTH", "auth");
    }
    await io.send(`MAIL FROM:<${envelope.from}>\r\n`);
    await io.reply("mail", [250]);
    await io.send(`RCPT TO:<${envelope.to}>\r\n`);
    await io.reply("rcpt", [250, 251]);
    await io.send("DATA\r\n");
    await io.reply("data", [354]);
    await io.send(dotStuffed(message));
    await io.reply("message", [250]);
    // Sent: a server that doesn't say goodbye changes nothing.
    await io.send("QUIT\r\n").catch(ignored);
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      throw error;
    }
    // A broken connection or a failed TLS upgrade is tried again.
    throw refusal("E_DELIVERY_FAILED", "connection");
  } finally {
    await socket.close().catch(ignored);
  }
};

/** The sender's transport through SMTP, with `settings`, on `connect()`. */
export const smtpTransport = (
  connect: SmtpConnect,
  settings: SmtpSettings,
  timeoutMs: number = defaultTimeoutMs
): MailTransport => ({
  send: async (mail: Mail) => {
    const domain = mail.from.address.split("@").at(-1) ?? "grasp";
    const messageId = `<${crypto.randomUUID()}@${domain}>`;
    const message = mimeMessage(mail, { messageId, date: new Date() });
    await submit(
      connect,
      settings,
      { from: mail.from.address, to: mail.to },
      message,
      timeoutMs
    );
    return { messageId };
  },
});
