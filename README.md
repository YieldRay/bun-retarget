# bun-retarget

Bundle TypeScript and retarget imports for any runtime or environment.

Requires [Bun](https://bun.sh). Zero dependencies:

```bash
bun i -g https://github.com/yieldray/bun-retarget
retarget ./src/index.ts -h
```

| Target    | Externals                 | Import style                                   |
| --------- | ------------------------- | ---------------------------------------------- |
| `bundle`  | None — everything inlined | N/A                                            |
| `node`    | All `package.json` deps   | `from "lodash"`                                |
| `deno`    | All `package.json` deps   | `from "npm:lodash@^4.17.21"`, `from "node:fs"` |
| `cdn`     | All `package.json` deps   | `from "https://esm.sh/lodash@^4.17.21"`        |
| `browser` | All `package.json` deps   | npm → CDN, Node builtins → jspm browser shims  |

> Note: the browser target, unlike [bun's browser target](https://bun.com/docs/bundler#target), will convert node builtins to shims from [@jspm/core](https://github.com/jspm/jspm-core).

## CLI

```bash
# Print bundled code to stdout
retarget ./src/index.ts -t node

# Write to a file
retarget ./src/index.ts -t node -o dist/index.js

# Deno-compatible output
retarget ./src/index.ts -t deno

# Browser-ready with CDN imports and Node shims
retarget ./src/index.ts -t browser

# Custom CDN base
retarget ./src/index.ts -t cdn --cdn https://unpkg.com/

# Compile-time replacements
retarget ./src/index.ts -t node -d process.env.NODE_ENV='"production"'
retarget ./src/index.ts -t browser -d import.meta.env.MODE='"prod"' -d DEBUG='false'
```

### Options

```
<entry>                   Entry point (positional). Required.
-t, --target <target>     Target: bundle, node, deno, cdn, or browser. Required.
-o, --outfile <path>      Output file path. If omitted, prints to stdout.
    --node-prefix          Add node: prefix to bare Node builtin imports. Always on for deno/cdn.
    --cdn <url>            CDN base URL for cdn/browser targets. Default: https://esm.sh/
    --package-json <path>  Path to package.json. Default: nearest from entry point.
-d, --define <key=value>   Compile-time replacement (repeatable). Value is a JS expression.
-h, --help                 Show this help message.
```

## Programmatic API

```ts
import { bundle } from "bun-retarget";

// In-memory (no file written)
const { code } = await bundle({
  entrypoint: "./src/index.ts",
  target: "node",
});
console.log(code);

// Write to file
const result = await bundle({
  entrypoint: "./src/index.ts",
  target: "browser",
  outfile: "./dist/index.js",
});
```

### `BundleOptions`

```ts
interface BundleOptions {
  entrypoint: string; // entry point to bundle
  target: Target; // "bundle" | "node" | "deno" | "cdn" | "browser"
  outfile?: string; // output file path; omit for in-memory only
  nodePrefix?: boolean; // add node: prefix to bare builtins (always on for deno/cdn)
  cdn?: string; // CDN base URL for cdn/browser targets, default "https://esm.sh/"
  define?: Record<string, string>; // compile-time replacements, e.g. { "process.env.NODE_ENV": '"production"' }
  packageJson?: string; // path to package.json; default: nearest from entry point
  buildOptions?: Partial<BuildConfig>; // extra Bun.build options
}
```

### `BundleResult`

```ts
interface BundleResult {
  target: Target;
  code: string; // the bundled code
  outfile?: string; // file path written to, if outfile was provided
}
```

## How it works

1. Reads `dependencies`, `peerDependencies`, and `devDependencies` from the nearest `package.json`.
2. Bundles your entry point with `Bun.build`, then rewrites import specifiers based on the target:
   - **bundle** — inlines everything, no external imports.
   - **node** — externalizes all deps as bare specifiers.
   - **deno** — externalizes deps with `npm:` prefixes and versions, adds `node:` prefix to builtins.
   - **cdn** — externalizes deps as CDN URLs (default: `https://esm.sh/`), adds `node:` prefix to builtins.
   - **browser** — externalizes deps as CDN URLs, shims Node builtins via `@jspm/core` browser polyfills.
