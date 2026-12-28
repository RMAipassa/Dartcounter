# Dartcounter (Web + Realtime Server)

This repo has:

- Socket.io + Node authoritative scoring server (x01)
- Next.js web client (lobby + game UI)

## Run locally

Server (port 3001):

```bash
npm install
npm run dev
```

Web (port 3000):

```bash
npm --prefix web install
npm --prefix web run dev
```

Run both at once:

```bash
npm run dev:all
```

Windows shortcuts:

- Dev: `run-dev.cmd`
- Prod (build + start): `run-prod.cmd` (uses `PORT` env var, default `7777`)

For in-app voice callouts, use local audio files in `web/public/audio/callouts/en/` (or browser TTS fallback).


## Auto-update (Windows)

If you run the app on a Windows PC and want it to auto-update from GitHub (polling every 30 seconds):

Run production:

```bat
scripts\windows\run-prod-with-tunnel.cmd
```

Auto-pull/build/restart loop:

```bat
scripts\windows\run-prod-auto-update.cmd
```

Notes:

- Requires `git` in PATH and an upstream branch configured.
- Uses `git pull --ff-only` and will skip updates if the working tree is dirty.

### Recover admin access through a deployment update

If you control the deployed repository but cannot reach the server machine, sign in to the live Dartcounter site and open **Account → Overview → Admin recovery**. Create a request, then include an `admin-recovery.json` file in the next deployment at the repo root:

```json
{ "requestCode": "<code from the live Dartcounter account>" }
```

Commit this on the branch that the deployment tracks. On restart, Dartcounter grants 24 hours of admin access to the account that created the matching request on that installation. Add `"permanent": true` alongside `requestCode` for access without an expiry. Requests expire after 24 hours and can be used once. Click **Check access** on the live site after the update, then remove `admin-recovery.json` from the repository.

To revoke access granted through recovery, deploy `admin-recovery.json` containing only `{ "revokeUserId": "<Dartcounter account ID>" }`, then remove the file after the deployment applies it. Admin access configured through `ADMIN_USER_IDS` or `ADMIN_EMAILS` is managed separately.

When using the separate web dev server on port 3000, set `NEXT_PUBLIC_SERVER_URL=http://localhost:3001` in `web/.env.local`. Without this setting the client uses the page's origin. See `web/.env.example`.

## Single-process (one port) hosting

The server can also serve the Next.js UI from `web/` on the same port (Socket.io + UI together).

Build everything:

```bash
npm run build:all
```

Start (one port):

```bash
npm start
```

In production, if `NEXT_PUBLIC_SERVER_URL` is not set, the web UI will connect to the same origin automatically.

To try the UI on a phone, use single-port hosting and open `http://<your-PC's-LAN-IP>:<port>` from a phone on the same network. Leave `NEXT_PUBLIC_SERVER_URL` unset for the build so the browser uses that same address for scoring. A phone's `localhost` points to the phone, not your PC.

## Saved matches

X01, Around the Board, and Practice rooms are saved automatically to `data/matches/` on the server. Confirmed turns, rules, players, and the active leg or target survive server restarts and the Windows auto-updater. The game reconnects when the server comes back. **Resume match** and **Resume practice** on Home reopen the last active match or practice session on that browser. You can also use the original room code. Keep the same `data/` directory across deployments.

Saves preserve submitted turns; a turn that was still being entered is not saved until it is submitted.

**My matches** lists open matches and practice sessions belonging to your signed-in account or this browser, including private rooms. Switching rooms keeps your host access. If a match was saved before account-based recovery was added, reopen it while signed in on the original host browser to link it to your account.

Run `npm run test:recovery` after installing the server and web dependencies to test recovery against an isolated server.

## Play with a physical Autodarts board

