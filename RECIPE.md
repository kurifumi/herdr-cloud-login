# Cloud Login

A footer mod that shows whether the gcloud and AWS CLI (SSO) logins are still alive, as two small icons with a coloured dot each, so an expired session is noticed before an agent stops to ask for a login. Clicking an icon opens a detail popup with who is logged in, when the token and the session end, and a button that logs in again in the background (the CLI opens the browser). A settings dialog sets the language (EN / JA), the check interval, the dot colours, the environment variables the CLIs get, the CLI paths and the AWS profile. macOS only.

![Cloud Login](preview.png)

## What you see

- **Footer block (about `80px` wide, `28px` high, in a footer row):** `theme.chrome` fill, `1px` top `border`, `8px` horizontal padding, items right-aligned with a `4px` gap, one item per shown service in the order GCP, AWS.
  - **Item:** `6px`/`3px` padding, `4px` radius, `hover` fill, pointer cursor. A `14×14` icon (GCP: Herdr's shipped `icons/gcloud.svg`; AWS: the mod's one-colour `aws.svg`), drawn `muted` (`dim` when the CLI is missing or AWS has no SSO profile), and a `6×6` round dot `5px` to its right.
  - **Dot colours, "Vivid" (default):** logged in `#3ecf6e`, ending soon `#f5c542`, expired `#ff5f56` on dark themes; `#1f9d55`, `#c99a06`, `#d93636` on light themes. **"Follow theme":** `ansi2`, `ansi3`, `blocked`. Checking, unknown, missing and no-profile are `dim` in both.
  - **Tooltip:** `AWS: logged in (until 17:42)` (the estimated session end; `learning…` until known), `GCP: expired`, `GCP: unknown`, `GCP: not installed`, `AWS: no SSO profile`, `GCP: checking…`, and `AWS: waiting for browser…` while a background login runs. Times are `HH:MM` today, else `M/D HH:MM`.
- **Detail popup (`330px` wide, height computed from its rows, opened `6px` above the clicked item, right-aligned to it; `popover` fill, `12px` text):**
  - **Header (`42px`, `14px` left / `8px` right padding, bottom `border`):** the service icon (`16px`, `foreground`), the name (`gcloud` or `AWS`, `13px` semibold), a `24×24` gear button (`gear.svg`, `15px`, tooltip `Settings`) and a `24×24` `✕` close button (both `dim`, `hover` fill, `foreground` on hover).
  - **Body (`14px` horizontal, `8px` vertical padding):** a `30px` state line with an `8px` dot and semibold text (`Logged in`, `Session ends soon`, `Sign in in your browser…` (pulsing), `Logged out` in `blocked`, `Could not check`, `CLI not found`, `No SSO profile found`, `Checking…`). Then `22px` rows, label column `92px` `muted`, value truncated:
    - GCP: `Account`, `Project`.
    - AWS: `Profile`, `SSO session`, `Account` (ID), `Role` (the permission set name, from the assumed-role ARN), `User`.
    - Both: `Logged in at`, and when logged in `Session ends` (`17:42 (est. 8h)` or `Learning (known after it first expires)`) and `Token expiry` (`11:05 (auto-refresh)`), then `Last check`. Rows without a value are left out.
    - On an error, expiry or missing profile with text: a `38px` box (`raised`, `11px`, `muted`) with the first line of the CLI's error.
  - **Footer (`50px`, `14px` padding, top `border`):** `Run in terminal` link at the left (`11px`, `dim`, tooltip `When the browser does not open, or the CLI asks for input`), then right-aligned buttons (`26px` high, `12px` padding, `5px` radius): `Check again` (raised, bordered) and a primary (`solid`) `Log in` / `Log in again` / `Waiting…`. The login controls are hidden when the CLI is missing or AWS has no SSO profile.
- **Settings dialog (`500×680`, `kind: "dialog"`):** title bar `44px` (`Cloud Login settings`, `14px` semibold, `✕`). An optional message bar under it (`raised`, `11.5px`, a `6px` dot in `accent`, or `blocked` for errors, dismiss `✕`). A scrolling body of three cards (`7px` radius, `border`, `36px` card header with bottom `border`), rows `34px` high with a `110px` `muted` label column:
  - **Shared:** `Language`, an EN | JA segmented switch (`40×22` segments, `solid` when chosen); `Interval (sec)`; `Dot colours`, two tiles, `Vivid` and `Follow theme`, each with a radio mark and four sample dots (tooltips `logged in`, `ending soon`, `expired`, `checking / unknown`), and a legend line below (`10.5px`, `dim`); `Variables`, a code editor (Menlo `12px`, bash highlighting coloured like a `.env`: names `ansi4`, values `ansi2`, comments `dim`) at least 3 lines high that grows with its lines.
  - **GCP** (gcloud icon, a switch at the right: shown in the footer or not): `gcloud path` (placeholder `Empty: find it automatically`), `Variables` (at least 2 lines).
  - **AWS** (AWS icon, switch): `Profile` (placeholder `Empty: the first SSO profile`), `aws path`, `Variables`.
  - A help paragraph (`11px`, `dim`) about the variable rules.
  - **Footer (`54px`):** `Import from shell` (`Reading…` while it runs) at the left; `Cancel` and a primary `Save` at the right.
