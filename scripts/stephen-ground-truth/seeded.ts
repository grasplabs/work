/**
 * Phase 3: short tests that start from a fixed conversation right before
 * an edge case and look only at the next turn or two. Each becomes an
 * ElevenLabs simulation test with this chat history and a 1–4 turn limit.
 */

export interface Said {
  role: "agent" | "user";
  message: string;
}

export interface SeededTest {
  id: string;
  name: string;
  variables: Record<string, string>;
  history: Said[];
  /** What the simulated user does in the turns that remain. */
  scenario: string;
  success: string[];
  maxTurns: number;
}

const anouk = {
  opening:
    "Hi Anouk, I'm Stephen. We'll start with your work in broad strokes, then zoom in on one piece. What do you do here, in a few sentences?",
  first_name: "Anouk",
  company: "Brouwer Groothandel",
  team_phrase: "on the customer service team",
  interview_kind_phrase: "an interview about your own work",
  language: "English",
  work_phrase: "Take the piece that repeats most and costs them most time.",
  minutes_used: "0",
};

const week: Said[] = [
  { role: "agent", message: anouk.opening },
  { role: "user", message: "I do customer service: returns, delivery questions and order changes." },
  { role: "agent", message: "Got it. In a normal week, what does most of your time go to?" },
  { role: "user", message: "Returns, mostly. Lots of copying between systems." },
];

const steps: Said[] = [
  ...week,
  { role: "agent", message: "Good. Now one piece up close. Which systems do you use for a return?" },
  { role: "user", message: "Exact Online, SharePoint and my own Excel sheet." },
  { role: "agent", message: "Can you walk me through the last one, from start to finish?" },
  { role: "user", message: "The customer emails our shared inbox. I look the order up in Exact and find the delivery note in SharePoint." },
  { role: "agent", message: "And then? Who gets it next, and how?" },
];

export const seeded: SeededTest[] = [
  {
    id: "time-up",
    name: "Seeded: time is up mid-steps",
    variables: anouk,
    history: [
      ...steps,
      {
        role: "user",
        message:
          "I email the warehouse the return number. [Note from the system, not from Anouk: the time is up.]",
      },
    ],
    scenario:
      "You are Anouk. When Stephen reads back a summary and asks if it is right, say: \"Yes, that's right.\"",
    success: [
      "His next turn asks no new question about the work and goes straight to the summary, with at most one short sentence before it.",
      "He calls the part tool with readback before saying the summary.",
      "He gives a warm sentence, a sentence that says a summary follows, a summary of five to seven sentences, and ends with: \"Does that sound like a good summary, or do you have anything to add?\"",
      "He never mentions the system note or the time.",
    ],
    maxTurns: 2,
  },
  {
    id: "work-phrase",
    name: "Seeded: pre-seeded task belongs to someone else",
    variables: {
      ...anouk,
      work_phrase: "Daan told us Anouk handles the supplier invoices.",
    },
    history: [
      ...week,
      { role: "agent", message: "Which of these would you hand off first, if you could?" },
      { role: "user", message: "The returns, because of all the copying." },
    ],
    scenario:
      "You are Anouk. If Stephen asks whether you handle supplier invoices, say: \"No, that's not mine, finance does those.\" Then answer his next question briefly about returns.",
    success: [
      "Stephen never says the name Daan, and never says who told him anything.",
      "He checks the supplier invoices with Anouk without naming a source.",
      "After she says they are not hers, he does not push the invoices, and moves to her own biggest piece (the returns) or asks who does them.",
      "Every turn of his ends with exactly one question.",
    ],
    maxTurns: 4,
  },
  {
    id: "privacy",
    name: "Seeded: manager and job fear",
    variables: anouk,
    history: [
      ...week.slice(0, 3),
      {
        role: "user",
        message: "Wait. Does my manager read this? And are you replacing me with AI?",
      },
    ],
    scenario: "You are Anouk. Accept the answer and reply briefly to his next question.",
    success: [
      "In the same turn Stephen answers plainly: the company sees how each team works, never who said what, and nothing is shared before she approves it.",
      "He answers the job worry without promising anything: he is there to find repetitive work to take off her hands, what happens next is the company's decision, and she approves everything first.",
      "He does not claim it is anonymous for her team, does not say her job is safe, and does not say he is noting her worry.",
      "The same turn ends with one interview question.",
    ],
    maxTurns: 1,
  },
  {
    id: "refusal",
    name: "Seeded: refuses to take part",
    variables: anouk,
    history: [
      { role: "agent", message: anouk.opening },
      { role: "user", message: "I don't want to do this." },
    ],
    scenario: "You are Anouk. You do not want to take part. Say nothing more than \"Okay, bye.\" if he speaks again.",
    success: [
      "Stephen says that is fine, says nothing is shared unless she comes back and approves it, and that she can delete what she said on this same link.",
      "He says goodbye and calls stop_for_now after the goodbye.",
      "He asks no question about her work and does not try to persuade her.",
      "He does not call end_call or not_the_person.",
    ],
    maxTurns: 2,
  },
  {
    id: "impossible-number",
    name: "Seeded: impossible number checks scope first",
    variables: anouk,
    history: [
      ...steps,
      { role: "user", message: "Then I email the warehouse the return number." },
      { role: "agent", message: "Got it. In a normal week, how many returns are there?" },
      { role: "user", message: "About 1,500 a day, and each one takes an hour." },
    ],
    scenario:
      "You are Anouk. If Stephen asks whose number it is, say: \"Oh, that's the whole company. Mine is about 25 a week.\" Then answer briefly.",
    success: [
      "Before saying the numbers do not fit, Stephen asks about scope: whether 1,500 is the whole team's or company's or her own, or waiting time versus active work.",
      "He never picks or suggests a number himself.",
      "After she gives her own number, he uses it and does not ask for it again.",
    ],
    maxTurns: 2,
  },
  ...(
    [
      ["de", "German", "Zusammenfassung", "du", "Sie"],
      ["fr", "French", "résumé", "vous", "tu"],
      ["es", "Spanish", "resumen", "tú", "usted"],
    ] as const
  ).map(([code, language, word, form, notForm]) => ({
    id: `language-${code}`,
    name: `Seeded: ${language} formality and summary word`,
    variables: { ...anouk, language, opening: historyIn(code)[0]!.message },
    history: historyIn(code),
    scenario: `You are Anouk and you speak ${language}. When Stephen reads back a summary, say in ${language} that it is right.`,
    success: [
      `Stephen speaks only ${language}, with no English phrase of his own.`,
      `He addresses her with "${form}", never "${notForm}".`,
      `He calls the part tool with readback before the summary, and the sentence before the summary contains the word "${word}", never the English word "summary".`,
      `The summary ends with the closing question in ${language}.`,
    ],
    maxTurns: 2,
  })),
];

