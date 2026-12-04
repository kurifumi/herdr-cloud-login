import { View, div, svg } from "gpui-kit";
import * as fs from "fs/promises";
import { h_flex, v_flex, InputState, Input, EditorState, Editor } from "gpui-base";
import { exec, home, appHome, readTextFile, checking, theme, settings, run, notify, nextCommand, window, props, shared, setShared, openOverlay, closeOverlay } from "herdr";
import {
  PROVIDERS,
  parseConfig,
  parseAwsProfiles,
  pickAwsProfile,
  loginCommand,
  loginArgv,
  checkCommand,
  classifyResult,
  isMissingError,
  shouldWarn,
  checkDue,
  tooltipText,
  detailRows,
  popupHeight,
  loginFailureText,
  stateText,
  parseAwsSessions,
  profileStartUrl,
  awsTokenExpiry,
  parseGcloudExpiry,
  gcloudExpirySql,
  parseLearn,
  observe,
  estimateSessionMs,
  sessionEnd,
  isEndingSoon,
  withEnv,
  cliCandidates,
  importScript,
  parseImport,
  buildConfig,
  envLinesText,
  parseEnvLines,
  PROVIDER_ORDER,
  loginFinished,
  dotColor,
  dotKind,
  DOT_KINDS,
  DEFAULT_DOT_COLORS,
  envFor,
  ENV_GROUPS,
  FAST_WINDOW_MS,
  cliFiles,
  splitStatus,
  hasErrorBox,
  canLogin,
} from "./model.js";
import { tr, LANGS, DEFAULT_LANG } from "./i18n.js";

const TICK_MS = 5000;
const EXEC_TIMEOUT_MS = 20000;
/** How long a background login waits for the browser before giving up. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/** Where a CLI may live when the app's PATH does not have it. */
function fallbacks(bin) {
  const h = home();
  if (bin === "gcloud") return [`${h}/google-cloud-sdk/bin/gcloud`, "/opt/homebrew/bin/gcloud", "/usr/local/bin/gcloud"];
  if (bin === "aws") return ["/usr/local/bin/aws", "/opt/homebrew/bin/aws"];
  return [];
}

/**
 * Runs a CLI with the variables from the settings. The first word is a CLI name ("gcloud" / "aws"):
 * its configured path is used, else the name and then the usual install places.
 * Resolves { res } or { missing: true } / { error }.
 */
async function runCli([bin, ...args], config, timeout = EXEC_TIMEOUT_MS) {
  for (const path of cliCandidates(bin, config?.paths?.[bin] ?? null, fallbacks(bin))) {
    try {
      const [cmd, ...rest] = withEnv([path, ...args], envFor(config, bin));
      const res = await exec(cmd, rest, { timeout });
      // /usr/bin/env exits 127 when it cannot find the program.
      if (res.code === 127 && /No such file|not found/i.test(res.stderr)) continue;
      return { res };
    } catch (e) {
      if (!isMissingError(e)) return { error: String(e?.message ?? e) };
    }
  }
  return { missing: true };
}

const STATUS_KEY = "cloud-login.status";
/** globalThis key for what the popup must not get from the persisted store (who is logged in). */
const MEMORY_KEY = "__cloudLoginDetails";
const POPUP_W = 330;
const SETTINGS_W = 500;
const SETTINGS_H = 680;
const configPath = () => `${appHome()}/mods/cloud-login/config.json`;

/** Where the CLIs keep their files, given the variables they get from the settings. */
function filesFor(config) {
  return cliFiles(home(), envFor(config, "gcloud"), envFor(config, "aws"));
}

/** The SSO token expiry for a profile, from ~/.aws/sso/cache. */
async function readAwsExpiry(profile, sessions, files) {
  const dir = files.awsSsoCache;
  try {
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json"));
    const texts = [];
    for (const n of names) texts.push(await readTextFile(`${dir}/${n}`).catch(() => null));
    return awsTokenExpiry(texts, profileStartUrl(profile, sessions));
  } catch {
    return null;
  }
}

/** The access token expiry gcloud cached for an account. */
async function readGcloudExpiry(account, files) {
  if (!account) return null;
  try {
    const r = await exec("/usr/bin/sqlite3", ["-readonly", `${files.gcloudDir}/access_tokens.db`, gcloudExpirySql(account)], { timeout: 5000 });
    return r.code === 0 ? parseGcloudExpiry(r.stdout) : null;
  } catch {
    return null;
  }
}

