# Cloud Login (Herdr mod)

English | [日本語](README.ja.md)

![Cloud Login: gcloud / AWS SSO login state in the Herdr footer](docs/images/hero.png)

A [Herdr](https://herdr.dev) mod that keeps the login state of gcloud and the AWS CLI (SSO) in the footer,
so you notice an expired session before an agent asks you to log in.

**macOS only.** It uses `/bin/zsh`, `/usr/bin/sqlite3`, BSD `stat` and the usual Homebrew install paths.

```
⌘⇧P  commands        ☁ ●   AWS ●
```

Each service is an icon; the dot next to it shows the state. In the settings you can pick vivid colours (default) or the theme's colours.

- Green: logged in
- Yellow: the session ends soon (within an estimated 30 minutes)
- Red: expired, log in again
- Grey: could not check (network, no SSO profile and so on; the popup shows why)
- Grey, pulsing: checking, or waiting for a login

GCP uses Herdr's bundled `icons/gcloud.svg`; AWS uses the mod's `aws.svg` (single colour, drawn in the theme's text colour).

**Hover an icon** for a one-line summary such as `AWS: logged in (until 17:42)`. `until` is the estimated end of the session, `learning…` until it is known (`expired` / `unknown` / `checking…` / `not installed` otherwise).

**Click an icon** for a detail popup above the footer:

- State, account / project (GCP), profile / SSO session / account / role / user (AWS)
- Token expiry: the access token's expiry (gcloud: `~/.config/gcloud/access_tokens.db`, AWS: `~/.aws/sso/cache`). Both last about an hour and are refreshed automatically. When the login (session) itself ends is an organisation setting and is not stored locally.
- Login time and the estimated end of the session
- The error, when something failed
- `Check again` and `Log in again` / `Log in` buttons, `Run in terminal` at the bottom left, and the settings (gear) at the top right

<img src="docs/images/popup.png" width="338" alt="Detail popup for AWS: session ending soon, with profile, account, role, user, login time and expiries">

The UI is in English or Japanese: pick one under Language in the settings (English by default).

## Logging in

The login button (and a click on a notification) runs the login command **in the background, without opening a terminal**. The CLI opens your browser; finish the sign-in there.

- While it waits, the dot and the popup's state pulse. Pressing again does not start a second login.
- When it ends, a notification says whether it worked, and the state is checked again at once.
- If it fails (no browser, or the CLI wants typed input, which the background run cannot give, so it fails at once), click the notification to run it in a terminal instead. `Run in terminal` in the popup does the same.
- It waits up to 5 minutes and cannot be cancelled. If you log in some other way meanwhile (for example in a terminal), the wait ends as soon as a check sees the login.

| Service | Check | Login |
|---|---|---|
| GCP | `gcloud auth print-access-token` | `gcloud auth login` |
| AWS | `aws sts get-caller-identity --profile <SSO profile>` | `aws sso login --profile <SSO profile>` (the token is stored per SSO session, so every profile of that session is refreshed) |

- Checks run every 5 minutes (paused while the window is hidden), and every 10 seconds for 5 minutes after a login starts.
- When a login expires, a notification appears; click it to log in.
- Command palette: `Cloud Login: gcloud` / `Cloud Login: AWS SSO` / `Cloud Login: Check now` / `Cloud Login: Settings`
- The CLIs get only the environment variables saved in the settings (below). `.zshrc` is not read automatically.

## Learning the session length

Neither CLI stores when its session ends, so the mod learns it.

- **Login time:** for gcloud, the modification time of `~/.config/gcloud/legacy_credentials/<account>/adc.json` (written only by `gcloud auth login`). For AWS, the issue time of the token seen when the state goes from expired to logged in, or when a new token replaces one that still had more than 15 minutes left (a re-login).
- **Session length:** a token issued at some time proves the session was alive then (lower bound); the first time it is found expired proves it had ended (upper bound). The estimate is the smallest whole number of hours between the two. Bounds accumulate across sessions; when they contradict each other (a policy change), the newest evidence wins.
- **Until the first expiry it shows "learning"**; the end appears from the next login on. Thirty minutes before the end the dot turns yellow and one notification appears (click to log in again).
- What it learns is kept in Herdr's `localStorage` (`cloud-login.learn.v1.<id>`) and survives restarts.

## Install

```sh
mkdir -p ~/.config/herdr-app/mods/cloud-login
cp mods/cloud-login/{main.js,model.js,i18n.js,mod.json,aws.svg,gear.svg,config.example.json,jsconfig.json} ~/.config/herdr-app/mods/cloud-login/
herdr-app check ~/.config/herdr-app/mods/cloud-login
```

> Copy the files rather than symlinking them (Herdr's hot reload does not follow symlinks).

Put a `cloud-login` block in your layout's footer. If the footer is a single block, make it a row (about 80 px fits GCP and AWS):

```json
{
  "id": "footer", "type": "row", "resizable": false, "size": { "px": 28 },
  "children": [
    { "id": "status", "type": "block", "content": "<the footer's previous content>" },
    { "id": "cloud-login", "type": "block", "content": { "mod": "cloud-login" }, "size": { "px": 80 } }
  ]
}
```

On first use, open the settings (below) and check the environment variables passed to the CLIs. Where a proxy certificate or similar is needed, the dot stays grey (could not check) until it is set.

## Settings

Open them with the gear at the top right of the popup, or `Cloud Login: Settings` in the command palette. They come in three groups:

<img src="docs/images/settings.png" width="499" alt="Settings dialog with Shared, GCP and AWS sections">

- **Shared:** the language (EN / JA), the check interval (at least 30 s, 300 s by default), the dot colours (vivid by default, or the theme's; samples are shown), and variables passed to both CLIs (a proxy's CA bundle in `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, ...)
- **GCP:** show it in the footer or not, where `gcloud` is, and variables only gcloud gets (`CLOUDSDK_PYTHON`, ...)
- **AWS:** show it in the footer or not, the profile (empty: the first SSO profile in `~/.aws/config`, or in `AWS_CONFIG_FILE` if set), where `aws` is, and variables only aws gets (`AWS_CA_BUNDLE`, `AWS_REGION`, ...)

Variables are one `NAME=value` per line; a service's own value wins over a shared one with the same name. `CLOUDSDK_CONFIG` and `AWS_CONFIG_FILE` set here also tell the mod where to read the CLIs' files. An empty CLI path means: look in PATH and the usual install places.

`Import from shell` runs `zsh -lic` once to read your `.zshrc`, and fills the fields with a fixed set of variables (CA bundles, config files, Python, region, proxy) and where `gcloud` / `aws` are. `AWS_*` go to AWS, `CLOUDSDK_*` to GCP, the rest to Shared. Nothing is used until you press `Save`.

### How variables are passed

Herdr's `exec` takes no environment, so values are passed as arguments: `/usr/bin/env NAME=value … aws …`. Any process on the same machine can read arguments (`ps` and so on), so these cannot be saved (and are ignored if written into `config.json` by hand):

- Names that look like secrets (containing `TOKEN`, `SECRET`, `PASSWORD`, `PASS`, `PWD`, `API_KEY`, `ACCESS_KEY`, `CREDENTIAL`, ...)
- Values with a password (`http://user:pass@proxy:8080`, `user:pass@proxy:8080`, ...)

Settings are saved to `~/.config/herdr-app/mods/cloud-login/config.json` (see `config.example.json`).

## Security

- Access tokens are never stored, shown or sent. The SSO cache is opened only to read the expiry. The only network traffic is the `gcloud` / `aws` commands themselves.
- Variables for the CLIs travel as command arguments and are visible to other processes on the machine (see above). Secret-looking names and URLs with a password, with or without a scheme (`user:pass@proxy:8080`), cannot be saved.
- The popup and notifications show the account (email address), the AWS account ID, the role name and the last lines of an error. Mind this when sharing your screen.
- Herdr's shared store, which is saved to disk and readable by other mods, gets only the state (`cloud-login.status`: logged in or not, expiry times). Who is logged in (ARN, account, project, profile) and error text stay in memory. Note that Herdr mods are trusted code: any installed mod can read `~/.aws` and `~/.config/gcloud` itself.
- `Import from shell` runs `zsh -lic` once when pressed (so your `.zshrc` runs).

## Development

```sh
npm test   # Node 22+
```

`model.js` is pure logic with no Herdr imports, tested in `tests/`. `main.js` draws and runs things.

Changes go to `main` through pull requests: CI (`npm test`) must pass, and PRs are squash-merged with the PR title as the commit message. Write PR titles as [Conventional Commits](https://www.conventionalcommits.org/) (`feat: …`, `fix: …`, `docs: …`); [release-please](https://github.com/googleapis/release-please) uses them to open a release PR that bumps the version and updates `CHANGELOG.md`. Merging that PR tags and publishes the release.

## License

[MIT](LICENSE)
