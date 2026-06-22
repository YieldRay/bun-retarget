import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { Transpiler, build, type BuildConfig } from "bun";

// ─── Types ───

export type Target = "bundle" | "node" | "deno" | "cdn" | "browser";

export interface BundleOptions extends Pick<BuildConfig, "define"> {
  /** Entry point to bundle */
  entrypoint: string;
  /** Which target to build */
  target: Target;
  /** Output file path. If omitted, the code is returned in-memory only (nothing written to disk). */
  outfile?: string;
  /** Path to package.json for reading deps. Default: nearest package.json from entry point. */
  packageJson?: string;
  /** Add `node:` prefix to bare Node builtin imports. Always true for deno/cdn targets. */
  nodePrefix?: boolean;
  /** CDN base URL for the cdn target. Default: "https://esm.sh/" */
  cdn?: string;
  /** Minify the output. Default: false */
  minify?: boolean;
  /** Override Bun.build options applied to the target */
  buildOptions?: Partial<BuildConfig>;
}

export interface BundleResult {
  target: Target;
  /** The bundled code as a string */
  code: string;
  /** The file path the code was written to, if `outfile` was provided */
  outfile?: string;
}

// ─── Node builtins (derived from the runtime) ───

const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

function isNodeBuiltin(specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;
  if (NODE_BUILTINS.has(specifier)) return true;
  const base = specifier.split("/")[0]!;
  return NODE_BUILTINS.has(base);
}

// ─── Import rewriting ───

/**
 * Get the package name from a bare specifier.
 * Handles scoped packages: "@scope/pkg/foo" → "@scope/pkg"
 * And regular packages: "lodash/merge" → "lodash"
 */
function getPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.slice(0, 2).join("/");
  }
  return specifier.split("/")[0]!;
}

/**
 * Scan import specifiers from bundled JS code using Bun's lexer.
 * Strips shebangs before scanning since Bun.Transpiler({ loader: "js" }) cannot parse them.
 */
function scanImports(code: string) {
  let scannable = code;
  if (code.startsWith("#!")) {
    const eol = code.indexOf("\n");
    scannable = code.slice(eol + 1);
  }
  const transpiler = new Transpiler({ loader: "js" });
  return transpiler.scanImports(scannable);
}

/**
 * Apply a specifier rewrite map to bundled code.
 * Replaces specifiers in `from "..."`, `import("...")`, and `import "..."` forms.
 * Handles both normal and minified output (with or without space after `from`/`import`).
 */
function applyRewrites(code: string, rewrites: Map<string, string>): string {
  if (rewrites.size === 0) return code;

  let result = code;
  for (const [original, rewritten] of rewrites) {
    // from "..." and from"..." (minified)
    result = result.replaceAll(`from "${original}"`, `from "${rewritten}"`);
    result = result.replaceAll(`from '${original}'`, `from '${rewritten}'`);
    result = result.replaceAll(`from"${original}"`, `from"${rewritten}"`);
    result = result.replaceAll(`from'${original}'`, `from'${rewritten}'`);
    // import("...") and import("...")
    result = result.replaceAll(`import("${original}")`, `import("${rewritten}")`);
    result = result.replaceAll(`import('${original}')`, `import('${rewritten}')`);
    // import "..." and import"..."
    result = result.replaceAll(`import "${original}"`, `import "${rewritten}"`);
    result = result.replaceAll(`import '${original}'`, `import '${rewritten}'`);
    result = result.replaceAll(`import"${original}"`, `import"${rewritten}"`);
    result = result.replaceAll(`import'${original}'`, `import'${rewritten}'`);
  }
  return result;
}

/**
 * Add `node:` prefix to bare Node builtin imports (e.g. `"fs"` → `"node:fs"`).
 */
function rewriteNodePrefixes(code: string): string {
  const imports = scanImports(code);
  const rewrites = new Map<string, string>();
  for (const imp of imports) {
    if (rewrites.has(imp.path)) continue;
    if (imp.path.startsWith("node:") || imp.path.startsWith(".") || imp.path.startsWith("/")) continue;
    if (isNodeBuiltin(imp.path)) {
      rewrites.set(imp.path, `node:${imp.path}`);
    }
  }
  return applyRewrites(code, rewrites);
}

/**
 * Rewrite import specifiers for Deno:
 * - Node builtins → `node:` prefix
 * - npm packages → `npm:<pkg>@<version>` with version from package.json
 */
function rewriteImportsForDeno(code: string, depVersions: Map<string, string>): string {
  const imports = scanImports(code);

  const rewrites = new Map<string, string>();
  for (const imp of imports) {
    if (rewrites.has(imp.path)) continue;
    const specifier = imp.path;

    // Already prefixed or relative/absolute — skip
    if (
      specifier.startsWith("node:") ||
      specifier.startsWith("npm:") ||
      specifier.startsWith(".") ||
      specifier.startsWith("/")
    )
      continue;

    // Node builtin
    if (isNodeBuiltin(specifier)) {
      rewrites.set(specifier, `node:${specifier}`);
      continue;
    }

    // npm package
    const pkgName = getPackageName(specifier);
    const version = depVersions.get(pkgName);
    const subpath = specifier.slice(pkgName.length);
    const versionSuffix = version ? `@${version}` : "";
    rewrites.set(specifier, `npm:${pkgName}${versionSuffix}${subpath}`);
  }

  return applyRewrites(code, rewrites);
}

/**
 * Rewrite import specifiers for CDN usage:
 * - Node builtins → `node:` prefix
 * - npm packages → `<cdnBase><pkg>@<version>` URL
 */
