import type {
  InterviewKind,
  InterviewLocale as Locale,
} from "@grasp-os/shared/onboarding";

import type { QueuedMail } from "../mail-outbox.ts";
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

/** Someone's link, and what it is for. */
interface LinkWords {
  subject: string;
  /** The line a mail list shows after the subject. */
  preheader: string;
  /** The interview page's own title, with their name. */
  title: string;
  /** What it is, for someone's own interview and for a team lead's. */
  own: string;
  lead: string;
  button: string;
  /** When it closes, that the link is theirs, and how they sign in. */
  until: string;
  /** How their answers are handled: the interview page's own promises. */
  handled: string;
  promises: readonly (readonly [lead: string, text: string])[];
  reply: string;
  /** Who signs the mail, in its language. */
  signed: string;
}

/** The one reminder. */
interface ReminderWords {
  subject: string;
  title: string;
  body: string;
  last: string;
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
    preheader:
      "20 minutes at most, whenever suits you. Nothing is shared until you approve it.",
    title: "Hi {name}, got a few minutes to talk about your work?",
    own: "{company} asks everyone for a conversation with Stephen, Grasp’s AI interviewer, to find the repetitive work that slows teams down. It takes 20 minutes at most.",
    lead: "{company} asks everyone for a conversation with Stephen, Grasp’s AI interviewer. With you, as a team lead, it’s about how your team works. It takes 20 minutes at most.",
    button: "Start the conversation",
    until:
      "Open until {closes}. This link is yours alone, so please don’t forward it.",
    handled: "How your answers are handled",
    promises: [
      [
        "How you work:",
        "What you say about your work is only shared at team level, never traceable to you.",
      ],
      [
        "Opinions and feedback:",
        "Stay fully anonymous and only show once 5 or more colleagues say the same, never with your name or team.",
      ],
      ["No audio kept:", "Your voice isn’t saved, only the text."],
      [
        "You’re in control:",
        "Nothing is shared until you’ve reviewed and approved it.",
      ],
      [
        "Change it later:",
        "You can change or delete everything up to 7 days after the conversation.",
      ],
    ],
    reply:
      "Questions? Reply to this email and it reaches the person organizing this at {company}.",
    signed: "Stephen at Grasp",
  },
  nl: {
    subject: "Praat met Stephen over je werk bij {company}",
    preheader:
      "Maximaal 20 minuten, wanneer het jou uitkomt. Er wordt niets gedeeld voordat jij het goedkeurt.",
    title: "Hoi {name}, heb je even tijd om over je werk te praten?",
    own: "{company} vraagt iedereen om een gesprek met Stephen, de AI-interviewer van Grasp, om te vinden welk herhalend werk teams ophoudt. Het duurt maximaal 20 minuten.",
    lead: "{company} vraagt iedereen om een gesprek met Stephen, de AI-interviewer van Grasp. Met jou als teamleider gaat het over hoe je team werkt. Het duurt maximaal 20 minuten.",
    button: "Start het gesprek",
    until:
      "Open tot en met {closes}. Deze link is alleen van jou, dus stuur hem niet door.",
    handled: "Zo gaan we met je antwoorden om",
    promises: [
      [
        "Werkprocessen:",
        "Wat je vertelt over je werk wordt alleen op teamniveau gedeeld, nooit herleidbaar naar jou.",
      ],
      [
        "Meningen en feedback:",
        "Blijven volledig anoniem en worden pas zichtbaar als 5 of meer collega’s hetzelfde aangeven, nooit met je naam of team.",
      ],
      ["Geen audio-opslag:", "Je stem wordt niet opgeslagen, alleen de tekst."],
      [
        "Jij hebt de controle:",
        "Er wordt niets gedeeld voordat je het hebt nagelezen en goedgekeurd.",
      ],
      [
        "Achteraf aanpassen:",
        "Je kunt tot 7 dagen na het gesprek alles wijzigen of verwijderen.",
      ],
    ],
    reply:
      "Vragen? Beantwoord deze mail, dan komt hij bij wie dit bij {company} organiseert.",
    signed: "Stephen van Grasp",
  },
  de: {
    subject: "Sprich mit Stephen über deine Arbeit bei {company}",
    preheader:
      "Höchstens 20 Minuten, wann es dir passt. Nichts wird geteilt, bevor du es freigibst.",
    title:
      "Hallo {name}, hast du ein paar Minuten für ein Gespräch über deine Arbeit?",
    own: "{company} bittet alle um ein Gespräch mit Stephen, dem KI-Interviewer von Grasp, um die wiederkehrende Arbeit zu finden, die Teams ausbremst. Das dauert höchstens 20 Minuten.",
    lead: "{company} bittet alle um ein Gespräch mit Stephen, dem KI-Interviewer von Grasp. Mit dir als Teamleitung geht es um die Arbeit deines Teams. Das dauert höchstens 20 Minuten.",
    button: "Gespräch starten",
    until:
      "Offen bis zum {closes}. Dieser Link gehört nur dir, bitte leite ihn nicht weiter.",
    handled: "So gehen wir mit deinen Antworten um",
    promises: [
      [
        "Arbeitsabläufe:",
        "Was du über deine Arbeit erzählst, wird nur auf Teamebene geteilt, nie auf dich zurückführbar.",
      ],
      [
        "Meinungen und Feedback:",
        "Bleiben vollständig anonym und werden erst sichtbar, wenn 5 oder mehr Kolleg:innen dasselbe sagen, nie mit deinem Namen oder Team.",
      ],
      [
        "Keine Audioaufnahme:",
        "Deine Stimme wird nicht gespeichert, nur der Text.",
      ],
      [
        "Du hast die Kontrolle:",
        "Nichts wird geteilt, bevor du es gelesen und freigegeben hast.",
      ],
      [
        "Später ändern:",
        "Du kannst bis 7 Tage nach dem Gespräch alles ändern oder löschen.",
      ],
    ],
    reply:
      "Fragen? Antworte einfach auf diese E-Mail, sie geht an die Person, die das bei {company} organisiert.",
    signed: "Stephen von Grasp",
  },
  fr: {
    subject: "Échangez avec Stephen sur votre travail chez {company}",
    preheader:
      "20 minutes au plus, quand cela vous convient. Rien n’est partagé sans votre accord.",
    title:
      "Bonjour {name}, avez-vous quelques minutes pour parler de votre travail ?",
    own: "{company} propose à chacun un entretien avec Stephen, l’intervieweur IA de Grasp, pour repérer les tâches répétitives qui ralentissent les équipes. Cela prend 20 minutes au plus.",
    lead: "{company} propose à chacun un entretien avec Stephen, l’intervieweur IA de Grasp. Avec vous, en tant que responsable d’équipe, il porte sur le fonctionnement de votre équipe. Cela prend 20 minutes au plus.",
    button: "Démarrer l’échange",
    until:
      "Ouvert jusqu’au {closes}. Ce lien est personnel, merci de ne pas le transférer.",
    handled: "Ce que deviennent vos réponses",
    promises: [
      [
        "Processus de travail :",
        "Ce que vous dites de votre travail n’est partagé qu’au niveau de l’équipe, sans jamais remonter jusqu’à vous.",
      ],
      [
        "Avis et retours :",
        "Restent entièrement anonymes et n’apparaissent que lorsque 5 collègues ou plus disent la même chose, jamais avec votre nom ou votre équipe.",
      ],
      [
        "Aucun enregistrement audio :",
        "Votre voix n’est pas enregistrée, seulement le texte.",
      ],
      [
        "Vous gardez la main :",
        "Rien n’est partagé avant que vous l’ayez relu et approuvé.",
      ],
      [
        "Modifier ensuite :",
        "Vous pouvez tout modifier ou supprimer jusqu’à 7 jours après l’entretien.",
      ],
    ],
    reply:
      "Des questions ? Répondez à cet e-mail : il arrive à la personne qui organise cela chez {company}.",
    signed: "Stephen chez Grasp",
  },
  es: {
    subject: "Habla con Stephen sobre tu trabajo en {company}",
    preheader:
      "20 minutos como máximo, cuando te venga bien. No se comparte nada hasta que lo apruebes.",
    title: "Hola {name}, ¿tienes unos minutos para hablar de tu trabajo?",
    own: "{company} pide a todo el mundo una conversación con Stephen, el entrevistador de IA de Grasp, para encontrar el trabajo repetitivo que frena a los equipos. Dura 20 minutos como máximo.",
    lead: "{company} pide a todo el mundo una conversación con Stephen, el entrevistador de IA de Grasp. Contigo, como responsable de equipo, trata sobre cómo trabaja tu equipo. Dura 20 minutos como máximo.",
    button: "Empezar la conversación",
    until:
      "Abierto hasta el {closes}. Este enlace es solo tuyo, así que no lo reenvíes.",
    handled: "Qué pasa con tus respuestas",
    promises: [
      [
        "Procesos de trabajo:",
        "Lo que cuentas sobre tu trabajo solo se comparte a nivel de equipo, nunca se puede rastrear hasta ti.",
      ],
      [
        "Opiniones y comentarios:",
        "Siguen siendo totalmente anónimos y solo se muestran cuando 5 o más colegas dicen lo mismo, nunca con tu nombre ni tu equipo.",
      ],
      ["Sin grabación de audio:", "Tu voz no se guarda, solo el texto."],
      [
        "Tú tienes el control:",
        "No se comparte nada hasta que lo hayas revisado y aprobado.",
      ],
      [
        "Cambiarlo después:",
        "Puedes cambiar o borrar todo hasta 7 días después de la conversación.",
      ],
    ],
    reply:
      "¿Preguntas? Responde a este correo y llegará a quien organiza esto en {company}.",
    signed: "Stephen de Grasp",
  },
};

