# AGENTS.md

## Overview

CLI + library that bundles TypeScript for a single target (`bundle`, `node`, `deno`, `cdn`, or `browser`) using `Bun.build`. One target per invocation. Single-package repo, no monorepo.

## Runtime

Bun only. No Node/npm/pnpm. All commands use `bun`.

## Key files

- `src/index.ts` — library entrypoint and all core logic (exported via `package.json` `"exports"`)
- `src/cli.ts` — CLI entrypoint (registered as `bin` in `package.json`)

## Commands

```bash
bun install                                              # install deps
bun run src/cli.ts ./src/index.ts -t node                # stdout (default)
bun run src/cli.ts ./src/index.ts -t node -o out.js      # write to file
```

Entry point is a positional arg, `-t` (target) is required. Without `-o`, output goes to stdout.

There are no test, lint, typecheck, or format scripts configured. No `tsconfig.json` exists.

## Architecture notes

- All targets run `Bun.build` first, then post-process the output by rewriting import specifiers via `Bun.Transpiler.scanImports()` + string replacement. Each target has its own rewrite function in `src/index.ts` (`rewriteImportsForDeno`, `rewriteImportsForCdn`, `rewriteImportsForBrowser`).
- The `package.json` for dependency versions is auto-discovered by walking up from the entry point's directory. Override with `--package-json`.
- `Bun.Transpiler({ loader: "js" })` cannot parse shebangs — `scanImports()` strips them before scanning.
- `package.json` `"exports"` points directly at `.ts` source — Bun runs it without a compile step. There is no build step for this package itself.

## Gotchas

- No `tsconfig.json` — Bun uses its built-in TypeScript support with defaults.