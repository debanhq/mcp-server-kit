# CLAUDE.md

@AGENTS.md

## Notes for Claude Code

- The project instructions above (AGENTS.md) are the single source of truth; keep them up to
  date when you change conventions, scripts or layout.
- Use `npm run lint:fix` instead of fixing formatting by hand.
- `npm run conformance` starts servers on free ports and can take a few minutes (so can
  `npm run check`, which includes it): raise the command timeout. Run it after touching
  `src/http/` or upgrading `@modelcontextprotocol/*`.
- Read SDK behaviour from the type declarations in `node_modules/@modelcontextprotocol/server/dist/*.d.mts`
  (they are thoroughly documented) rather than guessing APIs.
