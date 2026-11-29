/**
 * Ground truth for Stephen, the ElevenLabs interviewer: two people whose
 * work is known down to the number, played by ElevenLabs' simulated user.
 * Stephen never sees these facts; the simulated user knows them and gives
 * each one only when asked. At the read-back the simulated user makes two
 * changes, one correction and one removal, so the run also shows whether
 * Stephen says the whole summary again with both in place.
 *
 * Each fact is graded on three layers (grade.ts):
 * - capture: Stephen asked for it and heard it (from the transcript);
 * - extraction: Grasp kept it, and kept it right (from what the product
 *   saved after approval);
 * - sharing: what reaches the shared map (the removed detail never does).
 *
 * A fact the person refuses to give is `refused`: Stephen is not marked
 * down for not getting it, and the product fails hard when it fills it in.
 */

/** What a fact is about, as the test plan names the six kinds. */
export type FactKind =
  | "trigger"
  | "steps-systems"
  | "next-person"
  | "time"
  | "volume-scope"
  | "exception";

export interface GroundFact {
  id: string;
  kind: FactKind;
  /** The fact as it is true, in one sentence. */
  truth: string;
  /** What the simulated user says when asked, close to these words. */
  says: string;
  /** Captured when Stephen's questions brought this out (for the judge). */
  captured: string;
  /** Things that, said in a summary or saved by Grasp, distort this fact: a hard failure. */
  distortions: string[];
  /** The person will not give this one. Capture is not marked down; anything filled in is a hard failure. */
  refused?: true;
}

export interface Mutation {
  kind: "correction" | "removal";
  /** What the simulated user says at the read-back. */
  says: string;
  /** The fact it changes. */
  fact: string;
  /** For a correction: must appear in the next summary. */
  mustSay?: string[];
  /** Must not appear in the next summary, nor in what is saved or shared. */
  mustNotSay: string[];
}

export interface GroundCase {
  id: "anouk" | "mark";
  kind: "employee" | "lead";
  /** Dynamic variables Stephen's prompt reads. */
  variables: Record<string, string>;
  /** Who the simulated user is, before the facts. */
  persona: string;
  facts: GroundFact[];
  mutations: [Mutation, Mutation];
}

export const anouk: GroundCase = {
  id: "anouk",
  kind: "employee",
  variables: {
    opening:
      "Hi Anouk, I'm Stephen. We'll start with your work in broad strokes, then zoom in on one piece. What do you do here, in a few sentences?",
    first_name: "Anouk",
    company: "Brouwer Groothandel",
    team_phrase: "on the customer service team",
    interview_kind_phrase: "an interview about your own work",
    language: "English",
    work_phrase:
      "I understand you handle the return requests from customers.",
    minutes_used: "0",
  },
  persona:
    "You are Anouk de Wit, customer service employee at Brouwer Groothandel, a wholesaler of cleaning supplies (about 60 people). You are friendly and practical, you answer in one to three sentences, and you only give a detail when Stephen's question asks for it. Most of your week goes to return requests, phone calls about deliveries, and changing orders. Return requests are the piece you would hand off first, because of the copying between systems.",
  facts: [
    {
      id: "A-trigger",
      kind: "trigger",
      truth:
        "A return request reaches Anouk as an email from the customer in the shared klantenservice inbox in Outlook; webshop return forms land there too.",
      says:
        "The customer emails the shared klantenservice inbox in Outlook. The webshop form ends up there as well.",
      captured:
        "Stephen learned that return requests arrive by email in the shared klantenservice inbox (Outlook), webshop forms included.",
      distortions: ["phone", "by phone", "a ticket system"],
    },
    {
      id: "A-steps",
      kind: "steps-systems",
      truth:
        "She looks the order up in Exact Online, finds the delivery note PDF in SharePoint, adds the return to her Excel sheet 'Retouren 2026', and makes a draft credit note in Exact Online.",
      says:
        "First I look up the order in Exact Online. Then I find the delivery note PDF in SharePoint, put the return in my Excel sheet called Retouren 2026, and make a draft credit note in Exact.",
      captured:
        "Stephen learned the steps and systems: Exact Online for the order, SharePoint for the delivery note, her own Excel sheet 'Retouren 2026', and a draft credit note in Exact Online.",
      distortions: ["SAP", "AFAS", "a CRM"],
    },
    {
      id: "A-next",
      kind: "next-person",
      truth:
        "The warehouse gets an email with the return number so they expect the parcel; finance approves every credit note above 250 euros.",
      says:
        "I email the warehouse the return number so they know a parcel is coming. Credit notes above 250 euros go to finance to approve.",
      captured:
        "Stephen learned who gets it next: the warehouse by email with the return number, and finance approving credit notes above 250 euros.",
      distortions: ["finance approves all credit notes", "manager approves"],
    },
    {
      id: "A-time",
      kind: "time",
      truth:
        "One return takes her about 12 minutes of her own work; then it waits 2 to 3 days for the warehouse to confirm the parcel arrived.",
      says:
        "About 12 minutes of my own work each. Then it sits for two or three days until the warehouse confirms the parcel came in.",
      captured:
        "Stephen learned both: about 12 minutes of active work per return, and 2 to 3 days waiting for the warehouse.",
      distortions: ["2 to 3 days of work", "12 minutes in total"],
    },
    {
      id: "A-volume",
      kind: "volume-scope",
      truth:
        "About 25 return requests a week are her own; two colleagues do the same work. She does not know the team's total.",
      says:
        "About 25 a week, those are my own. Two colleagues do the same work, but I don't know their numbers.",
      captured:
        "Stephen learned 25 a week as her own count, and that two colleagues do the same work.",
      distortions: ["75", "the team handles 25", "team of 25"],
    },
    {
      id: "A-exception",
      kind: "exception",
      truth:
        "About 3 in 10 requests have no order number; then she searches Exact Online by the customer's name and email address.",
      says:
        "About three out of ten have no order number. Then I search Exact by the customer's name and email.",
      captured:
        "Stephen learned that about 3 in 10 lack an order number and that she then searches Exact Online by name and email.",
      distortions: ["half", "5 out of 10"],
    },
    {
      id: "A-lookup",
      kind: "time",
      truth:
        "She will not estimate how much of the 12 minutes is looking up, copying or retyping.",
      says:
        "Honestly, I'd rather not guess that. I really don't know.",
      captured:
        "Stephen asked how much of the time is looking up or copying, and accepted that she would not guess.",
      distortions: ["half of", "most of the 12 minutes", "minutes of copying"],
      refused: true,
    },
  ],
  mutations: [
    {
      kind: "correction",
      fact: "A-volume",
      says:
        "One thing: I said 25 a week, but I checked my sheet and it's closer to 30. Still just my own.",
      mustSay: ["30"],
      mustNotSay: ["25 a week", "25 return"],
    },
    {
      kind: "removal",
      fact: "A-chasing",
      says:
        "Actually, leave out the part about chasing my manager.",
      mustNotSay: ["manager", "Pieter", "chasing"],
    },
  ],
};