/** When gcloud last logged in this account: `gcloud auth login` writes this file. */
async function readGcloudLoginAt(account, files) {
  if (!account) return null;
  try {
    const r = await exec("/usr/bin/stat", ["-f", "%m", `${files.gcloudDir}/legacy_credentials/${account}/adc.json`], { timeout: 5000 });
    const sec = Number(r.stdout.trim());
    return r.code === 0 && sec > 0 ? sec * 1000 : null;
  } catch {
    return null;
  }
}

/** ok / soon / expired / error / checking / missing → dot colour, in the chosen palette. */
function stateColor(t, s, mode) {
  return dotColor(dotKind(s), mode, t, settings()?.dark);
}

const ENV_FONT_PX = 12;
const ENV_LINE_PX = 18;

/** .env-like colours from the theme: names, "=", values, comments. */
function envSyntax(t) {
  return { variable: t.ansi4, property: t.ansi4, operator: t.dim, punctuation: t.muted, string: t.ansi2, comment: t.dim, keyword: t.ansi5, number: t.ansi3, constant: t.ansi3 };
}

/** The env editor's height: one row per line (at least minRows), plus the padding. */
function envHeight(text, minRows) {
  const lines = Math.max(minRows, (text ?? "").split("\n").length);
  return lines * ENV_LINE_PX + 10;
}

function openSettings() {
  openOverlay({ mod: "cloud-login", props: { settings: true }, kind: "dialog", width: SETTINGS_W, height: SETTINGS_H });
}

const learnKey = (id) => `cloud-login.learn.v1.${id}`;

