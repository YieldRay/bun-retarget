import { describe, expect, it } from "bun:test";
import { resolve, join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  bundle,
  isNodeBuiltin,
  getPackageName,
  rewriteNodePrefixes,
  rewriteImportsForDeno,
  rewriteImportsForCdn,
  rewriteImportsForBrowser,
  readDeps,
} from "./index.ts";

// ─── Helpers ───

const FIXTURE_DIR = resolve(import.meta.dir, "../test-fixture");
const FIXTURE_ENTRY = join(FIXTURE_DIR, "src/index.ts");
const FIXTURE_ENV_ENTRY = join(FIXTURE_DIR, "src/env.ts");
const FIXTURE_PKG = join(FIXTURE_DIR, "package.json");

// ─── isNodeBuiltin ───

describe("isNodeBuiltin", () => {
  it("recognises prefixed builtins", () => {
    expect(isNodeBuiltin("node:fs")).toBe(true);
    expect(isNodeBuiltin("node:path")).toBe(true);
    expect(isNodeBuiltin("node:crypto")).toBe(true);
  });

  it("recognises bare builtins", () => {
    expect(isNodeBuiltin("fs")).toBe(true);
    expect(isNodeBuiltin("path")).toBe(true);
    expect(isNodeBuiltin("util")).toBe(true);
  });

  it("recognises deep builtins", () => {
    expect(isNodeBuiltin("fs/promises")).toBe(true);
    expect(isNodeBuiltin("util/types")).toBe(true);
  });

  it("rejects non-builtins", () => {
    expect(isNodeBuiltin("lodash")).toBe(false);
    expect(isNodeBuiltin("react")).toBe(false);
    expect(isNodeBuiltin("@scope/pkg")).toBe(false);
  });
});

// ─── getPackageName ───

describe("getPackageName", () => {
  it("extracts simple package names", () => {
    expect(getPackageName("lodash")).toBe("lodash");
    expect(getPackageName("react")).toBe("react");
  });

  it("extracts package name from deep imports", () => {
    expect(getPackageName("lodash/merge")).toBe("lodash");
    expect(getPackageName("lodash/fp/merge")).toBe("lodash");
  });

  it("handles scoped packages", () => {
    expect(getPackageName("@scope/pkg")).toBe("@scope/pkg");
    expect(getPackageName("@scope/pkg/sub")).toBe("@scope/pkg");
    expect(getPackageName("@types/node")).toBe("@types/node");
  });
});

// ─── rewriteNodePrefixes ───

describe("rewriteNodePrefixes", () => {
  it("adds node: prefix to bare builtins", () => {
    const code = `import { readFileSync } from "fs";\nimport { join } from "path";`;
    const result = rewriteNodePrefixes(code);
    expect(result).toContain(`from "node:fs"`);
    expect(result).toContain(`from "node:path"`);
  });

  it("leaves already-prefixed imports alone", () => {
    const code = `import { join } from "node:path";`;
    const result = rewriteNodePrefixes(code);
    expect(result).toBe(code);
  });

  it("leaves npm packages alone", () => {
    const code = `import { merge } from "lodash-es";`;
    const result = rewriteNodePrefixes(code);
    expect(result).toBe(code);
  });

  it("handles relative imports without rewriting", () => {
    const code = `import { foo } from "./foo.js";`;
    const result = rewriteNodePrefixes(code);
    expect(result).toBe(code);
  });
});

// ─── rewriteImportsForDeno ───

describe("rewriteImportsForDeno", () => {
  const depVersions = new Map([
    ["lodash-es", "^4.17.21"],
    ["@scope/pkg", "^1.0.0"],
  ]);

  it("rewrites bare builtins to node: prefix", () => {
    const code = `import { readFileSync } from "fs";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toContain(`from "node:fs"`);
  });

  it("leaves already-prefixed builtins alone", () => {
    const code = `import { join } from "node:path";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toBe(code);
  });

  it("rewrites npm packages to npm: specifiers with versions", () => {
    const code = `import { merge } from "lodash-es";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toContain(`from "npm:lodash-es@^4.17.21"`);
  });

  it("rewrites scoped packages to npm: specifiers", () => {
    const code = `import { foo } from "@scope/pkg";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toContain(`from "npm:@scope/pkg@^1.0.0"`);
  });

  it("rewrites deep imports preserving subpath", () => {
    const code = `import { merge } from "lodash-es/merge";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toContain(`from "npm:lodash-es@^4.17.21/merge"`);
  });

  it("handles unknown packages without version", () => {
    const code = `import { foo } from "unknown-pkg";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toContain(`from "npm:unknown-pkg"`);
    // No version suffix
    expect(result).not.toContain("@");
  });

  it("does not rewrite relative or absolute paths", () => {
    const code = `import { foo } from "./foo.js";\nimport { bar } from "/abs/bar.js";`;
    const result = rewriteImportsForDeno(code, depVersions);
    expect(result).toBe(code);
  });
});

