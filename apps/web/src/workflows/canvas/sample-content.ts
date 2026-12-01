import { msg } from "@lingui/core/macro";

import type { Words } from "./sample-lab.ts";

// What a step's card shows inside it (concept/workflow-canvas only): the
// step's real content from its last run, not a description of it. An
// email as it came in, what an agent chose and how sure it was, what an
// action wrote. A real canvas reads this from the last run's checkpoints;
// a condition's rule, an approval's question and a wait come from the
// step's own settings and need nothing here.

/** One value a step read or wrote: its quiet label and the value. */
export interface ContentFact {
  label: Words;
  value: Words;
}

/** What a card shows in its inset panel. */
export type StepContent =
  /** A message as it came in or went out: its subject, its first words, a few facts. */
  | { kind: "message"; subject: Words; body: Words; facts: ContentFact[] }
  /** What an agent or AI step chose, how sure it was, and what else it weighed. */
  | {
      kind: "choice";
      answer: Words;
      score: number;
      options: { name: Words; score: number }[];
    }
  /** What it found or wrote, as values. */
  | { kind: "facts"; facts: ContentFact[] };

/** Each sample's steps' content, by sample and step id; `start` is what started it. */
export const sampleContent: Readonly<
  Record<string, Readonly<Record<string, StepContent>>>
