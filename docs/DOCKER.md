# Docker

- [Grants TUI](#grants-tui)
  - [Interactive mode](#interactive-mode)
  - [Non-interactive mode](#non-interactive-mode)
  - [Adding new addon services](#adding-new-addon-services)
  - [Adding new local-image overrides](#adding-new-local-image-overrides)
  - [Local form-definition overrides](#local-form-definition-overrides)
- [Development Image](#development-image)
- [Production Image](#production-image)
- [Docker Compose](#docker-compose)
- [Tailscale phone testing](#tailscale-phone-testing)
- [GAS Compose (`compose.gas.yml`)](#gas-compose-composegasyml)
- [Scoring Compose (`compose.scoring.yml`)](#scoring-compose-composescoringyml)
- [High-Availability (HA) Local Proxy](#high-availability-ha-local-proxy)
- [Debugging with Docker](#debugging-with-docker)

## Grants TUI

`tools/grants-tui.js` provides Grants TUI — Grants Platform Toolkit, an interactive terminal interface for managing the local stack, running checks and journeys, and inspecting audit output. It's registered as the `gt` bin entry in `package.json`. Run `npm link` once to make `gt` available globally; after that you can run `gt` from anywhere inside the repo.

`package.json` also registers a second `gtx` bin entry pointing at the same script. It's a fallback alias: `gt` is a common command name (notably the [Graphite](https://graphite.dev/) `gt` CLI), so if `gt` clashes with another tool already on your `PATH`, run `gtx` instead — it's the exact same command.

Run `npm link` in the checkout that owns your local stack. From any directory inside one of its Git worktrees, `gt up` builds `grants-ui` from that worktree, mounts its `src` for live edits, and prepares and mounts its `compose/config-broker-local` for the config broker. The linked checkout still supplies the Compose project, addons and saved settings. From outside the repository, the linked checkout is also the build target. Use `gt up --dry-run` to see the target path.

To switch a running stack, change directory to another worktree and run `gt restart grants-ui`. The switch publishes that worktree’s grant configs, including changed local allowlists, and reapplies the saved form-definition selection without deleting applications. If publication fails, rerun the same command; a running broker alone does not mean the switch finished. `gt refresh-examples` still publishes only examples. In the TUI, choose **worktree**: while `grants-ui` is running, the TUI restarts it from the picked worktree, as `restart → grants-ui` would, unless the UI and broker have already switched to it. If the switch fails, pick the same worktree again to retry; this also restarts a `grants-ui` the failed switch left stopped, as long as the rest of the stack is running. While the stack is down, picking changes nothing until the next **up**, which uses the picked worktree. With HA on, the restart keeps the saved `grants-ui` replica count. The picker applies for that TUI session.

The runtime status line shows `Worktree: <directory>` for the running `grants-ui` container, so it changes as soon as the UI is recreated, before broker publication finishes. Pick the worktree again if the switch reports a failure.

Compose always reads the linked checkout's `.env`, whichever worktree `grants-ui` builds from, so a switch keeps the stack's project name and shared credentials. Put Compose variables such as `LAND_MAPS_API_KEY` there. When you pick a worktree without a `.env` and the linked checkout has one, the TUI offers to copy it for tools run inside the worktree: **yes**, **no**, or **always**, which copies it into every worktree picked later without asking. **esc** cancels the pick and keeps the current worktree. The copy never overwrites an existing `.env`.

**Checks** (including **format**) use the selected worktree immediately; restarting the UI is not necessary. **Journey** uses the worktree behind the running UI for its journey list, sign-in options, steps and Playwright driver. To run a journey added in another worktree, restart `grants-ui` from that worktree first.

In a fresh worktree, run `npm ci --prefix acceptance` there before starting a journey. `gt journey` can install Chromium, but it needs that worktree’s Playwright package to launch the driver.

If an older version started a separate Compose project in a worktree, bring that project down from its original checkout before the first shared `gt up`. Both projects use the same host ports.

### Interactive mode

Running `gt` with no arguments opens a menu-driven interface where you can toggle addon services (Land Grants, GAS, Scoring, HA proxy, Tailscale), set a replica scale, choose which `defradigital/*` images to replace with a locally-built `<service>:local` image, and toggle [local form-definition overrides](#local-form-definition-overrides). Selections are persisted in `.grants-ui-cli-state.json` (git-ignored) so the next run pre-selects the same options.

The `tools` menu's `tailscale & sharing` action enables or disables [Tailscale phone testing](#tailscale-phone-testing).
When the stack is running, it applies the change immediately. Before startup, it saves the selection for the `up` menu.

The `local` menu holds both the per-service local-image toggles and the local form definitions override toggle. When the stack is already running, changes apply immediately (services restart with `--no-deps`, overrides are (un)published in place); otherwise they take effect on the next `up`.

```
↑ ↓     navigate
space   toggle selection
a       select / deselect all in current list
g       set the mocked GAS status (only when GAS runs on mockserver)
enter   confirm
esc     go back / quit
```

The main menu status line collapses the always-on `compose.infra` + `compose.grants-ui` services into a single **Core** entry, with any addons listed after it. When GAS is served by the mockserver, the current mocked application status is shown in yellow. Press `g` to select a new status and `enter` to apply it — `gt` reads and writes it directly against the mockserver expectation (the same one the `gas-status:get` / `gas-status:set` npm scripts target).

### Local themes

Grants TUI automatically loads `.grants-ui-cli-theme.json` from the repository root.
This file is git-ignored: send the JSON file to another developer and have them
save it at the same location to use the same theme. Restart `gt` after editing it.
Without a local file, the standard appearance is used.

To keep several themes, store them in the ignored `.grants-ui-cli-themes/` folder,
or anywhere outside the checkout, and select one with `GT_THEME`:

```bash
GT_THEME=.grants-ui-cli-themes/personal.json gt
GT_THEME="$HOME/themes/personal.json" gt
GT_THEME=default gt                # bypass the local file
```

Relative paths are resolved from the repository root, including when `gt` is run
from a subdirectory. `GT_THEME` selects a file rather than a built-in theme name.
Missing, empty or unreadable files, malformed JSON and invalid settings silently
use the complete default theme. This also applies to a file selected by `GT_THEME`.

Theme files contain JSON data only. Settings are optional and merge with the
defaults in [`theme.js`](../tools/grants-tui/theme.js). For example:

```json
{
  "version": 1,
  "colours": {
    "accent": "orange",
    "menuItem": "orange",
    "menuSelected": "gold",
    "local": "orange",
    "localMuted": "dim orange"
  },
  "symbols": { "arrow": ">", "caret": "|" },
  "items": {
    "reset": { "arrow": "!", "colour": "red", "restingColour": "yellow" }
  }
}
```

| Setting    | Themeable elements                                                                                                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`    | Complete plain title on Windows (defaults to “Grants TUI”)                                                                                                                                            |
| `subtitle` | Caption below the large header                                                                                                                                                                        |
| `wordmark` | Three strings for the complete large header, including “GRANTS TUI”; no text is prepended                                                                                                             |
| `logo`     | Three strings for the logo or pictogram to the left of the header                                                                                                                                     |
| `colours`  | `accent`, `header`, `logo`, `heading`, `text`, `menuItem`, `menuSelected`, `local`, `localMuted`, `muted`, `border`, `selected`, `success`, `warning`, `error`, `secondary`, `secondaryMuted`, `link` |
| `symbols`  | `arrow`, `selected`, `unselected`, `caret`, `border`, `mask`                                                                                                                                          |
| `items`    | Menu item keys mapped to optional `arrow`, active `colour` and `restingColour` overrides                                                                                                              |

`heading` colours menu and prompt titles, including “What do you want to do?”.

`items.reset.arrow` also supplies the selection marker for every choice in the
reset confirmation menu. If omitted, those choices use the default `symbols.arrow`.

`menuItem` controls resting menu labels; `menuSelected` controls the keyboard-focused
label and marker in menus, toggle menus and preset lists. `selected` colours the
checked toggle marker and checked labels when they do not have keyboard focus.
Every omitted colour uses its own built-in default, independently of other colour
overrides. For example, omitting `colours.logo` keeps the default magenta logo,
even when `accent` is orange.

`local` controls local/refresh menu items, local override descriptions, the runtime
Local badge and override success messages. `localMuted` controls the resting refresh
label. Their defaults are magenta and dim magenta. Item overrides and explicit
action colours take precedence; disabled items remain muted.

Colours accept readable names: `default` (terminal colour), `black`, `red`, `green`,
`yellow`, `blue`, `magenta` / `purple`, `cyan`, `white`, `grey` / `gray`, `orange`,
`pink`, `gold`, `lime`, `teal` and `dim`. Prefix a colour with `dim ` for a muted
shade, such as `dim orange` or `dim #ff8700`; the older `dim-magenta` spelling also
works. Names ignore case and surrounding spaces. A `#rrggbb` string or an integer
from 0 to 255 is also supported. `orange` keeps the same shade as palette index 208.
Status colours also apply to command output.

Text must be single-line and contain no terminal control characters. The border
symbol must occupy one terminal column; menu markers may be wider and are padded
to keep labels aligned.

Colours respect `NO_COLOR`, `TERM=dumb` and non-TTY output. Windows keeps ASCII
selection markers, input symbols and borders, and a plain header for console
compatibility.

### Non-interactive mode

Example grant configs are checked in under
[`compose/config-broker/example-grants`](../compose/config-broker/example-grants/README.md).
Edit them directly and use **refresh example grants** in `gt`, or
`gt refresh-examples`, to publish changes to a running stack. Technical versions
are generated automatically; no external example repo or manual version bump is
needed. Add `--reset-applications` only when you want to clear the examples'
saved application state, locks and submissions in Grants UI Backend.

```bash
# Start the stack (optionally with addons)
gt up
gt up --gas                        # include GAS (fg-gas-backend + floci)
gt up --land-grants                # include Land Grants API + Postgres
gt up --scoring                    # include Grants Scoring API
gt up --gas --land-grants --scoring --ha  # service addons + HA proxy
gt up --ha --scale 2               # run 2 replicas of grants-ui / grants-ui-backend (requires --ha)
gt up --tailscale                  # start with HTTPS tailnet URLs and configure Serve
gt tailscale on                    # switch the running stack to Tailscale
gt tailscale off                   # restore localhost and remove the Serve proxies
gt share create                    # copy a one-use external Tailscale invitation
gt share list                      # show gt-created shares (without invite URLs)
gt share revoke <share-id>         # revoke one share
gt share revoke-all                # revoke every gt-created share
gt up --local-grants-ui-backend    # use locally-built grants-ui-backend:local
gt up --scoring --local-grants-scoring-api  # use grants-scoring-api:local

# Stop the stack (uses saved state automatically)
gt down

# Restart grants-ui in debug mode (detached, inspector on port 9229)
gt debug

# Full teardown including volumes
gt reset

gt --help
gt --version
```

In the interactive **local** menu, services without a local image can also be selected when a sibling checkout named after the service contains a root `Dockerfile` (for example, `../grants-ui-backend/Dockerfile`). These rows show **build from ../<repo-name> on apply**. Applying the selection runs `docker build -t <repo-name>:local .` in each selected checkout before saving and enabling the overrides. Existing images are reused. If a build fails or is cancelled, selections are not saved; press `l` to inspect the build output.

With local images or form-definition overrides enabled, **refresh overrides** appears in the main menu and is available while the stack is running. It rebuilds every enabled local service image from its sibling checkout, recreates the matching running services, then re-applies the enabled form-definition overrides. Every enabled image needs a sibling checkout with a root `Dockerfile` to rebuild. A failed or cancelled build stops the refresh before any services are restarted; press `l` for output.

For local image overrides, `gt` reads the image's platform from the active Docker engine and passes it to Compose. An image built for a different CPU architecture requires emulation. For Linux containers on macOS, Linux, Windows, or WSL, prefer images built for the Docker engine's native architecture. To replace an imported image, check the engine and image platforms, then rebuild the `:local` tag from its sibling checkout.

```sh
docker info --format '{{.OSType}}/{{.Architecture}}'
docker image inspect --format '{{.Os}}/{{.Architecture}}' fcp-defra-id-stub:local
docker build --platform linux/arm64 -t fcp-defra-id-stub:local ../fcp-defra-id-stub
```

The build example targets an ARM64 Docker engine (`arm64` or `aarch64`). For an x86-64 engine (`amd64` or `x86_64`), use `linux/amd64`.

### Adding new addon services

Append an entry to the `ADDONS` array in `tools/grants-tui/constants.js`. Each entry needs a `key`, `label`, `description`, and `composeFile`.

### Adding new local-image overrides

Append an entry to the `LOCAL_SERVICES` array in `tools/grants-tui/constants.js` with `key`, `composeService`, and `image`.
For a service that requires an addon, set `addon` to its addon key so a saved local-image selection only applies when that addon is included.

### Local form-definition overrides

Edit and test a grant's **form definition** locally before pushing it to the config repo, then pick which grants to override from the per-grant checklist in the `gt` `local` menu. Overrides are discovered from two places:

- **In-repo folder** — drop the definition into `compose/config-broker/local-form-definitions/`, mirroring the config-repo layout `<grant>/<service>/<file>` (e.g. `woodland/grants-ui/woodland.yaml`). Listed with source `local-form-definitions`.
- **Sibling config repos** — check out a `grants-config-*` repo **next to** grants-ui (e.g. `../grants-config-grasslands`); its `configurations/<grant>/grants-ui/<file>.yaml` is picked up automatically and listed with source `grants-config-<name>`. Edit "the real form definition" in that repo — with full git diffs/history — and pull it straight into grants-ui without copying anything. Point `GRANTS_UI_SIBLING_CONFIG_DIR` elsewhere if your checkouts don't sit beside grants-ui.

Each override is a separate row showing its grant, source and base version. A grant can only have one active source at a time — if both a folder and a sibling override exist for it and you tick both, the folder one wins and the other is skipped with a warning.

- **Version bump** — a changed override gets a new local patch version rather than replacing a version used by saved applications.
- **Enable** — clones the current active `config__form_definitions` document for the grant, overlays your definition, bumps the version and upserts it. Works both before `up` (applied automatically once the stack is healthy) and while the stack is running (applied immediately). The injected definition's `name` is stamped with a ` (local override active)` suffix so an overridden form is obviously distinguishable from the real repo version wherever the name is surfaced.
- **Disable** — un-ticking a grant deletes its bumped document and purges the dependent `state__grant_application_state`, `state__grant_application_locks` and submissions for that version, so the frontend cleanly reverts to the repo version with no orphaned drafts.
- **Refresh** — while any override is active, a `↳ refresh overrides` item appears directly below `local` in the main menu (styled in purple, matching the override status messages). Selecting it re-publishes the selected YAML (folder **or** sibling repo) into Mongo on demand, so while you're actively editing you can pull in the latest changes without toggling anything off and on again. It's disabled with a hint when the containers aren't running (Mongo must be up to refresh), and reports a purple success or red failure status line. It runs the same applier as **Enable** (`runApplyFormDefs('enable')`).
- The `local-form-definitions` folder contents are git-ignored (only its `README.md` is committed); sibling config repos are their own separate checkouts.

The applier (`tools/apply-local-form-defs.mjs`) talks to Mongo through `docker compose exec -T mongodb mongosh`, so it needs no extra dependencies. It can also be run directly — a bare invocation acts on every discovered override, or scope it to specific override ids (`<grant>::local` or `<grant>::grants-config-<name>`) via `GRANTS_UI_FORMDEF_SELECTION`:

```bash
node tools/apply-local-form-defs.mjs enable
node tools/apply-local-form-defs.mjs disable
GRANTS_UI_FORMDEF_SELECTION=grasslands::grants-config-grasslands node tools/apply-local-form-defs.mjs enable
```

## Development Image

Build:

```bash
docker build --target development --no-cache --tag grants-ui:development .
```

Run:

```bash
docker run -p 3000:3000 grants-ui:development
```

## Production Image

Build:

```bash
docker build --no-cache --tag grants-ui .
```

Run:

```bash
docker run -p 3000:3000 grants-ui
```

## Docker Compose

A local environment with:

- Redis
- MongoDB
- Floci, providing local AWS service emulation (SQS/SNS/S3) in place of LocalStack
- FCP Defra ID Stub
- Grants UI DAL Stub, providing a stub for the Consolidated View (DAL) API
- This service
- Grants UI Backend
- Grants Config Broker, serving form-definition config to Grants UI Backend
- MockServer, providing a stub for [fg-gas-backend](http://github.com/DEFRA/fg-gas-backend)

The recommended way to start the stack is via the [Grants TUI](#grants-tui), which handles addon selection and local-image overrides interactively. For a plain start from the CLI:

```bash
gt up
```

And optionally:

- **GAS** (Grants Application Service) via `compose.gas.yml` — see [GAS Compose](#gas-compose-composegasyml)

```bash
docker compose -f compose.infra.yml -f compose.grants-ui.yml -f compose.gas.yml up -d
```

- **Land Grants API and Postgres** via `compose.land-grants.yml`

```bash
npm run docker:landgrants:up
```

Note: The Land Grants Postgres image contains preseeded data that enables immediate local development and testing
and is kept up-to-date automatically with changes to the [land-grants-api](http://github.com/DEFRA/land-grants-api) repo.

If you require local data or newer data not yet merged, you can use the compose scripts in the [land-grants-api](http://github.com/DEFRA/land-grants-api) repository to seed the database.

Once that repository is cloned locally, `compose.migrations.yml` provides `database-up` and `database-down` services to run migrations against the Postgres database.

Convenient npm scripts have been added in that repository for this workflow:

```bash
# Apply migrations to the grants-ui database
npm run docker:migrate:ext:up

# Roll back all migrations to the base tag v0.0.0
npm run docker:migrate:ext:down
```

## Tailscale phone testing

`compose.tailscale.yml` overrides the browser-facing app and Defra ID stub URLs for
testing from another device on your Tailscale network.
Install [Tailscale](https://tailscale.com/download) on the host and remote device,
install the `tailscale` CLI on the host, and connect Tailscale on both devices.
When you enable the addon, `gt` reads this host's `.ts.net` hostname from the CLI;
no Tailscale setting is needed in `.env`.
Enable HTTPS certificates in your tailnet.
If HTTPS needs enabling, Serve prints an approval link in the action output;
follow it and retry.

**DO NOT** enable Tailscale Funnel - this would expose the app to the internet.

Start with Tailscale enabled:

```bash
gt up --tailscale
```

Or run `gt`, choose `up`, and select the Tailscale addon. The `tools` menu's
`tailscale & sharing` action toggles the mode, including while the app is running.
On interactive startup, `gt` disables that action with an install hint if either
the Tailscale service or its CLI is unavailable.

Switch an existing stack without changing other addon selections:

```bash
gt tailscale on
gt tailscale off
```

Open the `https://…ts.net` address shown by `gt` on both devices. The override changes sign-in,
sign-out and the stub's browser endpoints; server-to-server URLs retain their
normal configuration. This setup uses the local Defra ID stub and the standard
published ports. Combining Tailscale with the HA proxy is rejected because that
override removes the required published ports. HTTPS is required because the
app's content security policy upgrades asset requests to HTTPS.

The running status area shows `Tailscale: https://<your-host>.ts.net`.
The status wraps onto additional rows when the terminal is too narrow and
returns to one line when widened.
`gt journey` also uses the running app's Tailscale URL.

Switch back to `http://localhost:3000`, including when Tailscale is disconnected:

```bash
gt tailscale off
# Or start the standard stack without Tailscale:
gt up
```

Switching modes recreates only the Defra ID stub and Grants UI, waiting for the
stub before restarting the UI so its cached sign-in configuration is refreshed.
Other services and form-definition selections are preserved. Sign in again at
the selected address. No `.env` edits are needed between modes.

`gt` manages [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve):
enable creates HTTPS listeners on port 443 forwarding to `127.0.0.1:3000` and
port 8443 forwarding to `127.0.0.1:3007`. Disable restores localhost URLs first,
then runs `tailscale serve --bg --https=<port> off` for each matching listener.
`gt down` and `gt reset` also remove these proxies when the running or saved mode is Tailscale.
Existing identical proxies can be reused; conflicting listeners are left intact
and reported. Other Serve entries are preserved; `gt` never runs `serve reset`.

If Tailscale is already disconnected or its CLI is unavailable, switching off
still restores the app's localhost configuration. A cleanup failure is reported;
run `gt tailscale off` again once the CLI is available to remove any remaining
proxies. `--dry-run` previews commands without changing Docker, Serve or saved selections.

### External Tailscale sharing

Use `gt` → **tools** → **tailscale & sharing** → **share grants-ui** to create a single-use
Tailscale device-share invitation for a tester on another tailnet. The tester
message, containing both the invitation and Grants UI URL, is copied directly
to the clipboard. The TUI footer and the **active shares** menu make every
gt-created share visible and let you revoke each share individually.

The app must be running in Tailscale mode. In the **tailscale & sharing** menu,
choose **enter API key** and paste a short-lived Tailscale Admin API access token.
The prompt masks the token, and `gt` keeps it only for the current session; it is
not saved in the repository, `.grants-ui-cli-state.json`, or action output.

Generate the token in Tailscale Admin Console → **Keys** → **API access tokens**.
Use the shortest practical expiry. `gt` stores only the non-secret Tailscale
invite IDs, so it can revoke its own shares on demand and before `tailscale off`,
`gt down`, or `gt reset`. It does not manage invitations created elsewhere.

Tailscale shares a machine, rather than a single HTTP service. Before using this
feature, a tailnet administrator must add a grant that allows only shared users
to reach this machine's browser endpoints. Use a stable host alias for the
developer machine and preserve the existing grants in the tailnet policy:

`gt` can safely set this up using the same API token used for share invitations.
Generate it from an account allowed to manage the tailnet policy, paste it into
the **enter API key** menu action, then preview the change before applying it:

gt → tools → tailscale & sharing → set up sharing policy

The setup command gets this machine's current Tailscale IPv4 address, adds or
updates only `hosts.grants-ui-dev`, and adds the exact `autogroup:shared` TCP
443/8443 grant if absent. It uses the policy ETag, so it refuses to overwrite a
policy changed after its preview. Tailscale validates the proposed policy and
any existing policy tests before accepting it. The policy API returns canonical
JSON, so an applied setup may reformat the policy and remove comments; all policy
fields are retained. The TUI provides the same action under **tools** → **tailscale &
sharing** → **set up sharing policy**, with a confirmation step.

If the tailnet policy is managed by GitOps or you prefer to retain its comments,
make the equivalent change through that source instead:

```json
{
  "hosts": {
    "grants-ui-dev": "100.x.y.z"
  },
  "grants": [
    {
      "src": ["autogroup:shared"],
      "dst": ["grants-ui-dev"],
      "ip": ["tcp:443", "tcp:8443"]
    }
  ]
}
```

Port `8443` is required by the local Defra ID stub, so external testers follow
the same sign-in flow as local users. Do not use Tailscale Funnel for this.

## GAS Compose (`compose.gas.yml`)

`compose.gas.yml` is an overlay that adds the **Grants Application Service** to the local stack. It is applied automatically when you select the GAS addon via `gt` (or pass `--gas`).

What it provides:

- **`fg-gas-backend`** — the GAS API service (`defradigital/fg-gas-backend:latest`) exposed on port `3102`, connected to MongoDB and Floci.
- **Floci init script** — mounts `compose/floci/gas/20-gas.sh` to provision the required SNS/SQS FIFO queues on startup.
- **Automatic token seeding** — GAS seeds the pre-hashed local Grants UI access token during its own startup, once `mongo-ready` has initialised the MongoDB replica set.
- **`grants-ui` environment** — sets `GAS_API_URL` and `GAS_API_AUTH_TOKEN` on the `grants-ui` container so no manual `.env` changes are needed.

To start the stack with GAS manually (without the TUI):

```bash
docker compose -f compose.infra.yml -f compose.grants-ui.yml -f compose.gas.yml up -d
```

## Scoring Compose (`compose.scoring.yml`)

Select **Scoring** in `gt` or run `gt up --scoring` to add `grants-scoring-api` from `defradigital/grants-scoring-api:latest`. The runtime line shows `Running: Core, Scoring`.

The service uses the stack's MongoDB and Floci on `grants-ui-net`, waits for MongoDB replica-set readiness, and exposes port `3013` to avoid the Grants UI Backend port `3001`. Grants UI waits for its health check and receives `SCORING_SERVICE_URL=http://grants-scoring-api:3013`. Without the overlay, the core Compose configuration continues to use MockServer by default.

To use a locally built `grants-scoring-api:local` image, select it in the **local** menu or run:

```bash
gt up --scoring --local-grants-scoring-api
```

The local image selection is saved and only applies when Scoring is selected. `gt down`, debug, restart, and Tailscale switching preserve the scoring overlay through the existing addon handling. `gt reset` removes its container with the stack and includes its published image in image cleanup.

To start it without `gt`:

```bash
docker compose -f compose.infra.yml -f compose.grants-ui.yml -f compose.scoring.yml up -d
```

## High-Availability (HA) Local Proxy

For local testing behind HTTPS and to simulate an HA entry point, there is an optional Nginx reverse proxy defined in `compose.ha.yml`.

What it provides:

- Scalability of `grants-ui` and `grants-ui-backend` using `docker compose --scale`
- TLS termination using the self-signed certs in `nginx/certs`
- A single HTTPS entry point for the UI at `https://localhost:4000`
- HTTPS access to Grants UI Backend at `https://localhost:4001`
- HTTPS access to the DEFRA ID Stub at `https://localhost:4007`
- HTTPS access to the Grants UI DAL Stub at `https://localhost:4008`
- Environment overrides so the UI talks to the proxy over HTTPS (see `compose.ha.yml` and `nginx/nginx.conf`)

Start the stack with the HA proxy:

```bash
npm run docker:ha:up
```

Stop the HA stack:

```bash
npm run docker:ha:down
```

You can also run the HA stack with the Land Grants API and Postgres via npm scripts:

Start the stack with Land Grants API and the HA proxy:

```bash
npm run docker:landgrants:ha:up
```

Stop the HA stack:

```bash
npm run docker:landgrants:ha:down
```

Notes:

- The proxy container is `grants-ui-proxy` and uses `nginx/nginx.conf`.
- Certificates are mounted from `nginx/certs` (`nginx.crt` and `nginx.key`). Your browser may require trusting the cert the first time you visit `https://localhost:4000`.
- The UI container is configured with `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/nginx.crt` so it trusts the proxy's certificate when calling internal HTTPS endpoints.

## Debugging with Docker

You can run the app in a Docker container with the Node.js inspector enabled and attach your IDE debugger.

1. Start the stack (Redis, MongoDB, etc.):

```bash
npm run docker:up
```

2. Start the UI service in debug mode:

```bash
npm run docker:debug
```

Notes:

- The command stops the running `grants-ui` container in the current Compose project and starts a one-off foreground debug container with the same add-ons.
- Both Docker debug commands publish the inspector at `127.0.0.1:9229` on the host. Node starts immediately and you can attach once the container is up.
- Recreate any containers started with the old Compose configuration to drop their existing port mapping. A normal stack start with the updated configuration leaves the inspector port unpublished.
- For development directly on the host, `npm run dev:debug` uses Node’s default `--inspect` listener at `127.0.0.1:9229`.

Alternatively, use the Grants TUI to restart `grants-ui` in debug mode without leaving the rest of the stack:

```bash
gt debug
```

- This restarts only the `grants-ui` container **detached**.
- Use `gt down` to stop the stack when finished.

Attach your IDE debugger:

- IntelliJ IDEA / WebStorm (Node.js plugin):
  - Run | Edit Configurations... → Add New → Attach to Node.js.
  - Host: `127.0.0.1`, Port: `9229` (do not enable "Reconnect automatically").
  - Click Debug to attach. Breakpoints in `/src` should bind once the app starts.

- VS Code:
  - Run and Debug → create or update `.vscode/launch.json` with an Attach config, for example:

    ```json
    {
      "version": "0.2.0",
      "configurations": [
        {
          "type": "node",
          "request": "attach",
          "name": "Attach to Docker (9229)",
          "address": "127.0.0.1",
          "port": 9229,
          "protocol": "inspector",
          "localRoot": "${workspaceFolder}",
          "remoteRoot": "/home/node"
        }
      ]
    }
    ```

  - Start debugging with that configuration once the container is up.
