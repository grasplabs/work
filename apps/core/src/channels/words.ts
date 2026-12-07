import { interviewLocales } from "@grasp-os/shared/onboarding";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";

// What Stephen says in a chat app, written once for every platform: his
// lines in each language Grasp speaks, as plain records like the
// onboarding's mails (src/onboarding/mail-text.ts), not Lingui, which is
// the web's. Each line is a whole sentence or more in every language, with
// the same form of address the interviews use (@grasp-os/shared/interviewers/stephen): "je" in Dutch,
// "Sie" in German, "vous" in French, "tú" in Spanish. A line may leave room
// for a value (`{count}`); `say` fills it, and the types make every caller
// give each value its line names. The cards (cards.tsx) put the lines on
// what each platform shows.

/** The languages Stephen speaks in a chat: the ones the frontend speaks. */
export const channelLocales = interviewLocales;
export type ChannelLocale = InterviewLocale;

/** One line, in each language. */
type Line = Readonly<Record<ChannelLocale, string>>;

const lines = {
  /** When someone first opens a chat with him. */
  welcome: {
    en: "Hi! I'm here to help with your work. Ask me anything, and I'll answer from what your company shared with Grasp. I never change anything until you confirm it on a card.",
    nl: "Hoi! Ik help je met je werk. Vraag me wat je wilt, dan antwoord ik vanuit wat je bedrijf met Grasp heeft gedeeld. Ik verander nooit iets voordat je het op een kaart bevestigt.",
    de: "Hallo! Ich helfe Ihnen bei Ihrer Arbeit. Fragen Sie mich, was Sie möchten, und ich antworte aus dem, was Ihr Unternehmen mit Grasp geteilt hat. Ich ändere nie etwas, bevor Sie es auf einer Karte bestätigen.",
    fr: "Bonjour ! Je suis là pour vous aider dans votre travail. Posez-moi vos questions, et je réponds à partir de ce que votre entreprise a partagé avec Grasp. Je ne modifie jamais rien avant que vous l’ayez confirmé sur une carte.",
    es: "¡Hola! Estoy aquí para ayudarte con tu trabajo. Pregúntame lo que quieras y te responderé a partir de lo que tu empresa ha compartido con Grasp. Nunca cambio nada hasta que lo confirmes en una tarjeta.",
  },

  // Who may not talk to him: each gets one line, and nothing they sent is
  // read.

  /** A group chat or a channel: he answers one person at a time. */
  privateOnly: {
    en: "I only answer in a private chat. Send me a direct message, and I'll help you there.",
    nl: "Ik antwoord alleen in een privéchat. Stuur me een direct bericht, dan help ik je daar.",
    de: "Ich antworte nur im privaten Chat. Schreiben Sie mir eine Direktnachricht, dann helfe ich Ihnen dort.",
    fr: "Je ne réponds que dans une conversation privée. Envoyez-moi un message direct, et je vous aiderai là-bas.",
    es: "Solo respondo en un chat privado. Envíame un mensaje directo y te ayudaré allí.",
  },
  /** Someone from another company. */
  otherCompany: {
    en: "I only work for the people of the company that set me up, so I can't help you here.",
    nl: "Ik werk alleen voor de mensen van het bedrijf dat mij heeft ingesteld, dus hier kan ik je niet helpen.",
    de: "Ich arbeite nur für die Menschen des Unternehmens, das mich eingerichtet hat, deshalb kann ich Ihnen hier nicht helfen.",
    fr: "Je travaille uniquement pour les personnes de l’entreprise qui m’a mis en place, je ne peux donc pas vous aider ici.",
    es: "Solo trabajo para las personas de la empresa que me configuró, así que aquí no puedo ayudarte.",
  },
  /** A guest in the company's own tenant. */
  guest: {
    en: "I only help the company's own people, not its guests, so I can't help you here.",
    nl: "Ik help alleen de eigen mensen van het bedrijf, geen gasten, dus hier kan ik je niet helpen.",
    de: "Ich helfe nur den eigenen Leuten des Unternehmens, nicht seinen Gästen, deshalb kann ich Ihnen hier nicht helfen.",
    fr: "J’aide uniquement les personnes de l’entreprise, pas ses invités, je ne peux donc pas vous aider ici.",
    es: "Solo ayudo a las personas de la propia empresa, no a sus invitados, así que aquí no puedo ayudarte.",
  },
  /** Someone who was a member and no longer is. */
  removed: {
    en: "You no longer have access to Grasp, so I can't help you. If you think that's a mistake, ask your admin.",
    nl: "Je hebt geen toegang meer tot Grasp, dus ik kan je niet helpen. Denk je dat dit niet klopt, vraag het dan aan je beheerder.",
    de: "Sie haben keinen Zugang mehr zu Grasp, deshalb kann ich Ihnen nicht helfen. Wenn Sie das für einen Fehler halten, wenden Sie sich an Ihren Admin.",
    fr: "Vous n’avez plus accès à Grasp, je ne peux donc pas vous aider. Si vous pensez que c’est une erreur, contactez votre administrateur.",
    es: "Ya no tienes acceso a Grasp, así que no puedo ayudarte. Si crees que es un error, pregunta a tu administrador.",
  },
  /** A member Settings › Stephen doesn't let use him. */
  notTurnedOn: {
    en: "Your company hasn't turned me on for you yet. If you'd like to use me, ask your admin.",
    nl: "Je bedrijf heeft mij nog niet voor je aangezet. Wil je mij gebruiken, vraag het dan aan je beheerder.",
    de: "Ihr Unternehmen hat mich für Sie noch nicht freigeschaltet. Wenn Sie mich nutzen möchten, wenden Sie sich an Ihren Admin.",
    fr: "Votre entreprise ne m’a pas encore activé pour vous. Si vous souhaitez m’utiliser, contactez votre administrateur.",
    es: "Tu empresa todavía no me ha activado para ti. Si quieres usarme, pregunta a tu administrador.",
  },
  /** Someone whose account the chat app doesn't say the address of, so no link can be sent. */
  cantLinkYet: {
    en: "I can't link your account to Grasp yet. Ask your admin for help.",
    nl: "Ik kan je account nog niet aan Grasp koppelen. Vraag je beheerder om hulp.",
    de: "Ich kann Ihr Konto noch nicht mit Grasp verknüpfen. Wenden Sie sich an Ihren Admin.",
    fr: "Je ne peux pas encore relier votre compte à Grasp. Demandez de l’aide à votre administrateur.",
    es: "Todavía no puedo vincular tu cuenta a Grasp. Pide ayuda a tu administrador.",
  },
  /** Someone Grasp hasn't seen yet, above the sign-in button. */
  signIn: {
    en: "I don't know you yet. Sign in to Grasp once with your work account, and I'll answer you right after.",
    nl: "Ik ken je nog niet. Log één keer in bij Grasp met je werkaccount, dan antwoord ik je meteen daarna.",
    de: "Ich kenne Sie noch nicht. Melden Sie sich einmal mit Ihrem Arbeitskonto bei Grasp an, dann antworte ich Ihnen gleich danach.",
    fr: "Je ne vous connais pas encore. Connectez-vous une fois à Grasp avec votre compte professionnel, et je vous répondrai juste après.",
    es: "Todavía no te conozco. Inicia sesión una vez en Grasp con tu cuenta del trabajo y te responderé justo después.",
  },
  /**
   * Someone Grasp hasn't seen yet, writing where others read (a group chat
   * or channel), above the sign-in button: what they asked there isn't
   * kept, so they are asked to ask again.
   */
  signInAskAgain: {
    en: "I don't know you yet. Sign in to Grasp once with your work account, then ask me again.",
    nl: "Ik ken je nog niet. Log één keer in bij Grasp met je werkaccount en vraag het me dan opnieuw.",
    de: "Ich kenne Sie noch nicht. Melden Sie sich einmal mit Ihrem Arbeitskonto bei Grasp an, und fragen Sie mich dann noch einmal.",
    fr: "Je ne vous connais pas encore. Connectez-vous une fois à Grasp avec votre compte professionnel, puis posez-moi à nouveau votre question.",
    es: "Todavía no te conozco. Inicia sesión una vez en Grasp con tu cuenta del trabajo y vuelve a preguntarme.",
  },
  signInButton: {
    en: "Sign in",
    nl: "Inloggen",
    de: "Anmelden",
    fr: "Se connecter",
    es: "Iniciar sesión",
  },

  // A member's own Microsoft 365 (connect-own.ts): one card to connect it,
  // and a line once they have.

  /** A member without their own Microsoft 365 connected, above the button. */
  connectOwn: {
    en: "I can also read and prepare things in your own Outlook, calendar and files. Connect your Microsoft 365 once, and I'll carry on with what you asked.",
    nl: "Ik kan ook dingen lezen en voorbereiden in je eigen Outlook, agenda en bestanden. Koppel je Microsoft 365 één keer, dan ga ik verder met wat je vroeg.",
    de: "Ich kann auch in Ihrem eigenen Outlook, Kalender und Ihren Dateien lesen und Dinge vorbereiten. Verbinden Sie Ihr Microsoft 365 einmal, dann mache ich mit Ihrer Frage weiter.",
    fr: "Je peux aussi lire et préparer des choses dans votre propre Outlook, votre agenda et vos fichiers. Connectez votre Microsoft 365 une fois, et je reprendrai votre demande.",
    es: "También puedo leer y preparar cosas en tu propio Outlook, tu calendario y tus archivos. Conecta tu Microsoft 365 una vez y seguiré con lo que me pediste.",
  },
  /** A member whose Microsoft 365 needs a new sign-in, above the button. */
  reconnectOwn: {
    en: "Your Microsoft 365 needs a new sign-in before I can use your Outlook, calendar and files again. Sign in once, and I'll carry on with what you asked.",
    nl: "Je Microsoft 365 heeft een nieuwe aanmelding nodig voordat ik je Outlook, agenda en bestanden weer kan gebruiken. Meld je één keer aan, dan ga ik verder met wat je vroeg.",
    de: "Ihr Microsoft 365 braucht eine neue Anmeldung, bevor ich Ihr Outlook, Ihren Kalender und Ihre Dateien wieder nutzen kann. Melden Sie sich einmal an, dann mache ich mit Ihrer Frage weiter.",
    fr: "Votre Microsoft 365 demande une nouvelle connexion avant que je puisse de nouveau utiliser votre Outlook, votre agenda et vos fichiers. Connectez-vous une fois, et je reprendrai votre demande.",
    es: "Tu Microsoft 365 necesita un nuevo inicio de sesión antes de que pueda volver a usar tu Outlook, tu calendario y tus archivos. Inicia sesión una vez y seguiré con lo que me pediste.",
  },
  connectOwnButton: {
    en: "Connect Microsoft 365",
    nl: "Microsoft 365 koppelen",
    de: "Microsoft 365 verbinden",
    fr: "Connecter Microsoft 365",
    es: "Conectar Microsoft 365",
  },
  /** Once they connected it, before he carries on. */
  connectedOwn: {
    en: "Your Microsoft 365 is connected. I'll carry on with what you asked.",
    nl: "Je Microsoft 365 is gekoppeld. Ik ga verder met wat je vroeg.",
    de: "Ihr Microsoft 365 ist verbunden. Ich mache mit Ihrer Frage weiter.",
    fr: "Votre Microsoft 365 est connecté. Je reprends votre demande.",
    es: "Tu Microsoft 365 está conectado. Sigo con lo que me pediste.",
  },

  // A workflow step that waits for the person, told in their chat
  // (reach.ts): where to go, and nothing of what it is about.
  decisionWaiting: {
    en: "A workflow is waiting for your decision. Decide in Grasp: {link}",
    nl: "Een workflow wacht op jouw beslissing. Beslis in Grasp: {link}",
    de: "Ein Workflow wartet auf Ihre Entscheidung. Entscheiden Sie in Grasp: {link}",
    fr: "Un workflow attend votre décision. Décidez dans Grasp : {link}",
    es: "Un flujo de trabajo espera tu decisión. Decide en Grasp: {link}",
  },

  // A turn that can't be answered.

  /** Over the per-person limit on incoming messages. */
  tooFast: {
    en: "You've sent me a lot of messages in a short time. Wait a moment, then ask me again.",
    nl: "Je hebt me in korte tijd veel berichten gestuurd. Wacht even en vraag het me dan opnieuw.",
    de: "Sie haben mir in kurzer Zeit viele Nachrichten geschickt. Warten Sie einen Moment und fragen Sie mich dann noch einmal.",
    fr: "Vous m’avez envoyé beaucoup de messages en peu de temps. Attendez un instant, puis posez-moi à nouveau votre question.",
    es: "Me has enviado muchos mensajes en poco tiempo. Espera un momento y vuelve a preguntarme.",
  },
  /**
   * The model is busy: the AI provider's rate limit, whose wait may be
   * longer than a minute.
   */
  busy: {
    en: "The AI model is busy right now. Try again in a few minutes.",
    nl: "Het AI-model is nu even druk. Probeer het over een paar minuten opnieuw.",
    de: "Das KI-Modell ist gerade ausgelastet. Versuchen Sie es in ein paar Minuten noch einmal.",
    fr: "Le modèle d’IA est occupé pour le moment. Réessayez dans quelques minutes.",
    es: "El modelo de IA está ocupado ahora mismo. Vuelve a intentarlo dentro de unos minutos.",
  },
  /**
   * The company's AI provider account has no credit left, or reached its
   * spending limit: only its admin can change that.
   */
  accountLimit: {
    en: "Your company's AI account has reached its limit. Ask your admin.",
    nl: "Het AI-account van je bedrijf heeft zijn limiet bereikt. Vraag het aan je beheerder.",
    de: "Das KI-Konto Ihres Unternehmens hat sein Limit erreicht. Wenden Sie sich an Ihren Admin.",
    fr: "Le compte d’IA de votre entreprise a atteint sa limite. Contactez votre administrateur.",
    es: "La cuenta de IA de tu empresa ha llegado a su límite. Pregunta a tu administrador.",
  },
  /**
   * No AI provider connected or no model chosen, or Grasp's AI not set up
   * here: only an admin can change that.
   */
  noAi: {
    en: "AI isn't set up for your company yet. Ask your admin.",
    nl: "AI is nog niet ingesteld voor je bedrijf. Vraag het aan je beheerder.",
    de: "KI ist für Ihr Unternehmen noch nicht eingerichtet. Wenden Sie sich an Ihren Admin.",
    fr: "L’IA n’est pas encore configurée pour votre entreprise. Contactez votre administrateur.",
    es: "La IA todavía no está configurada en tu empresa. Pregunta a tu administrador.",
  },
  /** This month's AI from Grasp is used up: back next month, or the company's own provider. */
  graspLimit: {
    en: "Your company has used this month's AI allowance from Grasp. Ask your admin.",
    nl: "Je bedrijf heeft het AI-tegoed van Grasp voor deze maand opgebruikt. Vraag het aan je beheerder.",
    de: "Ihr Unternehmen hat das KI-Kontingent von Grasp für diesen Monat aufgebraucht. Wenden Sie sich an Ihren Admin.",
    fr: "Votre entreprise a utilisé tout son quota d’IA de Grasp pour ce mois-ci. Contactez votre administrateur.",
    es: "Tu empresa ha agotado la asignación de IA de Grasp de este mes. Pregunta a tu administrador.",
  },
  /** The company's AI provider refuses its key. */
  keyRefused: {
    en: "Your company's AI provider is refusing its key. Ask your admin.",
    nl: "De AI-aanbieder van je bedrijf weigert de sleutel. Vraag het aan je beheerder.",
    de: "Der KI-Anbieter Ihres Unternehmens lehnt den Schlüssel ab. Wenden Sie sich an Ihren Admin.",
    fr: "Le fournisseur d’IA de votre entreprise refuse sa clé. Contactez votre administrateur.",
    es: "El proveedor de IA de tu empresa rechaza su clave. Pregunta a tu administrador.",
  },
  /** The model he answers with is no longer one the company allows. */
  modelNotAllowed: {
    en: "The AI model I use isn't allowed for your company. Ask your admin.",
    nl: "Het AI-model dat ik gebruik, is niet toegestaan voor je bedrijf. Vraag het aan je beheerder.",
    de: "Das KI-Modell, das ich verwende, ist für Ihr Unternehmen nicht zugelassen. Wenden Sie sich an Ihren Admin.",
    fr: "Le modèle d’IA que j’utilise n’est pas autorisé pour votre entreprise. Contactez votre administrateur.",
    es: "El modelo de IA que uso no está permitido en tu empresa. Pregunta a tu administrador.",
  },
  /** The AI provider isn't answering: usually an outage on its side. */
  aiDown: {
    en: "The AI model isn't responding right now. Try again later.",
    nl: "Het AI-model reageert nu niet. Probeer het later opnieuw.",
    de: "Das KI-Modell antwortet gerade nicht. Versuchen Sie es später noch einmal.",
    fr: "Le modèle d’IA ne répond pas pour le moment. Réessayez plus tard.",
    es: "El modelo de IA no responde ahora mismo. Vuelve a intentarlo más tarde.",
  },
  /** The AI provider sent nothing for too long. */
  aiSlow: {
    en: "The AI model took too long to answer. Try again.",
    nl: "Het AI-model deed er te lang over om te antwoorden. Probeer het opnieuw.",
    de: "Das KI-Modell hat zu lange für eine Antwort gebraucht. Versuchen Sie es noch einmal.",
    fr: "Le modèle d’IA a mis trop de temps à répondre. Réessayez.",
    es: "El modelo de IA ha tardado demasiado en responder. Vuelve a intentarlo.",
  },
  /** The model declined to answer: the same question gets the same. */
  declined: {
    en: "The AI model declined to answer this. Try asking in a different way.",
    nl: "Het AI-model wilde hier geen antwoord op geven. Probeer het op een andere manier te vragen.",
    de: "Das KI-Modell hat es abgelehnt, darauf zu antworten. Versuchen Sie, anders zu fragen.",
    fr: "Le modèle d’IA a refusé de répondre à cela. Essayez de formuler votre demande autrement.",
    es: "El modelo de IA se ha negado a responder a esto. Prueba a preguntarlo de otra forma.",
  },
  /**
   * The conversation is past what the model or Grasp keeps of one: it goes
   * on once deleted (Settings › Security, the person's conversations in
   * chat apps).
   */
  chatFull: {
    en: "Our conversation has become too long for me to continue. You can delete our conversations in Grasp under Settings › Security, and I'll start afresh.",
    nl: "Ons gesprek is te lang geworden om verder te gaan. Je kunt onze gesprekken in Grasp verwijderen onder Instellingen › Beveiliging, dan begin ik opnieuw.",
    de: "Unser Gespräch ist zu lang geworden, um weiterzumachen. Sie können unsere Gespräche in Grasp unter Einstellungen › Sicherheit löschen, dann fange ich neu an.",
    fr: "Notre conversation est devenue trop longue pour que je continue. Vous pouvez supprimer nos conversations dans Grasp, sous Paramètres › Sécurité, et je repartirai de zéro.",
    es: "Nuestra conversación se ha hecho demasiado larga para seguir. Puedes borrar nuestras conversaciones en Grasp, en Ajustes › Seguridad, y empezaré de nuevo.",
  },
  /**
   * The turn read something its person can no longer read: asked again,
   * it goes on without it.
   */
  accessStopped: {
    en: "I stopped because this used something you no longer have access to. Ask me again, and I'll leave it out.",
    nl: "Ik ben gestopt, omdat dit iets gebruikte waar je geen toegang meer toe hebt. Vraag het me opnieuw, dan laat ik het weg.",
    de: "Ich habe aufgehört, weil dabei etwas verwendet wurde, auf das Sie keinen Zugriff mehr haben. Fragen Sie mich noch einmal, dann lasse ich es weg.",
    fr: "Je me suis arrêté, car cela utilisait quelque chose auquel vous n’avez plus accès. Posez-moi à nouveau la question, et je le laisserai de côté.",
    es: "Me he detenido porque esto usaba algo a lo que ya no tienes acceso. Vuelve a preguntarme y lo dejaré fuera.",
  },
  /**
   * The run that held a change went on before it heard the decision: it
   * stopped, and the change still waits on its card.
   */
  heldUnheard: {
    en: "Something went wrong, so I stopped. The change is still waiting for you to confirm it.",
    nl: "Er ging iets mis, dus ben ik gestopt. De wijziging wacht nog tot je die bevestigt.",
    de: "Etwas ist schiefgelaufen, deshalb habe ich aufgehört. Die Änderung wartet noch darauf, dass Sie sie bestätigen.",
    fr: "Un problème est survenu, je me suis donc arrêté. La modification attend toujours que vous la confirmiez.",
    es: "Algo ha fallado, así que me he detenido. El cambio sigue esperando a que lo confirmes.",
  },
  /**
   * A new message while a change of a run that ended still waits: refused
   * until the person decides it on its card, which is still there, higher
   * up the thread. It says confirm, as the card's button (`confirm`) does.
   */
  changeWaiting: {
    en: "A change is waiting for you to confirm it on the card above. Decide on it first, then send your message again.",
    nl: "Er wacht een wijziging tot je die op de kaart hierboven bevestigt. Beslis er eerst over en stuur je bericht dan opnieuw.",
    de: "Eine Änderung wartet darauf, dass Sie sie auf der Karte oben bestätigen. Entscheiden Sie zuerst darüber und senden Sie Ihre Nachricht dann noch einmal.",
    fr: "Une modification attend que vous la confirmiez sur la carte ci-dessus. Prenez d’abord une décision à son sujet, puis renvoyez votre message.",
    es: "Hay un cambio esperando a que lo confirmes en la tarjeta de arriba. Decide primero y luego vuelve a enviar tu mensaje.",
  },
  /** Any other turn that failed. */
  failed: {
    en: "I couldn't answer just now. Try again in a moment.",
    nl: "Ik kon nu niet antwoorden. Probeer het zo opnieuw.",
    de: "Ich konnte gerade nicht antworten. Versuchen Sie es gleich noch einmal.",
    fr: "Je n’ai pas pu répondre pour le moment. Réessayez dans un instant.",
    es: "No he podido responder ahora mismo. Vuelve a intentarlo en un momento.",
  },
  /**
   * A message with a file or a picture: what it says, if anything, is
   * answered after this line.
   */
  filesUnread: {
    en: "I can't read files or pictures here yet. Type what you need, or use Grasp in your browser.",
    nl: "Ik kan hier nog geen bestanden of afbeeldingen lezen. Typ wat je nodig hebt, of gebruik Grasp in je browser.",
    de: "Ich kann hier noch keine Dateien oder Bilder lesen. Tippen Sie, was Sie brauchen, oder nutzen Sie Grasp in Ihrem Browser.",
    fr: "Je ne peux pas encore lire de fichiers ni d’images ici. Écrivez ce dont vous avez besoin, ou utilisez Grasp dans votre navigateur.",
    es: "Todavía no puedo leer archivos ni imágenes aquí. Escribe lo que necesitas o usa Grasp en tu navegador.",
  },
  /** A message with no text and no file in it: a sticker. */
  textOnly: {
    en: "I can only read text for now. Type your question, and I'll answer it.",
    nl: "Ik kan voorlopig alleen tekst lezen. Typ je vraag, dan beantwoord ik hem.",
    de: "Ich kann vorerst nur Text lesen. Tippen Sie Ihre Frage, dann beantworte ich sie.",
    fr: "Pour l’instant, je ne lis que du texte. Écrivez votre question, et j’y répondrai.",
    es: "Por ahora solo puedo leer texto. Escribe tu pregunta y la responderé.",
  },

  // An answer.

  /** The thumbs under an answer: whether it helped (stephen-requests.ts). */
  helpful: {
    en: "Helpful",
    nl: "Nuttig",
    de: "Hilfreich",
    fr: "Utile",
    es: "Útil",
  },
  notHelpful: {
    en: "Not helpful",
    nl: "Niet nuttig",
    de: "Nicht hilfreich",
    fr: "Pas utile",
    es: "No es útil",
  },
  /** After a thumb on an answer. */
  rated: {
    en: "Thanks for letting me know.",
    nl: "Bedankt dat je het laat weten.",
    de: "Danke für Ihre Rückmeldung.",
    fr: "Merci de me l’avoir dit.",
    es: "Gracias por decírmelo.",
  },

  // A card of held writes: what would change, before anything does.

  heldOne: {
    en: "I'd like to make this change. Nothing happens until you confirm it.",
    nl: "Ik wil deze wijziging doorvoeren. Er gebeurt niets voordat je hem bevestigt.",
    de: "Ich möchte diese Änderung vornehmen. Es passiert nichts, bevor Sie sie bestätigen.",
    fr: "Je souhaite effectuer cette modification. Rien ne se passe tant que vous ne l’avez pas confirmée.",
    es: "Me gustaría hacer este cambio. No pasa nada hasta que lo confirmes.",
  },
  /** Two or more; one is `heldOne`. */
  heldMany: {
    en: "I'd like to make these {count} changes, in this order. Nothing happens until you confirm them.",
    nl: "Ik wil deze {count} wijzigingen doorvoeren, in deze volgorde. Er gebeurt niets voordat je ze bevestigt.",
    de: "Ich möchte diese {count} Änderungen in dieser Reihenfolge vornehmen. Es passiert nichts, bevor Sie sie bestätigen.",
    fr: "Je souhaite effectuer ces {count} modifications, dans cet ordre. Rien ne se passe tant que vous ne les avez pas confirmées.",
    es: "Me gustaría hacer estos {count} cambios, en este orden. No pasa nada hasta que los confirmes.",
  },
  /** The turn read mail other people wrote. */
  checkMail: {
    en: "To prepare this, I read mail that other people wrote. Check every value before you confirm.",
    nl: "Om dit voor te bereiden, heb ik mail gelezen die andere mensen schreven. Controleer elke waarde voordat je bevestigt.",
    de: "Um das vorzubereiten, habe ich E-Mails gelesen, die andere geschrieben haben. Prüfen Sie jeden Wert, bevor Sie bestätigen.",
    fr: "Pour préparer cela, j’ai lu des e-mails écrits par d’autres personnes. Vérifiez chaque valeur avant de confirmer.",
    es: "Para preparar esto, he leído correos que escribieron otras personas. Revisa cada valor antes de confirmar.",
  },
  /** The turn read a company record others can change, named by `where`. */
  checkRecord: {
    en: "To prepare this, I read {where}, where other people can make changes too. Check every value before you confirm.",
    nl: "Om dit voor te bereiden, heb ik {where} gelezen, waarin ook anderen wijzigingen kunnen maken. Controleer elke waarde voordat je bevestigt.",
    de: "Um das vorzubereiten, habe ich {where} gelesen, wo auch andere Änderungen vornehmen können. Prüfen Sie jeden Wert, bevor Sie bestätigen.",
    fr: "Pour préparer cela, j’ai lu {where}, où d’autres personnes peuvent aussi faire des modifications. Vérifiez chaque valeur avant de confirmer.",
    es: "Para preparar esto, he leído {where}, donde otras personas también pueden hacer cambios. Revisa cada valor antes de confirmar.",
  },
  /**
   * A write to an App, held because the chat used something only the
   * person can read (held-app-calls.ts): what it calls, in which App.
   */
  heldAppWrite: {
    en: "{function} in {app}",
    nl: "{function} in {app}",
    de: "{function} in {app}",
    fr: "{function} dans {app}",
    es: "{function} en {app}",
  },
  /**
   * A read held because it would send its request to a website outside
   * Grasp (connect's call.ts `visitsOf`), by the hosts it would visit.
   */
  heldVisit: {
    en: "Let {connection} visit {hosts}?",
    nl: "{connection} {hosts} laten bezoeken?",
    de: "{connection} {hosts} besuchen lassen?",
    fr: "Laisser {connection} visiter {hosts} ?",
    es: "¿Dejar que {connection} visite {hosts}?",
  },
  /**
   * Why a write to an App waits for them, under its title: the
   * conversation read what only they may read, or what others wrote
   * (private-reads.ts `mustConfirmForOthers`).
   */
  heldAfterRead: {
    en: "In this conversation I read something only you can read or something other people wrote. Check every value before you confirm.",
    nl: "In dit gesprek heb ik iets gelezen wat alleen jij kunt lezen of wat andere mensen schreven. Controleer elke waarde voordat je bevestigt.",
    de: "In diesem Gespräch habe ich etwas gelesen, das nur Sie lesen können oder das andere geschrieben haben. Prüfen Sie jeden Wert, bevor Sie bestätigen.",
    fr: "Dans cette conversation, j’ai lu quelque chose que vous seul pouvez lire ou que d’autres personnes ont écrit. Vérifiez chaque valeur avant de confirmer.",
    es: "En esta conversación he leído algo que solo tú puedes leer o que escribieron otras personas. Revisa cada valor antes de confirmar.",
  },
  /** The label of a write to an App's exact request, as it will be sent. */
  heldAppRequest: {
    en: "Exactly what will be sent",
    nl: "Precies wat er wordt verstuurd",
    de: "Genau das, was gesendet wird",
    fr: "Exactement ce qui sera envoyé",
    es: "Exactamente lo que se enviará",
  },
  /** What would change doesn't fit the card, so it can't be confirmed on it. */
  cardTooLong: {
    en: "This card can't show everything that would change, so it can't be confirmed. Ask me again with fewer changes at a time.",
    nl: "Deze kaart kan niet alles laten zien wat er zou veranderen, dus je kunt het niet bevestigen. Vraag het me opnieuw met minder wijzigingen tegelijk.",
    de: "Diese Karte kann nicht alles zeigen, was sich ändern würde, daher lässt es sich nicht bestätigen. Fragen Sie mich noch einmal mit weniger Änderungen auf einmal.",
    fr: "Cette carte ne peut pas montrer tout ce qui changerait, donc cela ne peut pas être confirmé. Redemandez-moi avec moins de modifications à la fois.",
    es: "Esta tarjeta no puede mostrar todo lo que cambiaría, así que no se puede confirmar. Pídemelo de nuevo con menos cambios a la vez.",
  },
  /**
   * A card of changes it shows whole that wait behind the card to confirm
   * (cards.tsx `heldWritesCards`): they can only be cancelled on it.
   */
  heldLater: {
    en: "These changes can only be cancelled here. Decide the first card, then ask me again for the rest.",
    nl: "Deze wijzigingen kun je hier alleen annuleren. Beslis eerst over de eerste kaart en vraag me daarna opnieuw om de rest.",
    de: "Diese Änderungen können Sie hier nur abbrechen. Entscheiden Sie zuerst über die erste Karte und fragen Sie mich dann noch einmal nach dem Rest.",
    fr: "Ces modifications ne peuvent qu’être annulées ici. Décidez d’abord de la première carte, puis redemandez-moi le reste.",
    es: "Estos cambios solo se pueden cancelar aquí. Decide primero sobre la primera tarjeta y luego vuelve a pedirme el resto.",
  },
  /**
   * `heldLater`, on a card that also holds a change through a connection,
   * which is shown only in the turn that held it, never on a later card.
   */
  heldLaterConnections: {
    en: "These changes can only be cancelled here. Decide the first card, then ask me again for the rest. A change through a connection, such as an email, won't come back on a later card, so ask me for it again.",
    nl: "Deze wijzigingen kun je hier alleen annuleren. Beslis eerst over de eerste kaart en vraag me daarna opnieuw om de rest. Een wijziging via een koppeling, zoals een e-mail, komt niet terug op een latere kaart, dus vraag me er opnieuw om.",
    de: "Diese Änderungen können Sie hier nur abbrechen. Entscheiden Sie zuerst über die erste Karte und fragen Sie mich dann noch einmal nach dem Rest. Eine Änderung über eine Verbindung, etwa eine E-Mail, erscheint auf keiner späteren Karte wieder, fragen Sie mich also noch einmal danach.",
    fr: "Ces modifications ne peuvent qu’être annulées ici. Décidez d’abord de la première carte, puis redemandez-moi le reste. Une modification passant par une connexion, comme un e-mail, ne reviendra pas sur une carte suivante : redemandez-la-moi.",
    es: "Estos cambios solo se pueden cancelar aquí. Decide primero sobre la primera tarjeta y luego vuelve a pedirme el resto. Un cambio a través de una conexión, como un correo, no volverá a aparecer en una tarjeta posterior, así que vuelve a pedírmelo.",
  },
  confirm: {
    en: "Confirm",
    nl: "Bevestigen",
    de: "Bestätigen",
    fr: "Confirmer",
    es: "Confirmar",
  },
  cancel: {
    en: "Cancel",
    nl: "Annuleren",
    de: "Abbrechen",
    fr: "Annuler",
    es: "Cancelar",
  },

  // Each change on the card as it runs, the card edited in place.

  stepRunning: {
    en: "Working on it…",
    nl: "Hier ben ik mee bezig…",
    de: "Ich arbeite daran…",
    fr: "J’y travaille…",
    es: "Estoy en ello…",
  },
  stepDone: {
    en: "Done.",
    nl: "Klaar.",
    de: "Erledigt.",
    fr: "Fait.",
    es: "Hecho.",
  },
  stepFailed: {
    en: "This didn't work.",
    nl: "Dit is niet gelukt.",
    de: "Das hat nicht geklappt.",
    fr: "Cela n’a pas fonctionné.",
    es: "Esto no ha funcionado.",
  },
  stepUnknown: {
    en: "I can't tell whether this went through.",
    nl: "Ik weet niet zeker of dit is gelukt.",
    de: "Ich kann nicht sagen, ob das durchgegangen ist.",
    fr: "Je ne sais pas si cela a abouti.",
    es: "No sé si esto se ha completado.",
  },
  stepSkipped: {
    en: "Not done, because an earlier change didn't work.",
    nl: "Niet gedaan, omdat een eerdere wijziging niet lukte.",
    de: "Nicht ausgeführt, weil eine frühere Änderung nicht geklappt hat.",
    fr: "Non effectué, car une modification précédente n’a pas fonctionné.",
    es: "No se ha hecho, porque un cambio anterior no ha funcionado.",
  },

  // How a press ended: one line at the foot of the card.

  allDone: {
    en: "Done. Everything on this card has been changed.",
    nl: "Klaar. Alles op deze kaart is gewijzigd.",
    de: "Erledigt. Alles auf dieser Karte wurde geändert.",
    fr: "C’est fait. Tout ce qui figure sur cette carte a été modifié.",
    es: "Hecho. Todo lo que aparece en esta tarjeta se ha cambiado.",
  },
  cancelled: {
    en: "Cancelled. Nothing was changed.",
    nl: "Geannuleerd. Er is niets gewijzigd.",
    de: "Abgebrochen. Es wurde nichts geändert.",
    fr: "Annulé. Rien n’a été modifié.",
    es: "Cancelado. No se ha cambiado nada.",
  },
  stopped: {
    en: "One change didn't work, so I stopped there.",
    nl: "Eén wijziging lukte niet, dus daar ben ik gestopt.",
    de: "Eine Änderung hat nicht geklappt, deshalb habe ich dort aufgehört.",
    fr: "Une modification n’a pas fonctionné, je me suis donc arrêté là.",
    es: "Un cambio no ha funcionado, así que me he detenido ahí.",
  },
  /**
   * `stopped`, for a change that failed for a cause it names (press.ts
   * `stopReasons`): a service turned it down (`connect.action_failed`) or
   * couldn't take it (`connect.server_unavailable`,
   * `connect.server_changed`), its connection no longer works, Grasp may
   * no longer make it, the service works in a way Grasp doesn't support
   * (`connect.server_unsupported`, in the words of the web's card), or the
   * App ran into a problem with it (`agent.held_call_failed`).
   */
  stoppedRefused: {
    en: "A service turned down one change, so I stopped there.",
    nl: "Een dienst weigerde één wijziging, dus daar ben ik gestopt.",
    de: "Ein Dienst hat eine Änderung abgelehnt, deshalb habe ich dort aufgehört.",
    fr: "Un service a refusé une modification, je me suis donc arrêté là.",
    es: "Un servicio ha rechazado un cambio, así que me he detenido ahí.",
  },
  stoppedUnavailable: {
    en: "A service couldn't take one change just now, so I stopped there.",
    nl: "Een dienst kon één wijziging nu niet aannemen, dus daar ben ik gestopt.",
    de: "Ein Dienst konnte eine Änderung gerade nicht annehmen, deshalb habe ich dort aufgehört.",
    fr: "Un service n’a pas pu accepter une modification pour le moment, je me suis donc arrêté là.",
    es: "Un servicio no ha podido aceptar un cambio en este momento, así que me he detenido ahí.",
  },
  stoppedConnection: {
    en: "The connection for one change no longer works, so I stopped there.",
    nl: "De koppeling voor één wijziging werkt niet meer, dus daar ben ik gestopt.",
    de: "Die Verbindung für eine Änderung funktioniert nicht mehr, deshalb habe ich dort aufgehört.",
    fr: "La connexion d’une modification ne fonctionne plus, je me suis donc arrêté là.",
    es: "La conexión de un cambio ya no funciona, así que me he detenido ahí.",
  },
  stoppedNotAllowed: {
    en: "I'm not allowed to make one change, so I stopped there.",
    nl: "Ik mag één wijziging niet doorvoeren, dus daar ben ik gestopt.",
    de: "Ich darf eine Änderung nicht vornehmen, deshalb habe ich dort aufgehört.",
    fr: "Je n’ai pas le droit d’effectuer une modification, je me suis donc arrêté là.",
    es: "No tengo permiso para hacer un cambio, así que me he detenido ahí.",
  },
  stoppedUnsupported: {
    en: "The service for one change works in a way Grasp doesn't support yet, so I stopped there. Connecting it again won't help: contact Grasp support.",
    nl: "De dienst voor één wijziging werkt op een manier die Grasp nog niet ondersteunt, dus daar ben ik gestopt. Opnieuw koppelen helpt niet: neem contact op met Grasp-support.",
    de: "Der Dienst für eine Änderung arbeitet auf eine Weise, die Grasp noch nicht unterstützt, deshalb habe ich dort aufgehört. Erneutes Verbinden hilft nicht: Wenden Sie sich an den Grasp-Support.",
    fr: "Le service d’une modification fonctionne d’une manière que Grasp ne prend pas encore en charge, je me suis donc arrêté là. Le reconnecter n’y changera rien : contactez le support Grasp.",
    es: "El servicio de un cambio funciona de una forma que Grasp aún no admite, así que me he detenido ahí. Volver a conectarlo no servirá: contacta con el soporte de Grasp.",
  },
  stoppedApp: {
    en: "The App ran into a problem with one change, so I stopped there.",
    nl: "De App liep tegen een probleem aan bij één wijziging, dus daar ben ik gestopt.",
    de: "Die App hatte ein Problem mit einer Änderung, deshalb habe ich dort aufgehört.",
    fr: "L’App a rencontré un problème avec une modification, je me suis donc arrêté là.",
    es: "La App ha tenido un problema con un cambio, así que me he detenido ahí.",
  },
  /**
   * After `stopped` and the like, when a change came after the one that
   * stopped the press: none of them was made.
   */
  nothingAfter: {
    en: "Nothing after it was changed.",
    nl: "Niets daarna is gewijzigd.",
    de: "Danach wurde nichts mehr geändert.",
    fr: "Rien n’a été modifié après elle.",
    es: "No se ha cambiado nada después.",
  },
  /**
   * A change sent with no word of whether it took effect: where to check,
   * the connection or App its card names (`unknownOutcomeIn`), else
   * whether it was made.
   */
  unknownOutcome: {
    en: "I can't tell whether one change went through. Check whether it was made before you ask for it again.",
    nl: "Ik weet niet zeker of één wijziging is gelukt. Kijk of die is doorgevoerd voordat je het opnieuw vraagt.",
    de: "Ich kann nicht sagen, ob eine Änderung durchgegangen ist. Prüfen Sie, ob sie vorgenommen wurde, bevor Sie noch einmal darum bitten.",
    fr: "Je ne sais pas si une modification a abouti. Vérifiez si elle a été effectuée avant de la redemander.",
    es: "No sé si un cambio se ha completado. Comprueba si se ha hecho antes de volver a pedirlo.",
  },
  unknownOutcomeIn: {
    en: "I can't tell whether one change went through. Check {where} before you ask for it again.",
    nl: "Ik weet niet zeker of één wijziging is gelukt. Kijk in {where} voordat je het opnieuw vraagt.",
    de: "Ich kann nicht sagen, ob eine Änderung durchgegangen ist. Sehen Sie in {where} nach, bevor Sie noch einmal darum bitten.",
    fr: "Je ne sais pas si une modification a abouti. Vérifiez dans {where} avant de la redemander.",
    es: "No sé si un cambio se ha completado. Compruébalo en {where} antes de volver a pedirlo.",
  },
  /**
   * A connection a change goes through is paused (`connect.rate_limited`):
   * nothing was taken from that change on, and a new card offers the one
   * (`One`) or several (`Many`) still waiting, to confirm once the pause
   * is over, in `{minutes}`; or, where none could be posted, to ask again.
   */
  pausedOneMinute: {
    en: "A service asked me to slow down, so one change hasn't been made yet. Confirm it again on the new card in a minute.",
    nl: "Een dienst vroeg me het rustiger aan te doen, dus één wijziging is nog niet doorgevoerd. Bevestig die over een minuut opnieuw op de nieuwe kaart.",
    de: "Ein Dienst hat mich gebeten, langsamer zu machen, deshalb wurde eine Änderung noch nicht vorgenommen. Bestätigen Sie sie in einer Minute noch einmal auf der neuen Karte.",
    fr: "Un service m’a demandé de ralentir, une modification n’a donc pas encore été effectuée. Confirmez-la à nouveau dans une minute sur la nouvelle carte.",
    es: "Un servicio me ha pedido que vaya más despacio, así que un cambio todavía no se ha hecho. Vuelve a confirmarlo en un minuto en la tarjeta nueva.",
  },
  pausedOneMinutes: {
    en: "A service asked me to slow down, so one change hasn't been made yet. Confirm it again on the new card in {minutes} minutes.",
    nl: "Een dienst vroeg me het rustiger aan te doen, dus één wijziging is nog niet doorgevoerd. Bevestig die over {minutes} minuten opnieuw op de nieuwe kaart.",
    de: "Ein Dienst hat mich gebeten, langsamer zu machen, deshalb wurde eine Änderung noch nicht vorgenommen. Bestätigen Sie sie in {minutes} Minuten noch einmal auf der neuen Karte.",
    fr: "Un service m’a demandé de ralentir, une modification n’a donc pas encore été effectuée. Confirmez-la à nouveau dans {minutes} minutes sur la nouvelle carte.",
    es: "Un servicio me ha pedido que vaya más despacio, así que un cambio todavía no se ha hecho. Vuelve a confirmarlo en {minutes} minutos en la tarjeta nueva.",
  },
  pausedManyMinute: {
    en: "A service asked me to slow down, so the changes still waiting haven't been made yet. Confirm them again on the new card in a minute.",
    nl: "Een dienst vroeg me het rustiger aan te doen, dus de wijzigingen die nog wachten zijn nog niet doorgevoerd. Bevestig ze over een minuut opnieuw op de nieuwe kaart.",
    de: "Ein Dienst hat mich gebeten, langsamer zu machen, deshalb wurden die noch wartenden Änderungen noch nicht vorgenommen. Bestätigen Sie sie in einer Minute noch einmal auf der neuen Karte.",
    fr: "Un service m’a demandé de ralentir, les modifications encore en attente n’ont donc pas encore été effectuées. Confirmez-les à nouveau dans une minute sur la nouvelle carte.",
    es: "Un servicio me ha pedido que vaya más despacio, así que los cambios pendientes todavía no se han hecho. Vuelve a confirmarlos en un minuto en la tarjeta nueva.",
  },
  pausedManyMinutes: {
    en: "A service asked me to slow down, so the changes still waiting haven't been made yet. Confirm them again on the new card in {minutes} minutes.",
    nl: "Een dienst vroeg me het rustiger aan te doen, dus de wijzigingen die nog wachten zijn nog niet doorgevoerd. Bevestig ze over {minutes} minuten opnieuw op de nieuwe kaart.",
    de: "Ein Dienst hat mich gebeten, langsamer zu machen, deshalb wurden die noch wartenden Änderungen noch nicht vorgenommen. Bestätigen Sie sie in {minutes} Minuten noch einmal auf der neuen Karte.",
    fr: "Un service m’a demandé de ralentir, les modifications encore en attente n’ont donc pas encore été effectuées. Confirmez-les à nouveau dans {minutes} minutes sur la nouvelle carte.",
    es: "Un servicio me ha pedido que vaya más despacio, así que los cambios pendientes todavía no se han hecho. Vuelve a confirmarlos en {minutes} minutos en la tarjeta nueva.",
  },
  pausedOneAskAgain: {
    en: "A service asked me to slow down, so one change hasn't been made, and I couldn't show it on a new card. Ask me for it again in a few minutes.",
    nl: "Een dienst vroeg me het rustiger aan te doen, dus één wijziging is niet doorgevoerd, en ik kon die niet op een nieuwe kaart laten zien. Vraag me er over een paar minuten opnieuw om.",
    de: "Ein Dienst hat mich gebeten, langsamer zu machen, deshalb wurde eine Änderung nicht vorgenommen, und ich konnte sie nicht auf einer neuen Karte zeigen. Fragen Sie mich in ein paar Minuten noch einmal danach.",
    fr: "Un service m’a demandé de ralentir, une modification n’a donc pas été effectuée, et je n’ai pas pu l’afficher sur une nouvelle carte. Redemandez-la-moi dans quelques minutes.",
    es: "Un servicio me ha pedido que vaya más despacio, así que un cambio no se ha hecho, y no he podido mostrarlo en una tarjeta nueva. Vuelve a pedírmelo dentro de unos minutos.",
  },
  pausedManyAskAgain: {
    en: "A service asked me to slow down, so the changes still waiting haven't been made, and I couldn't show them on a new card. Ask me for them again in a few minutes.",
    nl: "Een dienst vroeg me het rustiger aan te doen, dus de wijzigingen die nog wachten zijn niet doorgevoerd, en ik kon ze niet op een nieuwe kaart laten zien. Vraag me er over een paar minuten opnieuw om.",
    de: "Ein Dienst hat mich gebeten, langsamer zu machen, deshalb wurden die noch wartenden Änderungen nicht vorgenommen, und ich konnte sie nicht auf einer neuen Karte zeigen. Fragen Sie mich in ein paar Minuten noch einmal danach.",
    fr: "Un service m’a demandé de ralentir, les modifications encore en attente n’ont donc pas été effectuées, et je n’ai pas pu les afficher sur une nouvelle carte. Redemandez-les-moi dans quelques minutes.",
    es: "Un servicio me ha pedido que vaya más despacio, así que los cambios pendientes no se han hecho, y no he podido mostrarlos en una tarjeta nueva. Vuelve a pedírmelos dentro de unos minutos.",
  },
  /**
   * Its conversation couldn't check a change just now
   * (`agent.erasure_unchecked`): nothing was taken from that change on,
   * and a new card offers what still waits, to confirm again; or, where
   * none could be posted, to ask again.
   */
  uncheckedNewCard: {
    en: "I couldn't check just now whether a change may still be made, so nothing from there on has been made yet. Confirm again on the new card in a moment.",
    nl: "Ik kon net niet controleren of een wijziging nog mag worden doorgevoerd, dus vanaf daar is nog niets doorgevoerd. Bevestig over een moment opnieuw op de nieuwe kaart.",
    de: "Ich konnte gerade nicht prüfen, ob eine Änderung noch vorgenommen werden darf, deshalb wurde ab dort noch nichts geändert. Bestätigen Sie gleich noch einmal auf der neuen Karte.",
    fr: "Je n’ai pas pu vérifier à l’instant si une modification peut encore être effectuée, rien n’a donc encore été modifié à partir de là. Confirmez à nouveau dans un instant sur la nouvelle carte.",
    es: "No he podido comprobar ahora mismo si un cambio todavía se puede hacer, así que a partir de ahí aún no se ha hecho nada. Vuelve a confirmarlo en un momento en la tarjeta nueva.",
  },
  uncheckedAskAgain: {
    en: "I couldn't check just now whether a change may still be made, so nothing from there on has been made, and I couldn't show what's left on a new card. Ask me for it again in a moment.",
    nl: "Ik kon net niet controleren of een wijziging nog mag worden doorgevoerd, dus vanaf daar is niets doorgevoerd, en ik kon de rest niet op een nieuwe kaart laten zien. Vraag me er over een moment opnieuw om.",
    de: "Ich konnte gerade nicht prüfen, ob eine Änderung noch vorgenommen werden darf, deshalb wurde ab dort nichts geändert, und ich konnte den Rest nicht auf einer neuen Karte zeigen. Fragen Sie mich gleich noch einmal danach.",
    fr: "Je n’ai pas pu vérifier à l’instant si une modification peut encore être effectuée, rien n’a donc été modifié à partir de là, et je n’ai pas pu afficher le reste sur une nouvelle carte. Redemandez-le-moi dans un instant.",
    es: "No he podido comprobar ahora mismo si un cambio todavía se puede hacer, así que a partir de ahí no se ha hecho nada, y no he podido mostrar el resto en una tarjeta nueva. Vuelve a pedírmelo en un momento.",
  },
  /**
   * A card pressed after a write on it lapsed: a connection's at the end
   * of the day it was asked on, a write to an App a day after it was held.
   */
  expired: {
    en: "This card has expired, so nothing was changed. Ask me again if you still want it.",
    nl: "Deze kaart is verlopen, dus er is niets gewijzigd. Vraag het me opnieuw als je het nog wilt.",
    de: "Diese Karte ist abgelaufen, deshalb wurde nichts geändert. Fragen Sie mich noch einmal, wenn Sie es weiterhin möchten.",
    fr: "Cette carte a expiré, rien n’a donc été modifié. Redemandez-moi si vous le souhaitez toujours.",
    es: "Esta tarjeta ha caducado, así que no se ha cambiado nada. Vuelve a pedírmelo si todavía lo quieres.",
  },
  notYours: {
    en: "Only the person this card was made for can confirm it.",
    nl: "Alleen de persoon voor wie deze kaart is gemaakt, kan hem bevestigen.",
    de: "Nur die Person, für die diese Karte erstellt wurde, kann sie bestätigen.",
    fr: "Seule la personne pour qui cette carte a été créée peut la confirmer.",
    es: "Solo la persona para la que se creó esta tarjeta puede confirmarla.",
  },
  alreadyAnswered: {
    en: "This card has already been answered.",
    nl: "Deze kaart is al beantwoord.",
    de: "Diese Karte wurde bereits beantwortet.",
    fr: "Cette carte a déjà reçu une réponse.",
    es: "Esta tarjeta ya se ha respondido.",
  },
  changedSince: {
    en: "Something on this card changed after I showed it, so I changed nothing. Ask me again for a new card.",
    nl: "Er is iets op deze kaart veranderd nadat ik hem liet zien, dus ik heb niets gewijzigd. Vraag het me opnieuw voor een nieuwe kaart.",
    de: "Auf dieser Karte hat sich etwas geändert, nachdem ich sie gezeigt habe, deshalb habe ich nichts geändert. Fragen Sie mich noch einmal nach einer neuen Karte.",
    fr: "Quelque chose sur cette carte a changé après que je l’ai montrée, je n’ai donc rien modifié. Redemandez-moi pour obtenir une nouvelle carte.",
    es: "Algo de esta tarjeta cambió después de que te la mostrara, así que no he cambiado nada. Vuelve a pedírmelo para recibir una tarjeta nueva.",
  },

  // A memory he saved of what the person said in their direct message
  // (channels/remembered.ts): a notice of it, with Undo, then what Undo
  // did, as the notice in Grasp's own chat says it. `{statement}`, `{about}`
  // and `{value}` are as the Brain kept them.

  /** A memory about the person themselves. */
  remembered: {
    en: "I'll remember this: {statement}",
    nl: "Dit onthoud ik: {statement}",
    de: "Das merke ich mir: {statement}",
    fr: "Je retiendrai ceci : {statement}",
    es: "Recordaré esto: {statement}",
  },
  /** A memory about the person themselves, with the value it holds. */
  rememberedValue: {
    en: "I'll remember this: {statement} (value: {value})",
    nl: "Dit onthoud ik: {statement} (waarde: {value})",
    de: "Das merke ich mir: {statement} (Wert: {value})",
    fr: "Je retiendrai ceci : {statement} (valeur : {value})",
    es: "Recordaré esto: {statement} (valor: {value})",
  },
  /** A memory about someone or something else, by name. */
  rememberedAbout: {
    en: "I'll remember this about {about}: {statement}",
    nl: "Dit onthoud ik over {about}: {statement}",
    de: "Das merke ich mir über {about}: {statement}",
    fr: "Je retiendrai ceci à propos de {about} : {statement}",
    es: "Recordaré esto sobre {about}: {statement}",
  },
  /** A memory about someone or something else, with the value it holds. */
  rememberedAboutValue: {
    en: "I'll remember this about {about}: {statement} (value: {value})",
    nl: "Dit onthoud ik over {about}: {statement} (waarde: {value})",
    de: "Das merke ich mir über {about}: {statement} (Wert: {value})",
    fr: "Je retiendrai ceci à propos de {about} : {statement} (valeur : {value})",
    es: "Recordaré esto sobre {about}: {statement} (valor: {value})",
  },
  /** Under a memory that replaced earlier ones: what those said, as a list. */
  rememberedInPlaceOf: {
    en: "In place of: {replaced}",
    nl: "In plaats van: {replaced}",
    de: "Anstelle von: {replaced}",
    fr: "À la place de : {replaced}",
    es: "En lugar de: {replaced}",
  },
  /** Above a memory that says how he should work for them. */
  rememberedInstruction: {
    en: "Instruction",
    nl: "Instructie",
    de: "Anweisung",
    fr: "Instruction",
    es: "Instrucción",
  },
  /** Above a memory that says how they want things. */
  rememberedPreference: {
    en: "Preference",
    nl: "Voorkeur",
    de: "Präferenz",
    fr: "Préférence",
    es: "Preferencia",
  },
  /** The notice's button. */
  undo: {
    en: "Undo",
    nl: "Ongedaan maken",
    de: "Rückgängig machen",
    fr: "Annuler",
    es: "Deshacer",
  },
  /** Once Undo retired it. */
  undone: {
    en: "I no longer remember this.",
    nl: "Dit onthoud ik niet meer.",
    de: "Das merke ich mir nicht mehr.",
    fr: "Je ne retiens plus ceci.",
    es: "Ya no recuerdo esto.",
  },
  /** Undo found nothing of theirs in use to retire. */
  nothingToUndo: {
    en: "There was nothing to undo: I no longer use this.",
    nl: "Er was niets ongedaan te maken: ik gebruik dit niet meer.",
    de: "Es gab nichts rückgängig zu machen: Ich verwende das nicht mehr.",
    fr: "Il n’y avait rien à annuler : je n’utilise plus ceci.",
    es: "No había nada que deshacer: ya no uso esto.",
  },
  /** Undo couldn't be done now: the notice stays, to press again. */
  undoFailed: {
    en: "I couldn't undo it just now. Press Undo again in a moment.",
    nl: "Ik kon het nu niet ongedaan maken. Druk zo nog eens op Ongedaan maken.",
    de: "Ich konnte es gerade nicht rückgängig machen. Klicken Sie gleich noch einmal auf Rückgängig machen.",
    fr: "Je n’ai pas pu l’annuler pour le moment. Appuyez de nouveau sur Annuler dans un instant.",
    es: "No he podido deshacerlo ahora mismo. Vuelve a pulsar Deshacer en un momento.",
  },

  // A workflow he offers to start: a card with its values and a Start
  // button, then what became of the run, told where it was pressed.

  /** Above the values a workflow would start with. */
  startOffer: {
    en: "I can start {workflow} for you with these values. Nothing starts until you press Start.",
    nl: "Ik kan {workflow} voor je starten met deze waarden. Er start niets voordat je op Starten drukt.",
    de: "Ich kann {workflow} mit diesen Werten für Sie starten. Es startet nichts, bevor Sie auf Starten klicken.",
    fr: "Je peux lancer {workflow} pour vous avec ces valeurs. Rien ne démarre tant que vous n’appuyez pas sur Lancer.",
    es: "Puedo iniciar {workflow} por ti con estos valores. No se inicia nada hasta que pulses Iniciar.",
  },
  /** The offer's button. */
  startButton: {
    en: "Start",
    nl: "Starten",
    de: "Starten",
    fr: "Lancer",
    es: "Iniciar",
  },
  /** Under an offer whose values its card can't show in full: no Start. */
  startTooLong: {
    en: "This card can't show every value in full, so it can't be started here. Ask me again with shorter values, or start it in Grasp.",
    nl: "Deze kaart kan niet elke waarde volledig laten zien, dus je kunt hem hier niet starten. Vraag het me opnieuw met kortere waarden, of start hem in Grasp.",
    de: "Diese Karte kann nicht jeden Wert vollständig zeigen, deshalb kann es hier nicht gestartet werden. Fragen Sie mich noch einmal mit kürzeren Werten, oder starten Sie es in Grasp.",
    fr: "Cette carte ne peut pas montrer chaque valeur en entier, il ne peut donc pas être lancé ici. Redemandez-le-moi avec des valeurs plus courtes, ou lancez-le dans Grasp.",
    es: "Esta tarjeta no puede mostrar cada valor completo, así que no se puede iniciar aquí. Vuelve a pedírmelo con valores más cortos, o inícialo en Grasp.",
  },
  /** Once the press started the run. */
  started: {
    en: "I started {workflow} for you. I'll tell you here when it has finished.",
    nl: "Ik heb {workflow} voor je gestart. Ik laat het je hier weten zodra het klaar is.",
    de: "Ich habe {workflow} für Sie gestartet. Ich sage Ihnen hier Bescheid, sobald es fertig ist.",
    fr: "J’ai lancé {workflow} pour vous. Je vous préviendrai ici lorsqu’il sera terminé.",
    es: "He iniciado {workflow} por ti. Te avisaré aquí cuando haya terminado.",
  },
  /** The run ended as it should. */
  runCompleted: {
    en: "{workflow} has finished.",
    nl: "{workflow} is klaar.",
    de: "{workflow} ist fertig.",
    fr: "{workflow} est terminé.",
    es: "{workflow} ha terminado.",
  },
  /** The run failed. */
  runFailed: {
    en: "{workflow} didn't finish. You can see what happened in Grasp.",
    nl: "{workflow} is niet afgerond. In Grasp zie je wat er is gebeurd.",
    de: "{workflow} wurde nicht abgeschlossen. In Grasp sehen Sie, was passiert ist.",
    fr: "{workflow} ne s’est pas terminé. Vous pouvez voir ce qui s’est passé dans Grasp.",
    es: "{workflow} no ha terminado. Puedes ver lo que ha pasado en Grasp.",
  },
  /** The run was stopped before it ended. */
  runStopped: {
    en: "{workflow} was stopped before it finished.",
    nl: "{workflow} is gestopt voordat het klaar was.",
    de: "{workflow} wurde angehalten, bevor es fertig war.",
    fr: "{workflow} a été arrêté avant de se terminer.",
    es: "{workflow} se detuvo antes de terminar.",
  },
  /** An offer that ran out, or that he can no longer find. */
  startGone: {
    en: "This card has expired, and nothing was started. Ask me again if you still need it.",
    nl: "Deze kaart is verlopen en er is niets gestart. Vraag het me opnieuw als je het nog nodig hebt.",
    de: "Diese Karte ist abgelaufen, und es wurde nichts gestartet. Fragen Sie mich noch einmal, wenn Sie es noch brauchen.",
    fr: "Cette carte a expiré, et rien n’a été lancé. Redemandez-moi si vous en avez encore besoin.",
    es: "Esta tarjeta ha caducado y no se ha iniciado nada. Vuelve a pedírmelo si todavía lo necesitas.",
  },
  /** A press the workflow, or who may start it, no longer allows. */
  startRefused: {
    en: "I couldn't start {workflow}. It may have changed, or who can start it may have. Ask me again to try once more.",
    nl: "Ik kon {workflow} niet starten. Het kan zijn veranderd, of wie het mag starten. Vraag het me opnieuw om het nog eens te proberen.",
    de: "Ich konnte {workflow} nicht starten. Es hat sich vielleicht geändert, oder wer es starten darf. Fragen Sie mich noch einmal, um es erneut zu versuchen.",
    fr: "Je n’ai pas pu lancer {workflow}. Il a peut-être changé, ou les personnes qui peuvent le lancer. Redemandez-moi pour réessayer.",
    es: "No he podido iniciar {workflow}. Puede que haya cambiado, o quién puede iniciarlo. Vuelve a pedírmelo para intentarlo otra vez.",
  },
} as const satisfies Record<string, Line>;

