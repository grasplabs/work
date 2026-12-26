import { mailErrorCode, passingMailErrors } from "@grasp-os/mail/codes";
import { clientAddress } from "@grasp-os/shared/client-address";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorName } from "@grasp-os/shared/log";
import { platformMailSender } from "@grasp-os/shared/names";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { boundedText } from "@grasp-os/shared/request-body";
import { and, eq, gte, lte, min, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { rateLimits } from "./db/schema.ts";
import { originOf, readSecret, stageOf } from "./settings.ts";
import type { Settings } from "./settings.ts";

// A token issued to another host must never authorize a send. Keep the
// verification secret off the catalog and never log errors containing links.
// The site key is public: the sign-up page shows it to everyone.
const enrollmentKeys = async (env: Settings) => {
  const siteKey = env.LAB_TURNSTILE_SITE_KEY?.trim() ?? "";
  if (siteKey === "") {
    return null;
  }
  const secret = await readSecret(env.LAB_TURNSTILE_SECRET);
  return secret === undefined ? null : { siteKey, secret };
};

export const enrollmentConfig = async (env: Settings) => {
  const keys = await enrollmentKeys(env);
  const enabled =
    keys !== null && typeof env.RESEARCH_MAIL?.send === "function";
  return {
    enabled,
    verification: keys !== null,
    siteKey: enabled ? keys.siteKey : null,
  };
};

const verified = z.object({
  success: z.literal(true),
  action: z.literal("enroll"),
  hostname: z.string(),
});

/** What Turnstile answers when the fault is ours or its own, never the visitor's. */
const faults = z.object({
  "error-codes": z
    .array(z.string())
    .transform((codes) =>
      codes.filter((code) =>
        [
          "missing-input-secret",
          "invalid-input-secret",
          "bad-request",
          "internal-error",
        ].includes(code)
      )
    ),
});

/** Staff see why everyone is refused: a wrong secret, or Turnstile down. */
const unverified = (why: string): void => {
  console.error("research.turnstile_failed", { why });
};

export const verifyEnrollment = async (
  env: Settings,
  token: string,
  ip: string
): Promise<boolean> => {
  if (!ip.trim() || !token.trim() || token.length > 2048) {
    return false;
  }
  const keys = await enrollmentKeys(env);
  if (!keys || typeof env.RESEARCH_MAIL?.send !== "function") {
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
    if (!response.ok) {
      await response.body?.cancel();
      unverified(`status_${response.status}`);
      return false;
    }
    const body = await boundedText(response.body, 16_384);
    if (body === undefined) {
      unverified("too_large");
      return false;
    }
    const answer: unknown = JSON.parse(body);
    const [fault] = faults.safeParse(answer).data?.["error-codes"] ?? [];
    if (fault !== undefined) {
      unverified(fault);
    }
    return (
      verified.safeParse(answer).data?.hostname ===
      new URL(originOf(env)).hostname
    );
  } catch (error) {
    unverified(errorName(error));
    return false;
  }
};

const quarterHour = 900_000;
const day = 86_400_000;

/** Forgets the limits that ran out by `now`. */
export const pruneRateLimits = (db: DrizzleSqliteDODatabase, now: number) => {
  db.delete(rateLimits).where(lte(rateLimits.expiresAt, now)).run();
};

/** When the next limit runs out, if any is set. */
export const nextRateLimitExpiry = (db: DrizzleSqliteDODatabase) =>
  db
    .select({ at: min(rateLimits.expiresAt) })
    .from(rateLimits)
    .get()?.at ?? null;

// Do the asynchronous hashing first. This leaves no await between
// choosing an available role, charging the budget and issuing its link.
export const emailLimitKeys = async (email: string, ip: string | null) => ({
  recipient: await sha256Hex(email.trim().toLowerCase()),
  address: ip === null ? null : await sha256Hex(clientAddress(ip)),
});

// A public attempt has an address, staff's own invitations none. Sign-ups
// take at most half of the day's emails, rounded up, so that from a limit of
// two on some are left for staff.
//
// Every accepted public attempt costs the same IP and daily quota. Otherwise
// the next 429 would reveal whether staff recently invited this recipient.
// Staff see failed and unconfirmed deliveries and only spend quota on
// attempted sends.
export const reserveEmail = (
  db: DrizzleSqliteDODatabase,
  { recipient, address }: Awaited<ReturnType<typeof emailLimitKeys>>,
  dailyLimit: number,
  now: number
): "reserved" | "cooldown" | "limited" => {
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) {
    return "limited";
  }
  return db.transaction(() => {
    pruneRateLimits(db, now);
    const exhausted = (key: string, max: number) =>
      db
        .select({ key: rateLimits.key })
        .from(rateLimits)
        .where(and(eq(rateLimits.key, key), gte(rateLimits.count, max)))
        .get() !== undefined;
    const charge = (key: string, expiresAt: number) =>
      db
        .insert(rateLimits)
        .values({ key, count: 1, expiresAt })
        .onConflictDoUpdate({
          target: rateLimits.key,
          set: { count: sql`${rateLimits.count} + 1` },
        })
        .run();
    if (
      exhausted("daily", dailyLimit) ||
      (address !== null &&
        (exhausted("daily:public", Math.ceil(dailyLimit / 2)) ||
          exhausted(`ip:${address}`, 5)))
    ) {
      return "limited";
    }
    const cooldown = exhausted(`email:${recipient}`, 1);
    if (address !== null) {
      charge(`ip:${address}`, now + quarterHour);
    } else if (cooldown) {
      return "cooldown";
    }
    const midnight = now - (now % day) + day;
    charge("daily", midnight);
    if (address !== null) {
      charge("daily:public", midnight);
    }
    if (cooldown) {
      return "cooldown";
    }
    charge(`email:${recipient}`, now + quarterHour);
    return "reserved";
  });
};

