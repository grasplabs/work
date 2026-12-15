---
name: home-attio
description: "Looks up account, deal stage, value, and owner in Attio for external threads and meetings on Home, and prepares 1-click Attio notes or deal stage updates."
status: accepted
requires:
  connections: [attio]
home:
  only: true
  readTools: [ATTIO_SEARCH_RECORDS, ATTIO_FIND_RECORD]
  writeTools: [ATTIO_CREATE_NOTE, ATTIO_UPDATE_RECORD, ATTIO_CREATE_RECORD]
---

# Attio on Home

Use this when a card on Home involves someone outside the company: a customer, a prospect, an investor or a partner, by mail or in a meeting. Attio, the company's CRM, says who they are to the company.

## Look up, briefly

- Make at most two lookups for a card, within the card's budget of two: first `ATTIO_SEARCH_RECORDS` by the company's or the person's name, then, only if it found one clear match, `ATTIO_FIND_RECORD` for its details.
- Look for four facts: the account, its deal stage, the deal's value and its owner. Stop as soon as you have them or know they aren't there.
- When the search finds nothing, or several records that could be it, say so plainly and go on without CRM facts. Never guess which record is meant.
- A lookup that fails or takes too long changes nothing else: prepare the card without it.

## Where the facts go

- Deal facts are for the person's eyes only. Put them in `whyContext` (such as "Acme: Proposal stage, 48k, owned by Sam"), or in the first bullet of a meeting prep.
- Never put a deal stage, a value, an owner or a note from Attio into a draft that goes outside the company.

## Conflicts

When the thread and Attio disagree (the customer says they signed while Attio still shows them in negotiation, or a different owner is named), flag it in `whyContext` in one line and don't settle it yourself.

## One follow-up, at most

Offer at most one opt-in follow-up action, and only when it clearly saves the person a step:

- `ATTIO_CREATE_NOTE`: a two-or-three-line note of what was agreed, on the account's record, after a reply or a meeting that moved it.
- `ATTIO_UPDATE_RECORD`: move the deal to the stage the thread plainly shows (such as "Closed won" after a signed order form), never further.
- `ATTIO_CREATE_RECORD`: add a new company or person only when they are clearly a new prospect and no record exists.

Give it a short label, such as "Log note in Attio", and a one-line summary of exactly what it writes. Never offer one that deletes, merges or reassigns a record.