export type LineName = keyof typeof lines;

const isLineName = (name: string): name is LineName =>
  Object.hasOwn(lines, name);

/** Every line, by name, for the tests that read them all. */
export const lineNames: readonly LineName[] =
  Object.keys(lines).filter(isLineName);

/** The names a text leaves room for: `{count}` in it is `count`. */
type HolesOf<Text extends string> =
  Text extends `${string}{${infer Hole}}${infer Rest}`
    ? Hole | HolesOf<Rest>
    : never;

/** What a line needs filled in: the values its English names. */
export type ValuesOf<Name extends LineName> = Record<
  HolesOf<(typeof lines)[Name]["en"]>,
  string | number
>;

/** A line's room for a value: `{name}`. */
const hole = /\{(?<key>\w+)\}/gu;

/** The names a line leaves room for, in one language, in order. */
export const holesIn = (name: LineName, locale: ChannelLocale): string[] =>
  Array.from(
    lines[name][locale].matchAll(hole),
    (match) => match.groups?.key ?? ""
  );

/**
 * A line in one language, its room filled with `values`, for a caller that
 * holds a line only by its name (the tests of every line); `say` is the
 * same with the values each line needs checked by its types. A value is
 * put in as it is, never read for a hole of its own; a hole without one
 * is refused, so no placeholder is ever said out loud.
 */