// ─── rewriteImportsForCdn ───

describe("rewriteImportsForCdn", () => {
  const depVersions = new Map([["lodash-es", "^4.17.21"]]);
  const cdnBase = "https://esm.sh/";

  it("rewrites bare builtins to node: prefix", () => {
    const code = `import { readFileSync } from "fs";`;
    const result = rewriteImportsForCdn(code, depVersions, cdnBase);
    expect(result).toContain(`from "node:fs"`);
  });

  it("rewrites npm packages to CDN URLs with versions", () => {
    const code = `import { merge } from "lodash-es";`;
    const result = rewriteImportsForCdn(code, depVersions, cdnBase);
    expect(result).toContain(`from "https://esm.sh/lodash-es@^4.17.21"`);
  });

  it("uses custom CDN base", () => {
    const code = `import { merge } from "lodash-es";`;
    const result = rewriteImportsForCdn(code, depVersions, "https://unpkg.com/");
    expect(result).toContain(`from "https://unpkg.com/lodash-es@^4.17.21"`);
  });

  it("leaves http imports alone", () => {
    const code = `import { foo } from "https://example.com/foo.js";`;
    const result = rewriteImportsForCdn(code, depVersions, cdnBase);
    expect(result).toBe(code);
  });
});

// ─── rewriteImportsForBrowser ───

describe("rewriteImportsForBrowser", () => {
  const depVersions = new Map([["lodash-es", "^4.17.21"]]);
  const cdnBase = "https://esm.sh/";

  it("rewrites node: builtins to jspm shim URLs", () => {
    const code = `import { join } from "node:path";`;
    const result = rewriteImportsForBrowser(code, depVersions, cdnBase);
    expect(result).toContain(
      `from "https://raw.esm.sh/@jspm/core/nodelibs/browser/path.js"`
    );
  });

  it("rewrites bare builtins to jspm shim URLs", () => {
    const code = `import { readFileSync } from "fs";`;
    const result = rewriteImportsForBrowser(code, depVersions, cdnBase);
    expect(result).toContain(
      `from "https://raw.esm.sh/@jspm/core/nodelibs/browser/fs.js"`
    );
  });

  it("rewrites npm packages to CDN URLs", () => {
    const code = `import { merge } from "lodash-es";`;
    const result = rewriteImportsForBrowser(code, depVersions, cdnBase);
    expect(result).toContain(`from "https://esm.sh/lodash-es@^4.17.21"`);
  });

  it("does not rewrite relative imports", () => {
    const code = `import { foo } from "./foo.js";`;
    const result = rewriteImportsForBrowser(code, depVersions, cdnBase);
    expect(result).toBe(code);
  });
});

// ─── readDeps ───

describe("readDeps", () => {
  it("reads dependencies from fixture package.json", () => {
    const { names, versions } = readDeps(FIXTURE_PKG);
    expect(names).toContain("lodash-es");
    expect(versions.get("lodash-es")).toBe("^4.17.21");
  });

  it("reads devDependencies", () => {
    const { names, versions } = readDeps(FIXTURE_PKG);
    expect(names).toContain("@types/lodash-es");
    expect(versions.get("@types/lodash-es")).toBe("^4.17.12");
  });

  it("returns empty for non-existent file", () => {
    const { names, versions } = readDeps("/tmp/nonexistent-pkg.json");
    expect(names).toEqual([]);
    expect(versions.size).toBe(0);
  });
});

// ─── bundle() integration tests ───