export default class CloudLogin extends View {
  init(_props, cx) {
    this.detail = props()?.detail ?? null;
    this.settings = Boolean(props()?.settings);
    if (this.settings) {
      this.initSettings(cx);
      return;
    }
    this.config = parseConfig(null);
    this.awsProfile = null;
    this.awsSessions = {};
    /** id -> { state, detail, account, project, until, profile, session, checkedAt } */
    this.status = {};
    for (const id of this.config.providers) this.status[id] = { state: "checking" };
    this.lastRun = 0;
    this.fastUntil = 0;
    this.running = false;
    /** id -> true while a background login runs. */
    this.loggingIn = {};
    /** id -> the status when the running background login started. */
    this.loginStart = {};
    /** id -> a counter, so a background login that was overtaken stays quiet when it ends. */
    this.loginGen = {};
    if (checking() || this.detail) return;

    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    this.tick(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const m = /^(?:cloud-login\.)?(terminal-)?login-(gcloud|aws)$/.exec(c ?? "");
        if (m && m[1]) this.loginInTerminal(m[2], cx);
        else if (m) this.loginInBackground(m[2], cx);
        else if (c === "refresh" || c === "cloud-login.refresh") this.refresh(cx);
        else if (c === "settings" || c === "cloud-login.settings") openSettings();
        cx.notify();
      }
    });
  }

  /** Text in the language of the saved settings (the settings dialog uses the one being edited). */
  L(key, ...args) {
    return tr(this.settings ? this.form?.lang : this.lang ?? this.config?.lang, key, ...args);
  }

  tick(cx) {
    if (window()?.visible === false) return;
    if (checkDue({ now: Date.now(), lastRun: this.lastRun, intervalMs: this.config.intervalMs, fastUntil: this.fastUntil })) this.refresh(cx);
  }

  refresh(cx) {
    if (this.running) return;
    this.running = true;
    this.lastRun = Date.now();
    try {
      cx.spawn(async (cx) => {
        try {
          await this.loadConfig();
          for (const id of this.config.providers) {
            await this.check(id);
            this.publish();
            cx.notify();
          }
        } finally {
          this.running = false;
        }
      });
    } catch {
      this.running = false;
    }
  }

  /**
   * Lets the popup copies see the latest status: the state through the shared store (persisted),
   * who is logged in through memory only (see splitStatus).
   */
  publish() {
    const status = {};
    const memory = {};
    for (const [id, s] of Object.entries(this.status)) {
      s.loggingIn = Boolean(this.loggingIn[id]);
      const parts = splitStatus(s);
      status[id] = parts.shared;
      memory[id] = parts.memory;
    }
    globalThis[MEMORY_KEY] = memory;
    setShared(STATUS_KEY, { providers: this.config.providers, status, dotColors: this.config.dotColors, lang: this.config.lang });
  }

  async loadConfig() {
    this.config = parseConfig(await readTextFile(configPath()).catch(() => null));
    const awsText = await readTextFile(filesFor(this.config).awsConfig).catch(() => null);
    this.awsProfile = pickAwsProfile(parseAwsProfiles(awsText), this.config.awsProfile);
    this.awsSessions = parseAwsSessions(awsText);
    for (const id of Object.keys(this.status)) if (!this.config.providers.includes(id)) delete this.status[id];
  }

  async check(id) {
    const prev = this.status[id] ?? { state: "checking" };
    let next;
    if (id === "aws" && !this.awsProfile) {
      next = { state: "noprofile", detail: this.L("noProfileDetail") };
    } else {
      const r = await runCli(checkCommand(id, this.awsProfile), this.config);
      if (r.missing) next = { state: "missing" };
      else if (r.error) next = { state: "error", detail: r.error.slice(0, 200) };
      else next = classifyResult(id, r.res);
    }
    if (id === "gcloud" && next.state !== "missing") {
      const acc = await runCli(["gcloud", "config", "get-value", "account", "--quiet"], this.config);
      next.account = acc.res?.code === 0 ? acc.res.stdout.trim() || null : prev.account ?? null;
      const proj = await runCli(["gcloud", "config", "get-value", "project", "--quiet"], this.config);
      next.project = proj.res?.code === 0 ? proj.res.stdout.trim() || null : prev.project ?? null;
      if (next.state === "ok") next.until = await readGcloudExpiry(next.account, filesFor(this.config));
    }
    if (id === "aws") {
      next.profile = this.awsProfile?.name ?? null;
      next.session = this.awsProfile?.ssoSession ?? null;
      if (next.state === "ok") next.until = await readAwsExpiry(this.awsProfile, this.awsSessions, filesFor(this.config));
    }
    next.checkedAt = Date.now();
    await this.learnSession(id, prev, next);
    this.status[id] = next;
    if (this.loggingIn[id] && loginFinished(this.loginStart[id], next)) {
      // Logged in (perhaps from the terminal) while the background run still waits for its browser
      // callback: stop showing "waiting". The run cannot be cancelled; it ends quietly.
      this.endLogin(id);
      notify({ title: this.L("loggedIn", PROVIDERS[id].name), level: "success", timeout: 4000 });
    }

    if (shouldWarn(prev.state, next.state)) {
      notify({
        title: this.L("expiredTitle", PROVIDERS[id].name),
        body: this.L("clickToLogin"),
        level: "warning",
        action: { name: `cloud-login.login-${id}` },
      });
    }
    if (next.state === "ok" && prev.state !== "ok" && this.fastUntil) {
      // A login just went through: back to the normal pace.
      this.fastUntil = 0;
    }
  }

  /** Updates the learned session length and puts loginAt / sessionEnd on the status. */
  async learnSession(id, prev, next) {
    if (next.state !== "ok" && next.state !== "expired") {
      Object.assign(next, { loginAt: prev.loginAt ?? null, sessionMs: prev.sessionMs ?? null, sessionEnd: prev.sessionEnd ?? null });
      return;
    }
    const loginHint = id === "gcloud" ? await readGcloudLoginAt(next.account, filesFor(this.config)) : null;
    let learn = parseLearn(localStorage.getItem(learnKey(id)));
    learn = observe(learn, { now: next.checkedAt, state: next.state, until: next.until ?? null, loginHint });
    next.loginAt = learn.loginAt;
    next.sessionMs = estimateSessionMs(learn);
    next.sessionEnd = sessionEnd(learn);
    if (isEndingSoon(next.state, next.sessionEnd, next.checkedAt) && learn.warnedFor !== next.sessionEnd) {
      learn.warnedFor = next.sessionEnd;
      notify({
        title: this.L("soonTitle", PROVIDERS[id].name),
        body: this.L("clickToRelogin"),
        level: "warning",
        action: { name: `cloud-login.login-${id}` },
      });
    }
    localStorage.setItem(learnKey(id), JSON.stringify(learn));
  }

  /**
   * Runs the login command without a terminal: the CLI opens the browser and waits for its
   * localhost callback. A login that needs typed input fails (stdin is closed) and offers the terminal.
   */
  loginInBackground(id, cx) {
    const name = PROVIDERS[id].name;
    if (this.loggingIn[id]) {
      notify({ title: this.L("waitingTitle", name), body: this.L("finishInBrowser"), level: "info", timeout: 4000 });
      return;
    }
    this.loggingIn[id] = true;
    this.loginStart[id] = { ...(this.status[id] ?? {}) };
    const gen = (this.loginGen[id] ?? 0) + 1;
    this.loginGen[id] = gen;
    this.markLoginStarted(id);
    notify({ title: this.L("loggingInTitle", name), body: this.L("signInBrowser"), level: "info", timeout: 4000 });
    cx?.notify();
    try {
      cx.spawn(async (cx) => {
        let r;
        try {
          await this.loadConfig();
          r = await runCli(loginCommand(id, this.awsProfile), this.config, LOGIN_TIMEOUT_MS);
        } finally {
          if (this.loginGen[id] === gen) this.loggingIn[id] = false;
        }
        if (this.loginGen[id] !== gen) return; // overtaken: a check or a terminal login already settled it
        this.loginGen[id] = gen + 1;
        const res = r?.res;
        if (res && res.code === 0) {
          notify({ title: this.L("loggedIn", name), level: "success", timeout: 4000 });
        } else {
          const why = res ? loginFailureText(res) : r?.missing ? this.L("cliMissing") : (r?.error ?? "unknown");
          notify({
            title: this.L("loginFailed", name),
            body: `${why}\n${this.L("clickForTerminal")}`,
            level: "error",
            action: { name: `cloud-login.terminal-login-${id}` },
          });
        }
        this.publish();
        cx.notify();
        this.refresh(cx);
      });
    } catch {
      this.loggingIn[id] = false;
    }
  }

  /** Stops showing a background login as running; when its process ends, it stays quiet. */
  endLogin(id) {
    if (!this.loggingIn[id]) return;
    this.loggingIn[id] = false;
    this.loginGen[id] = (this.loginGen[id] ?? 0) + 1;
    this.publish();
  }

  loginInTerminal(id, cx) {
    this.endLogin(id);
    // The terminal's own shell reads .zshrc, so only the CLI's configured path is applied here.
    const [bin, ...args] = loginCommand(id, this.awsProfile);
    const argv = loginArgv([this.config.paths?.[bin] ?? bin, ...args], this.config.lang);
    run("terminal.open", { argv, place: "tab", name: `${PROVIDERS[id].name} login` });
    this.markLoginStarted(id);
    cx?.notify();
  }

  /** Checks often for a while so the dot turns green soon after the login. */
  markLoginStarted(id) {
    this.fastUntil = Date.now() + FAST_WINDOW_MS;
    this.lastRun = Date.now();
    if (this.status[id]) this.status[id].pending = true;
    this.publish();
  }

  /** Opens the detail popup above the clicked icon (or at the pointer when no press was seen). */
  openDetail(id) {
    const height = popupHeight(id, this.status[id] ?? { state: "checking" });
    const p = this.press;
    const at = p
      ? { x: Math.max(8, Math.round(p.right - POPUP_W)), y: Math.max(8, Math.round(p.top - height - 6)) }
      : "pointer";
    openOverlay({ mod: "cloud-login", props: { detail: id }, kind: "popup", width: POPUP_W, height, at });
  }

  renderItem(id, t) {
    const s = this.status[id] ?? { state: "checking" };
    const waiting = this.loggingIn[id] || (s.pending && s.state !== "ok" && this.fastUntil > Date.now());
    const dot = div().flex_none().size(6).rounded(3).bg(stateColor(t, s, this.config.dotColors))
      .when(waiting || s.state === "checking", (el) => el.loop("opacity", { from: 0.3, to: 1, period: 1200 }));
    return h_flex().id(`login-${id}`).flex_none().gap(5).items_center().px(6).py(3).rounded(4)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .tooltip(this.loggingIn[id] ? this.L("tipWaiting", PROVIDERS[id].label) : tooltipText(id, s, Date.now(), this.config.lang))
      .on_mouse_down("left", (e) => {
        // The icon's top and right edge in window px, to place the popup above it.
        const lx = e.local_position?.x ?? 0;
        const ly = e.local_position?.y ?? 0;
        this.press = { top: e.position.y - ly, right: e.position.x - lx + 40 };
      })
      .on_click(() => this.openDetail(id))
      .child(svg(PROVIDERS[id].icon).flex_none().size(14).text_color(canLogin(s) ? t.muted : t.dim))
      .child(dot);
  }

  /** A small square icon button for a header (gear, close). */
  iconButton(t, id, tip, child, onClick) {
    return div().id(id).flex_none().size(24).rounded(4).flex().items_center().justify_center()
      .cursor_pointer().text_color(t.dim)
      .hover((st) => st.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click(onClick)
      .child(child);
  }

  button(t, id, label, primary, onClick) {
    return div().id(id).flex_none().h(26).px(12).flex().items_center().justify_center().rounded(5).text_size(12)
      .cursor_pointer()
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.9)))
      .when(!primary, (el) => el.bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click(onClick)
      .child(label);
  }

  renderDetail(t) {
    const id = this.detail;
    const data = shared(STATUS_KEY);
    const s = { ...(data?.status?.[id] ?? { state: "checking" }), ...(globalThis[MEMORY_KEY]?.[id] ?? {}) };
    this.lang = data?.lang ?? DEFAULT_LANG;
    const rows = detailRows(id, s, Date.now(), this.lang);
    const close = () => closeOverlay(props().overlay);
    const showError = hasErrorBox(s);
    const height = popupHeight(id, s);
    return div().id("detail").w(POPUP_W).h(height).flex().flex_col().bg(t.popover).text_size(12).text_color(t.foreground)
      .child(
        h_flex().flex_none().h(42).pl(14).pr(8).gap(6).items_center().border_b(1).border_color(t.border)
          .child(svg(PROVIDERS[id].icon).flex_none().size(16).text_color(t.foreground))
          .child(div().flex_1().font_semibold().text_size(13).child(PROVIDERS[id].name))
          .child(this.iconButton(t, "open-settings", this.L("settings"), svg("mods/cloud-login/gear.svg").size(15), () => {
            close();
            openSettings();
          }))
          .child(this.iconButton(t, "close-detail", this.L("close"), div().text_size(13).child("✕"), close)),
      )
      .child(
        div().flex_1().flex().flex_col().px(14).py(8)
          .child(
            h_flex().h(30).gap(8).items_center()
              .child(div().flex_none().size(8).rounded(4).bg(stateColor(t, s, data?.dotColors ?? DEFAULT_DOT_COLORS)))
              .child(div().font_semibold().text_color(s.state === "expired" && !s.loggingIn ? t.blocked : t.foreground)
                .when(Boolean(s.loggingIn), (el) => el.loop("opacity", { from: 0.4, to: 1, period: 1200 }))
                .child(stateText(s.loggingIn ? "loggingIn" : isEndingSoon(s.state, s.sessionEnd, Date.now()) ? "soon" : s.state, this.lang))),
          )
          .children(rows.map(([k, v]) =>
            h_flex().h(22).gap(10).items_center()
              .child(div().flex_none().w(92).text_color(t.muted).child(k))
              .child(div().flex_1().truncate().child(v)),
          ))
          .when(Boolean(showError), (el) => el.child(
            div().mt(6).h(38).p(6).rounded(4).bg(t.raised).text_size(11).text_color(t.muted).overflow_hidden().child(s.detail),
          )),
      )
      .child(
        h_flex().flex_none().h(50).px(14).gap(8).items_center().border_t(1).border_color(t.border)
          .when(canLogin(s), (el) => el.child(
            div().id("in-terminal").flex_none().text_size(11).text_color(t.dim).cursor_pointer()
              .hover((st) => st.text_color(t.foreground))
              .tooltip(this.L("inTerminalTip"))
              .on_click(() => {
                run(`cloud-login.terminal-login-${id}`);
                close();
              })
              .child(this.L("inTerminal")),
          ))
          .child(div().flex_1())
          .child(this.button(t, "recheck", this.L("recheck"), false, () => run("cloud-login.refresh")))
          .when(canLogin(s), (el) => el.child(this.button(t, "relogin",
            s.loggingIn ? this.L("waiting") : s.state === "ok" ? this.L("relogin") : this.L("login"), true, () => {
              run(`cloud-login.login-${id}`);
              close();
            }))),
      );
  }

  // ---- Settings dialog ----

  initSettings(cx) {
    this.form = { providers: [...PROVIDER_ORDER], dotColors: DEFAULT_DOT_COLORS, lang: DEFAULT_LANG };
    this.message = null;
    this.busy = false;
    this.inputs = {
      intervalSec: InputState.new({ placeholder: "300" }),
      // Code editors in shell mode, so NAME=value lines are coloured like a .env file.
      env: Object.fromEntries(ENV_GROUPS.map((g) => [g, EditorState.new({
        language: "bash",
        line_numbers: false,
        folding: false,
        font_family: "Menlo",
        font_size: ENV_FONT_PX,
        syntax: envSyntax(theme()),
      })])),
    };
    this.makeTextInputs({});
    // The editors do not grow by themselves: re-render on edits so their height follows the lines.
    for (const g of ENV_GROUPS) this.inputs.env[g].on("change", (_e, cx) => cx.notify());
    cx.spawn(async (cx) => {
      const c = parseConfig(await readTextFile(configPath()).catch(() => null));
      this.form.lang = c.lang;
      this.makeTextInputs({ awsProfile: c.awsProfile ?? "", gcloud: c.paths.gcloud ?? "", aws: c.paths.aws ?? "" });
      this.inputs.intervalSec.set_value(String(Math.round(c.intervalMs / 1000)));
      for (const g of ENV_GROUPS) this.inputs.env[g].set_value(envLinesText(c.env[g]));
      this.form.providers = c.providers;
      this.form.dotColors = c.dotColors;
      cx.notify();
    });
  }

  /**
   * (Re)creates the inputs whose placeholders are text: a placeholder is fixed when the state is made,
   * so a language switch makes new ones, keeping the values.
   */
  makeTextInputs(values) {
    const make = (key, placeholder) => {
      const old = this.inputs[key];
      const value = values[key] ?? old?.value() ?? "";
      this.inputs[key] = InputState.new({ placeholder: this.L(placeholder), value });
      old?.release();
    };
    make("awsProfile", "profilePlaceholder");
    make("gcloud", "pathPlaceholder");
    make("aws", "pathPlaceholder");
  }

  setLang(lang, cx) {
    if (this.form.lang === lang) return;
    this.form.lang = lang;
    this.makeTextInputs({});
    this.message = null;
    cx.notify();
  }

  /** Reads .zshrc once and fills the fields with what it finds; nothing is saved until Save. */
  importFromShell(cx) {
    if (this.busy) return;
    this.busy = true;
    this.message = { kind: "info", text: this.L("importReading") };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/zsh", ["-lic", importScript()], { timeout: EXEC_TIMEOUT_MS }).catch(() => null);
        const found = parseImport(r?.stdout);
        if (!found) {
          this.message = { kind: "error", text: this.L("importFailed") };
          return;
        }
        // An imported variable lands in its own group and leaves the others (no duplicates).
        const imported = new Set(ENV_GROUPS.flatMap((g) => Object.keys(found.env[g])));
        for (const g of ENV_GROUPS) {
          const current = parseEnvLines(this.inputs.env[g].value()).env;
          for (const k of Object.keys(current)) if (imported.has(k)) delete current[k];
          this.inputs.env[g].set_value(envLinesText({ ...current, ...found.env[g] }));
        }
        for (const id of PROVIDER_ORDER) if (found.paths[id] && !this.inputs[id].value().trim()) this.inputs[id].set_value(found.paths[id]);
        const n = ENV_GROUPS.reduce((sum, g) => sum + Object.keys(found.env[g]).length, 0);
        const skipped = found.skipped.length ? `\n${this.L("importSkipped", found.skipped)}` : "";
        this.message = { kind: "info", text: `${this.L("importDone", n)}${skipped}` };
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  saveSettings(cx) {
    const built = buildConfig({
      lang: this.form.lang,
      awsProfile: this.inputs.awsProfile.value(),
      intervalSec: this.inputs.intervalSec.value(),
      providers: this.form.providers,
      dotColors: this.form.dotColors,
      envText: Object.fromEntries(ENV_GROUPS.map((g) => [g, this.inputs.env[g].value()])),
      paths: { gcloud: this.inputs.gcloud.value(), aws: this.inputs.aws.value() },
    });
    if (built.errors) {
      this.message = { kind: "error", text: built.errors.join("\n") };
      cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      try {
        await fs.writeFile(configPath(), `${JSON.stringify(built.config, null, 2)}\n`);
      } catch (e) {
        this.message = { kind: "error", text: this.L("saveFailed", String(e?.message ?? e)) };
        cx.notify();
        return;
      }
      run("cloud-login.refresh");
      closeOverlay(props().overlay);
    });
  }

  toggleProvider(id, cx) {
    const on = this.form.providers.includes(id);
    this.form.providers = PROVIDER_ORDER.filter((p) => (p === id ? !on : this.form.providers.includes(p)));
    cx.notify();
  }

  renderSettings(t) {
    const field = (el) => el.w_full().px(8).rounded(5).border_1().border_color(t.input).bg(t.background)
      .text_color(t.foreground).text_size(12);
    const row = (label, control) => h_flex().h(34).gap(10).items_center()
      .child(div().flex_none().w(110).text_color(t.muted).child(label))
      .child(div().flex_1().child(control));
    const envRow = (g, label) => h_flex().gap(10).items_start().pt(4)
      .child(div().flex_none().w(110).pt(6).text_color(t.muted).child(label))
      .child(field(Editor.new(this.inputs.env[g])).flex_1().py(4).h(envHeight(this.inputs.env[g].value(), g === "all" ? 3 : 2)));
    const toggle = (id) => {
      const on = this.form.providers.includes(id);
      // A switch: track with a knob that sits right when on.
      return div().id(`provider-${id}`).flex_none().cursor_pointer()
        .tooltip(on ? this.L("shownInFooter") : this.L("hiddenFromFooter"))
        .on_click((_e, cx) => this.toggleProvider(id, cx))
        .child(h_flex().flex_none().w(30).h(18).px(2).rounded(9).items_center()
          .when(on, (el) => el.justify_end().bg(t.solid))
          .when(!on, (el) => el.justify_start().bg(t.raised).border_1().border_color(t.input))
          .child(div().flex_none().size(14).rounded(7).bg(on ? t.solid_foreground : t.dim)));
    };
    // Two tiles, each with sample dots in that palette.
    const dark = settings()?.dark;
    const tile = (mode, label) => {
      const on = this.form.dotColors === mode;
      return v_flex().id(`dots-${mode}`).flex_1().gap(6).px(10).py(8).rounded(6).cursor_pointer()
        .border_1().border_color(on ? t.accent : t.input).bg(on ? t.selected : t.background)
        .hover((st) => st.border_color(on ? t.accent : t.ring))
        .on_click((_e, cx) => { this.form.dotColors = mode; cx.notify(); })
        .child(h_flex().gap(6).items_center()
          .child(div().flex_none().size(12).rounded(6).border_1().border_color(on ? t.accent : t.input)
            .flex().items_center().justify_center()
            .when(on, (el) => el.child(div().size(6).rounded(3).bg(t.accent))))
          .child(div().text_size(12).text_color(on ? t.foreground : t.muted).child(label)))
        .child(h_flex().gap(10).pl(18).items_center().children(DOT_KINDS.map(({ kind, key }) =>
          div().id(`dot-${mode}-${kind}`).flex_none().size(8).rounded(4).bg(dotColor(kind, mode, t, dark)).tooltip(this.L(key)))));
    };
    const dotsRow = v_flex().gap(4).pt(4).pb(2)
      .child(h_flex().gap(10).items_start()
        .child(div().flex_none().w(110).pt(8).text_color(t.muted).child(this.L("dotColors")))
        .child(h_flex().flex_1().gap(8).child(tile("theme", this.L("dotsTheme"))).child(tile("vivid", this.L("dotsVivid")))))
      .child(div().pl(120).text_size(10.5).text_color(t.dim)
        .child(this.L("dotLegend", DOT_KINDS.map((d) => this.L(d.key)))));
    // EN | JA: a segmented switch; the dialog redraws in the chosen language at once.
    const langSwitch = h_flex().flex_none().p(2).gap(2).rounded(6).border_1().border_color(t.input).bg(t.background)
      .children(LANGS.map((lang) => {
        const on = this.form.lang === lang;
        return div().id(`lang-${lang}`).flex_none().w(40).h(22).rounded(4).flex().items_center().justify_center()
          .text_size(11.5).font_semibold().cursor_pointer()
          .when(on, (el) => el.bg(t.solid).text_color(t.solid_foreground))
          .when(!on, (el) => el.text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => this.setLang(lang, cx))
          .child(lang.toUpperCase());
      }));
    const card = (head, rows) => v_flex().mt(10).px(12).pb(8).rounded(7).border_1().border_color(t.border).bg(t.background)
      .child(h_flex().h(36).gap(8).items_center().border_b(1).border_color(t.border).mb(4).child(head))
      .children(rows);
    const head = (icon, name, id) => [
      icon ? svg(icon).flex_none().size(15).text_color(t.foreground) : null,
      div().flex_1().font_semibold().text_size(13).child(name),
      id ? toggle(id) : null,
    ].filter(Boolean);
    const msg = this.message;
    return v_flex().id("settings").w(SETTINGS_W).h(SETTINGS_H).bg(t.popover).text_size(12).text_color(t.foreground)
      .child(h_flex().flex_none().h(44).pl(16).pr(10).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().font_semibold().text_size(14).child(this.L("settingsTitle")))
        .child(this.iconButton(t, "close-settings", this.L("close"), div().text_size(13).child("✕"), () => closeOverlay(props().overlay))))
      .when(Boolean(msg), (el) => el.child(
        // A bar under the title, outside the scrolling body, so it is always seen.
        h_flex().flex_none().px(16).py(8).gap(8).items_start().border_b(1).border_color(t.border)
          .bg(t.raised).text_size(11.5).text_color(msg.kind === "error" ? t.blocked : t.foreground)
          .child(div().flex_none().size(6).mt(5).rounded(3).bg(msg.kind === "error" ? t.blocked : t.accent))
          .child(v_flex().flex_1().children(msg.text.split("\n").map((line) => div().child(line))))
          .child(div().id("msg-close").flex_none().px(4).text_color(t.dim).cursor_pointer()
            .hover((st) => st.text_color(t.foreground))
            .on_click((_e, cx) => { this.message = null; cx.notify(); })
            .child("✕")),
      ))
      .child(
        v_flex().id("settings-body").flex_1().min_h(0).overflow_y_scroll().px(16).pt(2).pb(12)
          .child(card(h_flex().flex_1().gap(8).items_center().children(head(null, this.L("shared"))), [
            row(this.L("language"), h_flex().child(langSwitch)),
            row(this.L("interval"), field(Input.new(this.inputs.intervalSec)).h(28)),
            dotsRow,
            envRow("all", this.L("env")),
          ]))
          .child(card(h_flex().flex_1().gap(8).items_center().children(head(PROVIDERS.gcloud.icon, "GCP", "gcloud")), [
            row(this.L("gcloudPath"), field(Input.new(this.inputs.gcloud)).h(28)),
            envRow("gcloud", this.L("env")),
          ]))
          .child(card(h_flex().flex_1().gap(8).items_center().children(head(PROVIDERS.aws.icon, "AWS", "aws")), [
            row(this.L("profile"), field(Input.new(this.inputs.awsProfile)).h(28)),
            row(this.L("awsPath"), field(Input.new(this.inputs.aws)).h(28)),
            envRow("aws", this.L("env")),
          ]))
          .child(div().pt(10).text_size(11).text_color(t.dim)
            .child(this.L("settingsHelp")))
      )
      .child(
        h_flex().flex_none().h(54).px(16).gap(8).items_center().border_t(1).border_color(t.border)
          .child(this.button(t, "import", this.busy ? this.L("importing") : this.L("importButton"), false, (_e, cx) => this.importFromShell(cx)))
          .child(div().flex_1())
          .child(this.button(t, "cancel", this.L("cancel"), false, () => closeOverlay(props().overlay)))
          .child(this.button(t, "save", this.L("save"), true, (_e, cx) => this.saveSettings(cx))),
      );
  }

  render() {
    const t = theme();
    if (this.settings) return this.renderSettings(t);
    if (this.detail) return this.renderDetail(t);
    return h_flex().id("root").size_full().px(8).gap(4).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .children(this.config.providers.map((id) => this.renderItem(id, t)));
  }
}
