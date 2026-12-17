// What a question asks for and what it is about, read from its words alone,
// so the working line can name it while the model thinks. It only ever
// shortens what the person typed. Whatever doesn't read cleanly gives
// nothing: the plain words for thinking are better than an odd phrase.

/** What a question asks Grasp to do; `genericTopic`: no known ask, but a name to go by. */
export type ThinkingIntent =
  | "about"
  | "compare"
  | "draft"
  | "summarize"
  | "find"
  | "genericTopic";

export interface ThinkingCue {
  intent: ThinkingIntent;
  /** What it is about, in the person's own words; none where they don't give it briefly. */
  topic: string | undefined;
}

/** Longer questions are a brief, not an ask to be read from its first words. */
const questionLength = 200;
const topicLength = 36;
const topicWords = 4;

const wordSet = (words: string): ReadonlySet<string> =>
  new Set(words.split(" "));

/** Greetings, courtesies and "can you": before the ask itself. */
const opening =
  /^(?:(?:hi|hey|hello|hallo|hoi|hola|bonjour|salut)(?: grasp)?[,!]? |grasp[,:]? |(?:please|alsjeblieft|graag|bitte|por favor)[,]? |(?:can|could|would|will) you |i(?: want|'d like) you to |help me(?: to)? |(?:kun|kan|wil|zou) (?:je|jij)(?: me| mij)? |(?:kannst|könntest|würdest) du(?: mir| mich)? |(?:puedes|podrías) |(?:peux|pourrais)-tu |tu peux |s'il te pla[iî]t[,]? )/iu;

/** Courtesies after the ask. */
const closing =
  /[ ,]+(?:please|thanks|thank you|for me|to me|alsjeblieft|voor me|voor mij|aub|bitte|für mich|danke|por favor|gracias|s'il te pla[iî]t|merci)$/iu;

type Asks = readonly [Exclude<ThinkingIntent, "genericTopic">, RegExp[]];

/** How each ask opens, in English, Dutch, German, Spanish and French; the first that fits is it. */
const asks: readonly Asks[] = [
  [
    "compare",
    [
      /^(?:compare|vergelijk|vergleiche|vergleich|compara|comparer) (?<topic>.+)$/iu,
      /^(?:what(?:'s| is| are) )?(?:the )?differences? between (?<topic>.+)$/iu,
      /^(?:wat is )?(?:het )?verschil tussen (?<topic>.+)$/iu,
      /^(?:was ist )?(?:der )?unterschied zwischen (?<topic>.+)$/iu,
      /^(?:cuál es )?(?:la )?diferencia entre (?<topic>.+)$/iu,
      /^(?:quelle est )?(?:la )?différence entre (?<topic>.+)$/iu,
      /^(?<topic>.+ (?:vs\.?|versus) .+)$/iu,
      /^(?<topic>.+) (?:vergelijken|vergleichen)$/iu,
    ],
  ],
  [
    "summarize",
    [
      /^(?:summari[sz]e|recap|sum up) (?<topic>.+)$/iu,
      /^(?:(?:give|write|make)(?: me)? )?(?:a |the )?(?:short |quick |brief )?(?:summary|recap) of (?<topic>.+)$/iu,
      /^vat (?<topic>.+) samen$/iu,
      /^(?:(?:geef|maak)(?: me)? )?(?:een )?(?:korte )?samenvatting van (?<topic>.+)$/iu,
      /^(?<topic>.+) (?:samenvatten|zusammenfassen)$/iu,
      /^fass?e? (?<topic>.+) zusammen$/iu,
      /^(?:resume|resúmeme|resumir|résume|résume-moi|résumer) (?<topic>.+)$/iu,
      /^(?:(?:haz|hazme|dame) )?(?:un )?resumen de (?<topic>.+)$/iu,
      /^(?:fais(?:-moi)? )?(?:un )?résumé de (?<topic>.+)$/iu,
    ],
  ],
  [
    "draft",
    [
      /^(?:draft|compose|reply|respond)(?: (?:.*? )??(?:to|for) (?<topic>.+)| .+)$/iu,
      /^write (?:(?:me|a|an|the|my|our|short|quick|friendly) )*(?:e-?mail|mail|message|reply|letter|note|memo|post|proposal|invitation)(?:(?: .*?)?? (?:to|for) (?<topic>.+)| .+)?$/iu,
      /^(?:schrijf|beantwoord|stel) (?:.*? )??(?:e-?mail|mail|mailtje|bericht|berichtje|brief|antwoord|voorstel|uitnodiging)(?:(?: .*?)?? (?:aan|voor) (?<topic>.+)| .+)?$/iu,
      /^(?:schreibe?|verfasse?|entwirf) (?:.*? )??(?:e-?mail|mail|nachricht|brief|antwort|angebot|einladung)(?:(?: .*?)?? (?:an|für) (?<topic>.+)| .+)?$/iu,
      /^(?:escribe|escríbeme|redacta|prepara) (?:.*? )??(?:e-?mail|correo|mensaje|carta|respuesta|propuesta|invitación)(?:(?: .*?)?? (?:a|para) (?<topic>.+)| .+)?$/iu,
      /^(?:écris|rédige|prépare)(?:-moi)? (?:.*? )??(?:e-?mail|mail|message|lettre|réponse|proposition|invitation)(?:(?: .*?)?? (?:à|pour) (?<topic>.+)| .+)?$/iu,
    ],
  ],
  [
    "about",
    [
      /^(?:tell me|explain|find out|give me)(?: (?:more|everything|all|something|a bit|a bit more|a little|a little more))? (?:about|on) (?<topic>.+)$/iu,
      /^(?:give me )?(?:an |the )?(?:short |quick |brief )?(?:overview|explanation) of (?<topic>.+)$/iu,
      /^(?:explain|describe|research) (?<topic>.+)$/iu,
      /^what do (?:you|we) know about (?<topic>.+)$/iu,
      /^(?:what|who)(?:'s| is| are) (?<topic>.+)$/iu,
      /^(?:vertel|vertellen)(?: me| mij)?(?: (?:iets|wat))?(?: (?:meer|alles))? over (?<topic>.+)$/iu,
      /^(?:(?:iets|wat) )?(?:(?:meer|alles) )?(?:vertellen )?over (?<topic>.+?)(?: vertellen)?$/iu,
      /^leg(?: me| mij)? (?<topic>.+) uit$/iu,
      /^(?:geef me )?(?:een )?(?:kort )?overzicht van (?<topic>.+)$/iu,
      /^wat weet (?:je|jij) (?:allemaal )?(?:over|van) (?<topic>.+)$/iu,
      /^(?:wat|wie) (?:is|zijn) (?<topic>.+)$/iu,
      /^(?:erzähle?|sage?)(?: mir)?(?: (?:etwas|mehr|alles))* (?:über|von|zu) (?<topic>.+)$/iu,
      /^(?:(?:etwas|mehr|alles) )+über (?<topic>.+?)(?: erzählen| sagen)?$/iu,
      /^erkläre?(?: mir)? (?<topic>.+)$/iu,
      /^(?:gib mir )?(?:einen )?(?:kurzen )?überblick über (?<topic>.+)$/iu,
      /^was weißt du über (?<topic>.+)$/iu,
      /^(?:was|wer) (?:ist|sind) (?<topic>.+)$/iu,
      /^(?:cuéntame|háblame|dime|contarme|hablarme)(?: (?:más|algo|todo))? (?:sobre|acerca de|de) (?<topic>.+)$/iu,
      /^(?:explícame|explica|explicarme|describe) (?<topic>.+)$/iu,
      /^¿?qué sabes (?:sobre|de) (?<topic>.+)$/iu,
      /^¿?(?:qué|quién|quiénes) (?:es|son) (?<topic>.+)$/iu,
      /^(?:parle-moi|dis-moi(?: en)?(?: plus)?|me parler)(?: (?:plus|davantage))? (?:de |d'|sur )(?<topic>.+)$/iu,
      /^(?:explique-moi|explique|m'expliquer|décris) (?<topic>.+)$/iu,
      /^que sais-tu (?:de |d'|sur )(?<topic>.+)$/iu,
      /^(?:qu'est-ce que |qu'est-ce qu'|c'est quoi |qui est )(?<topic>.+)$/iu,
    ],
  ],
  [
    "find",
    [
      /^(?:search|look) (?:.+? )??for (?<topic>.+)$/iu,
      /^(?:find|look up|check|show|locate)(?: me)? (?<topic>.+)$/iu,
      /^(?:where(?:'s| is| are)) (?<topic>.+)$/iu,
      /^zoek(?: (?:naar|me))? (?<topic>.+?)(?: op)?$/iu,
      /^(?:vind|check|controleer|bekijk|toon|waar is) (?<topic>.+)$/iu,
      /^(?<topic>.+) (?:zoeken|opzoeken|vinden|checken|suchen|finden|prüfen|heraussuchen)$/iu,
      /^(?:suche?|finde?|prüfe?|überprüfe?|zeige?|wo ist)(?: mir)?(?: nach)? (?<topic>.+?)(?: heraus| raus)?$/iu,
      /^(?:busca|búscame|buscar|encuentra|encontrar|revisa|comprueba|dónde está) (?<topic>.+)$/iu,
      /^(?:cherche|chercher|trouve|trouve-moi|trouver|vérifie|vérifier|où est) (?<topic>.+)$/iu,
    ],
  ],
];

/**
 * Words that stand for something said elsewhere, or that make a clause of
 * what should be a name: a topic with one reads wrong on its own.
 */
const loose = wordSet(
  [
    "i me my mine you your yours we us our ours he him his she her hers they them their theirs it its this that these those",
    "something anything everything nothing someone more else going happening wrong new next best up there here",
    "how why what when where who which if whether is are was were be do does did can could should will would has have not",
    "ik mij mijn jij jou jouw je wij we ons onze hij hem hun zij ze haar het dit dat deze die er iets alles meer niets",
    "hoe waarom wat wanneer waar wie welke of als zijn heeft hebben kan moet",
    "ich mir mich mein meine meinen du dir dich dein deine wir uns unser unsere er ihm ihn sie es ihr ihre das dies diese dieser dieses etwas mehr",
    "wie warum was wann wo wer welche ob wenn ist sind hat haben",
    "yo mí mi mis tú tu tus nosotros nuestro nuestra él ella ellos eso esto esta este esa ese algo más lo",
    "cómo qué cuándo dónde quién cuál si es son está",
    "moi toi nous vous il elle ils elles ça cela ceci cette cet ce ces mon ma mes ton ta tes notre nos votre vos leur quelque plus",
    "comment pourquoi quoi quand où qui que quel quelle est sont",
  ].join(" ")
);

/** Whose it is: dropped before a name ("our Notion onboarding"), as Grasp says it in its own voice. */
const possessive = wordSet(
  "my our your their his her its mijn onze ons jouw je hun haar mein meine meinen unser unsere unseren dein deine mi mis nuestro nuestra nuestros nuestras tu tus mon ma mes notre nos ton ta tes"
);

/** Dropped from a topic's start: it names a kind of thing, or, in German, carries a case the phrase may not. */
const dropped = wordSet(
  "a an een un una une der die das den dem ein eine einen einem einer"
);

const articles = wordSet("the de het el la los las le les");

/** Words that join: never a topic's first or last, and the end of who a draft is for. */
const joining = wordSet(
  [
    "about regarding with from in on at by of to for as into after before saying asking",
    "over met van uit op aan voor door bij naar te om",
    "über mit von aus auf an für bei nach zu im am zum zur",
    "sobre con de desde en por para a del al",
    "sur avec dans par pour à du des au aux",
  ].join(" ")
);
const conjunctions = wordSet(
  "and or but en of maar und oder aber y o et ou vs versus"
);

const lower = (word: string | undefined): string =>
  (word ?? "").toLocaleLowerCase("en");

/** IT, US, HR: capitals all through are a name, whatever the letters spell. */
const acronym = /^\p{Lu}[\p{Lu}\p{N}]+$/u;
const isName = (word: string | undefined): boolean =>
  /^[\p{Lu}\p{N}]/u.test(word ?? "") || /\p{Ll}\p{Lu}/u.test(word ?? "");
const among = (words: ReadonlySet<string>, word: string | undefined) =>
  !acronym.test(word ?? "") && words.has(lower(word));

/** A topic short and whole enough to stand in a phrase of Grasp's; none otherwise. */
const topicOf = (text: string): string | undefined => {
  let words = text
    .trim()
    .replaceAll(/^["'“”‘’«»¿¡]+|["'“”‘’«»]+$/gu, "")
    .split(" ")
    // A mention keeps the name alone.
    .map((word) => word.replace(/^@/u, ""));
  if (among(possessive, words[0])) {
    words = words.slice(1);
    if (!isName(words[0])) {
      return undefined;
    }
  } else if (words.length > 1 && among(dropped, words[0])) {
    words = words.slice(1);
  }
  const topic = words.join(" ");
  const [first] = words;
  const last = words.at(-1);
  const clean =
    topic.length <= topicLength &&
    words.length <= topicWords &&
    /^[\p{L}\p{M}\p{N} '’&+./-]+$/u.test(topic) &&
    /\p{L}{2}|\p{L}\p{N}/u.test(topic) &&
    !words.some(
      (word, at) =>
        // "het contract" opens with an article, not with "it".
        among(loose, word) &&
        !(at === 0 && words.length > 1 && among(articles, word))
    ) &&
    (among(articles, first) || !among(joining, first)) &&
    !among(conjunctions, first) &&
    !among(joining, last) &&
    !among(conjunctions, last) &&
    !among(articles, last);
  return clean ? topic : undefined;
};

/** Who a draft is for: a name or "the team", up to what it is about. */
const recipientOf = (text: string): string | undefined => {
  const words = text.split(" ");
  if (!isName(words[0]?.replace(/^@/u, "")) && !among(articles, words[0])) {
    return undefined;
  }
  const end = words.findIndex((word, at) => at > 0 && among(joining, word));
  return topicOf((end === -1 ? words : words.slice(0, end)).join(" "));
};

/** Capitalised in the middle of a sentence, yet no subject. */
const dates = wordSet(
  [
    "monday tuesday wednesday thursday friday saturday sunday",
    "january february march april may june july august september october november december",
    "ok okay",
  ].join(" ")
);
/** German capitalises every noun, so a capital there says nothing. */
const german =
  /(?:^| )(?:der|die|das|den|dem|ein|eine|einen|ist|sind|und|wie|wir|ich|für|mit|nicht|mein|unser|unsere|bitte|kannst|soll)(?: |$)/iu;

/** The one name a sentence holds, beyond its first word, where it holds just one. */
const onlyName = (text: string): string | undefined => {
  if (german.test(text)) {
    return undefined;
  }
  const names: string[][] = [];
  let open = false;
  for (const [at, word] of text.split(" ").entries()) {
    const bare = word.replace(/^@/u, "").replace(/[,;:]$/u, "");
    // A sentence's first word is capitalised whatever it is.
    const named =
      (at === 0
        ? /\p{Ll}\p{Lu}|^\p{Lu}[\p{Lu}\p{N}]+$/u.test(bare)
        : /^\p{Lu}/u.test(bare) || /\p{Ll}\p{Lu}/u.test(bare)) &&
      !/^I(?:$|['’])/u.test(bare) &&
      !among(dates, bare);
    if (named && open) {
      names.at(-1)?.push(bare);
    } else if (named) {
      names.push([bare]);
    }
    open = named && bare === word.replace(/^@/u, "");
  }
  const [name, ...others] = names;
  return name === undefined || others.length > 0
    ? undefined
    : topicOf(name.join(" "));
};

/** Pasted or private: addresses, links, code, keys, several lines. Nothing of it is repeated. */
const unsafe =
  /[\n\r`{}<>|\\=_$[\]]|:\/\/|www\.|\S@\S|[\p{L}\p{N}-]\.\p{L}{2,}|(?=[\w+/.-]*\d)(?=[\w+/.-]*[A-Za-z])[\w+/.-]{16,}|[\w+/-]{32,}/u;

/** The ask itself: its first sentence, without what opens and closes it politely. */
const askOf = (text: string): string => {
  let ask = (text.split(/[.!?;:]\s/u)[0] ?? "").replace(/[\s.!?…:;,]+$/u, "");
  for (;;) {
    const bare = ask.replace(opening, "").replace(closing, "").trim();
    if (bare === ask) {
      return ask;
    }
    ask = bare;
  }
};

/** What `question` asks for and about, where its words say so plainly; none otherwise. */
export const thinkingCueOf = (
  question: string | undefined
): ThinkingCue | undefined => {
  const text = (question ?? "").trim().replaceAll("’", "'");
  if (
    text.length > questionLength ||
    unsafe.test(text) ||
    // All in capitals, no word can be told for a name.
    !/\p{Ll}/u.test(text)
  ) {
    return undefined;
  }
  const ask = askOf(text.replaceAll(/[ \t]+/gu, " "));
  for (const [intent, forms] of asks) {
    for (const form of forms) {
      const found = form.exec(ask);
      if (found === null) {
        continue;
      }
      const said = found.groups?.topic;
      if (intent === "draft") {
        return {
          intent,
          topic: said === undefined ? undefined : recipientOf(said),
        };
      }
      const topic = said === undefined ? undefined : topicOf(said);
      if (topic !== undefined || intent !== "about") {
        return { intent, topic };
      }
    }
  }
  const name = onlyName(ask);
  return name === undefined
    ? undefined
    : { intent: "genericTopic", topic: name };
};
