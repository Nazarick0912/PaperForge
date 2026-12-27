# PaperForge development setup

## 1. Prerequisites

Use Node.js `>=24.22.3 <25` and pnpm `11.29.0`. The repository pins Node.js `24.22.3` in [`.node-version`](../../.node-version) and pnpm in [`package.json`](../../package.json).

PDF export needs an installed Chromium-based browser. The backend searches standard Chrome and Edge locations on Windows and common Chrome, Edge, and Chromium paths on Linux. Set `PDF_BROWSER_PATH` to an absolute executable path to override detection.

## 2. Installation

Run from the repository root.

```bash
pnpm install --frozen-lockfile
```

Use the root lockfile for all three workspaces. Preserve the package-manager build policy in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml).

## 3. Running PaperForge

| Mode                    | Commands                                 | Address                                                        |
| ----------------------- | ---------------------------------------- | -------------------------------------------------------------- |
| Integrated development  | `pnpm dev`                               | App at `http://127.0.0.1:5173`, API at `http://127.0.0.1:3000` |
| Compiled integrated app | `pnpm build` then `pnpm start`           | App and API at `http://127.0.0.1:3000`                         |
| Compiled API only       | `pnpm build:api` then `pnpm start:api`   | API at `http://127.0.0.1:3000`                                 |
| Frontend build preview  | `pnpm build:web` then `pnpm preview:web` | App at `http://127.0.0.1:4173`. Start the API separately.      |

`pnpm dev` builds the shared package before starting the shared TypeScript watcher, the API supervisor, and Vite. After the first successful startup, the API supervisor restarts the backend as valid edits are saved. Use `pnpm dev:shared`, `pnpm dev:api`, or `pnpm dev:web` to run workspaces separately. The last two build shared contracts once. Run the shared watcher alongside them if you edit shared contracts.

`pnpm start` serves `apps/web/dist` and the API from a single origin. It sets `NODE_ENV=production` and disables the dev echo endpoint. Build again after edits before restarting the compiled app.

Open the app and sign in. Use the dashboard (`/`), Source Library (`/sources`), or a studio at `/exams`, `/quizzes`, or `/slides`. Use Source Library to upload PDF, DOCX, or PPTX, inspect extraction and readiness, and choose evidence for generation. From the studios, export exam or quiz PDFs, supported quizzes as Moodle XML, and slide decks as PPTX. [Source Library guide](./source-library.md)

## 4. Loopback binding and ports

Use `127.0.0.1` in the browser. The API accepts only that host, and the Vite development and preview servers use fixed ports. Both Vite modes proxy `/api` to `127.0.0.1:3000`. If you change the API port, update the proxy target in [`apps/web/vite.config.ts`](../../apps/web/vite.config.ts).

## 5. Environment configuration

Copy [`apps/api/.env.example`](../../apps/api/.env.example) to the gitignored `apps/api/.env` to customize the backend. Process environment variables take precedence over that file, followed by validated defaults. Integrated startup always sets `NODE_ENV=production`.

| Variable                            | Default       | Purpose                                                                                                            |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `HOST`                              | `127.0.0.1`   | API bind address. The API rejects other values.                                                                    |
| `PORT`                              | `3000`        | API port from 1 to 65535.                                                                                          |
| `NODE_ENV`                          | `development` | One of `development`, `test`, or `production`. Controls development features and routes.                           |
| `DATA_DIR`                          | `.data`       | Private storage, relative to the repository root. Set a subdirectory such as `.data/sandbox` for a disposable run. |
| `PAPERFORGE_DEV_STARTUP_TIMEOUT_MS` | `15000`       | API supervisor readiness timeout in milliseconds. Set it in the shell for a dev run.                               |

Startup applies SQLite migrations through v16. The selected data directory holds `paperforge.sqlite`, uploaded originals, retained visuals, and private artifacts. Keep SQLite companion files with the database. [Local storage](../architecture/decisions/0008-local-persistence.md)

### Accounts

Development seeds these accounts and offers them as sign-in quick fills.

| Account  | Email                       | Password        | Override variables                                                  |
| -------- | --------------------------- | --------------- | ------------------------------------------------------------------- |
| Admin    | `admin@paperforge.local`    | `AdminPass123!` | `PAPERFORGE_ADMIN_EMAIL`, `PAPERFORGE_ADMIN_PASSWORD`               |
| Educator | `educator@paperforge.local` | `Educator123!`  | `PAPERFORGE_DEV_EDUCATOR_EMAIL`, `PAPERFORGE_DEV_EDUCATOR_PASSWORD` |

