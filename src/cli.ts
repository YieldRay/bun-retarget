#!/usr/bin/env bun
import { parseArgs, styleText } from "node:util";
import { bundle, type Target } from "./index.ts";

const VALID_TARGETS = new Set(["bundle", "node", "deno", "cdn", "browser"]);

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    outfile: { type: "string", short: "o" },
    target: { type: "string", short: "t" },
    "node-prefix": { type: "boolean", default: false },
    cdn: { type: "string" },
    "package-json": { type: "string" },
    define: { type: "string", short: "d", multiple: true },
    minify: { type: "boolean", short: "m", default: false },
    help: { type: "boolean", short: "h" },
  },
  strict: true,
  allowPositionals: true,
});

const HELP = `
${styleText("bold", "retarget")} — Bundle TypeScript for a single target

${styleText("bold", "Usage:")}
  retarget ${styleText("cyan", "<entry>")} ${styleText("cyan", "-t node")} [-o out.js]

${styleText("bold", "Arguments:")}
  ${styleText("cyan", "<entry>")}                    Entry point. ${styleText("bold", "Required.")}

${styleText("bold", "Options:")}
  ${styleText("cyan", "-t, --target")} <target>      Target: bundle, node, deno, cdn, or browser. ${styleText("bold", "Required.")}
  ${styleText("cyan", "-o, --outfile")} <path>       Output file path. If omitted, prints to stdout.
      ${styleText("cyan", "--node-prefix")}          Add node: prefix to bare Node builtin imports. Always on for deno/cdn.
      ${styleText("cyan", "--cdn")} <url>            CDN base URL for cdn/browser targets. Default: https://esm.sh/
      ${styleText("cyan", "--package-json")} <path>  Path to package.json. Default: nearest from entry point.
  ${styleText("cyan", "-d, --define")} <k=v>         Compile-time replacement (repeatable). e.g. -d process.env.NODE_ENV='"production"'
  ${styleText("cyan", "-m, --minify")}               Minify the output (whitespace, syntax, identifiers).
  ${styleText("cyan", "-h, --help")}                 Show this help message.

${styleText("bold", "Targets:")}
  ${styleText("green", "bundle")}   — Inline everything into a single file (no external imports)
  ${styleText("green", "node")}     — Bundle your code, externalize all dependencies
  ${styleText("green", "deno")}     — Same as node, but rewrite imports to node:/npm: prefixes
  ${styleText("green", "cdn")}      — Same as node, but rewrite imports to CDN URLs
  ${styleText("green", "browser")}  — Like cdn, but shim Node builtins via jspm for browser use

${styleText("bold", "Examples:")}
  retarget ./src/index.ts -t node                  # stdout
  retarget ./src/index.ts -t node -o dist/index.js # write file
  retarget ./src/index.ts -t cdn                   # esm.sh URLs
  retarget ./src/index.ts -t browser               # browser-ready with shims
  retarget ./src/index.ts -t node -d process.env.NODE_ENV='"production"'
  retarget ./src/index.ts -t deno | deno check -   # pipe
`.trim();

const entrypoint = positionals[0];
if (values.help || !entrypoint) {
  console.log(HELP);
  process.exit(0);
}

// Validate target
const target = values.target as Target | undefined;
if (!target) {
  console.error(styleText("red", "Error: --target (-t) is required. Must be one of: bundle, node, deno, cdn, browser"));
  process.exit(1);
}
if (!VALID_TARGETS.has(target)) {
    console.error(styleText("red", `Error: invalid target "${target}". Must be one of: bundle, node, deno, cdn, browser`));
  process.exit(1);
}

// Parse --define key=value pairs into a Record
let define: Record<string, string> | undefined;
if (values.define?.length) {
  define = {};
  for (const pair of values.define) {
    const eq = pair.indexOf("=");
    if (eq === -1) {
      console.error(styleText("red", `Error: invalid --define "${pair}". Expected key=value format.`));
      process.exit(1);
    }
    define[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
}

try {
  const result = await bundle({
    entrypoint,
    target,
    outfile: values.outfile,
    nodePrefix: values["node-prefix"],
    cdn: values.cdn,
    packageJson: values["package-json"],
    define,
    minify: values.minify,
  });

  if (result.outfile) {
    // File mode: print status to stderr so it doesn't pollute piped output
    console.error(`${styleText("green", "ok")} ${styleText("bold", `[${result.target}]`)} ${styleText("dim", "→")} ${result.outfile}`);
  } else {
    // Stdout mode: print code directly
    process.stdout.write(result.code);
  }
} catch (err) {
  console.error(styleText("red", `fail [${target}]`), (err as Error).message);
  process.exit(1);
}