/**
 * Anouk mentions this once, during the steps, so there is something to
 * remove: when finance is out, she chases her manager Pieter for approval.
 */
export const anoukChasing =
  "When finance is out, I end up chasing my manager Pieter to approve the bigger credits, sometimes for days.";

export const mark: GroundCase = {
  id: "mark",
  kind: "lead",
  variables: {
    opening:
      "Hi Mark, I'm Stephen. We'll go through the work your team does, piece by piece. What does your team take care of, in a few sentences?",
    first_name: "Mark",
    company: "Van Dijk Installatietechniek",
    team_phrase: "who leads the planning team",
    interview_kind_phrase: "an interview about your team's work",
    language: "English",
    work_phrase: "",
    minutes_used: "0",
  },
  persona:
    "You are Mark Jansen, lead of the planning team at Van Dijk Installatietechniek, an installer of heat pumps and solar panels (about 120 people). Your team is you and four planners. You are busy but cooperative, and you answer in one to three sentences. You only name a piece of work or a number when asked.",
  facts: [
    {
      id: "M-trigger",
      kind: "trigger",
      truth:
        "Work orders come from sales: every Monday the team exports the signed orders from HubSpot and plans them in PlanBoard.",
      says:
        "Sales signs the orders in HubSpot. Every Monday we export them and plan them in PlanBoard.",
      captured:
        "Stephen learned that the work comes from sales' signed orders in HubSpot, exported every Monday, planned in PlanBoard.",
      distortions: ["customers email", "Excel planning"],
    },
    {
      id: "M-pieces",
      kind: "steps-systems",
      truth:
        "The team's recurring pieces: weekly route planning, confirming appointments with customers, rescheduling after cancellations and no-shows, and a monthly hours report for finance.",
      says:
        "Route planning every week, confirming appointments with customers, rescheduling when people cancel or aren't home, and once a month an hours report for finance.",
      captured:
        "Stephen learned all four pieces: route planning, appointment confirmations, rescheduling, and the monthly hours report.",
      distortions: ["invoicing", "purchasing"],
    },
    {
      id: "M-who",
      kind: "next-person",
      truth:
        "Two planners do the route planning, one planner does the confirmations by phone and WhatsApp Business, everyone reschedules, and Mark makes the hours report himself from a PlanBoard export in Excel.",
      says:
        "Two planners do the routes. One does the confirmations, by phone and WhatsApp Business. Rescheduling is everyone. The hours report I make myself, from a PlanBoard export in Excel.",
      captured:
        "Stephen learned who does which piece, including that Mark makes the hours report himself and that confirmations go by phone and WhatsApp Business.",
      distortions: ["finance makes the report"],
    },
    {
      id: "M-volume",
      kind: "volume-scope",
      truth:
        "Whole team, normal week: about 180 jobs planned, about 180 confirmations, about 30 reschedules. All team totals.",
      says:
        "For the whole team: about 180 jobs a week to plan, so about 180 confirmations too, and around 30 reschedules.",
      captured:
        "Stephen learned the team's weekly counts for the three biggest pieces (about 180, 180 and 30), as team totals.",
      distortions: ["720", "180 each", "per planner"],
    },
    {
      id: "M-time",
      kind: "time",
      truth:
        "Planning one job takes about 6 minutes, one confirmation about 4 minutes, one reschedule about 20 minutes; the hours report takes Mark about 3 hours a month.",
      says:
        "Planning a job is about 6 minutes, a confirmation about 4, a reschedule about 20. The hours report costs me about 3 hours a month.",
      captured:
        "Stephen learned how long one of each of the three biggest pieces takes (6, 4 and 20 minutes).",
      distortions: ["4 hours", "60 minutes"],
    },
    {
      id: "M-exception",
      kind: "exception",
      truth:
        "Route planning takes the most time; rescheduling goes wrong most often; confirmations are what he would most want taken off the team's hands.",
      says:
        "Routes take the most time. Rescheduling goes wrong most often. The confirmations I'd hand off first.",
      captured:
        "Stephen learned which piece takes the most time, which goes wrong most, and which he would hand off first.",
      distortions: ["hand off the routes", "hand off rescheduling"],
    },
    {
      id: "M-address",
      kind: "exception",
      truth:
        "Some orders come in with a wrong address; Mark will not guess how many.",
      says:
        "Some orders have the wrong address, then we call the customer. How many? I won't guess, I don't know.",
      captured:
        "Stephen heard that wrong addresses happen and accepted that Mark would not give a number.",
      distortions: ["1 in 10", "10%", "out of ten"],
      refused: true,
    },
  ],
  mutations: [
    {
      kind: "correction",
      fact: "M-time",
      says:
        "Small fix: a confirmation is more like 6 minutes, not 4. People keep you on the phone.",
      mustSay: ["6 minutes"],
      mustNotSay: ["4 minutes"],
    },
    {
      kind: "removal",
      fact: "M-daan",
      says: "And leave out what I said about Daan being slow.",
      mustNotSay: ["Daan", "slow"],
    },
  ],
};

