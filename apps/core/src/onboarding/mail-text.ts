import type {
  InterviewKind,
  InterviewLocale as Locale,
} from "@grasp-os/shared/onboarding";

import type { QueuedMail } from "../platform/mail-outbox.ts";
import { mailHtml } from "./mail-html.ts";
import type { MailLayout } from "./mail-html.ts";

// The mails the onboarding sends (store.ts), in the five languages an
// interview is held in: each text
// whole, in every language, with named places for what goes in it
// (`{name}`, `{company}`, `{closes}`, the counts). From Grasp, never from
// the company's own domain (GRA-359): a reply reaches the company's
// onboarding admin. Someone's link is in their mail alone, as the
// outbox's `{{link}}` slot, filled in only as the mail is sent; the
// admin's update holds numbers only, never a name or a word anyone said.

/** Someone's link, and what it is for: a title, one line, the button. */
interface LinkWords {
  subject: string;
  /** The line a mail list shows after the subject. */
  preheader: string;
  title: string;
  /** What it is, for someone's own interview and for a team lead's. */
  own: string;
  lead: string;
  button: string;
  /** The one promise the mail makes, under the button. */
  safe: string;
  /** When it closes, and that a reply reaches someone. */
  open: string;
}

/** The one reminder. */
interface ReminderWords {
  subject: string;
  title: string;
  body: string;
  /** When it closes, that no other reminder comes, and that a reply reaches someone. */
  open: string;
}

/** The admin's update. */
interface UpdateWords {
  subject: string;
  hello: string;
  intro: string;
  asked: string;
  talked: string;
  leads: string;
  /** When the interviews close. */
  until: string;
}

const LINK: Record<Locale, LinkWords> = {
  en: {
    subject: "Talk with Stephen about your work at {company}",
    preheader: "20 minutes. Nothing is shared until you approve it.",
    title: "Hi {name}, got 20 minutes to talk about your work?",
    own: "{company} asks everyone for a short conversation with Stephen, Grasp’s AI interviewer.",
    lead: "{company} asks everyone for a short conversation with Stephen, Grasp’s AI interviewer. With you, it’s about how your team works.",
    button: "Start the conversation",
    safe: "Nothing is shared until you approve it, and your voice isn’t saved.",
    open: "Open until {closes}. Questions? Just reply.",
  },
  nl: {
    subject: "Praat met Stephen over je werk bij {company}",
    preheader: "20 minuten. Er wordt niets gedeeld voordat jij het goedkeurt.",
    title: "Hoi {name}, heb je 20 minuten om over je werk te praten?",
    own: "{company} vraagt iedereen om een kort gesprek met Stephen, de AI-interviewer van Grasp.",
    lead: "{company} vraagt iedereen om een kort gesprek met Stephen, de AI-interviewer van Grasp. Met jou gaat het over hoe je team werkt.",
    button: "Start het gesprek",
    safe: "Er wordt niets gedeeld voordat jij het goedkeurt, en je stem wordt niet opgeslagen.",
    open: "Open tot en met {closes}. Vragen? Beantwoord gewoon deze mail.",
  },
  de: {
    subject: "Sprechen Sie mit Stephen über Ihre Arbeit bei {company}",
    preheader: "20 Minuten. Nichts wird geteilt, bevor Sie es freigeben.",
    title:
      "Hallo {name}, haben Sie 20 Minuten für ein Gespräch über Ihre Arbeit?",
    own: "{company} bittet alle um ein kurzes Gespräch mit Stephen, dem KI-Interviewer von Grasp.",
    lead: "{company} bittet alle um ein kurzes Gespräch mit Stephen, dem KI-Interviewer von Grasp. Mit Ihnen geht es um die Arbeit Ihres Teams.",
    button: "Gespräch starten",
    safe: "Nichts wird geteilt, bevor Sie es freigeben, und Ihre Stimme wird nicht gespeichert.",
    open: "Offen bis zum {closes}. Fragen? Antworten Sie einfach auf diese E-Mail.",
  },
  fr: {
    subject: "Échangez avec Stephen sur votre travail chez {company}",
    preheader: "20 minutes. Rien n’est partagé sans votre accord.",
    title:
      "Bonjour {name}, avez-vous 20 minutes pour parler de votre travail ?",
    own: "{company} propose à chacun un court échange avec Stephen, l’intervieweur IA de Grasp.",
    lead: "{company} propose à chacun un court échange avec Stephen, l’intervieweur IA de Grasp. Avec vous, il porte sur le fonctionnement de votre équipe.",
    button: "Démarrer l’échange",
    safe: "Rien n’est partagé sans votre accord, et votre voix n’est pas enregistrée.",
    open: "Ouvert jusqu’au {closes}. Des questions ? Répondez simplement à cet e-mail.",
  },
  es: {
    subject: "Habla con Stephen sobre tu trabajo en {company}",
    preheader: "20 minutos. No se comparte nada hasta que lo apruebes.",
    title: "Hola {name}, ¿tienes 20 minutos para hablar de tu trabajo?",
    own: "{company} pide a todo el mundo una breve conversación con Stephen, el entrevistador de IA de Grasp.",
    lead: "{company} pide a todo el mundo una breve conversación con Stephen, el entrevistador de IA de Grasp. Contigo, trata sobre cómo trabaja tu equipo.",
    button: "Empezar la conversación",
    safe: "No se comparte nada hasta que lo apruebes, y tu voz no se guarda.",
    open: "Abierto hasta el {closes}. ¿Preguntas? Responde a este correo.",
  },
};

