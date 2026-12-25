# Grasp

An internal operating system for AI at work: company knowledge, Apps with their pages and durable workflows, agents, and the controls around them. Every model call goes through one gateway, every external call through one connector layer, and everything that happens lands in an audit log.

Built on Cloudflare Workers with TypeScript, React and Vite+.

The Workers, packages and scripts are listed in [AGENTS.md](AGENTS.md#repository).

## Contributing

We don't accept outside contributions.

## License

[AGPL-3.0](LICENSE), except `packages/ui/src`: Damsko, Grasp's design system, which stays under its own proprietary licence ([packages/ui/LICENSE](packages/ui/LICENSE)).
