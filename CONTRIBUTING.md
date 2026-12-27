# Contribute to Duelsort

Thank you for your interest in improving Duelsort. This guide explains how to set up the project, make a change, test it, and open a pull request. It also covers the release steps for maintainers.

Duelsort follows the [Google developer documentation style guide](https://developers.google.com/style) for code comments, README changes, and other documentation.

## Before you start

You need:

- Git.
- Node.js 22 or later. Local development uses Node.js 26.15.1, as pinned in [`.nvmrc`](.nvmrc).
- npm. The project pins npm 12.2.3 in `package.json`.
- A GitHub account if you plan to open a pull request.

You do not need a paid account, a database, or an API key. The library has zero runtime dependencies.

## Set up your development environment

1. Clone the repository and move into the project directory:

   ```bash
   git clone https://github.com/ryan-fung/duelsort.git
   cd duelsort
   ```

2. Select the pinned Node.js version.

   If you use `fnm`:

   ```bash
   fnm use
   ```

   If you use `nvm`:

   ```bash
   nvm use
   ```

   If you do not use a version manager, install Node.js 26.15.1 LTS from [nodejs.org](https://nodejs.org/) and make sure `node --version` reports `v26.15.1`.

3. Check your tool versions:

   ```bash
   node --version
   npm --version
   ```

   For the pinned setup, the output is `v26.15.1` and `12.2.3`.

4. Install dependencies and build the package:

   ```bash
   npm ci
   ```

   `npm ci` installs the development tools and runs the `prepare` script, which builds `dist/` and checks the package artifacts.

5. Run the test suite once to confirm the setup:

   ```bash
   npm test
   ```

   The suite should pass all tests.

## Common commands

Run these commands from the project root.

| Command | What it does |
| --- | --- |
| `npm test` | Runs the full Vitest suite once. |
| `npx vitest run tests/session.test.ts` | Runs one test file. Replace the path to run another file. |
| `npm run test:watch` | Runs tests in watch mode while you edit. |
| `npm run lint` | Checks lint rules and formatting with Biome. |
| `npm run format` | Applies Biome formatting and safe fixes. |
| `npm run typecheck` | Runs `tsc --noEmit` with strict compiler options. |
| `npm run build` | Builds ESM files and `.d.ts` declarations, then verifies the package. |
| `npm run demo` | Starts the interactive 12-item terminal demo. |
| `npm run conformance:generate` | Rebuilds `conformance/vectors.json` from the engine. |

## Project layout

```text
src/
  index.ts                Public exports and version
  types.ts                Shared types and snapshot schema
  errors.ts               ValidationError
  rng.ts                  Seeded Mulberry32 random number generator
  config.ts               Defaults, validation, presets, and config helpers
  session.ts              RankingSession facade
  rating/                 Bradley-Terry, Elo, and the RatingModel interface
  bucketing/              Bucket prior seeding
  matchmaking/            Matchmaker interface and active matchmaker
  convergence/            Convergence estimator interface and separation estimator
  tiering/                Post-ranking tier assignment
tests/                    Unit, edge-case, conformance, and sanity tests
conformance/vectors.json  Golden scenarios for cross-language ports
examples/cli-demo.ts      Interactive terminal demo
scripts/                  Conformance generator and build verification
.github/workflows/ci.yml  Continuous integration workflow
```

## Report an issue

Use GitHub issues to report a bug or suggest a feature.

1. Search existing issues first so you do not open a duplicate.
2. Choose the **Bug report** or **Feature request** template.
3. Include the Duelsort version, Node.js version, operating system, and the smallest code sample that shows the problem.
4. Describe the result you expected and the result you received.
5. For a larger change, open a feature request before you write code so the approach can be agreed first.

Do not include npm tokens, passwords, private data, or security vulnerabilities in a public issue. For a security concern, contact the maintainer privately through GitHub.

## Make a change

### 1. Start from an up-to-date main branch

Do not commit directly to `main`. Create a feature branch for every change, including documentation changes.

```bash
git switch main
git pull --ff-only
git switch -c feat/short-description
```

Use a branch prefix that matches the change:

| Prefix | Use it for |
| --- | --- |
| `feat/` | New behavior or a new public API. |
| `fix/` | A bug fix. |
| `test/` | Test-only changes. |
| `docs/` | README, CONTRIBUTING, or other documentation. |
| `chore/` | Tooling, dependencies, release setup, or maintenance. |
| `ci/` | GitHub Actions workflow changes. |

### 2. Follow the code rules

Keep these rules in mind while you edit:

- **Use strict TypeScript.** The project enables `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`. Do not use `any` to avoid a type error.
- **Use `.js` extensions in relative imports.** The project uses NodeNext module resolution. For example, import `./rng.js`, not `./rng`.
- **Keep the runtime dependency list empty.** Duelsort must not add runtime `dependencies`.
- **Keep public data plain JSON.** Snapshots, configurations, and events must not contain `Map`, `Set`, functions, or class instances.
- **Never call `Math.random()`.** Use `Rng` or `mulberry32` with a seed so sessions and tests stay deterministic.
- **Keep tie-breaks stable.** Rank sort order, candidate pair order, seeded tie-breaking, event IDs, and seeded sampling must remain deterministic.
- **Throw `ValidationError` for invalid input.** Unknown item IDs, self-comparisons, unknown choices, unknown buckets, duplicate IDs, and invalid snapshots must use this error type.
- **Validate before you mutate.** Methods that change configuration or buckets must fail without leaving partial state.
- **Update tests with behavior changes.** Add a test for every bug fix and every new branch of logic.
- **Update documentation with public API changes.** Update `README.md` and this file when commands, settings, or behavior change.

### 3. Add or update tests

Tests live in `tests/`. The suite covers:

- Rating models, probability calculations, sigma limits, batch refinement, and contradictory cycles.
- Bucket prior seeding and bucket validation.
- Matchmaker scoring, strict mode, cooldowns, repeats, skips, seeded tie-breaks, initial priority order, and large-list behavior.
- Convergence progress, coverage floors, strict bucket boundaries, and tie or skip resolution.
- Tiering strategies, validation, and empty groups.
- Session behavior, undo, reconfigure replay, snapshots, corrupt data, and edge cases.
- Golden conformance scenarios within `1e-6`.
- A fast seeded sanity check with a synthetic voter over 15 items.

Rules for new tests:

- Use fixed seeds. Do not use `Math.random()`, real time, or network calls.
- Keep the sanity test under its 100 ms limit and keep its Kendall tau at or above `0.85`.
- Test the failure path as well as the success path.
- Use `ValidationError` checks for invalid input instead of checking only that a function throws.

### 4. Update conformance vectors only when behavior changes on purpose

`conformance/vectors.json` is a contract for Swift, Python, Rust, and other ports. Do not edit it by hand.

If an intentional change alters ratings, ranks, convergence values, tier groups, or next-pair choices, regenerate the file:

```bash
npm run conformance:generate
npm test
```

Review every changed number before you commit the file. If a change changes the snapshot schema, event format, RNG use, or action behavior, explain the compatibility impact in your pull request.

Documentation-only changes do not need a conformance update.

### 5. Run the checks locally

Run these commands before you commit:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

The build command verifies that `dist/index.js`, `dist/index.d.ts`, and their source maps exist and that `package.json` has no runtime dependencies.

You can run the terminal demo to check the user experience:

```bash
npm run demo
```

## Commit and pull request workflow

### Commit messages

Use Conventional Commits with a short, focused message:

```text
feat: add custom choice weights
fix: keep nextPair stable after snapshot restore
test: cover skipped ties in convergence
docs: clarify install steps
chore(release): prepare 0.2.0
ci: test on Node 22, 24, and 26
```

Keep each commit small and atomic. Do not commit `node_modules/`, `dist/`, logs, or local handoff files.

### Open a pull request

1. Push your branch:

   ```bash
   git push -u origin feat/short-description
   ```

2. Open a pull request against `main` and follow the pull request template. Include:
   - A short summary of the change.
   - The reason for the change.
   - Any design decisions or tradeoffs.
   - The verification commands you ran.
   - The linked issue, if one exists.

   The code owner in `.github/CODEOWNERS` is requested for review automatically.

3. Wait for GitHub Actions to pass all three jobs: Node.js 22, 24, and 26. Each job runs `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`.

4. Fix failures before you ask for review. Do not merge a pull request with failing checks.

5. Resolve all review conversations.

6. After approval and passing checks, squash and merge the pull request. Delete the branch after merge if it is no longer needed.

`main` is protected. A pull request needs one approving review, all required CI checks must pass, conversations must be resolved, and the history must be linear. Squash merge is the only enabled merge method. Repository administrators can bypass review requirements when maintaining the project alone, but they still open a pull request and wait for CI.

Do not commit directly to `main`. This keeps `main` releasable at all times.

## Documentation style

Follow these rules from the Google developer documentation style guide when you edit Markdown or code comments:

- Use sentence case for headings. For example, write `Set up your environment`, not `Set Up Your Environment`.
- Address the reader as `you`. Use active voice and present tense.
- Use short sentences and common words. Explain a term the first time you use it.
- Write `For example,` instead of `e.g.`, and `that is` instead of `i.e.`.
- Avoid `please`, `simply`, `just`, `easy`, and exclamation marks.
- Put code, commands, filenames, and identifiers in code font.
- Add a language tag to every fenced code block, such as `bash` or `ts`.
- Link to related files with relative links, such as `[LICENSE](LICENSE)`.
- Keep paragraphs focused on one idea. Use lists for steps and tables for reference values.
- Do not describe a feature as easy or difficult. Describe what it does.

## Maintainer release checklist

Only maintainers with publish access to the `duelsort` package on npm can publish a release. Publishing requires two-factor authentication with a passkey, security key, or authenticator.

1. Confirm that `main` is green and up to date:

   ```bash
   git switch main
   git pull --ff-only
   npm ci
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```

2. Choose the next version according to semantic versioning. Use `patch` for fixes, `minor` for backward-compatible features or metadata updates, and `major` for breaking changes.

3. Create a release branch and update the version without creating a tag:

   ```bash
   git switch -c chore/release-0.2.1
   npm version patch --no-git-tag-version
   git add package.json package-lock.json src/index.ts
   git commit -m "chore(release): 0.2.1"
   git push -u origin chore/release-0.2.1
   ```

   Update the exported `VERSION` constant in [`src/index.ts`](src/index.ts) to match the new `package.json` version. The test suite and `npm run build` both fail if the two values differ. Adjust the version and branch name for the release you are making.

4. Open a pull request, wait for all checks to pass, and merge it.

5. Update `main`, tag the release, and push the tag:

   ```bash
   git switch main
   git pull --ff-only
   git tag v0.2.1
   git push origin v0.2.1
   ```

6. Preview the package contents:

   ```bash
   npm pack --dry-run
   ```

   Check that the tarball contains only `dist/`, `LICENSE`, `NOTICE`, `README.md`, and `package.json`.

7. Sign in to npm if needed:

   ```bash
   npm login
   npm whoami
   ```

8. Publish the package:

   ```bash
   npm publish
   ```

   npm runs the `prepare` script and asks for two-factor authentication. Open the printed URL in a browser and approve the passkey or security-key prompt. If the release goes to staged publishing instead of going live immediately, approve it at `https://www.npmjs.com/settings/<username>/staged-packages` or run `npm stage list duelsort` and `npm stage approve <stage-id>`. You can also check for staged versions on the package page.

9. Verify the published version:

   ```bash
   npm view duelsort version
   ```

10. Install and import the published package in a clean temporary directory to confirm the release works outside this repository.

You cannot publish the same version twice. If a published release needs a fix, update the version and follow the checklist again.

## License and attribution

By contributing, you agree that your contributions are licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for the full text.

Keep the copyright and attribution notices in [NOTICE](NOTICE) when you redistribute Duelsort or a derived work.
