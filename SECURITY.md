# Security Policy

## Supported versions

Security fixes land on the `main` branch. Please make sure you are on the latest commit before
you report an issue.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report vulnerabilities privately through GitHub:
[Security → Report a vulnerability](https://github.com/debanhq/mcp-server-kit/security/advisories/new).

Include a description of the issue, steps to reproduce it and the impact you expect. We aim to
acknowledge reports within 3 business days and will keep you updated until a fix is released.
Once the issue is fixed, we are happy to credit you in the advisory if you want.

Especially relevant for this project: authentication or audience-check bypasses, token
passthrough, cross-user data access through ids or sessions, DNS rebinding / Origin bypasses,
and deviations from the MCP authorization specification.

## Deploying securely

- Serve the endpoint over HTTPS only; `MCP_SERVER_URL` and `AUTH_ISSUER` must be `https` outside
  localhost (enforced at startup).
- Keep `ALLOWED_ORIGINS` to the browser origins you actually need.
- Never use the development signing key (`npm run dev:auth`) or `AUTH_JWKS` with it in
  production.
- Protect the default branch and `v*` tags: anyone who can run the registry publish workflow can
  publish under the repository owner's MCP Registry namespace.