- Everything above is also in Japanese; the language follows the setting (English by default).

## How it behaves

- **Checks:** every 5 minutes (setting, at least 30 s), checked every `5 s` tick, paused while the window is hidden. For 5 minutes after a login starts, every 10 s. Services are checked one after another, and the footer updates after each.
  - GCP: `gcloud auth print-access-token --quiet`, then `gcloud config get-value account --quiet` and `… project --quiet`. AWS: `aws sts get-caller-identity --output json --profile <profile>`. Exit 0 is logged in; an error text that mentions re-auth, login, expired, invalid_grant, missing credentials or the SSO session is expired; anything else (network, certificates) is "could not check".
  - The AWS profile is the one set in the settings, else the first profile in `~/.aws/config` (or `AWS_CONFIG_FILE`) with `sso_session` or `sso_start_url`. With none, AWS shows "No SSO profile found" and offers no login.
  - Token expiry: gcloud's `access_tokens.db` (`token_expiry`, naive UTC) for the account; for AWS the newest `expiresAt` among `~/.aws/sso/cache/*.json` files holding an `accessToken` for the profile's start URL.
- **Session length is learned**, because neither CLI stores when the session ends. Login time: gcloud's `legacy_credentials/<account>/adc.json` modification time; for AWS the issue time (expiry − 1 h) of the token seen after an expiry, or of a token that replaced one with more than 15 min left. A token issued at I proves the session was alive at I − login (lower bound); the first expired check proves it had ended (upper bound). The estimate is the smallest whole hour between them (the upper bound when no whole hour fits); bounds persist across sessions and the newest evidence wins when they contradict. It is stored in `localStorage` under `cloud-login.learn.v1.<id>`.
- **Notifications** (each click logs in): `<name> login expired` when a check goes from logged in to expired; `<name> session ends soon` once per session, 30 minutes before the estimated end (the dot turns yellow at the same time).
- **Log in (popup button, notification, palette):** runs `gcloud auth login` or `aws sso login --profile <profile>` in the background with no terminal, for up to 5 minutes; the CLI opens the browser. While it waits, the dot and the popup's state pulse (opacity `0.3`→`1`, `1200 ms`) and pressing again only shows `waiting for the browser`. Success: `Logged in to <name>` and an immediate re-check. Failure (no browser, or the CLI wants typed input): `<name> login failed` with the last 3 lines of output; clicking it runs the login in a terminal. If a check sees the login finish another way first, the wait ends at once and the background run ends quietly when it exits.
- **Run in terminal:** opens a Herdr terminal tab (`<name> login`) running `/bin/zsh -lic '<login command>; echo; printf "[Press Enter to close] "; read _'`.
- **Popup:** opened by clicking an item; `Check again` re-checks every service; the gear closes it and opens the settings; `✕`, `Esc` or a click outside closes it.
- **Settings:** load `config.json` on open. The language switch redraws the dialog at once. `Import from shell` runs `zsh -lic` once and fills in a fixed set of variables (CA bundles, config file locations, `CLOUDSDK_PYTHON`, region, proxy) and where `gcloud` / `aws` are; `AWS_*` go to AWS, `CLOUDSDK_*` to GCP, the rest to Shared, and a proxy URL with a password is left out with a note. `Save` validates (interval ≥ 30, at least one service shown, absolute paths without `=`, `NAME=value` lines, no secret-looking names or URLs with a password); errors appear in the message bar, otherwise it writes `config.json`, re-checks and closes.
- **Command palette:** `Cloud Login: gcloud`, `Cloud Login: AWS SSO`, `Cloud Login: Check now`, `Cloud Login: Settings`.

## Built from

- **Mod folder:** `mods/cloud-login/`
  - `mod.json`: `"place": "none"` (the layout places it) and four `palette` entries running `cloud-login.login-gcloud`, `cloud-login.login-aws`, `cloud-login.refresh`, `cloud-login.settings`.
  - Layout: a footer `row` with the previous footer block and `{ "id": "cloud-login", "type": "block", "content": { "mod": "cloud-login" }, "size": { "px": 80 } }`.
  - `main.js`: one `View` class with three `props()` roles: none (the footer; the only copy that polls and takes commands from `nextCommand()`), `{ detail: "gcloud" | "aws" }` (the popup, `kind: "popup"`) and `{ settings: true }` (the dialog, `kind: "dialog"`).
  - `model.js`: pure logic with no herdr imports, tested by `npm test`: config parsing and building, `~/.aws/config` parsing, check and login commands, result classification, token expiry reading, session learning (`observe`, `estimateSessionMs`), tooltip and popup rows, dot colours, environment variable rules, the shell import.
  - `i18n.js`: English and Japanese strings, `tr(lang, key, ...args)` falling back to English.
  - `aws.svg`, `gear.svg`; `config.example.json` (the real `config.json` is written by the dialog and git-ignored).
