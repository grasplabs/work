import type { Mail, MailTransport } from "./sender.ts";

// The sender's transport through Cloudflare's Email Sending: a
// `send_email` binding on the Worker that runs the sender, locked there to
// the sender's own address (`allowed_sender_addresses`). What the binding
// throws, an error with Email Sending's `code`, passes on as it is.

/** Sends through `binding`, a `send_email` binding. */
export const cloudflareTransport = (binding: SendEmail): MailTransport => ({
  send: async ({ from, to, subject, text, html, replyTo, headers }: Mail) =>
    await binding.send({
      from: { name: from.name, email: from.address },
      to,
      subject,
      text,
      html,
      ...(replyTo === undefined ? {} : { replyTo }),
      headers,
    }),
});
