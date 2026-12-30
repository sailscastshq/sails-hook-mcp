# Action exposure requirements

The hook is disabled by default. An Actions2 action is an MCP tool only when
explicitly selected in `config/mcp.js`. Tool discovery and invocation enforce
the same allowlist and granted scopes; write declarations require literal
`allowWrite: true`. Existing Sails policies, action validation, authorization
and tenant conditions remain authoritative. No route or model is exposed
merely because it exists. See [Actions2 tools](actions.md) and [security](security.md).

An application-owned MCP server is a separate, explicit factory integration.
Its app owns the registration and authorization of its tool/resource surface;
the hook owns the HTTP transport and request lifecycle. See [server factories](server-factory.md).
