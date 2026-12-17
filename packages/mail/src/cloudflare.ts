import type { MailTransport } from "./sender.ts";

// The sender's transport through Cloudflare's Email Sending: a
// `send_email` binding on the Worker that runs the sender, locked there to
// the sender's own address (`allowed_sender_addresses`). What the binding
// throws, an error with Email Sending's `code`, passes on as it is.

/** Sends through `binding`, a `send_email` binding. */
export const cloudflareTransport = (binding: SendEmail): MailTransport => ({
  send: async (mail) => {
    const { from, to, subject, text, headers } = mail;
    return await binding.send({
      from: { name: from.name, email: from.address },
      to,
      subject,
      text,
      ...("html" in mail ? { html: mail.html } : {}),
      ...("replyTo" in mail ? { replyTo: mail.replyTo } : {}),
      ...("cc" in mail && mail.cc.length > 0 ? { cc: mail.cc } : {}),
      headers,
    });
  },
});
