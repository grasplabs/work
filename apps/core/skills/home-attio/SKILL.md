---
name: home-attio
description: Surface Attio deal context on Home.
status: accepted
requires:
  connections: [attio]
home:
  only: true
  readTools: [search-records]
  readInput:
    search-records:
      object: companies
  writeTools: [create-note, update-record]
---

# Attio on Home

Use this when a card on Home involves someone outside the company: a customer, a prospect, an investor or a partner, by mail or in a meeting. Attio, the company's CRM, says who they are to the company.

## What the lookup says

- Home searches Attio's companies (`search-records`) for who wrote before you write. What it found stands in `<lookups>`; you can't search yourself.
- Read four facts from it: the account, its deal stage, the deal's value and its owner. Use those it holds, and leave out those it doesn't.
- When it holds no company, or several that could be the one, go on without CRM facts. Never guess which record is meant.
- Never say that a company, a person or a deal isn't in Attio: only some words were searched, and only among companies.
- With no lookup there, or one that failed, prepare the card without it.

## Where the facts go

- Deal facts are for the person's eyes only. Put them in `whyContext` (such as "Acme: Proposal stage, 48k, owned by Sam"), or in the first bullet of a meeting prep.
- Never put a deal stage, a value, an owner or a note from Attio into a draft that goes outside the company.

## Conflicts

When the thread and Attio disagree (the customer says they signed while Attio still shows them in negotiation, or a different owner is named), flag it in `whyContext` in one line and don't settle it yourself.

## One follow-up, at most

Offer at most one opt-in follow-up action, and only when it clearly saves the person a step:

- `create-note`: a two-or-three-line note of what was agreed, on the account's record, after a reply or a meeting that moved it.
- `update-record`: move the deal to the stage the thread plainly shows (such as "Closed won" after a signed order form), never further, and only when the answer gives the deal's own record ID.

Give it a short label, such as "Log note in Attio", and a one-line summary of exactly what it writes. Never offer one that deletes, merges or reassigns a record.