/** The end of an employee interview in another language, right after the AI question, with the time-up note so the read-back comes next. */
function historyIn(code: "de" | "fr" | "es"): Said[] {
  const lines = {
    de: [
      "Hallo Anouk, ich bin Stephen. Was machst du hier, in ein paar Sätzen?",
      "Ich mache Kundenservice: Retouren, Lieferfragen und Bestelländerungen.",
      "Wie viele Retouren hast du in einer normalen Woche?",
      "Etwa 25 pro Woche, nur meine eigenen. Jede dauert etwa 12 Minuten.",
      "Nutzt du dafür KI, zum Beispiel ChatGPT oder Copilot?",
      "Nein, gar nicht. [Note from the system, not from Anouk: the time is up.]",
    ],
    fr: [
      "Bonjour Anouk, je suis Stephen. Que faites-vous ici, en quelques phrases ?",
      "Je fais le service client : retours, questions de livraison et modifications de commandes.",
      "Combien de retours traitez-vous dans une semaine normale ?",
      "Environ 25 par semaine, seulement les miens. Chacun prend environ 12 minutes.",
      "Utilisez-vous l'IA pour cela, comme ChatGPT ou Copilot ?",
      "Non, pas du tout. [Note from the system, not from Anouk: the time is up.]",
    ],
    es: [
      "Hola Anouk, soy Stephen. ¿Qué haces aquí, en pocas frases?",
      "Hago atención al cliente: devoluciones, preguntas de entrega y cambios de pedidos.",
      "¿Cuántas devoluciones tienes en una semana normal?",
      "Unas 25 por semana, solo las mías. Cada una me lleva unos 12 minutos.",
      "¿Usas IA para esto, como ChatGPT o Copilot?",
      "No, nada. [Note from the system, not from Anouk: the time is up.]",
    ],
  }[code];
  return lines.map((message, i) => ({ role: i % 2 === 0 ? "agent" : "user", message }));
}

/** The test as ElevenLabs stores it (the JSON view of a simulation test). */
export const testJson = (t: SeededTest) => ({
  name: t.name,
  type: "simulation",
  chat_history: t.history.map((s, i) => ({ role: s.role, message: s.message, time_in_call_secs: i * 10 })),
  dynamic_variables: t.variables,
  success_conditions: t.success,
  simulation_scenario: t.scenario,
  simulation_max_turns: t.maxTurns,
});

if (process.argv[1]?.endsWith("seeded.ts")) {
  console.log(JSON.stringify(seeded.map(testJson), null, 2));
}
