# Rexo.email admin panel

The web panel a server owner uses to run a Rexo.email mail server: first-run
setup, organisations, domains and their DNS records, mailboxes, aliases, the
mail queue, service health, the audit log, administrators and API tokens.

It is a Next.js app (App Router, TypeScript, Tailwind CSS v4) served under
`/admin`. It holds no data of its own: everything is read from and written to
the Rexo API at `/api/v1` on the same address.

## Requirements

- Node.js 22 or newer
- pnpm 10 (install dependencies from the repository root with `pnpm install`)

## Running it locally

The panel needs an API to talk to. There are two ways to give it one.

**With the mock API** (no other services needed):

```bash
pnpm --filter @rexo/admin mock        # terminal 1: mock API on 127.0.0.1:4010
pnpm --filter @rexo/admin dev:mock    # terminal 2: panel on http://localhost:3100/admin
```

The mock prints the sign-in details when it starts. Start it with
`pnpm --filter @rexo/admin mock -- --fresh` to get an empty server and walk
through first-run setup; it prints the setup token to use.

The mock lives in `mock/server.mjs`. It is for tests and local development
only: it keeps everything in memory, simulates domain verification and DNS
results, and is left out of the Docker image.

**With the real API:**

```bash
REXO_API_PROXY=http://127.0.0.1:4000 pnpm --filter @rexo/admin dev
```

`REXO_API_PROXY` makes the dev server forward `/api/*` to that address, so the
browser sees one origin and the session cookies work as they do in production.

## Commands

Run from the repository root with `pnpm --filter @rexo/admin <command>`.

| Command       | What it does                                                    |
| ------------- | --------------------------------------------------------------- |
| `dev`         | Start the panel with live reload on port 3100                   |
| `dev:mock`    | The same, with `/api/*` forwarded to the mock API               |
| `mock`        | Start the mock API on port 4010                                 |
| `build`       | Build for production (standalone output)                        |
| `start`       | Serve the production build on port 3000                         |
| `lint`        | Check the code with ESLint                                      |
| `typecheck`   | Check types with the TypeScript compiler                        |
| `test`        | Run the unit tests (Vitest)                                     |
| `lock:docker` | Regenerate `pnpm-lock.docker.yaml` after changing dependencies  |

## Configuration

Production needs no configuration. For development, copy `.env.example` to
`.env.local`.

| Variable              | Purpose                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `REXO_API_PROXY`      | Development only. Where the dev server forwards `/api/*`                                      |
| `NEXT_PUBLIC_API_URL` | Optional. Full address of the API for the browser to call directly. Read when the panel is built. The API must then allow this origin with credentials |

## How it is organised

```text
src/
  app/(auth)/        Sign-in and first-run setup (no sidebar)
  app/(console)/     Every signed-in screen, inside the app shell
  components/        Shell, tables, dialogs, forms and the shared panels
  lib/api/           The only code that talks to the API
  lib/               Validation, formatting, permissions, paging, QR codes
mock/                Mock API for tests and local development
```

### Where the API is called

Every request goes through `src/lib/api/`:

- `client.ts` adds cookies and the `X-Rexo-CSRF` header and turns any failure
  into one `ApiError` with a status, a code, a sentence and per-field messages.
- `index.ts` lists every endpoint the panel uses, with its path.
- `types.ts` describes the data. Fields the architecture contract does not
  spell out are marked "assumed".
- `normalise.ts` accepts the likely variants of those loosely specified
  answers and returns one shape.

If the real API differs from what the panel expects, these four files are the
place to correct it. Screens never call `fetch` themselves.

### Sign-in, roles and scope

`components/auth.tsx` asks the API whether the server needs setup and who is
signed in, and sends people to `/setup` or `/login` as needed. A `401` from
any later call ends the session in the panel too.

`lib/permissions.ts` decides which menu items and buttons each role is
offered. That is a convenience only: the API checks every request, and every
screen shows a "you do not have access" state if the API says no.

The organisation switcher in the top bar narrows lists to one organisation.

### Look and feel

`src/app/globals.css` starts with the token block copied unchanged from
`apps/website/src/app/globals.css`, followed by a short section of admin-only
additions. To pick up a change to the shared tokens, copy that file again and
re-append the admin section. Light and dark themes use the same `data-theme`
attribute and `rexo-theme` storage key as the website.

## Tests

```bash
pnpm --filter @rexo/admin test
```

The tests cover the API client (CSRF header, error mapping, query strings,
session expiry), the tolerant readers, paging, validation, formatting and the
role rules. One suite runs the real client against the mock API over HTTP,
including sign-in with a two-step code and first-run setup. That proves the
client and the mock agree; it cannot prove the real API matches.

## Docker

```bash
docker build -t rexo-admin apps/admin
```

The image is built with `apps/admin` as its whole context, runs as the
unprivileged `node` user and listens on port 3000. Because the workspace
lockfile is outside that context, the build installs from
`pnpm-lock.docker.yaml`; run `pnpm --filter @rexo/admin lock:docker` whenever
dependencies change and commit the result.