For a fresh production database, set `PAPERFORGE_ADMIN_EMAIL` and `PAPERFORGE_ADMIN_PASSWORD` before `pnpm start`. Use an 8 to 128 character password. A database with an active administrator can start without those settings on subsequent runs.

In production, changing `PAPERFORGE_ADMIN_PASSWORD` leaves an existing administrator's password in place unless the account is locked or still uses a published development password.

Keep separate data directories for development and production. Production startup checks administrator accounts and the default development account addresses for published development passwords. It replaces a matching password with the configured password for that account, or locks the account if no replacement was supplied. Either change ends existing sessions. Explicitly configuring the matching published password skips that cleanup. [Accounts and ownership](../architecture/decisions/0011-local-accounts-and-ownership.md)

### Provider settings

The defaults are `AI_PROVIDER=mock` and `PAPERFORGE_VISION_MODE=native-only`. They require no provider credentials. Set `AI_PROVIDER=openai-compatible` and configure the model server for exam, quiz, blueprint, or slide generation. Set `PAPERFORGE_VISION_MODE=openai-compatible` separately if you want visual reading. [OpenAI-compatible models](./openai-compatible-models.md)

Gemini visual extraction and the Gemini pilots for exam generation and blueprint extraction have separate settings and authorization requirements. The API keeps Gemini slide generation and refinement disabled at startup even when the funded or Free Tier slide flag is set. Use an OpenAI-compatible model server for live slide generation and refinement. [PDF ingestion](./pdf-ingestion.md) · [Exam pilot](./educational-gemini-pilot.md) · [Blueprint pilot](./blueprint-gemini-pilot.md) · [Slide provider settings](../modules/04-slide-generator.md#provider-selection-and-diagnostics)

## 6. Verification commands

| Command             | What it checks                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `pnpm check`        | Runs format check, lint, type checks, tests, and the build. Stops at the first failure.     |
| `pnpm format:check` | Checks formatting. Use `pnpm format` to apply it.                                           |
| `pnpm lint`         | Checks authored JavaScript and TypeScript, React Hooks rules, and static import boundaries. |
| `pnpm typecheck`    | Builds shared contracts and runs API and web type checks.                                   |
| `pnpm test`         | Builds shared contracts and runs all workspace tests.                                       |
| `pnpm test:watch`   | Builds shared contracts and runs workspace test watchers.                                   |
| `pnpm build`        | Builds shared, API, and web in dependency order.                                            |

Use `pnpm test:shared`, `pnpm test:api`, or `pnpm test:web` for focused suites. Each also has a `:watch` variant. The root manifest lists the workspace-specific type check and build scripts. [Root manifest](../../package.json)

### Continuous integration

GitHub Actions runs on pushes to `main`, pull requests, and manual dispatches. Ubuntu and Windows each run parallel jobs for **Format and lint**, **Build and verify**, **Shared and web tests**, and sharded **API tests**. Each job installs from the frozen lockfile. The build job type-checks each workspace and runs the compiled verifiers. The **Verify** check for each OS requires every job for that OS to pass. [CI workflow](../../.github/workflows/ci.yml) · [Verify workflow](../../.github/workflows/verify.yml)

## 7. Stopping local servers

Press **Ctrl+C** in the terminal running the server. The API closes its HTTP listener on shutdown. On Windows, the interrupted development wrapper can report a nonzero exit code.

## 8. Troubleshooting

- **Port in use.** Check what owns port `3000`, `5173`, or `4173` with `netstat -ano` on Windows or `lsof -i :3000` on macOS or Linux. Stop your PaperForge process with **Ctrl+C**.
- **Missing frontend build.** Run `pnpm build` before `pnpm start`.
- **Missing shared exports.** Run `pnpm build:shared` to refresh the compiled shared package.
- **Invalid environment.** Check both the shell and `apps/api/.env` against the variable rules above.
- **API readiness timeout.** Temporarily raise `PAPERFORGE_DEV_STARTUP_TIMEOUT_MS` in the shell while diagnosing the slow startup.
- **PDF export fails to find a browser.** Install Chromium, Chrome, or Edge, or set `PDF_BROWSER_PATH` to the executable's absolute path.
- **Native PDF extraction cleanup is unconfirmed.** The extractor refuses further work until cleanup is confirmed. Stop the API. Verify that its extraction worker has exited before restarting. If you cannot establish process ownership or termination, restart the host first.
