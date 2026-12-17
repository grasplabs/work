# Grasp

An internal operating system for AI at work: company knowledge, Apps with their pages and durable workflows, agents, and the controls around them. Every model call goes through one gateway, every external call through one connector layer, and everything that happens lands in an audit log.

Built on Cloudflare Workers with TypeScript, React and Vite+.

## Repository

| Path | What it is |
| --- | --- |
| `apps/core` | Core Worker: sign-in, knowledge, Apps, workflows, model gateway, audit |
| `apps/connect` | Connector Worker: access to outside systems |
| `apps/web` | The frontend |
| `apps/admin` | Grasp's admin: clients, deployments and releases |
| `apps/deployer` | The deployer: the deploy pipeline the admin drives |
| `apps/router` | Routes each deployment's hostname |
| `packages/sdk` | `@grasp-os/sdk/app`, `@grasp-os/sdk/workflow` and `@grasp-os/sdk/connector` |
| `packages/runtime` | `@grasp-os/runtime`: the platform's runtime under the SDK |
| `packages/app-kit` | `@grasp-os/app-kit`: the component kit for App pages: every component of the registry's default style, as its CLI installs them, in their neutral theme, with its own data table and form fields bound to the SDK, and the registry's Markdown for a model's answer |
| `packages/compiler` | `@grasp-os/compiler`: builds App pages |
| `packages/connectors/*` | One folder per built-in SDK connector. Vendor MCP entries export `defineConnector` from `index.ts` and ship only a manifest. Packages with their own tools export their entry through `package.json`. |
| `packages/shared` | `@grasp-os/shared`: shared types and schemas |

## Contributing

We don't accept outside contributions.

## License

[AGPL-3.0](LICENSE), except `packages/ui/src`: Damsko, Grasp's design system, which stays under its own proprietary licence ([packages/ui/LICENSE](packages/ui/LICENSE)).