1. In [Autodarts Desktop or Board Manager](https://docs.autodarts.com/getting-started/detection/autodarts-desktop), calibrate your cameras and start detection. To find the address, sign in at [play.autodarts.com](https://play.autodarts.com) and open **Profile → Devices → Board Manager** (the grid icon on your running board). Copy the address from the Board Manager tab, including the port. If both apps run on the same machine, you can use `http://127.0.0.1:3180`.
2. Sign in to Dartcounter and open **Account → Boards** (`/account#boards`). To play from separate homes, each player opens Dartcounter over HTTPS in Chrome or Edge on their own board's Wi-Fi. Under **Connect from this browser**, paste the local Board Manager address, click **Save on this browser**, then **Test connection**. Allow local network access when prompted. Keep the scoring tab open while playing. The browser keeps the address on that device and sends only scoring events to Dartcounter.
3. Start X01, Around the Board, any Practice mode (Random Checkout, Doubles, Trebles, or X01), or a Daily Checkout date as the signed-in player. Once the game shows **Autodarts connected**, throw your visit and review or correct the captured darts before pulling them. Dartcounter automatically applies the reviewed visit when Board Manager reports that the darts were removed. If your board doesn't report removal, use **Score** (or **Submit visit** in Daily Checkout). Use one live Dartcounter session per physical board.

If the Dartcounter server can reach your board directly, you can use **Connect from the Dartcounter server** instead. This saves the address to your Dartcounter account. The host can approve requests under **Account → Boards → Board requests** by opening Dartcounter via `localhost` or signing in as a server admin. A board saved on the scoring browser takes priority over an account board.

When playing together at one board, the host can select **Use the host’s board** under **Board** in the match lobby before starting. Dartcounter uses that board for every turn. Guests can join with the room code on their own screens or be added to the lineup on the host’s screen.

**Start board**, **Calibrate board**, and **Reset detection** appear above the dart keypad on the scoring page and under **Account → Boards** for a saved Board Manager address. Start detection from Dartcounter when the board is stopped. Remove the darts before calibrating or resetting. Use **Reset detection** if the board stays stuck on takeout. If a visit was already captured, review and submit it manually if needed.

### Autodarts configuration and bridge contract

These settings are for external bridges and mock testing. If you have an existing external bridge, its board ID and credentials are available under **External Autodarts bridge** in **Account → Boards**. An address saved in **Board Manager address** takes precedence.

- Toggle support with `AUTODARTS_ENABLED` (defaults to enabled unless set to `false`).
- Choose adapter mode with `AUTODARTS_MODE` (`MOCK` default, `REAL` uses a bridge).
- Mock controls policy:
  - `AUTODARTS_ALLOW_MOCK_BINDING` (`true`/`false`)
  - `AUTODARTS_ALLOW_MOCK_DARTS` (`true`/`false`)
- Adapter credentials for custom bridges:
  - `AUTODARTS_TOKEN` **or** `AUTODARTS_EMAIL` + `AUTODARTS_PASSWORD`
  - optional `AUTODARTS_API_BASE`, `AUTODARTS_WS_BASE`
- Real adapter bridge inputs:
  - optional `AUTODARTS_BRIDGE_BASE` (default: `http://127.0.0.1:6876`)
  - optional `AUTODARTS_BRIDGE_TOKEN`
  - optional `AUTODARTS_BRIDGE_POLL_MS` (default: `900`)
- Included reference bridge scripts:
  - `npm run dev:bridge`
  - `npm run start:bridge`
  - The included bridge's `REAL` mode uses `BRIDGE_BOARD_URL` (default: `http://127.0.0.1:3180`), `BRIDGE_BOARD_ID` (default: `local-board`), and a private `BRIDGE_BOARD_KEY`. Save that ID and key as the account's bridge board ID and access token.
- Health endpoint: `GET /api/autodarts/status`.
- Socket events:
  - `lobby:autodartsBindDevice` (`hostSecret`, `deviceId`, optional `mockMode` = `MANUAL` | `AUTO`) (MOCK mode only)
  - `lobby:autodartsUnbindDevice` (`hostSecret`) (MOCK mode only)
  - `game:autodartsMockDart` (`segment`, `multiplier`) (host only)
  - `game:autodartsClearPending` (host or controlling player)
- Room snapshots now include `room.autodarts` state and rooms receive `room:autodartsDart` events.
- Incoming autodarts darts are buffered per active player and marked `ready` when:
  - 3 darts are collected, or
  - bust/checkout is reached early, or
  - the local bridge reports takeout for a partial visit.
- Players review the visit before pulling the darts. Takeout applies the reviewed visit; after a board reset, any captured draft can still be scored manually.
- While autodarts is connected, total-mode submissions are blocked; turns must be submitted as per-dart (autodarts + corrections).
- A capture accepts up to three darts and stops on takeout. After a board reset, the next detected dart starts a new capture.
- `REAL` mode expects a local/remote bridge with this contract:
  - `POST /api/session/connect` -> `{ ok: true, sessionId }`
  - `POST /api/session/events` -> `{ ok: true, events }`, where events are `{ id, segment, multiplier }`, `{ id, type: 'TAKEOUT' }`, or `{ id, type: 'RESET' }`
  - `POST /api/session/disconnect` -> `{ ok: true }`
- Mock bridge helper endpoint (for manual tests):
  - `POST /api/session/inject` -> injects a dart for a session
- In `REAL` mode, binding is per-user (account-scoped):
  - each authenticated user saves `autodartsDeviceId` via `POST /api/auth/autodarts`
  - during live play, the server auto-binds the current player's saved board. Daily Checkout uses the signed-in player's board.

Default script behavior:
- `run-dev.cmd`: REAL mode enabled, mock binding/darts allowed.
- Production scripts (`run-prod.cmd`, `scripts/windows/run-prod-with-tunnel.cmd`, `scripts/windows/run-prod-auto-update.ps1`): REAL mode with mock binding/darts disabled.
- These scripts start the Dartcounter app. Run the bridge separately or use `npm run dev:all:bridge` for development.

Real-connection hardening currently included:
- reconnect with backoff on bridge failure
- duplicate event-id filtering
- game-screen warning when current player has no personal autodarts device configured

## Announcer-quality callouts

The game page first tries local callout audio files, then falls back to browser TTS.

- Place files in `web/public/audio/callouts/en/`
- Supported keys are listed in `web/public/audio/callouts/README.txt`
- Generate a high-quality pack with ElevenLabs:

```bash
# required
set ELEVENLABS_API_KEY=your_api_key
set ELEVENLABS_VOICE_ID=your_voice_id

# optional
set CALLOUT_LANGS=en
set ELEVENLABS_MODEL_ID=eleven_multilingual_v2
set ELEVENLABS_OUTPUT_FORMAT=mp3_44100_128

npm run generate:callouts:elevenlabs
```

## Optional darts-caller process

The Windows dev and production launchers install/update the latest Windows release of
[`lbormann/darts-caller`](https://github.com/lbormann/darts-caller) in `tools/darts-caller`.
It is not started unless explicitly enabled.

Set these environment variables on the Windows machine:

```bat
set DARTS_CALLER_AUTO_START=true
set DARTS_CALLER_AUTODARTS_EMAIL=you@example.com
set DARTS_CALLER_AUTODARTS_PASSWORD=your-password
set DARTS_CALLER_AUTODARTS_BOARD_ID=your-board-id
```

Optional settings:

```bat
set DARTS_CALLER_MEDIA_PATH=C:\darts-caller-media
set DARTS_CALLER_EXTRA_ARGS=-CCP 0 -CRL 1
```

The following scripts install/update and conditionally start darts-caller:

- `run-dev.cmd`
- `run-prod.cmd`
- `scripts/windows/run-prod-with-tunnel.cmd`
- `scripts/windows/run-prod-auto-update.ps1`

Setup and launch can also be run separately:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\setup-darts-caller.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\start-darts-caller.ps1
```

Important: the upstream darts-caller follows games on Autodarts using its own account and board configuration. Starting it does not make it consume Dartcounter's custom match events directly.

## Accounts (foundation)

Basic account auth is now available with persistent local storage in `data/auth-store.json`.

- API endpoints:
  - `POST /api/auth/register` (`email`, `password`, optional `displayName`)
  - `POST /api/auth/login` (`email`, `password`, optional `rememberMe`)
  - `POST /api/auth/logout` (`token`)
  - `POST /api/auth/forgot-password` (`email`)
  - `POST /api/auth/reset-password` (`token`, `newPassword`)
  - `GET /api/auth/me` (`Authorization: Bearer <token>`)
  - `POST /api/auth/autodarts-board` (`Authorization: Bearer <token>`, body: `{ boardUrl: string | null }`)
  - `POST /api/auth/autodarts-board/test` (`Authorization: Bearer <token>`, tests the saved address)
  - `POST /api/auth/autodarts` (`Authorization: Bearer <token>`, body: `{ deviceId: string | null }`)
  - `POST /api/auth/autodarts-credentials` (`Authorization: Bearer <token>`, body supports `{ token }` or `{ email, password }`, optional `{ apiBase, wsBase }`, or `{ clear: true }`)
- Web account page: `/account`
- Auth token is stored client-side (`dc_authToken`) and attached to room create/join.
- This is the identity foundation for upcoming per-user autodarts bindings.

### Password reset email (Gmail SMTP)

Password reset is token-based with one-time links (30 minute expiry). Configure SMTP so reset emails can be delivered.

Required env vars:

- `SMTP_HOST` (Gmail: `smtp.gmail.com`)
- `SMTP_PORT` (`587` for STARTTLS, or `465` for SMTPS)
- `SMTP_SECURE` (`false` for `587`, `true` for `465`)
- `SMTP_USER` (sender mailbox, e.g. `dartsruby@gmail.com`)
- `SMTP_PASS` (Gmail App Password)
- `SMTP_FROM` (e.g. `Dartcounter <dartsruby@gmail.com>`)
- `APP_BASE_URL` (public app URL used to build reset links)

Gmail setup steps:

1. Enable 2-Step Verification on the Google account.
2. Create an App Password in Google Account Security.
3. Use that App Password as `SMTP_PASS` (not your normal Gmail password).

Example:

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=dartsruby@gmail.com
SMTP_PASS=REPLACE_WITH_16_CHAR_APP_PASSWORD
SMTP_FROM="Dartcounter <dartsruby@gmail.com>"
APP_BASE_URL=https://your-domain.com
```

If SMTP is not configured and `NODE_ENV` is not production, `POST /api/auth/forgot-password` returns a `devResetToken` for local testing.

## User stats

Match results are now persisted for authenticated users.

- Stored in `data/user-stats.json`
- Captures:
  - all-time cumulative stats
  - last 10 games history
  - global records (most wins, highest checkout, highest score, best avg)
- API endpoints:
  - `GET /api/stats/me` (requires `Authorization: Bearer <token>`)
  - `GET /api/stats/global`
- Web view: **Account → Stats** (`/account#stats`)

**Account → Stats → Practice** shows private history for X01 Practice, Random Checkout, Doubles, and Trebles. It includes all-time totals, the 10 most recent results per mode, and per-target hit rates for Doubles and Trebles. Confirmed visits count even in unfinished legs or runs; undo updates the saved stats. Sign in to record new visits. Earlier Practice sessions were not recorded.

Practice history is stored under `data/practice-stats/` and survives server restarts. It is included in `GET /api/stats/me` without affecting match stats, global records, or friends leaderboards.

On the Practice scoring screen, **Session stats** shows the current session’s confirmed visits. For X01 Practice, expand a leg under **Stats by leg** to see its average, dart count, highest visit and checkout or remaining score. You can open it during play or after completing a run, even as a guest.
