import { access, readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);

async function fail(message) {
  console.error(`Build verification failed: ${message}`);
  process.exitCode = 1;
}

const packageJson = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

const runtimeDependencies = packageJson.dependencies ?? {};
if (Object.keys(runtimeDependencies).length > 0) {
  await fail("package.json must not declare runtime dependencies");
}

if (packageJson.type !== "module") {
  await fail('package.json must declare "type": "module"');
}

try {
  const built = await import(new URL("dist/index.js", root).href);
  if (built.VERSION !== packageJson.version) {
    await fail(
      `dist/index.js exports VERSION "${String(built.VERSION)}" but package.json version is "${packageJson.version}"`,
    );
  }
} catch (error) {
  await fail(
    `could not import dist/index.js to verify VERSION: ${error instanceof Error ? error.message : String(error)}`,
  );
}

const requiredFiles = [
  "dist/index.js",
  "dist/index.d.ts",
  "dist/index.js.map",
  "dist/index.d.ts.map",
];
for (const file of requiredFiles) {
  try {
    await access(new URL(file, root));
  } catch {
    await fail(`expected build artifact ${file} is missing`);
  }
}

if (!process.exitCode) {
  console.log(
    "Build verification passed: zero runtime dependencies, ESM and declarations present.",
  );
}