const invitations = {
  en: {
    subject: "Your Grasp Research interview",
    intro:
      "Use your personal link to start the voice interview. To take part, you must agree that Grasp records both voices and may later use the audio to train and improve Stephen, our AI interviewer.",
    privacy:
      "Open this link in the same browser each time: once opened, it works only there. Keep it private. If you lose access, email info@joingrasp.com. Grasp keeps your interview and recording for up to five years from this invitation. You can stop future training anytime through this link. If you weren’t expecting this invitation, you can ignore it.",
  },
  nl: {
    subject: "Je interview met Grasp Research",
    intro:
      "Start het spraakinterview via je persoonlijke link. Om mee te doen, moet je ermee akkoord gaan dat Grasp beide stemmen opneemt en de audio later mag gebruiken om Stephen, onze AI-interviewer, te trainen en te verbeteren.",
    privacy:
      "Open deze link steeds in dezelfde browser: na de eerste keer werkt hij alleen daar. Deel hem met niemand. Kun je er niet meer bij, mail dan naar info@joingrasp.com. Grasp bewaart je interview en de opname tot vijf jaar na deze uitnodiging. Je kunt toekomstige training op elk moment stoppen via deze link. Als je deze uitnodiging niet verwachtte, kun je hem negeren.",
  },
  de: {
    subject: "Dein Interview mit Grasp Research",
    intro:
      "Starte das Sprachinterview über deinen persönlichen Link. Um teilzunehmen, musst du zustimmen, dass Grasp beide Stimmen aufnimmt und die Aufnahme später nutzen darf, um unseren KI-Interviewer Stephen zu trainieren und zu verbessern.",
    privacy:
      "Öffne diesen Link immer im selben Browser: Nach dem ersten Öffnen funktioniert er nur dort. Gib ihn bitte nicht weiter. Wenn du keinen Zugriff mehr hast, schreib an info@joingrasp.com. Grasp speichert dein Interview und die Aufnahme ab dieser Einladung bis zu fünf Jahre lang. Du kannst die künftige Nutzung für das Training jederzeit über diesen Link stoppen. Falls du diese Einladung nicht erwartet hast, kannst du sie ignorieren.",
  },
  fr: {
    subject: "Votre entretien avec Grasp Research",
    intro:
      "Utilisez votre lien personnel pour commencer l’entretien vocal. Pour participer, vous devez accepter que Grasp enregistre les deux voix et puisse utiliser l’enregistrement plus tard pour entraîner et améliorer Stephen, notre intervieweur IA.",
    privacy:
      "Ouvrez toujours ce lien dans le même navigateur : une fois ouvert, il ne fonctionne que dans celui-ci. Ne le partagez pas. Si vous n’y avez plus accès, écrivez à info@joingrasp.com. Grasp conserve votre entretien et son enregistrement pendant cinq ans au maximum à compter de cette invitation. Vous pouvez arrêter toute utilisation future pour l’entraînement à tout moment depuis ce lien. Si vous n’attendiez pas cette invitation, vous pouvez l’ignorer.",
  },
  es: {
    subject: "Tu entrevista con Grasp Research",
    intro:
      "Usa tu enlace personal para empezar la entrevista por voz. Para participar, debes aceptar que Grasp grabe ambas voces y pueda usar la grabación más adelante para entrenar y mejorar a Stephen, nuestro entrevistador de IA.",
    privacy:
      "Abre siempre este enlace en el mismo navegador: una vez abierto, solo funciona en él. No lo compartas. Si pierdes el acceso, escribe a info@joingrasp.com. Grasp conserva tu entrevista y la grabación hasta cinco años desde esta invitación. Puedes detener el entrenamiento futuro en cualquier momento desde este enlace. Si no esperabas esta invitación, puedes ignorarla.",
  },
} satisfies Record<
  InterviewLocale,
  { subject: string; intro: string; privacy: string }
>;

/**
 * What became of one invitation email: `sent` when the mail service
 * acknowledged it, `failed` when it never left (no mail binding, or the
 * service refused it), and `unconfirmed` when the call failed without a
 * refusal, timed out or its answer named no message: the service may have
 * accepted it, so it may still arrive.
 */
export type MailOutcome = "sent" | "failed" | "unconfirmed";

// A send that hasn't answered by then may still go out, so counts as
// unconfirmed. The longest staff wait for a batch or resend.
const sendTimeout = 30_000;

export const sendInvitation = async (
  env: Settings,
  mail: { email: string; url: string; message: string; locale: InterviewLocale }
): Promise<MailOutcome> => {
  if (typeof env.RESEARCH_MAIL?.send !== "function") {
    return "failed";
  }
  const sender = platformMailSender(stageOf(env));
  const words = invitations[mail.locale];
  const timeout = Promise.withResolvers<null>();
  const timer = setTimeout(timeout.resolve, sendTimeout, null);
  try {
    // A send still under way at the timeout may yet go out. `race` also
    // handles its later rejection.
    const answer = await Promise.race([
      env.RESEARCH_MAIL.send({
        from: { name: "Grasp Research", email: sender.address },
        to: mail.email,
        subject: words.subject,
        text: [mail.message.trim(), words.intro, mail.url, words.privacy]
          .filter(Boolean)
          .join("\n\n"),
        headers: { "Content-Language": mail.locale },
      }),
      timeout.promise,
    ]);
    return typeof answer?.messageId === "string" && answer.messageId !== ""
      ? "sent"
      : "unconfirmed";
  } catch (error) {
    const code = mailErrorCode(error);
    return code === undefined || passingMailErrors.has(code)
      ? "unconfirmed"
      : "failed";
  } finally {
    clearTimeout(timer);
  }
};
