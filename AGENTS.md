# AGENTS.md

## Overview

CLI + library that bundles TypeScript for a single target (`bundle`, `node`, `deno`, `cdn`, or `browser`) using `Bun.build`. One target per invocation. Single-package repo, no monorepo. npm package name is `bun-retarget`, CLI command is `retarget`.

## Runtime

Bun only. No Node/npm/pnpm. All commands use `bun`.

## Key files

- `src/index.ts` — library entrypoint and all core logic (exported via `package.json` `"exports"`)
- `src/cli.ts` — CLI entrypoint (registered as `bin` in `package.json`)
- `src/index.test.ts` — tests (`bun test`)
- `test-fixture/` — minimal project used by tests (has its own `package.json` and `node_modules`)

## Commands

```bash
bun install                                              # install deps
bun test                                                 # run tests
bun run src/cli.ts ./src/index.ts -t node                # stdout (default)
bun run src/cli.ts ./src/index.ts -t node -o out.js      # write to file
bun run src/cli.ts ./src/index.ts -t node -d process.env.NODE_ENV='"production"'  # define
```

Entry point is a positional arg, `-t` (target) is required. Without `-o`, output goes to stdout.

## Architecture notes

- All targets run `Bun.build` first, then post-process the output by rewriting import specifiers via `Bun.Transpiler.scanImports()` + string replacement. Each target has its own rewrite function in `src/index.ts` (`rewriteImportsForDeno`, `rewriteImportsForCdn`, `rewriteImportsForBrowser`).
- The `package.json` for dependency versions is auto-discovered by walking up from the entry point's directory. Override with `--package-json`.
- `--define` (`-d`) passes compile-time replacements to `Bun.build`'s `define` option. Repeatable. Format: `key=value` where value is a JS expression.
- `BundleOptions` extends `Pick<BuildConfig, "define">` to keep the `define` type in sync with Bun's own `BuildConfig`.
- `Bun.Transpiler({ loader: "js" })` cannot parse shebangs — `scanImports()` strips them before scanning.
- `package.json` `"exports"` points directly at `.ts` source — Bun runs it without a compile step. There is no build step for this package itself.

## Testing

- Tests use `bun:test` in `src/index.test.ts`.
- Test fixture lives in `test-fixture/` — run `bun install` there if `node_modules` is missing.
- `lodash-es` is a devDependency of the root project because `bun test` resolves `Bun.build` inlined imports against the root `node_modules`, not the fixture's.
- `Bun.build` auto-inlines `process.env.NODE_ENV` from the actual environment (set to `"test"` by `bun test`), so tests for `define` cannot assert that `process.env.NODE_ENV` is "preserved" — it gets replaced either way.

## Gotchas

- No `tsconfig.json` — Bun uses its built-in TypeScript support with defaults.
- No lint, typecheck, or format scripts configured.