const REMINDER: Record<Locale, ReminderWords> = {
  en: {
    subject: "Reminder: talk with Stephen about your work at {company}",
    title: "{name}, there’s still time to talk with Stephen",
    body: "A few days ago we sent you a link for a short conversation with Stephen about your work. If you haven’t had a chance yet, it takes 20 minutes at most. You can pause and pick up where you left off at any time.",
    last: "This is the only reminder we’ll send.",
  },
  nl: {
    subject: "Herinnering: praat met Stephen over je werk bij {company}",
    title: "{name}, er is nog tijd om met Stephen te praten",
    body: "Een paar dagen geleden kreeg je een link voor een kort gesprek met Stephen over je werk. Nog geen tijd gehad? Het duurt maximaal 20 minuten. Je kunt altijd pauzeren en later verdergaan waar je was.",
    last: "Dit is de enige herinnering die we sturen.",
  },
  de: {
    subject: "Erinnerung: Sprich mit Stephen über deine Arbeit bei {company}",
    title: "{name}, noch ist Zeit für ein Gespräch mit Stephen",
    body: "Vor ein paar Tagen haben wir dir einen Link für ein kurzes Gespräch mit Stephen über deine Arbeit geschickt. Falls du noch keine Zeit hattest: Es dauert höchstens 20 Minuten. Du kannst jederzeit pausieren und später weitermachen.",
    last: "Das ist die einzige Erinnerung, die wir schicken.",
  },
  fr: {
    subject: "Rappel : échangez avec Stephen sur votre travail chez {company}",
    title: "{name}, il est encore temps d’échanger avec Stephen",
    body: "Il y a quelques jours, nous vous avons envoyé un lien pour un court échange avec Stephen sur votre travail. Si vous n’avez pas encore eu le temps, cela prend 20 minutes au plus. Vous pouvez faire une pause et reprendre plus tard à tout moment.",
    last: "C’est le seul rappel que nous vous enverrons.",
  },
  es: {
    subject: "Recordatorio: habla con Stephen sobre tu trabajo en {company}",
    title: "{name}, aún estás a tiempo de hablar con Stephen",
    body: "Hace unos días te enviamos un enlace para una breve conversación con Stephen sobre tu trabajo. Si aún no has tenido tiempo, dura 20 minutos como máximo. Puedes pausar y seguir donde lo dejaste cuando quieras.",
    last: "Este es el único recordatorio que te enviaremos.",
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

/** A mail laid out as `layout` says, as HTML and as text, signed. */
const mailOf = (
  locale: Locale,
  subject: string,
  layout: Omit<MailLayout, "locale" | "footer"> & { reply?: string },
  headers: Pick<QueuedMail, "replyTo" | "unsubscribe">
): QueuedMail => {
  const footer = [
    ...(layout.reply === undefined ? [] : [layout.reply]),
    LINK[locale].signed,
  ];
  const text = [
    layout.title,
    ...layout.paragraphs,
    ...(layout.promises === undefined
      ? []
      : [
          [
            layout.promises.heading,
            ...layout.promises.points.map(
              ([lead, words]) => `- ${lead} ${words}`
            ),
          ].join("\n"),
        ]),
    ...(layout.button === undefined
      ? []
      : [`${layout.button.text}: ${layout.button.href}`]),
    ...(layout.note === undefined ? [] : [layout.note]),
    ...footer,
  ].join("\n\n");
  return {
    subject,
    text,
    html: mailHtml({ ...layout, locale, footer }),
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
      note: fill(words.until, values),
      promises: { heading: words.handled, points: words.promises },
      reply: fill(words.reply, values),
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
      preheader: words.last,
      title: fill(words.title, values),
      stephen: true,
      paragraphs: [words.body],
      button: { text: link.button, href: linkSlot },
      note: `${fill(link.until, values)} ${words.last}`,
      reply: fill(link.reply, values),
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
      note: fill(words.until, values),
    },
    {}
  );
};
