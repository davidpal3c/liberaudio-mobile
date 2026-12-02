import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = join(packageRoot, "src");

const FORBIDDEN_IMPORT =
  /(?:from\s*|require\s*\(\s*|import\s*\(\s*|import\s+)["']((?:react-native|expo|@react-native|@expo)[^"']*)["']/;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

test("the core imports no React Native and no Expo", () => {
  const files = sourceFiles(sourceRoot);
  assert.ok(files.length > 0, "no sources found — the walker is broken");

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const match = FORBIDDEN_IMPORT.exec(source);
    assert.equal(
      match,
      null,
      `${file} imports ${match?.[1] ?? ""} — the core must stay platform-free (AGENT_INIT §4.7)`,
    );
  }
});

test("the core declares no React Native or Expo dependency", () => {
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  assert.deepEqual(manifest.dependencies ?? {}, {}, "core must have no runtime dependencies at all");

  const forbidden = /^(?:react-native|expo|@react-native|@expo)/;
  for (const name of Object.keys(manifest.devDependencies ?? {})) {
    assert.ok(!forbidden.test(name), `core devDependencies include ${name}`);
  }
});