function rewriteImportsForCdn(code: string, depVersions: Map<string, string>, cdnBase: string): string {
  const imports = scanImports(code);

  const rewrites = new Map<string, string>();
  for (const imp of imports) {
    if (rewrites.has(imp.path)) continue;
    const specifier = imp.path;

    if (
      specifier.startsWith("node:") ||
      specifier.startsWith("npm:") ||
      specifier.startsWith(".") ||
      specifier.startsWith("/") ||
      specifier.startsWith("http://") ||
      specifier.startsWith("https://")
    )
      continue;

    if (isNodeBuiltin(specifier)) {
      rewrites.set(specifier, `node:${specifier}`);
      continue;
    }

    const pkgName = getPackageName(specifier);
    const version = depVersions.get(pkgName);
    const subpath = specifier.slice(pkgName.length);
    const versionSuffix = version ? `@${version}` : "";
    rewrites.set(specifier, `${cdnBase}${pkgName}${versionSuffix}${subpath}`);
  }

  return applyRewrites(code, rewrites);
}

const NODE_SHIM_BASE = "https://raw.esm.sh/@jspm/core/nodelibs/browser/";

/**
 * Rewrite import specifiers for browser usage:
 * - Node builtins → jspm browser shim URL
 * - npm packages → CDN URL
 */
function rewriteImportsForBrowser(code: string, depVersions: Map<string, string>, cdnBase: string): string {
  const imports = scanImports(code);

  const rewrites = new Map<string, string>();
  for (const imp of imports) {
    if (rewrites.has(imp.path)) continue;
    const specifier = imp.path;

    if (
      specifier.startsWith("npm:") ||
      specifier.startsWith(".") ||
      specifier.startsWith("/") ||
      specifier.startsWith("http://") ||
      specifier.startsWith("https://")
    )
      continue;

    // Node builtin — shim via jspm
    if (specifier.startsWith("node:")) {
      const bare = specifier.slice("node:".length);
      rewrites.set(specifier, `${NODE_SHIM_BASE}${bare}.js`);
      continue;
    }
    if (isNodeBuiltin(specifier)) {
      rewrites.set(specifier, `${NODE_SHIM_BASE}${specifier}.js`);
      continue;
    }

    // npm package → CDN
    const pkgName = getPackageName(specifier);
    const version = depVersions.get(pkgName);
    const subpath = specifier.slice(pkgName.length);
    const versionSuffix = version ? `@${version}` : "";
    rewrites.set(specifier, `${cdnBase}${pkgName}${versionSuffix}${subpath}`);
  }

  return applyRewrites(code, rewrites);
}

// ─── Package.json discovery ───

// TODO: Replace with `import { findPackageJSON } from "node:module"` when Bun supports it.
// See: https://nodejs.org/api/module.html#modulefindpackagejsonspecifier-base
function findPackageJson(startDir: string): string | undefined {
  let dir = resolve(startDir);
  while (true) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

// ─── Read deps from package.json ───

interface PkgInfo {
  names: string[];
  versions: Map<string, string>;
}

function readDeps(packageJsonPath: string): PkgInfo {
  try {
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8"));
    const versions = new Map<string, string>();
    const sections = [pkg.dependencies, pkg.peerDependencies, pkg.devDependencies];
    for (const section of sections) {
      if (!section) continue;
      for (const [name, version] of Object.entries(section)) {
        if (!versions.has(name)) {
          versions.set(name, version as string);
        }
      }
    }
    return { names: [...versions.keys()], versions };
  } catch {
    return { names: [], versions: new Map() };
  }
}

// ─── Core API ───

export async function bundle(options: BundleOptions): Promise<BundleResult> {
  const {
    entrypoint,
    target,
    outfile,
    packageJson,
    nodePrefix,
    cdn = "https://esm.sh/",
    define,
    minify = false,
    buildOptions = {},
  } = options;

  const resolvedPackageJson = packageJson ?? findPackageJson(dirname(resolve(entrypoint)));

  const { names: depNames, versions: depVersions } = resolvedPackageJson
    ? readDeps(resolvedPackageJson)
    : { names: [] as string[], versions: new Map<string, string>() };
  const allExternal = depNames;

  const config: BuildConfig = {
    ...buildOptions,
    entrypoints: [entrypoint],
    target: "node",
    format: "esm",
    minify,
    // "bundle" inlines everything; "node" and "deno" externalize deps
    ...(target === "bundle" ? {} : { external: allExternal }),
    ...(define ? { define } : {}),
  };

  const output = await build(config);

  if (!output.success) {
    const messages = output.logs.map((l) => String(l)).join("\n");
    throw new Error(`Build failed for target "${target}":\n${messages}`);
  }

  // Extract the single output artifact
  let code = await output.outputs[0]!.text();

  // Post-process imports based on target
  if (target === "deno") {
    code = rewriteImportsForDeno(code, depVersions);
  } else if (target === "cdn") {
    code = rewriteImportsForCdn(code, depVersions, cdn);
  } else if (target === "browser") {
    code = rewriteImportsForBrowser(code, depVersions, cdn);
  } else if (nodePrefix) {
    code = rewriteNodePrefixes(code);
  }

  // Write to disk if outfile was specified
  if (outfile) {
    mkdirSync(dirname(outfile), { recursive: true });
    writeFileSync(outfile, code);
  }

  return { target, code, outfile };
}

// Re-export for convenience
export {
  NODE_BUILTINS,
  isNodeBuiltin,
  getPackageName,
  rewriteNodePrefixes,
  rewriteImportsForDeno,
  rewriteImportsForCdn,
  rewriteImportsForBrowser,
  readDeps,
};