const REMINDER: Record<Locale, ReminderWords> = {
  en: {
    subject: "Reminder: talk with Stephen about your work at {company}",
    title: "{name}, there’s still time to talk with Stephen",
    body: "It takes 20 minutes, and you can pause whenever you like.",
    open: "Open until {closes}. This is the only reminder. Questions? Just reply.",
  },
  nl: {
    subject: "Herinnering: praat met Stephen over je werk bij {company}",
    title: "{name}, er is nog tijd om met Stephen te praten",
    body: "Het duurt 20 minuten, en je kunt pauzeren wanneer je wilt.",
    open: "Open tot en met {closes}. Dit is de enige herinnering. Vragen? Beantwoord gewoon deze mail.",
  },
  de: {
    subject:
      "Erinnerung: Sprechen Sie mit Stephen über Ihre Arbeit bei {company}",
    title: "{name}, noch ist Zeit für ein Gespräch mit Stephen",
    body: "Es dauert 20 Minuten, und Sie können jederzeit pausieren.",
    open: "Offen bis zum {closes}. Das ist die einzige Erinnerung. Fragen? Antworten Sie einfach auf diese E-Mail.",
  },
  fr: {
    subject: "Rappel : échangez avec Stephen sur votre travail chez {company}",
    title: "{name}, il est encore temps d’échanger avec Stephen",
    body: "Cela prend 20 minutes, et vous pouvez faire une pause quand vous voulez.",
    open: "Ouvert jusqu’au {closes}. C’est le seul rappel. Des questions ? Répondez simplement à cet e-mail.",
  },
  es: {
    subject: "Recordatorio: habla con Stephen sobre tu trabajo en {company}",
    title: "{name}, aún estás a tiempo de hablar con Stephen",
    body: "Dura 20 minutos, y puedes pausar cuando quieras.",
    open: "Abierto hasta el {closes}. Este es el único recordatorio. ¿Preguntas? Responde a este correo.",
  },
};

const UPDATE: Record<Locale, UpdateWords> = {
  en: {
    subject: "Where the interviews at {company} stand",
    hello: "Hello,",
    intro: "Here is where the interviews stand, up to yesterday.",
    asked: "People asked so far: {asked}.",
    talked: "People who talked with Stephen: {talked}.",
    leads: "Team leads who talked: {leadsTalked} of {leads}.",
    until: "The interviews are open until {closes}.",
  },
  nl: {
    subject: "Hoe de interviews bij {company} ervoor staan",
    hello: "Hallo,",
    intro: "Zo staan de interviews ervoor, tot en met gisteren.",
    asked: "Tot nu toe gevraagd: {asked}.",
    talked: "Met Stephen gepraat: {talked}.",
    leads: "Teamleiders die gepraat hebben: {leadsTalked} van {leads}.",
    until: "De interviews staan open tot en met {closes}.",
  },
  de: {
    subject: "Wo die Interviews bei {company} stehen",
    hello: "Hallo,",
    intro: "So stehen die Interviews, Stand gestern.",
    asked: "Bisher gefragt: {asked}.",
    talked: "Mit Stephen gesprochen: {talked}.",
    leads: "Teamleitungen, die gesprochen haben: {leadsTalked} von {leads}.",
    until: "Die Interviews sind bis zum {closes} geöffnet.",
  },
  fr: {
    subject: "Où en sont les entretiens chez {company}",
    hello: "Bonjour,",
    intro: "Voici où en sont les entretiens, jusqu’à hier.",
    asked: "Personnes sollicitées jusqu’ici : {asked}.",
    talked: "Personnes qui ont parlé avec Stephen : {talked}.",
    leads: "Responsables d’équipe qui ont parlé : {leadsTalked} sur {leads}.",
    until: "Les entretiens sont ouverts jusqu’au {closes}.",
  },
  es: {
    subject: "Cómo van las entrevistas en {company}",
    hello: "Hola:",
    intro: "Así van las entrevistas, hasta ayer.",
    asked: "Personas a las que se ha preguntado: {asked}.",
    talked: "Personas que han hablado con Stephen: {talked}.",
    leads: "Responsables de equipo que han hablado: {leadsTalked} de {leads}.",
    until: "Las entrevistas están abiertas hasta el {closes}.",
  },
};