export const fill = (
  name: LineName,
  locale: ChannelLocale,
  values: Readonly<Record<string, string | number>>
): string =>
  lines[name][locale].replaceAll(hole, (_whole, key: string) => {
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    if (value === undefined) {
      throw new Error(`Line ${name} (${locale}) has no value for {${key}}`);
    }
    return String(value);
  });

/** A line in one language, its room filled with the values it names. */
export const say = <Name extends LineName>(
  name: Name,
  locale: ChannelLocale,
  ...[values]: HolesOf<(typeof lines)[Name]["en"]> extends never
    ? []
    : [ValuesOf<Name>]
): string => fill(name, locale, values ?? {});

// The language a message is in, from its own words: Stephen answers in
// the language he is spoken to, whatever the person's Grasp is set to.
// A chat message is short ("Wat staat er morgen in mijn agenda?"), so
// this counts small words that belong to one language alone, and letters
// only one of them writes. Words two languages share ("de", "en", "je",
// "die", "was", "la", "morgen") count for neither. English words people
// borrow into the others ("ok", "thanks", "sorry", "meeting") count for
// none, nor do names of systems ("Excel", "SharePoint"): a Dutch question
// about an Excel sheet is Dutch. When nothing tells, or two languages tie,
// the language stays what it was (`fallback`).

