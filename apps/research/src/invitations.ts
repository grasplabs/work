import { mailErrorCode, passingMailErrors } from "@grasp-os/mail/codes";
import { clientAddress } from "@grasp-os/shared/client-address";
import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { labInviteDays } from "@grasp-os/shared/interview-lab";
import type {
  InterviewerVersion,
  LabCommand,
  LabInvite,
  LabResult,
  PublicEnrollment,
  ResearchCatalog,
  StaffInvite,
} from "@grasp-os/shared/interview-lab";
import { errorName } from "@grasp-os/shared/log";
import { platformMailSender } from "@grasp-os/shared/names";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { boundedText } from "@grasp-os/shared/request-body";
import { and, eq, gte, lte, min, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import type { AccessLog } from "./access-log.ts";
import { personaProfile } from "./catalog.ts";
import type { ResearchCatalogStore } from "./catalog.ts";
import { rateLimits } from "./db/schema.ts";
import type { InterviewStore } from "./interviews.ts";
import { emptyProgress } from "./progress.ts";
import { rubricFor } from "./providers.ts";
import { unavailable } from "./record.ts";
import type { StudyInterview } from "./record.ts";
import { originOf, readSecret, stageOf, voiceConfig } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { checkedAgent, verifiable } from "./versions.ts";
import type { InterviewerVersions } from "./versions.ts";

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
type MailOutcome = "sent" | "failed" | "unconfirmed";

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

const voiceReady = async (env: Settings) => {
  const config = await voiceConfig(env);
  return config.LAB_ELEVENLABS_KEY !== undefined;
};

/** What the study needs before it can invite anyone, and has. */
export const invitationSetup = async (env: Settings) => ({
  voice: await voiceReady(env),
  audio: !!env.RESEARCH_AUDIO,
  email: typeof env.RESEARCH_MAIL?.send === "function",
});

const invitationUrl = (env: Settings, id: string, token: string) =>
  `${originOf(env)}/interviews/${id}#${token}`;

const newLink = async () => {
  const token = randomToken();
  return { token, invitation: await sha256Hex(token) };
};

const paused = {
  type: "error",
  message: "Resume the interview experiment first.",
} satisfies LabResult;

const missingVersion = {
  type: "error",
  message: "Add an interviewer version before creating an interview.",
} satisfies LabResult;

const archivedVersion = {
  type: "error",
  message: "This version is archived. Choose a current one.",
} satisfies LabResult;

const pendingInvite = ({
  persona,
  version,
  retentionDays,
}: StaffInvite): LabInvite => ({
  persona,
  version,
  retentionDays,
  // Mail and the initial language picker use English until the participant chooses.
  locale: "en",
  name: "Participant",
  team: "",
  title: "",
  company: "",
  kind: "own",
});

interface Prepared {
  invite: LabInvite;
  version: InterviewerVersion;
  activeVersions: string[];
  personaVersion?: StudyInterview["personaVersion"];
  participantName?: string;
  staff: string | null;
}

// Anyone can request a link. Only a verified request may spend the mail
// budget. Public responses never identify prior participants or return
// credentials. A delivery completion cannot revive erased or rotated links.
/** Issues the study's interviews, to sign-ups and by staff, and mails them. */
export class Invitations {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #catalog: ResearchCatalogStore;
  readonly #versions: InterviewerVersions;
  readonly #interviews: InterviewStore;
  readonly #accessLog: AccessLog;
  readonly #arm: () => void;
  readonly #waitUntil: (work: Promise<unknown>) => void;
  // The interviews whose invitation this object is sending now. Lost on
  // restart, when their stored `unconfirmed` shows instead.
  readonly #sending = new Set<string>();

  constructor(
    db: DrizzleSqliteDODatabase,
    stores: {
      catalog: ResearchCatalogStore;
      versions: InterviewerVersions;
      interviews: InterviewStore;
      accessLog: AccessLog;
    },
    lab: {
      /** Sets the alarm again, after a write that may be due first. */
      arm: () => void;
      waitUntil: (work: Promise<unknown>) => void;
    }
  ) {
    this.#db = db;
    this.#catalog = stores.catalog;
    this.#versions = stores.versions;
    this.#interviews = stores.interviews;
    this.#accessLog = stores.accessLog;
    this.#arm = lab.arm;
    this.#waitUntil = lab.waitUntil;
  }

  get sending(): ReadonlySet<string> {
    return this.#sending;
  }

  #prepareInvite(
    input: StaffInvite | LabInvite,
    staff: string | null,
    publicVersions: readonly string[] = []
  ): Prepared | Extract<LabResult, { type: "error" }> {
    if (this.#catalog.settings().paused) {
      return paused;
    }
    const personaVersion = input.persona
      ? this.#catalog.resolve(input.persona)
      : undefined;
    if (personaVersion === null) {
      return {
        type: "error",
        message: "Choose a current persona and try again.",
      };
    }
    const base =
      staff === null && "locale" in input ? input : pendingInvite(input);
    const invite = personaVersion
      ? { ...base, ...personaProfile(personaVersion) }
      : base;
    const version = this.#versions.get(invite.version);
    if (version === undefined) {
      return missingVersion;
    }
    const activeVersions =
      staff === null ? [...publicVersions] : [...this.#versions.current()];
    if (!activeVersions.includes(invite.version)) {
      return archivedVersion;
    }
    return {
      invite,
      version,
      activeVersions,
      personaVersion,
      participantName: staff === null ? undefined : input.name,
      staff,
    };
  }

  #issue(
    env: Settings,
    prepared: Prepared,
    { token, invitation }: Awaited<ReturnType<typeof newLink>>,
    mail?: { email: string; message: string }
  ) {
    const {
      invite,
      version,
      activeVersions,
      personaVersion,
      participantName,
      staff,
    } = prepared;
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.#interviews.write({
      ...mail,
      awaitingChoice: staff !== null,
      participantName,
      returning: mail
        ? this.#interviews.hasOpen(mail.email, createdAt)
        : undefined,
      delivery: mail ? "unconfirmed" : undefined,
      personaVersion,
      id,
      invite,
      agent: version.agentId,
      configuration: {
        promptVersion: version.promptVersion,
        model: version.model,
        voice: version.voice,
        conversationSettings: version.conversationSettings,
        rubricRevision: rubricFor(personaVersion),
        activeVersions,
        assignmentMode: staff === null ? "random" : "manual",
        recordingEnabled: false,
        trainingAllowed: false,
      },
      build: env.CF_VERSION_METADATA?.id ?? "local",
      createdAt,
      expiresAt:
        createdAt + Math.min(labInviteDays, invite.retentionDays) * day,
      invitation,
      session: null,
      notice: null,
      revoked: false,
      state: emptyProgress(),
      notes: [],
      review: null,
      grader: null,
      findings: [],
      reviewStatus: "pending",
      reviewAt: null,
      reviewAttempts: 0,
      voice: null,
      voiceStarts: 0,
      speechCharacters: 0,
    });
    if (staff !== null) {
      this.#accessLog.add(staff, mail ? "email" : "create", id, createdAt);
    }
    this.#arm();
    return {
      type: "created" as const,
      id,
      url: invitationUrl(env, id, token),
    };
  }

  /**
   * The versions a public sign-up may get: the current ones of those
   * staff chose, while the study is running, open to sign-ups, records
   * audio and has a voice provider.
   */
  #publicVersions(env: Settings, voice: boolean) {
    const settings = this.#catalog.settings();
    if (
      settings.paused ||
      !settings.publicRegistration ||
      !env.RESEARCH_AUDIO ||
      !voice
    ) {
      return [];
    }
    const current = this.#versions.current();
    return settings.versions.filter((label) => current.has(label));
  }

  async catalog(env: Settings): Promise<ResearchCatalog> {
    const [config, voice] = await Promise.all([
      enrollmentConfig(env),
      voiceReady(env),
    ]);
    const registrationOpen =
      config.enabled && this.#publicVersions(env, voice).length > 0;
    return {
      // Personas show only while anyone can sign up for one.
      ...(registrationOpen ? this.#catalog.catalog() : { personas: [] }),
      inviteDays: Math.min(
        labInviteDays,
        this.#catalog.settings().retentionDays
      ),
      registrationOpen,
      turnstileSiteKey: registrationOpen ? config.siteKey : null,
    };
  }

  #reserve(keys: Awaited<ReturnType<typeof emailLimitKeys>>) {
    const reserved = reserveEmail(
      this.#db,
      keys,
      this.#catalog.settings().dailyLimit,
      Date.now()
    );
    this.#arm();
    return reserved;
  }

  // A link replaced for a resend goes back, with what became of its own
  // email, only when the new email surely never left. One that may have
  // arrived stays the only usable link.
  async #send(
    env: Settings,
    id: string,
    url: string,
    previous?: Pick<StudyInterview, "invitation" | "delivery">
  ) {
    const record = this.#interviews.live(id);
    if (
      record?.email === undefined ||
      record.revoked ||
      record.invitation === null
    ) {
      return "failed";
    }
    // A resend waits out the cooldown, far longer than a send can take,
    // so no other send of this interview is under way.
    this.#sending.add(id);
    const outcome = await sendInvitation(env, {
      email: record.email,
      message: record.message ?? "",
      locale: record.invite.locale,
      url,
    }).finally(() => {
      this.#sending.delete(id);
    });
    // Neither a revocation nor the erasure of its contact details while
    // the mail was under way may be undone by its outcome.
    const current = this.#interviews.live(id);
    if (
      current &&
      !current.revoked &&
      current.email !== undefined &&
      (current.invitation === record.invitation || current.session !== null)
    ) {
      current.delivery = outcome;
      if (
        outcome === "failed" &&
        previous !== undefined &&
        current.session === null
      ) {
        current.invitation = previous.invitation;
        current.delivery = previous.delivery;
      }
      this.#interviews.write(current);
      this.#arm();
    }
    return outcome;
  }

  async enroll(
    env: Settings,
    input: PublicEnrollment,
    ip: string
  ): Promise<number> {
    const [config, voice] = await Promise.all([
      enrollmentConfig(env),
      voiceReady(env),
    ]);
    if (!config.enabled || !this.#publicVersions(env, voice).length) {
      return 503;
    }
    if (!(await verifyEnrollment(env, input.turnstileToken, ip))) {
      return 403;
    }
    const versions = this.#publicVersions(env, voice);
    const version = versions[Math.floor(Math.random() * versions.length)];
    const selected =
      version === undefined ? undefined : this.#versions.get(version);
    if (!selected) {
      return 503;
    }
    const [link, keys, read] = await Promise.all([
      newLink(),
      emailLimitKeys(input.email, ip),
      checkedAgent(env, selected),
    ]);
    // A changed experiment invalidates the draw. Never silently substitute
    // a different interviewer because the selected one failed inspection.
    const current = this.#publicVersions(env, voice);
    if (
      read.type === "error" ||
      current.length !== versions.length ||
      current.some((label, index) => label !== versions[index])
    ) {
      return 503;
    }
    const persona =
      input.role === "self" ? undefined : this.#catalog.choose(input.personaId);
    if (persona === null) {
      return 400;
    }
    const invite: LabInvite = {
      persona,
      version: selected.label,
      locale: input.locale,
      retentionDays: this.#catalog.settings().retentionDays,
      name: input.name ?? "",
      title: input.title ?? "",
      team: input.team ?? "",
      company: input.company ?? "",
      kind: input.kind ?? "own",
    };
    const prepared = this.#prepareInvite(invite, null, versions);
    if ("type" in prepared) {
      return 503;
    }
    const reservation = this.#reserve(keys);
    if (reservation === "limited") {
      return 429;
    }
    if (reservation === "reserved") {
      const result = this.#issue(env, prepared, link, {
        email: input.email,
        message: "",
      });
      // Neither provider latency nor a delivery failure should disclose cooldown.
      this.#waitUntil(this.#send(env, result.id, result.url));
    }
    return 202;
  }

  async #error(
    env: Settings,
    action: "create" | "email" | "resend",
    label: string
  ): Promise<LabResult | null> {
    const setup = await invitationSetup(env);
    if (!setup.voice || !setup.audio) {
      return {
        type: "error",
        message:
          "Configure voice and recording storage before inviting participants.",
      };
    }
    if (action !== "create" && !setup.email) {
      return {
        type: "error",
        message: "Configure email before sending invitations.",
      };
    }
    const version = this.#versions.get(label);
    if (!version || !verifiable(version)) {
      return missingVersion;
    }
    if (version.archivedAt !== null) {
      return archivedVersion;
    }
    const read = await checkedAgent(env, version);
    return read.type === "error" ? read : null;
  }

  async create(
    env: Settings,
    staff: string,
    invite: StaffInvite
  ): Promise<LabResult> {
    const error = await this.#error(env, "create", invite.version);
    if (error) {
      return error;
    }
    const link = await newLink();
    const prepared = this.#prepareInvite(invite, staff);
    return "type" in prepared ? prepared : this.#issue(env, prepared, link);
  }

  async email(
    env: Settings,
    staff: string,
    command: Extract<LabCommand, { action: "email" }>
  ): Promise<LabResult> {
    const error = await this.#error(
      env,
      command.action,
      command.invite.version
    );
    if (error) {
      return error;
    }
    const { invite, emails, message } = command;
    const unique = new Map(emails.map((email) => [email.toLowerCase(), email]));
    const batch = await Promise.all(
      [...unique.values()].map(async (email) => ({
        email,
        keys: await emailLimitKeys(email, null),
        link: await newLink(),
      }))
    );
    const prepared = this.#prepareInvite(invite, staff);
    if ("type" in prepared) {
      return prepared;
    }
    const skipped: Record<"cooldown" | "limited", string[]> = {
      cooldown: [],
      limited: [],
    };
    const issued = batch.flatMap(({ email, keys, link }) => {
      const reservation = this.#reserve(keys);
      if (reservation !== "reserved") {
        skipped[reservation].push(email);
        return [];
      }
      return [
        { email, ...this.#issue(env, prepared, link, { email, message }) },
      ];
    });
    const deliveries = await Promise.all(
      issued.map(async ({ id, url, email }) => ({
        email,
        outcome: await this.#send(env, id, url),
      }))
    );
    const addressesOf = (wanted: MailOutcome) =>
      deliveries.flatMap(({ email, outcome }) =>
        outcome === wanted ? [email] : []
      );
    const failedAddresses = addressesOf("failed");
    return {
      type: "delivery",
      sent: addressesOf("sent").length,
      failed: failedAddresses.length,
      failedAddresses,
      unconfirmedAddresses: addressesOf("unconfirmed"),
      ...skipped,
    };
  }

  async resend(env: Settings, staff: string, id: string): Promise<LabResult> {
    const before = this.#interviews.live(id);
    if (
      before?.email === undefined ||
      before.invitation === null ||
      before.revoked
    ) {
      return unavailable;
    }
    const error = await this.#error(env, "resend", before.invite.version);
    if (error) {
      return error;
    }
    const [keys, link] = await Promise.all([
      emailLimitKeys(before.email, null),
      newLink(),
    ]);
    const record = this.#interviews.live(id);
    if (!record || record.revoked || record.invitation !== before.invitation) {
      return unavailable;
    }
    const prepared = this.#prepareInvite(record.invite, staff);
    if ("type" in prepared) {
      return prepared;
    }
    const reservation = this.#reserve(keys);
    if (reservation !== "reserved") {
      return {
        type: "error",
        message:
          reservation === "cooldown"
            ? "Wait 15 minutes after the last email before sending another to this address."
            : "The daily email limit has been reached. It resets at midnight UTC.",
      };
    }
    this.#accessLog.add(staff, "resend", id, Date.now());
    const previous = {
      invitation: record.invitation,
      delivery: record.delivery,
    };
    record.invitation = link.invitation;
    record.delivery = "unconfirmed";
    this.#interviews.write(record);
    this.#arm();
    const outcome = await this.#send(
      env,
      id,
      invitationUrl(env, id, link.token),
      previous
    );
    // Revoked or deleted while under way: its link no longer opens anything.
    const after = this.#interviews.live(id);
    if (!after || after.revoked) {
      return unavailable;
    }
    if (outcome === "failed") {
      return {
        type: "error",
        message:
          after.invitation === previous.invitation
            ? "The new email was not sent. The previous link still works. This attempt counts toward the daily limit. Wait 15 minutes before trying again."
            : "The new email was not sent. Refresh to check the invitation before trying again.",
      };
    }
    return { type: outcome === "sent" ? "done" : "unconfirmed" };
  }
}
