---
title: Introduction
description: Build a Tasks App, automate work with workflows and connect an external service to Grasp.
---

Start with [a small Tasks App](/guides/project). You'll define a table, write functions to list and complete tasks, and build a React page that updates when someone changes a record.

## Choose what to build

- **An App** gives people a place to work. Use [server functions](/guides/server-functions) to read and change [data](/guides/data), build [pages](/guides/pages) to call them, then [test](/guides/testing) the App with different users.
- **A [workflow](/guides/workflows)** runs in the background. For example, a workflow can wait for someone to approve an invoice, then update the App. You describe its steps in a JSON definition. Grasp generates the code that runs them.
- **A [connector](/guides/connectors)** lets Grasp talk to an external service. For example, an invoice workflow could use an accounting connector to look up a supplier. The connector handles sign-in and exposes tools, events and syncs.

An App declares the workflows and connections it needs. Each call still needs permission. A binding tells Grasp which resource to use and what the App expects from it.

## Choose an import

The [API reference](/reference) comes from the SDK shipped with this deployment. Each module has its own import path.

| Module | When to use it |
| --- | --- |
| [`@grasp-os/sdk/app`](/reference/app) | Define validators, tables, access rules, bindings and migrations. Pages can import `v` and types. |
| [`@grasp-os/sdk/app/react`](/reference/react) | Subscribe to queries, run mutations and actions, and manage forms on a page. |
| [`@grasp-os/sdk/app/testing`](/reference/testing) | Run App tests with different identities and workflow fixtures. |
| [`@grasp-os/sdk/app/server`](/reference/server) | Grasp uses this to generate your App's typed server functions. Import constructors from `@server/_generated/server` in your own code. |
| [`@grasp-os/sdk/workflow`](/reference/workflow) | Inspect the types and operations Grasp uses to run a workflow definition. |
| [`@grasp-os/sdk/connector`](/reference/connector) | Define a connector's sign-in method, tools, events and syncs. |
| [`@grasp-os/sdk/connector/formats`](/reference/connector-formats) | Work with HTML, XML, email and ZIP files in a connector. |

Grasp also [generates modules for each App](/guides/project#what-grasp-generates). For example, a page imports `useQuery` from `@grasp-os/sdk/app/react` and `api` from `@server/_generated/api`. Calling `useQuery(api.tasks.list, { done: false })` then checks the arguments and infers the result from your own `tasks.list` function.

## Read the docs as Markdown

Every deployment serves its own docs under `/docs`. Use [llms.txt](/llms.txt) to find a page or append `.md` to a guide's URL to read its Markdown.