/** Small words only one language uses, written as people type them. */
const words: Record<ChannelLocale, ReadonlySet<string>> = {
  en: new Set([
    "the",
    "and",
    "what",
    "what's",
    "which",
    "who",
    "where",
    "when",
    "how",
    "my",
    "you",
    "your",
    "can",
    "could",
    "would",
    "please",
    "for",
    "with",
    "this",
    "that",
    "from",
    "have",
    "has",
    "do",
    "does",
    "tomorrow",
    "today",
    "about",
    "i",
    "i'm",
    "it's",
    "to",
    "of",
    "at",
    "it",
    "be",
    "will",
    "next",
    "send",
    "are",
    "there",
    "any",
    "did",
    "should",
    "find",
    "show",
  ]),
  nl: new Set([
    "het",
    "een",
    "van",
    "ik",
    "jij",
    "jouw",
    "mijn",
    "wat",
    "waar",
    "wanneer",
    "hoe",
    "kun",
    "kan",
    "kunt",
    "wil",
    "vandaag",
    "voor",
    "met",
    "naar",
    "niet",
    "ook",
    "zijn",
    "heb",
    "heeft",
    "deze",
    "dit",
    "dat",
    "op",
    "om",
    "bij",
    "uit",
    "maar",
    "nog",
    "graag",
    "alsjeblieft",
    "volgende",
    "vergadering",
    "welke",
    "staat",
    "mij",
    "zou",
    "moet",
    "stuur",
    "laat",
    "zien",
    "afspraak",
  ]),
  de: new Set([
    "der",
    "das",
    "und",
    "ist",
    "sind",
    "ich",
    "sie",
    "mein",
    "meine",
    "meinem",
    "meinen",
    "meiner",
    "wer",
    "wo",
    "wann",
    "kannst",
    "können",
    "könnten",
    "bitte",
    "für",
    "mit",
    "nach",
    "nicht",
    "auch",
    "ein",
    "eine",
    "einen",
    "heute",
    "nächste",
    "nächsten",
    "woche",
    "termin",
    "besprechung",
    "im",
    "dem",
    "den",
    "zu",
    "auf",
    "von",
    "bei",
    "aus",
    "aber",
    "noch",
    "gern",
    "gerne",
    "welche",
    "steht",
    "mir",
    "mich",
    "haben",
    "habe",
    "hat",
    "schick",
    "schicken",
    "senden",
    "zeig",
    "zeigen",
    "danke",
    "geht",
    "dir",
  ]),
  fr: new Set([
    "les",
    "des",
    "une",
    "et",
    "est",
    "sont",
    "j",
    "vous",
    // Not "mon", which is English for Monday too ("Meeting Mon 3pm").
    "ma",
    "votre",
    "vos",
    "quoi",
    "qui",
    "où",
    "quand",
    "comment",
    "pouvez",
    "peux",
    "peut",
    "voudrais",
    "demain",
    "aujourd",
    "hui",
    "pour",
    "avec",
    "dans",
    "pas",
    "ne",
    "aussi",
    "ce",
    "cette",
    "ces",
    "sur",
    "chez",
    "mais",
    "encore",
    "merci",
    "semaine",
    "prochaine",
    "quel",
    "quelle",
    "quels",
    "quelles",
    // Not "ai", English for AI too: "j'ai" counts by its "j".
    "avez",
    "avons",
    "qu",
    "envoie",
    "envoyez",
    "montre",
    "montrez",
  ]),
  es: new Set([
    "el",
    "los",
    "las",
    "una",
    "y",
    // Not "es", which is German too ("Wie geht es dir?").
    "está",
    "esta",
    "están",
    "yo",
    "tú",
    "mi",
    "mis",
    "qué",
    "quién",
    "dónde",
    "donde",
    "cuándo",
    "cuando",
    "cómo",
    "como",
    "puedes",
    "puede",
    "podrías",
    "quiero",
    "mañana",
    "manana",
    "hoy",
    "para",
    "con",
    "por",
    "también",
    "este",
    "estos",
    "sobre",
    "pero",
    "todavía",
    "gracias",
    "semana",
    "próxima",
    "cuál",
    "tengo",
    "tienes",
    "tiene",
    "hay",
    "del",
    "al",
    "lo",
    "envía",
    "envíame",
    "muéstrame",
    "correo",
    "favor",
    "reunión",
  ]),
};