describe("bundle()", () => {
  it("target=bundle inlines everything", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "bundle",
      packageJson: FIXTURE_PKG,
    });

    expect(result.target).toBe("bundle");
    expect(result.code).toBeDefined();
    expect(result.code.length).toBeGreaterThan(0);
    // "bundle" inlines deps, so there should be no bare `from "lodash-es"` import
    expect(result.code).not.toContain(`from "lodash-es"`);
    // Relative import should also be inlined
    expect(result.code).not.toContain(`from "./util`);
  });

  it("target=node externalizes deps as bare specifiers", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
    });

    expect(result.target).toBe("node");
    // lodash-es should remain as a bare import
    expect(result.code).toContain(`from "lodash-es"`);
    // Relative import should be inlined
    expect(result.code).not.toContain(`from "./util`);
  });

  it("target=node with nodePrefix adds node: to builtins", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "node",
      nodePrefix: true,
      packageJson: FIXTURE_PKG,
    });

    // The fixture uses bare `fs` — should be rewritten to `node:fs`
    // `node:path` is already prefixed and should remain
    expect(result.code).toContain(`node:path`);
    expect(result.code).toContain(`node:fs`);
    // Should NOT have bare `"fs"` (without node: prefix) in a from clause
    expect(result.code).not.toMatch(/from ["']fs["']/);
  });

  it("target=deno rewrites to npm: and node: specifiers", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "deno",
      packageJson: FIXTURE_PKG,
    });

    expect(result.target).toBe("deno");
    expect(result.code).toContain("npm:lodash-es@^4.17.21");
    expect(result.code).toContain("node:");
  });

  it("target=cdn rewrites to CDN URLs", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "cdn",
      packageJson: FIXTURE_PKG,
    });

    expect(result.target).toBe("cdn");
    expect(result.code).toContain("https://esm.sh/lodash-es@^4.17.21");
    expect(result.code).toContain("node:");
  });

  it("target=cdn with custom CDN base", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "cdn",
      cdn: "https://unpkg.com/",
      packageJson: FIXTURE_PKG,
    });

    expect(result.code).toContain("https://unpkg.com/lodash-es@^4.17.21");
  });

  it("target=browser rewrites builtins to jspm shims and deps to CDN", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "browser",
      packageJson: FIXTURE_PKG,
    });

    expect(result.target).toBe("browser");
    expect(result.code).toContain("https://esm.sh/lodash-es@^4.17.21");
    expect(result.code).toContain("@jspm/core/nodelibs/browser/");
  });

  it("writes to outfile when specified", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "retarget-test-"));
    const outfile = join(tmpDir, "out.js");

    try {
      const result = await bundle({
        entrypoint: FIXTURE_ENTRY,
        target: "node",
        outfile,
        packageJson: FIXTURE_PKG,
      });

      expect(result.outfile).toBe(outfile);
      // Verify file was actually written
      const written = await Bun.file(outfile).text();
      expect(written).toBe(result.code);
      expect(written.length).toBeGreaterThan(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("throws on invalid entry point", async () => {
    expect(
      bundle({
        entrypoint: "/tmp/nonexistent-entry-1234.ts",
        target: "node",
      })
    ).rejects.toThrow();
  });

  // ─── define ───

  it("define replaces process.env.NODE_ENV", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENV_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
      define: { "process.env.NODE_ENV": '"production"' },
    });

    expect(result.code).toContain("production");
    expect(result.code).not.toContain("process.env.NODE_ENV");
  });

  it("define replaces import.meta.env values", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENV_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
      define: { "import.meta.env.DEBUG": "true" },
    });

    expect(result.code).not.toContain("import.meta.env.DEBUG");
  });

  it("define replaces multiple values at once", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENV_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
      define: {
        "process.env.NODE_ENV": '"staging"',
        "import.meta.env.DEBUG": "false",
      },
    });

    expect(result.code).toContain("staging");
    expect(result.code).not.toContain("process.env.NODE_ENV");
    expect(result.code).not.toContain("import.meta.env.DEBUG");
  });

  it("define overrides Bun's default process.env inlining", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENV_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
      define: { "process.env.NODE_ENV": '"custom_val"' },
    });

    expect(result.code).toContain("custom_val");
    // Should not contain the default inlined value from the test runner env
    expect(result.code).not.toContain('"test"');
  });

  // ─── minify ───

  it("minify produces smaller output", async () => {
    const normal = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
    });
    const minified = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "node",
      packageJson: FIXTURE_PKG,
      minify: true,
    });

    expect(minified.code.length).toBeLessThan(normal.code.length);
  });

  it("minify with deno target still rewrites imports correctly", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "deno",
      packageJson: FIXTURE_PKG,
      minify: true,
    });

    expect(result.code).toContain("npm:lodash-es@^4.17.21");
    expect(result.code).toContain("node:fs");
    expect(result.code).toContain("node:path");
  });

  it("minify with cdn target still rewrites imports correctly", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "cdn",
      packageJson: FIXTURE_PKG,
      minify: true,
    });

    expect(result.code).toContain("https://esm.sh/lodash-es@^4.17.21");
    expect(result.code).toContain("node:fs");
  });

  it("minify with browser target still rewrites imports correctly", async () => {
    const result = await bundle({
      entrypoint: FIXTURE_ENTRY,
      target: "browser",
      packageJson: FIXTURE_PKG,
      minify: true,
    });

    expect(result.code).toContain("https://esm.sh/lodash-es@^4.17.21");
    expect(result.code).toContain("@jspm/core/nodelibs/browser/");
  });
});
