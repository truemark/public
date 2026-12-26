---
'autoalarm-cdk': patch
'autoalarm-handlers': patch
'autolog-cdk': patch
'autolog-handlers': patch
'autostate-cdk': patch
'autostate-handlers': patch
---

Format and lint with Biome instead of Prettier and ESLint. There is no change in behavior.

- `prebuild` now runs `biome check`, and the new `fix` script runs `biome check --write .`.
- Biome's safe fixes were applied: sorted imports, `import type` for type-only imports, the
  `node:` prefix on Node.js built-ins, and `@ts-expect-error` in place of `@ts-ignore`.