/**
 * Letters only one of the languages writes. They only settle a tie between
 * languages the words already point to: names carry them too ("Jörg
 * Müller", "Dijkstra") and must not turn an English message German.
 */
const letters: Partial<Record<ChannelLocale, RegExp>> = {
  de: /[ßäöü]/gu,
  es: /[ñ¿¡]/gu,
  fr: /[çœèêàâîôûù]/gu,
  nl: /ij/gu,
};

/** A word: letters, and an apostrophe inside it ("what's", "it's"). */
const word = /\p{L}+(?:['’]\p{L}+)*/gu;

/**
 * The language of a message, from its own words, or `fallback` when its
 * words don't tell (a "👍", an "ok", a name) or two languages tie.
 */
export const languageOf = (
  text: string,
  fallback: ChannelLocale = "en"
): ChannelLocale => {
  const lower = text.toLowerCase();
  const scores = new Map<ChannelLocale, number>(
    channelLocales.map((locale) => [locale, 0])
  );
  const count = (locale: ChannelLocale, by: number): void => {
    scores.set(locale, (scores.get(locale) ?? 0) + by);
  };
  for (const [whole] of lower.matchAll(word)) {
    const typed = whole.replaceAll("’", "'");
    // French elides into the next word ("j'ai", "qu'est-ce"): each part
    // is a word of its own. English keeps "what's" and "it's" whole.
    const parts = words.en.has(typed) ? [typed] : typed.split("'");
    for (const part of parts) {
      for (const locale of channelLocales) {
        if (words[locale].has(part)) {
          count(locale, 1);
        }
      }
    }
  }
  const top = Math.max(...scores.values());
  if (top === 0) {
    return fallback;
  }
  const tied = channelLocales.filter((locale) => scores.get(locale) === top);
  if (tied.length === 1) {
    return tied[0] ?? fallback;
  }
  const byLetters = tied
    .map((locale): [ChannelLocale, number] => [
      locale,
      lower.match(letters[locale] ?? /$^/u)?.length ?? 0,
    ])
    .toSorted(([, a], [, b]) => b - a);
  const [first, second] = byLetters;
  if (first === undefined || first[1] === 0 || first[1] === second?.[1]) {
    return fallback;
  }
  return first[0];
};
