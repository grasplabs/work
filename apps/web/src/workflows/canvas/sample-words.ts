import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// The lab's samples in the page's language (concept/workflow-canvas only):
// each sample is written in English, and every phrase a reader sees has
// its message here, so a Dutch workspace reads its samples in Dutch while
// an English one keeps them as written. Names (apps, people, addresses)
// are not here and stay as they are. Read with `say` when a sample is
// built for a page, never at module load.

const phrases: ReadonlyMap<string, MessageDescriptor> = new Map([
  ["2 days", msg`2 days`],
  ["3 days", msg`3 days`],
  ["5 days", msg`5 days`],
  ["A signed contract comes back", msg`A signed contract comes back`],
  ["Add a note", msg`Add a note`],
  ["Add up the invoice", msg`Add up the invoice`],
  [
    "Add up the lines and the VAT, and check the invoice's own total.",
    msg`Add up the lines and the VAT, and check the invoice's own total.`,
  ],
  [
    "Add what was learned to the help centre",
    msg`Add what was learned to the help centre`,
  ],
  [
    "Answer in the customer's language, only from the articles found. Keep it short, name the next step, and say which articles you used.",
    msg`Answer in the customer's language, only from the articles found. Keep it short, name the next step, and say which articles you used.`,
  ],
  ["Answer the customer", msg`Answer the customer`],
  ["Answered from 1 article", msg`Answered from 1 article`],
  ["Answered from 2 articles", msg`Answered from 2 articles`],
  ["Archive the invoice in SharePoint", msg`Archive the invoice in SharePoint`],
  [
    "Ask Finance to approve the new client",
    msg`Ask Finance to approve the new client`,
  ],
  [
    "Ask Purchasing to add the supplier",
    msg`Ask Purchasing to add the supplier`,
  ],
  [
    "Ask kindly whether the answer helped. One short paragraph.",
    msg`Ask kindly whether the answer helped. One short paragraph.`,
  ],
  ["Ask support to review the reply", msg`Ask support to review the reply`],
  ["Ask the CFO to approve", msg`Ask the CFO to approve`],
  ["Ask the budget owner to approve", msg`Ask the budget owner to approve`],
  [
    "Book a kickoff call with the client",
    msg`Book a kickoff call with the client`,
  ],
  ["Book a meeting", msg`Book a meeting`],
  ["Book a purchase invoice", msg`Book a purchase invoice`],
  ["Book the invoice in Exact", msg`Book the invoice in Exact`],
  ["Brain", msg`Brain`],
  ["Can this reply go out?", msg`Can this reply go out?`],
  ["Certain", msg`Certain`],
  ["Check a VAT number", msg`Check a VAT number`],
  [
    "Check that each line matches the order in amount and price. Name every difference.",
    msg`Check that each line matches the order in amount and price. Name every difference.`,
  ],
  ["Check the VAT number", msg`Check the VAT number`],
  [
    "Check the reply against our tone of voice",
    msg`Check the reply against our tone of voice`,
  ],
  [
    "Check the reply follows our tone of voice and fix it if not.",
    msg`Check the reply follows our tone of voice and fix it if not.`,
  ],
  [
    "Choose the ledger account for the line from what was bought and the supplier's usual accounts.",
    msg`Choose the ledger account for the line from what was bought and the supplier's usual accounts.`,
  ],
  ["Client onboarding", msg`Client onboarding`],
  ["Client services", msg`Client services`],
  ["Close a ticket", msg`Close a ticket`],
  ["Close the ticket", msg`Close the ticket`],
  ["Code the line to a ledger account", msg`Code the line to a ledger account`],
  [
    "Compare the invoice with the order",
    msg`Compare the invoice with the order`,
  ],
  ["Complaint, urgent", msg`Complaint, urgent`],
  ["Create a company", msg`Create a company`],
  ["Create a supplier", msg`Create a supplier`],
  ["Create a ticket", msg`Create a ticket`],
  ["Create the supplier in Exact", msg`Create the supplier in Exact`],
  ["Do we take this client on?", msg`Do we take this client on?`],
  ["Do you approve this invoice?", msg`Do you approve this invoice?`],
  [
    "Draft a welcome letter for the client",
    msg`Draft a welcome letter for the client`,
  ],
  ["Each attachment in the email", msg`Each attachment in the email`],
  ["Each line on the invoice", msg`Each line on the invoice`],
  [
    "Every claim in the reply comes from an article found",
    msg`Every claim in the reply comes from an article found`,
  ],
  [
    "Exact found a supplier with the invoice's VAT number, or else its name and address",
    msg`Exact found a supplier with the invoice's VAT number, or else its name and address`,
  ],
  ["Finance", msg`Finance`],
  ["Find a contact", msg`Find a contact`],
  ["Find a contact, list tickets", msg`Find a contact, list tickets`],
  ["Find a purchase order", msg`Find a purchase order`],
  ["Find a supplier", msg`Find a supplier`],
  ["Find the customer in HubSpot", msg`Find the customer in HubSpot`],
  [
    "Find the help centre articles that answer the email.",
    msg`Find the help centre articles that answer the email.`,
  ],
  ["Find the purchase order", msg`Find the purchase order`],
  ["Flag it if it is over budget", msg`Flag it if it is over budget`],
  [
    "Flag the line when it takes its cost centre over this month's budget.",
    msg`Flag the line when it takes its cost centre over this month's budget.`,
  ],
  ["Go through each attachment", msg`Go through each attachment`],
  [
    "Go through each document they sent",
    msg`Go through each document they sent`,
  ],
  ["Go through each invoice line", msg`Go through each invoice line`],
  ["Help centre", msg`Help centre`],
  ["How we sort support email", msg`How we sort support email`],
  ["It is urgent", msg`It is urgent`],
  ["Kind", msg`Kind`],
  ["List tickets", msg`List tickets`],
  ["Log the reply on the ticket", msg`Log the reply on the ticket`],
  [
    "Look the client up in the KvK register",
    msg`Look the client up in the KvK register`,
  ],
  ["Look the supplier up in Exact", msg`Look the supplier up in Exact`],
  ["Look up a company", msg`Look up a company`],
  ["Look up their open tickets", msg`Look up their open tickets`],
  ["Need", msg`Need`],
  [
    "No client is named in the application, so nothing was set up.",
    msg`No client is named in the application, so nothing was set up.`,
  ],
  ["Open a client file in the CRM", msg`Open a client file in the CRM`],
  ["Open a ticket", msg`Open a ticket`],
  ["Open an urgent ticket", msg`Open an urgent ticket`],
  ["Our tone of voice", msg`Our tone of voice`],
  ["Post a message", msg`Post a message`],
  ["Post a summary in Teams", msg`Post a summary in Teams`],
  ["Post the summary in Teams", msg`Post the summary in Teams`],
  [
    "Pull out the company name, KvK number, VAT number and signatory.",
    msg`Pull out the company name, KvK number, VAT number and signatory.`,
  ],
  [
    "Pull out the supplier, amounts and VAT",
    msg`Pull out the supplier, amounts and VAT`,
  ],
  [
    "Pull the key facts out of the document",
    msg`Pull the key facts out of the document`,
  ],
  ["Purchasing", msg`Purchasing`],
  ["Question, complaint or order", msg`Question, complaint or order`],
  ["Question, not urgent", msg`Question, not urgent`],
  ["Read an email", msg`Read an email`],
  ["Read earlier replies", msg`Read earlier replies`],
  ["Read the application in the email", msg`Read the application in the email`],
  [
    "Read the attachment and say in a few lines what it holds.",
    msg`Read the attachment and say in a few lines what it holds.`,
  ],
  ["Read the customer's tickets", msg`Read the customer's tickets`],
  ["Read the email and its thread", msg`Read the email and its thread`],
  [
    "Read the email and the customer's history. Say whether it asks a question, makes a complaint or places an order, whether it is urgent, and what they need, in one sentence.",
    msg`Read the email and the customer's history. Say whether it asks a question, makes a complaint or places an order, whether it is urgent, and what they need, in one sentence.`,
  ],
  [
    "Read the invoice and pull out the supplier's name and VAT number, the invoice number, the amounts per line and the VAT.",
    msg`Read the invoice and pull out the supplier's name and VAT number, the invoice number, the amounts per line and the VAT.`,
  ],
  ["Read the invoice in the email", msg`Read the invoice in the email`],
  ["Read what the attachment says", msg`Read what the attachment says`],
  ["Reply", msg`Reply`],
  ["Reply to an email", msg`Reply to an email`],
  ["Save a file", msg`Save a file`],
  ["Schedule a payment", msg`Schedule a payment`],
  ["Schedule the payment", msg`Schedule the payment`],
  ["Score the client's risk", msg`Score the client's risk`],
  [
    "Score the risk from 1 to 5 from the facts and the register.",
    msg`Score the risk from 1 to 5 from the facts and the register.`,
  ],
  [
    "Search the help centre for an answer",
    msg`Search the help centre for an answer`,
  ],
  ["Send a short survey", msg`Send a short survey`],
  ["Send a survey", msg`Send a survey`],
  ["Send an email", msg`Send an email`],
  ["Send the reply", msg`Send the reply`],
  ["Send the reviewed reply", msg`Send the reviewed reply`],
  ["Send the welcome email", msg`Send the welcome email`],
  ["Send them a thank-you email", msg`Send them a thank-you email`],
  [
    "Shall we add this supplier to Exact?",
    msg`Shall we add this supplier to Exact?`,
  ],
  [
    "Sort the email and say what they need",
    msg`Sort the email and say what they need`,
  ],
  ["Sources", msg`Sources`],
  ["Stop: no client is named", msg`Stop: no client is named`],
  [
    "Summarise the day's emails: how many, what about, what is open.",
    msg`Summarise the day's emails: how many, what about, what is open.`,
  ],
  ["Supplier invoices", msg`Supplier invoices`],
  ["Support inbox", msg`Support inbox`],
  ["Tell the person on duty in Teams", msg`Tell the person on duty in Teams`],
  ["Tell the supplier it is booked", msg`Tell the supplier it is booked`],
  ["Thank new leads", msg`Thank new leads`],
  ["The answer is certain", msg`The answer is certain`],
  ["The application names a client", msg`The application names a client`],
  ["The articles it rests on", msg`The articles it rests on`],
  ["The articles the search found", msg`The articles the search found`],
  [
    "The customer and their open tickets",
    msg`The customer and their open tickets`,
  ],
  ["The customer answers", msg`The customer answers`],
  [
    "The customer cannot work, or the email says it is urgent and it is",
    msg`The customer cannot work, or the email says it is urgent and it is`,
  ],
  ["The email and its thread", msg`The email and its thread`],
  [
    "The email names a client: a company name or a KvK number",
    msg`The email names a client: a company name or a KvK number`,
  ],
  ["The email was empty", msg`The email was empty`],
  ["The invoice is approved", msg`The invoice is approved`],
  [
    "The invoice's total, VAT included, is more than €10,000",
    msg`The invoice's total, VAT included, is more than €10,000`,
  ],
  [
    "The reply, in the customer's language",
    msg`The reply, in the customer's language`,
  ],
  ["The supplier is known", msg`The supplier is known`],
  ["The total is over €10,000", msg`The total is over €10,000`],
  ["Update the cash forecast", msg`Update the cash forecast`],
  ["Urgent", msg`Urgent`],
  [
    "Wait up to 2 days for their answer",
    msg`Wait up to 2 days for their answer`,
  ],
  [
    "Wait up to 3 days for the approval",
    msg`Wait up to 3 days for the approval`,
  ],
  [
    "Wait up to 5 days for the signed contract",
    msg`Wait up to 5 days for the signed contract`,
  ],
  ["Waiting for Support's review", msg`Waiting for Support's review`],
  ["What they need, in one sentence", msg`What they need, in one sentence`],
  [
    "When an email arrives at aanvragen@",
    msg`When an email arrives at aanvragen@`,
  ],
  ["When an email arrives at support@", msg`When an email arrives at support@`],
  [
    "When an invoice arrives at facturen@",
    msg`When an invoice arrives at facturen@`,
  ],
  ["When the contact form is sent", msg`When the contact form is sent`],
  [
    "Where the answer was new, add it to the help centre as a draft article.",
    msg`Where the answer was new, add it to the help centre as a draft article.`,
  ],
  ["Whether every claim has a source", msg`Whether every claim has a source`],
  [
    "Write a follow-up if they did not answer",
    msg`Write a follow-up if they did not answer`,
  ],
  [
    "Write a short, warm welcome letter in the client's language. Name their contact person.",
    msg`Write a short, warm welcome letter in the client's language. Name their contact person.`,
  ],
  ["Write the day's summary", msg`Write the day's summary`],
  ["Yes or no, and why", msg`Yes or no, and why`],
  ["Intake", msg`Intake`],
  ["Checks", msg`Checks`],
  ["Approval", msg`Approval`],
  ["Booking", msg`Booking`],
  ["Read", msg`Read`],
  ["Sort", msg`Sort`],
  ["Answer", msg`Answer`],
  ["Follow up", msg`Follow up`],
  ["Review", msg`Review`],
  ["Welcome", msg`Welcome`],
]);

/** A sample's phrase in the page's language; a name, or anything else, as written. */
export const say = (words: string): string => {
  const phrase = phrases.get(words);
  return phrase === undefined ? words : i18n._(phrase);
};