> = {
  long: {
    start: {
      kind: "message",
      subject: msg`Invoice 2026-0412`,
      body: msg`Dear sir or madam, please find our invoice for the printing attached.`,
      facts: [
        { label: msg`From`, value: "Drukkerij Delta" },
        { label: msg`Attachment`, value: "factuur-0412.pdf" },
      ],
    },
    read: {
      kind: "facts",
      facts: [
        { label: msg`From`, value: "facturen@drukkerij-delta.nl" },
        { label: msg`Attachment`, value: "factuur-0412.pdf" },
      ],
    },
    fields: {
      kind: "facts",
      facts: [
        { label: msg`Supplier`, value: "Drukkerij Delta" },
        { label: msg`Total`, value: msg`€2,480.50` },
        { label: msg`VAT`, value: msg`€430.50` },
      ],
    },
    supplier: {
      kind: "facts",
      facts: [
        { label: msg`Found`, value: "Drukkerij Delta" },
        { label: msg`Supplier number`, value: "20418" },
      ],
    },
    po: {
      kind: "facts",
      facts: [
        { label: msg`Order`, value: "PO-7731" },
        { label: msg`Lines`, value: "4" },
      ],
    },
    compare: {
      kind: "choice",
      answer: msg`Matches the order`,
      score: 0.96,
      options: [
        { name: msg`Matches the order`, score: 0.96 },
        { name: msg`Differs`, score: 0.04 },
      ],
    },
    create: {
      kind: "facts",
      facts: [{ label: msg`Supplier number`, value: "20419" }],
    },
    vat: {
      kind: "facts",
      facts: [{ label: msg`VAT number`, value: "NL812345678B01" }],
    },
    code: {
      kind: "choice",
      answer: msg`4410 Printing`,
      score: 0.91,
      options: [
        { name: msg`4410 Printing`, score: 0.91 },
        { name: msg`4420 Office supplies`, score: 0.06 },
      ],
    },
    budget: {
      kind: "facts",
      facts: [
        { label: msg`Cost centre`, value: msg`Marketing` },
        { label: msg`Budget`, value: msg`Within budget` },
      ],
    },
    total: {
      kind: "facts",
      facts: [
        { label: msg`Total`, value: msg`€2,480.50` },
        { label: msg`Lines`, value: "4" },
      ],
    },
    book: {
      kind: "facts",
      facts: [
        { label: msg`Entry`, value: "26-0412" },
        { label: msg`Amount`, value: msg`€2,480.50` },
      ],
    },
    pay: {
      kind: "facts",
      facts: [{ label: msg`Pays on`, value: msg`15 December` }],
    },
    archive: {
      kind: "facts",
      facts: [{ label: msg`Folder`, value: "Facturen/2026" }],
    },
    thank: {
      kind: "message",
      subject: msg`Your invoice is booked`,
      body: msg`Thank you, we booked invoice 2026-0412 and pay it on 15 December.`,
      facts: [{ label: msg`To`, value: "Drukkerij Delta" }],
    },
    forecast: {
      kind: "facts",
      facts: [{ label: msg`Going out`, value: msg`€2,480.50` }],
    },
    post: {
      kind: "message",
      subject: "#finance",
      body: msg`Invoice from Drukkerij Delta booked: €2,480.50, paid on 15 December.`,
      facts: [],
    },
  },
  complex: {
    start: {
      kind: "message",
      subject: msg`Order #10482`,
      body: msg`2 items, paid by invoice, to ship to Utrecht.`,
      facts: [
        { label: msg`Customer`, value: "Studio Noord" },
        { label: msg`Amount`, value: msg`€384.00` },
      ],
    },
    read: {
      kind: "facts",
      facts: [
        { label: msg`Order`, value: "#10482" },
        { label: msg`Items`, value: "2" },
        { label: msg`Amount`, value: msg`€384.00` },
      ],
    },
    customer: {
      kind: "facts",
      facts: [
        { label: msg`Company`, value: "Studio Noord" },
        { label: msg`Orders`, value: "14" },
      ],
    },
    check: {
      kind: "choice",
      answer: msg`Nothing odd`,
      score: 0.93,
      options: [
        { name: msg`Nothing odd`, score: 0.93 },
        { name: msg`Check by hand`, score: 0.07 },
      ],
    },
    credit: {
      kind: "facts",
      facts: [
        { label: msg`Limit`, value: msg`€5,000.00` },
        { label: msg`Outstanding`, value: msg`€1,120.00` },
      ],
    },
    approveAuto: {
      kind: "facts",
      facts: [{ label: msg`Status`, value: msg`Approved` }],
    },
    pay: {
      kind: "facts",
      facts: [{ label: msg`Amount`, value: msg`€384.00` }],
    },
    stock: {
      kind: "facts",
      facts: [
        { label: msg`In stock`, value: "12" },
        { label: msg`Warehouse`, value: "Utrecht" },
      ],
    },
    reserve: {
      kind: "facts",
      facts: [{ label: msg`Reserved`, value: "2" }],
    },
    pick: {
      kind: "facts",
      facts: [{ label: msg`Pick list`, value: "PL-2291" }],
    },
    label: {
      kind: "facts",
      facts: [
        { label: msg`Carrier`, value: "PostNL" },
        { label: msg`Tracking`, value: "3SNOOR104821" },
      ],
    },
    invoice: {
      kind: "facts",
      facts: [
        { label: msg`Invoice`, value: "2026-1182" },
        { label: msg`Amount`, value: msg`€384.00` },
      ],
    },
    book: {
      kind: "facts",
      facts: [{ label: msg`Entry`, value: "26-1182" }],
    },
    mail: {
      kind: "choice",
      answer: msg`Warm, short, names the studio`,
      score: 0.88,
      options: [
        { name: msg`Warm, short, names the studio`, score: 0.88 },
        { name: msg`Formal`, score: 0.12 },
      ],
    },
    send: {
      kind: "message",
      subject: msg`Thank you for your order`,
      body: msg`Hi Studio Noord, your order is on its way to Utrecht.`,
      facts: [],
    },
    review: {
      kind: "facts",
      facts: [{ label: msg`Sends on`, value: msg`8 December` }],
    },
    report: {
      kind: "facts",
      facts: [{ label: msg`Week`, value: "49" }],
    },
  },
  "big-email-agent": {
    sort: {
      kind: "choice",
      answer: msg`Question`,
      score: 0.88,
      options: [
        { name: msg`Question`, score: 0.88 },
        { name: msg`Complaint`, score: 0.09 },
        { name: msg`Order`, score: 0.03 },
      ],
    },
  },
};
