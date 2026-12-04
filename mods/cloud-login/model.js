// Pure logic for the cloud-login mod: no herdr imports, tested by `npm test`.

import { tr, langOf, DEFAULT_LANG } from "./i18n.js";

export const PROVIDER_ORDER = ["gcloud", "aws"];

export const PROVIDERS = {
  gcloud: { label: "GCP", name: "gcloud", icon: "icons/gcloud.svg" },
  aws: { label: "AWS", name: "AWS", icon: "mods/cloud-login/aws.svg" },
};

/** Normal check interval and the faster one used right after a login was started. */
export const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
export const FAST_INTERVAL_MS = 10 * 1000;
/** How long after a login click the fast interval applies. */
export const FAST_WINDOW_MS = 5 * 60 * 1000;
export const MIN_INTERVAL_MS = 30 * 1000;

/**
 * Reads the optional config.json (written by the settings dialog). Unknown or broken values fall back to defaults.
 * { "lang": "en", "awsProfile": "my-profile", "intervalSec": 300, "providers": ["gcloud", "aws"],
 *   "env": { "all": { "SSL_CERT_FILE": "/path/ca.pem" }, "gcloud": {}, "aws": { "AWS_CA_BUNDLE": "/path/ca.pem" } },
 *   "paths": { "gcloud": "/path/gcloud" } }
 * env.all goes to both CLIs, env.gcloud / env.aws to one.
 */
export function parseConfig(text) {
  const out = { awsProfile: null, intervalMs: DEFAULT_INTERVAL_MS, providers: [...PROVIDER_ORDER], env: emptyEnv(), paths: { gcloud: null, aws: null }, dotColors: DEFAULT_DOT_COLORS, lang: DEFAULT_LANG };
  if (!text) return out;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return out;
  }
  if (!raw || typeof raw !== "object") return out;
  if (typeof raw.awsProfile === "string" && raw.awsProfile.trim()) out.awsProfile = raw.awsProfile.trim();
  if (Number.isFinite(raw.intervalSec)) out.intervalMs = Math.max(MIN_INTERVAL_MS, Math.round(raw.intervalSec * 1000));
  if (Array.isArray(raw.providers)) {
    const ids = PROVIDER_ORDER.filter((id) => raw.providers.includes(id));
    if (ids.length) out.providers = ids;
  }
  if (DOT_COLOR_MODES.includes(raw.dotColors)) out.dotColors = raw.dotColors;
  out.lang = langOf(raw.lang);
  if (raw.env && typeof raw.env === "object") {
    for (const g of ENV_GROUPS) {
      const group = raw.env[g];
      if (!group || typeof group !== "object") continue;
      // A hand-edited file is held to the same rules as the dialog: secrets are never passed on.
      for (const [k, v] of Object.entries(group)) if (typeof v === "string" && !envProblem(k, v)) out.env[g][k] = v;
    }
  }
  if (raw.paths && typeof raw.paths === "object") {
    for (const id of PROVIDER_ORDER) {
      const v = typeof raw.paths[id] === "string" ? raw.paths[id].trim() : "";
      if (v && !pathProblem(v)) out.paths[id] = v;
    }
  }
  return out;
}

/** Parses ~/.aws/config into [{ name, ssoSession, ssoStartUrl }] in file order. */
export function parseAwsProfiles(text) {
  const profiles = [];
  let cur = null;
  for (const line of (text ?? "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#") || s.startsWith(";")) continue;
    const sec = /^\[\s*(.+?)\s*\]$/.exec(s);
    if (sec) {
      const m = /^profile\s+(.+)$/.exec(sec[1]);
      const name = m ? m[1].trim() : sec[1] === "default" ? "default" : null;
      cur = name ? { name, ssoSession: null, ssoStartUrl: null } : null;
      if (cur) profiles.push(cur);
      continue;
    }
    if (!cur) continue;
    const kv = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(s);
    if (!kv) continue;
    if (kv[1] === "sso_session") cur.ssoSession = kv[2].trim();
    if (kv[1] === "sso_start_url") cur.ssoStartUrl = kv[2].trim();
  }
  return profiles;
}

