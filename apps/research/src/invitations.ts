import { sha256Hex } from "@grasp-os/shared/encoding";
import { platformMailSender } from "@grasp-os/shared/names";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { z } from "zod";

import { originOf, readSecret } from "./settings.ts";
import type { Settings } from "./settings.ts";

// A token issued to another host must never authorize a send. Keep the
// verification secret off the catalog and never log errors containing links.
const enrollmentKeys = async (env: Settings) => {
  if (typeof env.RESEARCH_MAIL?.send !== "function") {
    return null;
  }
  const [siteKey, secret] = await Promise.all([
    readSecret(env.LAB_TURNSTILE_SITE_KEY),
    readSecret(env.LAB_TURNSTILE_SECRET),
  ]);
  return siteKey !== undefined && secret !== undefined
    ? { siteKey, secret }
    : null;
};

export const enrollmentConfig = async (env: Settings) => {
  const keys = await enrollmentKeys(env);
  return { enabled: keys !== null, siteKey: keys?.siteKey ?? null };
};

const verified = z.object({
  success: z.literal(true),
  action: z.literal("enroll"),
  hostname: z.string(),
});

export const verifyEnrollment = async (
  env: Settings,
  token: string,
  ip: string
): Promise<boolean> => {
  if (!ip.trim() || !token.trim() || token.length > 2048) {
    return false;
  }
  const keys = await enrollmentKeys(env);
  if (!keys) {
    return false;
  }
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({
          secret: keys.secret,
          response: token,
          remoteip: ip,
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      }
    );
    return (
      response.ok &&
      verified.safeParse(await response.json()).data?.hostname ===
        new URL(originOf(env)).hostname
    );
  } catch {
    return false;
  }
};

const quarterHour = 900_000;
const day = 86_400_000;

export const pruneEmailLimits = (
  storage: DurableObjectStorage
): number | null => {
  const { sql } = storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS email_limits (key TEXT PRIMARY KEY, used INTEGER NOT NULL, expires INTEGER NOT NULL)"
  );
  sql.exec("CREATE INDEX IF NOT EXISTS email_expiry ON email_limits(expires)");
  sql.exec("DELETE FROM email_limits WHERE expires <= ?", Date.now());
  return sql
    .exec<{ next: number | null }>(
      "SELECT min(expires) AS next FROM email_limits"
    )
    .one().next;
};

// Do the asynchronous hashing first. This leaves no await between
// choosing an available role, charging the budget and issuing its link.
export const emailLimitKeys = async (email: string, ip: string | null) => ({
  recipient: await sha256Hex(email.trim().toLowerCase()),
  address: ip === null ? null : await sha256Hex(ip),
});

// Only accepted attempts allocate rows, bounded by the daily quota. A
// failure after reservation still costs a send. Staff share the recipient
// cooldown and the UTC daily budget, but have no public IP bucket.
export const reserveEmail = (
  storage: DurableObjectStorage,
  { recipient, address }: Awaited<ReturnType<typeof emailLimitKeys>>,
  dailyLimit: number
): boolean => {
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) {
    return false;
  }
  return storage.transactionSync(() => {
    pruneEmailLimits(storage);
    const now = Date.now();
    const limits = [
      { key: "daily", max: dailyLimit, expires: now - (now % day) + day },
      { key: `email:${recipient}`, max: 1, expires: now + quarterHour },
    ];
    if (address !== null) {
      limits.push({ key: `ip:${address}`, max: 5, expires: now + quarterHour });
    }
    const { sql } = storage;
    for (const { key, max } of limits) {
      if (
        sql
          .exec(
            "SELECT 1 FROM email_limits WHERE key = ? AND used >= ?",
            key,
            max
          )
          .toArray().length > 0
      ) {
        return false;
      }
    }
    for (const { key, expires } of limits) {
      sql.exec(
        "INSERT INTO email_limits VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET used = used + 1",
        key,
        expires
      );
    }
    return true;
  });
};

const invitations = {
  en: {
    subject: "Your Grasp Research interview",
    intro: "Use your personal link to start the voice interview.",
    privacy:
      "Please keep this link private. If you weren’t expecting this invitation, you can ignore it.",
  },
  nl: {
    subject: "Je interview met Grasp Research",
    intro: "Start het spraakinterview via je persoonlijke link.",
    privacy:
      "Deel deze link met niemand. Als je deze uitnodiging niet verwachtte, kun je hem negeren.",
  },
  de: {
    subject: "Dein Interview mit Grasp Research",
    intro: "Starte das Sprachinterview über deinen persönlichen Link.",
    privacy:
      "Gib diesen Link bitte nicht weiter. Falls du diese Einladung nicht erwartet hast, kannst du sie ignorieren.",
  },
  fr: {
    subject: "Votre entretien avec Grasp Research",
    intro: "Utilisez votre lien personnel pour commencer l’entretien vocal.",
    privacy:
      "Ne partagez pas ce lien. Si vous n’attendiez pas cette invitation, vous pouvez l’ignorer.",
  },
  es: {
    subject: "Tu entrevista con Grasp Research",
    intro: "Usa tu enlace personal para empezar la entrevista por voz.",
    privacy:
      "No compartas este enlace. Si no esperabas esta invitación, puedes ignorarla.",
  },
} satisfies Record<
  InterviewLocale,
  { subject: string; intro: string; privacy: string }
>;

export const sendInvitation = async (
  env: Settings,
  mail: { email: string; url: string; message: string; locale: InterviewLocale }
): Promise<boolean> => {
  if (!env.RESEARCH_MAIL) {
    return false;
  }
  const sender = platformMailSender(
    env.STAGE === "staging" ? "staging" : "production"
  );
  const words = invitations[mail.locale];
  try {
    const { messageId } = await env.RESEARCH_MAIL.send({
      from: { name: "Grasp Research", email: sender.address },
      to: mail.email,
      subject: words.subject,
      text: [mail.message.trim(), words.intro, mail.url, words.privacy]
        .filter(Boolean)
        .join("\n\n"),
      headers: { "Content-Language": mail.locale },
    });
    return Boolean(messageId);
  } catch {
    return false;
  }
};