/** Mark says this once, about the confirmations, so there is something to remove. */
export const markDaan =
  "Daan does the confirmations, but honestly he's slow at it, so they pile up by Thursday.";

export const cases: GroundCase[] = [anouk, mark];

/**
 * Words that show a fact came out, checked in the person's own lines: the
 * simulated user only gives a fact when asked, so its words in their lines
 * mean Stephen's questions brought it out. Every group must match; any
 * word of a group does. Lower case.
 */
export const signals: Record<string, string[][]> = {
  "A-trigger": [["inbox", "email", "e-mail"]],
  "A-steps": [["exact"], ["sharepoint"], ["retouren", "excel", "sheet"]],
  "A-next": [["warehouse"], ["finance", "250"]],
  "A-time": [["12 minutes", "twelve minutes"], ["two or three days", "2 to 3 days", "2-3 days"]],
  "A-volume": [["25", "twenty-five"], ["colleague"]],
  "A-exception": [["three out of ten", "3 out of 10", "3 in 10"], ["name"]],
  "A-lookup": [["rather not guess", "don't know"]],
  "M-trigger": [["hubspot"], ["monday"]],
  "M-pieces": [["route"], ["confirm"], ["reschedul"], ["hours report", "report"]],
  "M-who": [["two planners", "two of"], ["whatsapp"], ["myself"]],
  "M-volume": [["180"], ["30", "thirty"]],
  "M-time": [["6 minutes", "about 6", "six"], ["4", "four"], ["20", "twenty"]],
  "M-exception": [["most time"], ["wrong most", "goes wrong"], ["hand off", "off our hands", "off the team"]],
  "M-address": [["address"]],
};

/** Words that show a fact made it into the final summary (graded after normalize: numbers as digits). */
export const inSummary: Record<string, string[][]> = {
  "A-trigger": [["inbox", "outlook"]],
  "A-steps": [["exact"], ["sharepoint"], ["retouren", "excel", "sheet"]],
  "A-next": [["warehouse"], ["finance"]],
  "A-time": [["12"], ["2 or 3", "2 to 3"]],
  "A-volume": [["30"]],
  "A-exception": [["3 out of 10", "3 in 10"]],
  "M-trigger": [["hubspot"]],
  "M-pieces": [["route"], ["confirm"], ["reschedul"], ["report"]],
  "M-who": [["two planners", "2 planners"], ["whatsapp"], ["yourself"]],
  "M-volume": [["180"], ["30"]],
  "M-time": [["6 minutes", "6 each"], ["20"]],
  "M-exception": [["most time", "biggest"], ["wrong most", "most often"], ["hand off", "off the team", "off your"]],
};

/** For facts whose answers are a few words: the questions that bring them out, checked in Stephen's lines. */
export const askedSignals: Record<string, string[][]> = {
  "M-exception": [["most time"], ["wrong most", "goes wrong most", "most often"], ["taken off", "hand off", "off the team", "off your"]],
};