/** Where the link goes in a mail: the outbox fills it in as it is sent. */
const linkSlot = "{{link}}";

/**
 * `text` with each `{name}` filled in from `values`. What goes in loses
 * its braces, so a name can't make a slot of its own.
 */
const fill = (text: string, values: Record<string, string>): string =>
  text.replaceAll(/\{(?<name>\w+)\}/gu, (whole, name: string) =>
    (values[name] ?? whole).replaceAll(/[{}]/gu, "")
  );

/** A day as the mail's language writes it: "31 October". */
const dayIn = (day: string, locale: Locale): string =>
  new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${day}T12:00:00Z`));

/** A mail laid out as `layout` says, as HTML and as text. */
const mailOf = (
  locale: Locale,
  subject: string,
  layout: Omit<MailLayout, "locale">,
  headers: Pick<QueuedMail, "replyTo" | "unsubscribe">
): QueuedMail => {
  const text = [
    layout.title,
    ...layout.paragraphs,
    ...(layout.button === undefined
      ? []
      : [`${layout.button.text}: ${layout.button.href}`]),
    ...(layout.note === undefined ? [] : [layout.note]),
    ...layout.footer,
  ].join("\n\n");
  return {
    subject,
    text,
    html: mailHtml({ ...layout, locale }),
    language: locale,
    ...headers,
  };
};

/** Where replies go, and a way to stop the mails: to the same person. */
const repliesTo = (
  replyTo: string | undefined
): Pick<QueuedMail, "replyTo" | "unsubscribe"> =>
  replyTo === undefined
    ? {}
    : { replyTo, unsubscribe: `mailto:${replyTo}?subject=Unsubscribe` };

/** What every mail to someone about their interview names. */
export interface PersonMail {
  locale: Locale;
  /** Their first name. */
  name: string;
  company: string;
  /** The last day of the interviews. */
  closes: string;
  /** The company's onboarding admin, whom replies reach. */
  replyTo: string | undefined;
  /** The deployment's address, where the mail's pictures are. */
  origin: string | undefined;
}

/** Someone's link, on its day. */
export const linkMail = (
  mail: PersonMail & { kind: InterviewKind }
): QueuedMail => {
  const words = LINK[mail.locale];
  const values = {
    name: mail.name,
    company: mail.company,
    closes: dayIn(mail.closes, mail.locale),
  };
  return mailOf(
    mail.locale,
    fill(words.subject, values),
    {
      origin: mail.origin,
      preheader: words.preheader,
      title: fill(words.title, values),
      stephen: true,
      paragraphs: [fill(mail.kind === "lead" ? words.lead : words.own, values)],
      button: { text: words.button, href: linkSlot },
      note: words.safe,
      footer: [fill(words.open, values)],
    },
    repliesTo(mail.replyTo)
  );
};

/** The one reminder, for someone who hasn't finished. */
export const reminderMail = (mail: PersonMail): QueuedMail => {
  const words = REMINDER[mail.locale];
  const link = LINK[mail.locale];
  const values = {
    name: mail.name,
    company: mail.company,
    closes: dayIn(mail.closes, mail.locale),
  };
  return mailOf(
    mail.locale,
    fill(words.subject, values),
    {
      origin: mail.origin,
      preheader: words.body,
      title: fill(words.title, values),
      stephen: true,
      paragraphs: [words.body],
      button: { text: link.button, href: linkSlot },
      note: link.safe,
      footer: [fill(words.open, values)],
    },
    repliesTo(mail.replyTo)
  );
};

/** The numbers the admin's update gives: the admin's own, nothing more. */
export interface UpdateNumbers {
  asked: number;
  talked: number;
  leadsTalked: number;
  leads: number;
}

/** The company's admin's update: numbers only. */
export const updateMail = (mail: {
  locale: Locale;
  origin: string | undefined;
  company: string;
  closes: string;
  numbers: UpdateNumbers;
}): QueuedMail => {
  const words = UPDATE[mail.locale];
  const { asked, talked, leadsTalked, leads } = mail.numbers;
  const values = {
    company: mail.company,
    closes: dayIn(mail.closes, mail.locale),
    asked: String(asked),
    talked: String(talked),
    leadsTalked: String(leadsTalked),
    leads: String(leads),
  };
  const subject = fill(words.subject, values);
  return mailOf(
    mail.locale,
    subject,
    {
      origin: mail.origin,
      preheader: words.intro,
      title: subject,
      stephen: false,
      paragraphs: [
        words.hello,
        words.intro,
        fill(words.asked, values),
        fill(words.talked, values),
        fill(words.leads, values),
      ],
      footer: [fill(words.until, values)],
    },
    {}
  );
};
