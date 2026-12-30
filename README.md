# Sails MCP

The `sails-hook-mcp` package turns a Sails app into an authenticated MCP server
without introducing a second business backend. Expose selected Actions2
actions, or use your established MCP server factory without replacing its
tools, resources and prompts.

Installing the hook exposes nothing by default. Action tools are explicitly
selected and scoped, with a separate write opt-in. Your application retains
its policies, validation, data authorization and operation approval.

## Installation

The historical npm version `0.0.0` is a placeholder. The working release is
v0.0.1; use the exact release once it is available in the registry.

```sh
npm install --save-exact sails-hook-mcp@0.0.1
```

Requires Node.js 22.12+ and Sails 1.5.x. The tests use Sails 1.5.18.

Create `config/mcp.js` to configure an authenticated endpoint, choose an
explicit Actions2 allowlist or an app-owned factory, and enable it only after
your app's credential verification and authorization are ready. Name your MCP authentication policy in your existing `config/policies.js` under `'mcp/handle'`; it sets the verified `req.mcp` principal.

- [Overview](docs/index.md)
- [Getting started](docs/getting-started.md)
- [Configuration](docs/configuration.md)
- [Actions2 tools](docs/actions.md)
- [Application-owned server factories](docs/server-factory.md)
- [Security](docs/security.md)
- [Transport and testing](docs/transport.md)
- [Hagfish example](docs/hagfish.md)

## Inspiration

Inspired by Mike McNeil's [Stackoverboard MCP hook](https://github.com/mikermcneil/stackoverboard/blob/main/api/hooks/mcp/index.js),
demonstrated for Sailsconf 2026. Its Sails-native idea is to reuse existing
actions and application policy in an agent interface without a second
backend. This package is an independent implementation, using the official
MCP SDK and an explicit, default-deny exposure boundary.

## Development

```sh
npm ci --ignore-scripts
npm test
```

Uses the official MCP SDK for stateless Streamable HTTP, including the
2026-07-28 protocol and the SDK's legacy compatibility path. Tests run
synthetic loopback HTTP servers and do not contact paid services or use a
production app. MIT licensed.