/** The profile to check: the configured one, else the first that uses SSO. Null when there is none. */
export function pickAwsProfile(profiles, preferred) {
  if (preferred) return profiles.find((p) => p.name === preferred) ?? { name: preferred, ssoSession: null, ssoStartUrl: null };
  return profiles.find((p) => p.ssoSession || p.ssoStartUrl) ?? null;
}

/**
 * The command that logs in. AWS always logs in by profile: with only --sso-session the CLI reads the
 * default profile, whose endpoint_url (e.g. a local emulator) then hijacks the SSO URL. The token is
 * still cached per SSO session, so every profile that shares the session is refreshed.
 */
export function loginCommand(id, awsProfile) {
  if (id === "gcloud") return ["gcloud", "auth", "login"];
  return ["aws", "sso", "login", "--profile", awsProfile?.name ?? "default"];
}

function shellQuote(arg) {
  return /^[A-Za-z0-9_./:=@-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** argv for terminal.open: a login shell (for PATH) that runs the command and waits before closing. */
export function loginArgv(command, lang = DEFAULT_LANG, shell = "/bin/zsh") {
  const cmd = command.map(shellQuote).join(" ");
  return [shell, "-lic", `${cmd}; echo; printf '%s' ${shellQuote(tr(lang, "pressEnter"))}; read _`];
}

// ---- Variables passed to the CLIs ----
// Herdr's exec takes no environment, so values go through `/usr/bin/env K=V ... bin`, where any
// process on the machine can read them (ps). Only what the person put in the settings is passed,
// and nothing that looks like a secret.

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_NAME = /SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_KEY|PRIVATE_KEY|SESSION_KEY|CREDENTIAL(?!S_FILE)|AUTH(?!_URL)|(?:^|_)(?:PASS|PWD)(?:_|$)/i;
/** user:pass@ in a URL, with or without a scheme (a proxy with its password; curl and requests take both). */
const URL_CREDENTIALS = /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/@\s:]+:[^/@\s]*@/i;

/** Why this variable may not be passed, or null. */
export function envProblem(name, value, lang = DEFAULT_LANG) {
  if (!ENV_NAME.test(name)) return tr(lang, "envBadName", name);
  if (SECRET_NAME.test(name)) return tr(lang, "envSecret", name);
  if (URL_CREDENTIALS.test(value)) return tr(lang, "envUrlPassword", name);
  return null;
}

/** "K=V" lines (the settings textarea) into { env, errors }. Blank lines and # comments are skipped. */
export function parseEnvLines(text, lang = DEFAULT_LANG) {
  const env = {};
  const errors = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([^=\s]+)\s*=\s*(.*)$/.exec(line);
    if (!m) {
      errors.push(tr(lang, "envLineFormat", line.slice(0, 40)));
      continue;
    }
    const value = m[2].replace(/^(["'])(.*)\1$/, "$2");
    const problem = envProblem(m[1], value, lang);
    if (problem) errors.push(problem);
    else env[m[1]] = value;
  }
  return { env, errors };
}

/** env groups: "all" goes to every CLI, the others to one. */
export const ENV_GROUPS = ["all", ...PROVIDER_ORDER];

export function emptyEnv() {
  return Object.fromEntries(ENV_GROUPS.map((g) => [g, {}]));
}

/** The variables one CLI gets: the shared ones, then its own (its own win). */
export function envFor(config, id) {
  return { ...(config?.env?.all ?? {}), ...(config?.env?.[id] ?? {}) };
}

/** Which group an imported variable belongs to. */
export function envGroupOf(name) {
  if (/^AWS_/.test(name)) return "aws";
  if (/^CLOUDSDK_/.test(name)) return "gcloud";
  return "all";
}

export function envLinesText(env) {
  return Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n");
}

/** exec arguments that run `command` with these variables: /usr/bin/env K=V ... bin args. */
export function withEnv(command, env) {
  const pairs = Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`);
  if (!pairs.length) return command;
  return ["/usr/bin/env", ...pairs, ...command];
}

/** Why a configured CLI path cannot be used, or null. "=" would make /usr/bin/env read it as a variable. */
export function pathProblem(path, lang = DEFAULT_LANG) {
  if (!path.startsWith("/")) return tr(lang, "pathAbsolute");
  if (path.includes("=")) return tr(lang, "pathEquals");
  return null;
}

/** Programs to try for a CLI: the configured path, else the name and then the usual install places. */
export function cliCandidates(bin, configuredPath, fallbacks) {
  return configuredPath ? [configuredPath] : [bin, ...fallbacks];
}

// ---- "Import from shell" in the settings dialog ----

export const ENV_START = "__CLOUD_LOGIN_ENV_START__";
export const ENV_END = "__CLOUD_LOGIN_ENV_END__";
const BIN_MARK = "__CLOUD_LOGIN_BIN__";

/** Variables the import offers: where certificates, config and Python live, the region, the proxy. */
const IMPORT_KEEP = /^(AWS_CA_BUNDLE|AWS_CONFIG_FILE|AWS_SHARED_CREDENTIALS_FILE|AWS_REGION|AWS_DEFAULT_REGION|CLOUDSDK_PYTHON|CLOUDSDK_CONFIG|CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE|REQUESTS_CA_BUNDLE|SSL_CERT_FILE|SSL_CERT_DIR|CURL_CA_BUNDLE|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy)$/;

/** The zsh script the import runs once: the environment, then where gcloud and aws are. */
export function importScript() {
  return `print -r -- ${ENV_START}; env; print -r -- ${ENV_END}; `
    + PROVIDER_ORDER.map((b) => `print -r -- "${BIN_MARK}${b}=$(whence -p ${b})"`).join("; ");
}

/** Reads importScript's output into { env, paths, skipped } (skipped: names left out, e.g. a proxy with a password). */
export function parseImport(stdout) {
  const text = stdout ?? "";
  const a = text.indexOf(ENV_START);
  const b = text.indexOf(ENV_END, a + 1);
  if (a < 0 || b < 0) return null;
  const env = emptyEnv();
  const skipped = [];
  for (const line of text.slice(a + ENV_START.length, b).split("\n")) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m || !IMPORT_KEEP.test(m[1]) || !m[2]) continue;
    if (envProblem(m[1], m[2])) skipped.push(m[1]);
    else env[envGroupOf(m[1])][m[1]] = m[2];
  }
  const paths = { gcloud: null, aws: null };
  for (const line of text.slice(b).split("\n")) {
    const m = new RegExp(`^${BIN_MARK}(gcloud|aws)=(.+)$`).exec(line.trim());
    if (m) paths[m[1]] = m[2].trim();
  }
  return { env, paths, skipped };
}

/**
 * The settings dialog's fields into config.json's object, or { errors } when something is wrong.
 * form: { lang, awsProfile, intervalSec (text), providers [ids], envText { all, gcloud, aws }, paths { gcloud, aws }, dotColors }
 * Errors are written in form.lang.
 */
export function buildConfig(form) {
  const lang = langOf(form.lang);
  const errors = [];
  const out = { lang };
  const profile = (form.awsProfile ?? "").trim();
  if (profile) out.awsProfile = profile;
  const sec = Number((form.intervalSec ?? "").toString().trim() || DEFAULT_INTERVAL_MS / 1000);
  if (!Number.isFinite(sec) || sec < MIN_INTERVAL_MS / 1000) errors.push(tr(lang, "intervalMin", MIN_INTERVAL_MS / 1000));
  else out.intervalSec = Math.round(sec);
  const providers = PROVIDER_ORDER.filter((id) => form.providers?.includes(id));
  if (!providers.length) errors.push(tr(lang, "noProviders"));
  out.providers = providers;
  out.env = {};
  for (const g of ENV_GROUPS) {
    const { env, errors: envErrors } = parseEnvLines(form.envText?.[g], lang);
    const where = g === "all" ? tr(lang, "shared") : PROVIDERS[g].label;
    errors.push(...envErrors.map((e) => `${where}: ${e}`));
    if (Object.keys(env).length) out.env[g] = env;
  }
  const paths = {};
  for (const id of PROVIDER_ORDER) {
    const v = (form.paths?.[id] ?? "").trim();
    if (!v) continue;
    const problem = pathProblem(v, lang);
    if (problem) errors.push(tr(lang, "pathOf", PROVIDERS[id].name, problem));
    else paths[id] = v;
  }
  if (Object.keys(paths).length) out.paths = paths;
  if (DOT_COLOR_MODES.includes(form.dotColors)) out.dotColors = form.dotColors;
  return errors.length ? { errors } : { config: out };
}

/**
 * Where the CLIs keep their files. CLOUDSDK_CONFIG and AWS_CONFIG_FILE move them, so the variables
 * the CLIs get decide where we read too. (The AWS SSO token cache always stays under ~/.aws/sso/cache.)
 */
export function cliFiles(home, gcloudEnv, awsEnv) {
  const expand = (p) => (p && p.startsWith("~/") ? `${home}${p.slice(1)}` : p);
  return {
    gcloudDir: expand(gcloudEnv?.CLOUDSDK_CONFIG) || `${home}/.config/gcloud`,
    awsConfig: expand(awsEnv?.AWS_CONFIG_FILE) || `${home}/.aws/config`,
    awsSsoCache: `${home}/.aws/sso/cache`,
  };
}

/** The status check each provider runs. */
export function checkCommand(id, awsProfile) {
  if (id === "gcloud") return ["gcloud", "auth", "print-access-token", "--quiet"];
  return ["aws", "sts", "get-caller-identity", "--output", "json", "--profile", awsProfile?.name ?? "default"];
}

const LOGIN_HINTS = /reauth|re-auth|login|log in|expired|invalid_grant|refresh failed|no credentials|credentials? (were )?not found|unable to locate credentials|token .*(expired|invalid)|sso session/i;

/** "ok" | "expired" | "error": an error is anything that does not look like a login problem (network, etc.). */
export function classifyResult(id, res) {
  if (!res) return { state: "error", detail: "no result" };
  const err = `${res.stderr ?? ""}\n${res.code === 0 ? "" : res.stdout ?? ""}`.trim();
  if (res.code === 0) {
    if (id === "aws") {
      try {
        const j = JSON.parse(res.stdout);
        return { state: "ok", detail: typeof j.Arn === "string" ? j.Arn : null };
      } catch {
        return { state: "ok", detail: null };
      }
    }
    return { state: "ok", detail: null };
  }
  const first = err.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? `exit ${res.code}`;
  return { state: LOGIN_HINTS.test(err) ? "expired" : "error", detail: first.slice(0, 200) };
}

/** Herdr rejects exec with "cannot run <bin>: No such file or directory" when the program is missing. */
export function isMissingError(e) {
  return /cannot run|no such file|not found|ENOENT/i.test(String(e?.message ?? e));
}

/** True when a toast should say the login just ran out. */
export function shouldWarn(prev, next) {
  return prev === "ok" && next === "expired";
}

/** Whether a check round is due. */
export function checkDue({ now, lastRun, intervalMs, fastUntil }) {
  if (!lastRun) return true;
  const every = fastUntil && now < fastUntil ? FAST_INTERVAL_MS : intervalMs;
  return now - lastRun >= every;
}

/** Parses the [sso-session <name>] sections of ~/.aws/config into { name: { startUrl, region } }. */
export function parseAwsSessions(text) {
  const out = {};
  let cur = null;
  for (const line of (text ?? "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#") || s.startsWith(";")) continue;
    const sec = /^\[\s*(.+?)\s*\]$/.exec(s);
    if (sec) {
      const m = /^sso-session\s+(.+)$/.exec(sec[1]);
      cur = m ? (out[m[1].trim()] = { startUrl: null, region: null }) : null;
      continue;
    }
    const kv = cur && /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(s);
    if (!kv) continue;
    if (kv[1] === "sso_start_url") cur.startUrl = kv[2].trim();
    if (kv[1] === "sso_region") cur.region = kv[2].trim();
  }
  return out;
}

/** The SSO start URL a profile logs in at (its own, or its sso-session's). */
export function profileStartUrl(profile, sessions) {
  if (!profile) return null;
  return profile.ssoStartUrl ?? sessions?.[profile.ssoSession]?.startUrl ?? null;
}

/**
 * The SSO token's expiry (ms) from ~/.aws/sso/cache/*.json texts: the one for this start URL
 * that holds an access token. Client registrations (no startUrl) are skipped.
 */
export function awsTokenExpiry(cacheTexts, startUrl) {
  let best = null;
  for (const text of cacheTexts ?? []) {
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      continue;
    }
    if (!j || !j.accessToken || !j.expiresAt) continue;
    if (startUrl && j.startUrl !== startUrl) continue;
    const ms = Date.parse(j.expiresAt);
    if (Number.isFinite(ms) && (best === null || ms > best)) best = ms;
  }
  return best;
}

/** gcloud's access_tokens.db keeps token_expiry as a naive UTC time ("2026-12-04 01:13:23.660535"). */
export function parseGcloudExpiry(text) {
  const m = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(text ?? "");
  if (!m) return null;
  const ms = Date.parse(`${m[1]}T${m[2]}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** SQL that reads one account's token expiry from access_tokens.db. */
export function gcloudExpirySql(account) {
  return `select token_expiry from access_tokens where account_id = '${String(account).replace(/'/g, "''")}'`;
}

/** { account, role, user } from an assumed-role Arn. */
export function parseArn(arn) {
  const m = /^arn:aws:sts::(\d+):assumed-role\/([^/]+)\/(.+)$/.exec(arn ?? "");
  if (!m) return { account: null, role: null, user: null };
  return { account: m[1], role: m[2].replace(/^AWSReservedSSO_(.+?)_[0-9a-f]{8,}$/, "$1"), user: m[3] };
}

function pad(n) {
  return String(n).padStart(2, "0");
}

/** "10:42" today, else "12/5 10:42". */
export function formatWhen(ms, now = Date.now()) {
  if (!ms) return "--";
  const d = new Date(ms);
  const n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return same ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** Tooltip on a footer icon: "AWS: logged in (until 11:11)". */
export function tooltipText(id, s, now = Date.now(), lang = DEFAULT_LANG) {
  const label = PROVIDERS[id].label;
  switch (s?.state) {
    case "ok":
      return tr(lang, "tipOk", label, s.sessionEnd ? formatWhen(s.sessionEnd, now) : tr(lang, "tipLearning"));
    case "expired":
      return tr(lang, "tipExpired", label);
    case "error":
      return tr(lang, "tipUnknown", label);
    case "missing":
      return tr(lang, "tipMissing", label);
    case "noprofile":
      return tr(lang, "tipNoProfile", label);
    default:
      return tr(lang, "tipChecking", label);
  }
}

const STATE_KEYS = {
  ok: "stateOk",
  soon: "stateSoon",
  loggingIn: "stateLoggingIn",
  expired: "stateExpired",
  error: "stateError",
  missing: "stateMissing",
  noprofile: "stateNoProfile",
  checking: "stateChecking",
};

/** The popup's state line: a state, or "soon" / "loggingIn". Unknown states read as checking. */
export function stateText(state, lang = DEFAULT_LANG) {
  return tr(lang, STATE_KEYS[state] ?? STATE_KEYS.checking);
}

/** The popup's rows: [label, value] with null values left out. */
export function detailRows(id, s, now = Date.now(), lang = DEFAULT_LANG) {
  const L = (key, ...args) => tr(lang, key, ...args);
  const st = s ?? { state: "checking" };
  const rows = [];
  if (id === "aws") {
    const arn = parseArn(st.state === "ok" ? st.detail : null);
    rows.push([L("rowProfile"), st.profile ?? null]);
    rows.push([L("rowSsoSession"), st.session ?? null]);
    rows.push([L("rowAccount"), arn.account]);
    rows.push([L("rowRole"), arn.role]);
    rows.push([L("rowUser"), arn.user]);
  } else {
    rows.push([L("rowAccount"), st.account ?? null]);
    rows.push([L("rowProject"), st.project ?? null]);
  }
  if (st.loginAt) rows.push([L("rowLogin"), formatWhen(st.loginAt, now)]);
  if (st.state === "ok") {
    rows.push([L("rowSessionEnd"), st.sessionEnd
      ? L("sessionEstimate", formatWhen(st.sessionEnd, now), formatDuration(st.sessionMs))
      : L("sessionLearning")]);
    rows.push([L("rowTokenExpiry"), st.until ? L("tokenAuto", formatWhen(st.until, now)) : null]);
  }
  rows.push([L("rowLastCheck"), st.checkedAt ? formatWhen(st.checkedAt, now) : null]);
  return rows.filter(([, v]) => v);
}

/** Whether the popup shows the detail text in a box (a failure, or why AWS has no profile). */
export function hasErrorBox(s) {
  return ["error", "expired", "noprofile"].includes(s?.state) && Boolean(s?.detail);
}

/** Whether the popup offers a login: not when the CLI is missing or there is nothing to log in to. */
export function canLogin(s) {
  return s?.state !== "missing" && s?.state !== "noprofile";
}

/** The popup's height in px: header 42, state row 30, rows 22 each, error box 44, padding 16, footer 50. */
export function popupHeight(id, s, now = Date.now()) {
  const st = s ?? { state: "checking" };
  const showError = hasErrorBox(st);
  return 42 + 16 + 30 + detailRows(id, st, now).length * 22 + (showError ? 44 : 0) + 50;
}

// ---- Session length learning -------------------------------------------------------------
//
// Neither CLI stores when its session (the refresh token) ends: that is an admin setting.
// We learn it: a token issued at I proves the session was alive at I (lower bound,
// I - loginAt), and the first failed check at D proves it had ended (upper bound, D - loginAt).
// Bounds are kept across sessions; the estimate is the smallest whole hour between them.

/** Access tokens of both CLIs last one hour. */
export const TOKEN_LIFETIME_MS = 60 * 60 * 1000;
/** A token replaced while the old one had more than this left was a fresh login, not a refresh. */
export const REFRESH_WINDOW_MS = 15 * 60 * 1000;
/** How long before the estimated end the dot turns yellow and a toast is shown. */
export const WARN_BEFORE_MS = 30 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export function emptyLearn() {
  return { loginAt: null, lower: null, upper: null, lastUntil: null, warnedFor: null, lastState: null };
}

export function parseLearn(text) {
  const out = emptyLearn();
  let raw;
  try {
    raw = JSON.parse(text ?? "");
  } catch {
    return out;
  }
  if (!raw || typeof raw !== "object") return out;
  for (const k of Object.keys(out)) if (Number.isFinite(raw[k])) out[k] = raw[k];
  if (typeof raw.lastState === "string") out.lastState = raw.lastState;
  return out;
}

/**
 * Folds one check into what we know.
 * obs: { now, state, until, loginHint }
 *   until: the access token's expiry (ms) when state is ok;
 *   loginHint: when the CLI last logged in, if it records it (gcloud's credential file time).
 */
export function observe(learn, obs) {
  const l = { ...emptyLearn(), ...learn };
  const { now, state, until, loginHint } = obs;
  // The state seen last time, kept across restarts so an expiry found right after one still counts.
  const prevState = l.lastState;
  const issued = until ? until - TOKEN_LIFETIME_MS : null;

  // When did this session start?
  if (loginHint && loginHint !== l.loginAt && (!l.loginAt || loginHint > l.loginAt)) {
    l.loginAt = loginHint;
  } else if (state === "ok" && issued) {
    const afterExpiry = prevState === "expired";
    const earlyReplace = l.lastUntil && until !== l.lastUntil && l.lastUntil - issued > REFRESH_WINDOW_MS;
    if (!loginHint && (afterExpiry || earlyReplace)) l.loginAt = Math.min(issued, now);
  }
  // First run: take the current token as the login. A wrong guess is undone by the bounds check below.
  if (!l.loginAt && state === "ok" && issued && !loginHint) l.loginAt = Math.min(issued, now);
  if (state === "ok" && until) l.lastUntil = until;

  if (l.loginAt) {
    if (state === "ok" && issued && issued >= l.loginAt) {
      const alive = issued - l.loginAt;
      if (l.lower === null || alive > l.lower) l.lower = alive;
    }
    if (state === "expired" && prevState === "ok") {
      const ended = now - l.loginAt;
      if (l.upper === null || ended < l.upper) l.upper = ended;
    }
  }
  if (state === "ok" || state === "expired") l.lastState = state;
  // A policy change can contradict old bounds: keep the newest evidence.
  if (l.lower !== null && l.upper !== null && l.lower >= l.upper) {
    if (state === "expired") l.lower = null;
    else l.upper = null;
  }
  return l;
}

/** The session length (ms) we believe in, or null while still learning. */
export function estimateSessionMs(l) {
  if (!l || l.upper === null) return null;
  const lower = l.lower ?? 0;
  const firstHour = Math.floor(lower / HOUR) * HOUR + HOUR;
  if (firstHour <= l.upper) return firstHour;
  return l.upper;
}

/** When the current session should end, or null. */
export function sessionEnd(l) {
  const ms = estimateSessionMs(l);
  return ms && l.loginAt ? l.loginAt + ms : null;
}

/** "soon" when an ok login is within WARN_BEFORE_MS of its estimated end. */
export function isEndingSoon(state, end, now) {
  return state === "ok" && Boolean(end) && now >= end - WARN_BEFORE_MS;
}

/** "8h", "16h", "7h 30m". */
export function formatDuration(ms) {
  if (!ms) return "--";
  const m = Math.round(ms / 60000);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h && r ? `${h}h ${r}m` : h ? `${h}h` : `${r}m`;
}

/** The last few meaningful lines of a failed login, for the toast. */
export function loginFailureText(res, maxLines = 3) {
  const lines = `${res?.stderr ?? ""}\n${res?.stdout ?? ""}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tail = lines.slice(-maxLines).join("\n");
  return (tail || `exit ${res?.code ?? "?"}`).slice(0, 300);
}

/**
 * Whether a check shows that a login started at `start` (the status then) has gone through, wherever
 * it was done (the background run, a terminal, another shell): logged in now, with a new token if it
 * was already logged in.
 */
export function loginFinished(start, next) {
  if (next?.state !== "ok") return false;
  if (start?.state !== "ok") return true;
  return (next.until ?? null) !== (start.until ?? null);
}

// ---- Dot colours ----

/** "vivid": saturated colours of our own; "theme": the theme's ansi colours (often pale). */
export const DOT_COLOR_MODES = ["vivid", "theme"];
export const DEFAULT_DOT_COLORS = "vivid";

/** The vivid palette, with darker shades for light themes so the dot stands out on white. */
export const VIVID = {
  dark: { ok: "#3ecf6e", soon: "#f5c542", expired: "#ff5f56" },
  light: { ok: "#1f9d55", soon: "#c99a06", expired: "#d93636" },
};

/** The dots the settings dialog shows as a sample, in this order. */
export const DOT_KINDS = [
  { kind: "ok", key: "dotOk" },
  { kind: "soon", key: "dotSoon" },
  { kind: "expired", key: "dotExpired" },
  { kind: "other", key: "dotOther" },
];

/**
 * The colour of a dot. kind: "ok" | "soon" | "expired" | "other"; t: theme(); dark: settings().dark.
 * Unknown and checking stay the theme's dim grey in both modes.
 */
export function dotColor(kind, mode, t, dark = true) {
  if (kind === "other") return t.dim;
  if (mode === "theme") return kind === "ok" ? t.ansi2 : kind === "soon" ? t.ansi3 : t.blocked;
  return VIVID[dark === false ? "light" : "dark"][kind];
}

/** A status's dot kind. */
export function dotKind(s, now = Date.now()) {
  if (s?.state === "ok") return isEndingSoon("ok", s.sessionEnd, now) ? "soon" : "ok";
  return s?.state === "expired" ? "expired" : "other";
}

// ---- What the popup gets, and how ----
// Herdr's shared store is persisted to disk, so it carries only the state. Who is logged in (ARN,
// account, project, profile) and error text stay in memory (globalThis, which every copy of the mod sees).

/** Status fields that say who is logged in, or carry CLI output. */
export const PRIVATE_FIELDS = ["detail", "account", "project", "profile", "session"];

/** { shared, memory }: a status split into what may be persisted and what stays in memory. */
export function splitStatus(s) {
  const shared = { ...s };
  const memory = {};
  for (const k of PRIVATE_FIELDS) {
    if (k in shared) memory[k] = shared[k];
    delete shared[k];
  }
  return { shared, memory };
}