- **Herdr APIs used:** `exec`, `home`, `appHome`, `readTextFile`, `checking`, `theme`, `settings` (`dark`), `run` (`terminal.open`, the mod's own commands), `notify` (with `action`), `nextCommand`, `window` (`visible`), `props`, `shared` / `setShared`, `openOverlay` / `closeOverlay`, `localStorage`, `fs/promises` (`readdir`, `writeFile`); gpui-kit `InputState`/`Input` and `EditorState`/`Editor`.
- **Programs it runs:** `gcloud`, `aws` (by configured path, else by name, then `~/google-cloud-sdk/bin`, `/opt/homebrew/bin`, `/usr/local/bin`), each through `/usr/bin/env NAME=value …` when variables are set; `/usr/bin/sqlite3 -readonly`; `/usr/bin/stat -f %m`; `/bin/zsh -lic` (terminal login and the shell import).
- **Shipped assets:** `icons/gcloud.svg`.

## Watch out

- **It reaches the network and runs programs:** the `gcloud` / `aws` commands above, every few minutes. It reads files outside its folder: `~/.aws/config`, `~/.aws/sso/cache/*.json` (only `startUrl` and `expiresAt` are used), `~/.config/gcloud/access_tokens.db` (only `token_expiry`) and `legacy_credentials/<account>/adc.json` (only its time); `CLOUDSDK_CONFIG` / `AWS_CONFIG_FILE` from the settings move these. `Import from shell` runs the person's `.zshrc` once. Tell the person before installing.
- **`exec` does not get the shell's environment and has no `env` option:** variables from `.zshrc` (a proxy's CA bundle, `CLOUDSDK_PYTHON`) are missing, so checks behind a TLS-inspecting proxy fail until they are set in the settings. They are passed as `/usr/bin/env NAME=value` arguments, which any process can see (`ps`), so secret-looking names and URLs with a password are refused, also when written into `config.json` by hand. `/usr/bin/env` exits 127 when the program is missing: treat that as "try the next path".
- **The shared store is saved to disk:** publish only the state and times through `setShared("cloud-login.status", …)`; who is logged in (ARN, account, project, profile) and error text go to the popup through `globalThis.__cloudLoginDetails`, which every copy of the mod shares in memory.
- **An `InputState` placeholder is fixed when it is made:** on a language switch, make new inputs with the values and `release()` the old ones.
- **Popups size to their content:** give the popup root an explicit height (header 42 + padding 16 + state 30 + 22 per row + 44 for the error box + footer 50) and compute it before `openOverlay`.
- **AWS logs in by profile, never by `--sso-session` alone:** without a profile the CLI reads the default profile, whose `endpoint_url` (for example a local emulator) can hijack the SSO URL. The token is cached per SSO session, so every profile of that session is refreshed.
- **A background login cannot be cancelled:** its stdin is closed, so a CLI that asks for typed input fails at once; offer the terminal then. Ignore its result if a newer login or a check already settled it.
- **macOS only:** `/bin/zsh`, `/usr/bin/sqlite3`, BSD `stat -f %m` and Homebrew paths.
- **Install by copying the files, not symlinking:** Herdr's hot reload does not follow symlinks.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/cloud-login` passes and `npm test` passes.
- With gcloud logged in, the GCP dot is green and the tooltip reads `GCP: logged in (until …)` or `(until learning…)`; the popup shows the account, project, token expiry and last check.
- With an AWS SSO profile in `~/.aws/config` and a valid login, the popup shows the profile, SSO session, account ID, role and user; after `aws sso logout` the next check turns the dot red and shows `AWS login expired`.
- Without any SSO profile, the AWS item is dim, the popup says `No SSO profile found` and has no login button.
- `Log in` makes the dot pulse, the browser opens, and after signing in a notification says `Logged in to <name>` and the dot turns green within about 10 s.
- `Run in terminal` opens a terminal tab running the login and waits for Enter.
- In the settings, `JA` redraws the dialog in Japanese at once; after `Save` the footer tooltips and the popup are Japanese.
- `Save` with `GITHUB_TOKEN=x` in a Variables box shows an error and writes nothing; turning both services off shows `Choose at least one service to show`.
- Hiding the window stops checks; showing it again resumes them.
