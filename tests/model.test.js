import { test } from "node:test";
import assert from "node:assert/strict";
import {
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
  DEFAULT_INTERVAL_MS,
  FAST_INTERVAL_MS,
  MIN_INTERVAL_MS,
} from "../mods/cloud-login/model.js";

const AWS_CONFIG = `
[profile default]
endpoint_url = http://localhost:10001
region = ap-northeast-1

[sso-session my-sso]
sso_region = ap-northeast-1
sso_start_url = https://example.awsapps.com/start

[profile my-profile]
sso_session = my-sso
sso_account_id = 111
sso_role_name = PowerUser

[profile legacy]
sso_start_url = https://legacy.awsapps.com/start
`;

test("parseConfig: defaults on missing or broken input", () => {
  for (const t of [null, "", "{", "42"]) {
    assert.deepEqual(parseConfig(t), { awsProfile: null, intervalMs: DEFAULT_INTERVAL_MS, providers: ["gcloud", "aws"], env: { all: {}, gcloud: {}, aws: {} }, paths: { gcloud: null, aws: null }, dotColors: "vivid", lang: "en" });
  }
});

test("parseConfig: reads values and clamps the interval", () => {
  const c = parseConfig(JSON.stringify({ awsProfile: " my-profile ", intervalSec: 5, providers: ["aws", "nope"] }));
  assert.equal(c.awsProfile, "my-profile");
  assert.equal(c.intervalMs, MIN_INTERVAL_MS);
  assert.deepEqual(c.providers, ["aws"]);
  assert.deepEqual(parseConfig('{"providers":["x"]}').providers, ["gcloud", "aws"]);
});

test("parseAwsProfiles: profiles only, sso-session sections skipped", () => {
  const ps = parseAwsProfiles(AWS_CONFIG);
  assert.deepEqual(ps.map((p) => p.name), ["default", "my-profile", "legacy"]);
  assert.equal(ps[1].ssoSession, "my-sso");
  assert.equal(ps[2].ssoStartUrl, "https://legacy.awsapps.com/start");
  assert.equal(ps[0].ssoSession, null);
});

test("pickAwsProfile: first SSO profile, or the configured one", () => {
  const ps = parseAwsProfiles(AWS_CONFIG);
  assert.equal(pickAwsProfile(ps, null).name, "my-profile");
  assert.equal(pickAwsProfile(ps, "legacy").name, "legacy");
  assert.equal(pickAwsProfile(ps, "unknown").name, "unknown");
  assert.equal(pickAwsProfile(parseAwsProfiles("[profile a]\nregion=x"), null), null);
});

test("loginCommand: AWS logs in by profile, never by bare --sso-session (default profile's endpoint_url)", () => {
  const ps = parseAwsProfiles(AWS_CONFIG);
  assert.deepEqual(loginCommand("gcloud"), ["gcloud", "auth", "login"]);
  assert.deepEqual(loginCommand("aws", ps[1]), ["aws", "sso", "login", "--profile", "my-profile"]);
  assert.deepEqual(loginCommand("aws", ps[2]), ["aws", "sso", "login", "--profile", "legacy"]);
});

test("loginArgv: runs in a login shell and waits before closing", () => {
  const argv = loginArgv(["aws", "sso", "login", "--profile", "it's"]);
  assert.equal(argv[0], "/bin/zsh");
  assert.equal(argv[1], "-lic");
  assert.match(argv[2], /^aws sso login --profile 'it'\\''s'; /);
  assert.match(argv[2], /read _$/);
  assert.match(argv[2], /'\[Press Enter to close\] '; read _$/);
  assert.match(loginArgv(["gcloud", "auth", "login"], "ja")[2], /'\[Enter で閉じます\] '; read _$/);
});

test("checkCommand", () => {
  assert.deepEqual(checkCommand("gcloud"), ["gcloud", "auth", "print-access-token", "--quiet"]);
  assert.deepEqual(checkCommand("aws", { name: "my-profile" }).slice(-2), ["--profile", "my-profile"]);
});

test("classifyResult: ok with the AWS identity", () => {
  const r = classifyResult("aws", { code: 0, stdout: JSON.stringify({ Arn: "arn:aws:sts::1:assumed-role/AWSReservedSSO_X/me@example.com" }), stderr: "" });
  assert.equal(r.state, "ok");
  assert.equal(r.detail, "arn:aws:sts::1:assumed-role/AWSReservedSSO_X/me@example.com");
  assert.equal(classifyResult("gcloud", { code: 0, stdout: "ya29.token", stderr: "" }).state, "ok");
});

test("classifyResult: login problems are expired", () => {
  const cases = [
    ["aws", "\nError when retrieving token from sso: Token has expired and refresh failed\n"],
    ["aws", "Unable to locate credentials. You can configure credentials by running \"aws configure\"."],
    ["gcloud", "ERROR: (gcloud.auth.print-access-token) Reauthentication failed. cannot prompt during non-interactive execution."],
    ["gcloud", "ERROR: (gcloud.auth.print-access-token) There was a problem refreshing your current auth tokens: ('invalid_grant: Bad Request')\nPlease run:\n\n  $ gcloud auth login"],
    ["gcloud", "ERROR: (gcloud.auth.print-access-token) You do not currently have an active account selected.\nPlease run:\n\n  $ gcloud auth login"],
  ];
  for (const [id, stderr] of cases) {
    const r = classifyResult(id, { code: 1, stdout: "", stderr });
    assert.equal(r.state, "expired", stderr);
    assert.ok(r.detail.length > 0);
  }
});

test("classifyResult: other failures are errors", () => {
  const r = classifyResult("aws", { code: 255, stdout: "", stderr: "Could not connect to the endpoint URL: \"https://sts.amazonaws.com/\"" });
  assert.equal(r.state, "error");
  assert.equal(classifyResult("aws", null).state, "error");
});

test("isMissingError", () => {
  assert.ok(isMissingError(new Error("cannot run gcloud: No such file or directory")));
  assert.ok(!isMissingError(new Error("gcloud took longer than 20 s and was stopped")));
});

test("shouldWarn only on ok -> expired", () => {
  assert.ok(shouldWarn("ok", "expired"));
  assert.ok(!shouldWarn("checking", "expired"));
  assert.ok(!shouldWarn("expired", "expired"));
  assert.ok(!shouldWarn("ok", "error"));
});

test("checkDue: normal and fast pace", () => {
  const now = 1_000_000_000;
  assert.ok(checkDue({ now, lastRun: 0, intervalMs: DEFAULT_INTERVAL_MS, fastUntil: 0 }));
  assert.ok(!checkDue({ now, lastRun: now - 60_000, intervalMs: DEFAULT_INTERVAL_MS, fastUntil: 0 }));
  assert.ok(checkDue({ now, lastRun: now - DEFAULT_INTERVAL_MS, intervalMs: DEFAULT_INTERVAL_MS, fastUntil: 0 }));
  assert.ok(checkDue({ now, lastRun: now - FAST_INTERVAL_MS, intervalMs: DEFAULT_INTERVAL_MS, fastUntil: now + 1 }));
  assert.ok(!checkDue({ now, lastRun: now - FAST_INTERVAL_MS, intervalMs: DEFAULT_INTERVAL_MS, fastUntil: now - 1 }));
});

import { envFor, withEnv, envProblem, parseEnvLines, envLinesText, cliCandidates, importScript, parseImport, buildConfig, ENV_START, ENV_END } from "../mods/cloud-login/model.js";

test("parseConfig: env and paths, secrets dropped even when hand-written", () => {
  const c = parseConfig(JSON.stringify({ env: { AWS_CA_BUNDLE: "/ca.pem", AWS_SECRET_ACCESS_KEY: "x", HTTPS_PROXY: "http://u:p@proxy:8080", N: 1 }, paths: { gcloud: " /g ", aws: "" } }));
  // Only the grouped form is read; stray top-level values are ignored and do not hide the groups.
  assert.deepEqual(c.env, { all: {}, gcloud: {}, aws: {} });
  assert.deepEqual(parseConfig(JSON.stringify({ env: { all: { SSL_CERT_FILE: "/a" }, FOO: "x" } })).env,
    { all: { SSL_CERT_FILE: "/a" }, gcloud: {}, aws: {} });
  assert.deepEqual(c.paths, { gcloud: "/g", aws: null });
  const g = parseConfig(JSON.stringify({ env: { all: { SSL_CERT_FILE: "/s" }, aws: { AWS_CA_BUNDLE: "/a", AWS_SESSION_TOKEN: "x" }, nope: { A: "1" } } }));
  assert.deepEqual(g.env, { all: { SSL_CERT_FILE: "/s" }, gcloud: {}, aws: { AWS_CA_BUNDLE: "/a" } });
});

test("envFor: shared variables, then the CLI's own", () => {
  const c = { env: { all: { A: "1", B: "all" }, gcloud: { G: "g" }, aws: { B: "aws" } } };
  assert.deepEqual(envFor(c, "aws"), { A: "1", B: "aws" });
  assert.deepEqual(envFor(c, "gcloud"), { A: "1", B: "all", G: "g" });
  assert.deepEqual(envFor({}, "aws"), {});
});

test("envProblem: secret names and passwords in URLs are refused", () => {
  assert.equal(envProblem("AWS_CA_BUNDLE", "/x"), null);
  assert.equal(envProblem("AWS_SHARED_CREDENTIALS_FILE", "/x"), null);
  assert.equal(envProblem("HTTPS_PROXY", "http://proxy:8080"), null);
  for (const k of ["AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "GITHUB_TOKEN", "DB_PASSWORD", "OPENAI_API_KEY", "AWS_ACCESS_KEY_ID", "GOOGLE_APPLICATION_CREDENTIALS"]) {
    assert.ok(envProblem(k, "x"), k);
  }
  assert.ok(envProblem("HTTPS_PROXY", "http://user:pass@proxy:8080"));
  assert.ok(envProblem("HTTPS_PROXY", "user:pass@proxy:8080"), "no scheme");
  assert.equal(envProblem("HTTPS_PROXY", "proxy:8080"), null);
  assert.equal(envProblem("SSL_CERT_FILE", "/Library/Application Support/ca.pem"), null);
  for (const k of ["PROXY_PASS", "DB_PWD", "PASS"]) assert.ok(envProblem(k, "x"), k);
  assert.equal(envProblem("PASSAGE_DIR", "x"), null);
  assert.ok(envProblem("1BAD", "x"));
});

test("parseEnvLines and envLinesText", () => {
  const r = parseEnvLines('# comment\n\nAWS_CA_BUNDLE=/a b/ca.pem\nSSL_CERT_FILE = "/q.pem"\nnonsense\nAWS_SESSION_TOKEN=x');
  assert.deepEqual(r.env, { AWS_CA_BUNDLE: "/a b/ca.pem", SSL_CERT_FILE: "/q.pem" });
  assert.equal(r.errors.length, 2);
  assert.equal(envLinesText({ A: "1", B: "/x y" }), "A=1\nB=/x y");
});

test("withEnv and cliCandidates", () => {
  assert.deepEqual(withEnv(["aws", "x"], {}), ["aws", "x"]);
  assert.deepEqual(withEnv(["aws", "x"], { A: "1" }), ["/usr/bin/env", "A=1", "aws", "x"]);
  assert.deepEqual(cliCandidates("aws", null, ["/f"]), ["aws", "/f"]);
  assert.deepEqual(cliCandidates("aws", "/my/aws", ["/f"]), ["/my/aws"]);
});

test("parseImport: only known, non-secret variables and the CLI paths", () => {
  const out = `noise\n${ENV_START}\nPATH=/a:/b\nAWS_CA_BUNDLE=/x.pem\nSSL_CERT_FILE=/Library/App Support/ca.pem\nAWS_SECRET_ACCESS_KEY=nope\nHTTPS_PROXY=http://u:p@h:1\nEMPTY_PROXY=\nCLOUDSDK_PYTHON=/py\n${ENV_END}\n__CLOUD_LOGIN_BIN__gcloud=/g/gcloud\n__CLOUD_LOGIN_BIN__aws=\n`;
  assert.deepEqual(parseImport(out), {
    env: { all: { SSL_CERT_FILE: "/Library/App Support/ca.pem" }, gcloud: { CLOUDSDK_PYTHON: "/py" }, aws: { AWS_CA_BUNDLE: "/x.pem" } },
    paths: { gcloud: "/g/gcloud", aws: null },
    skipped: ["HTTPS_PROXY"],
  });
  assert.equal(parseImport("no markers"), null);
  assert.match(importScript(), /env;.*whence -p gcloud.*whence -p aws/);
});

test("buildConfig: form to config.json, or errors", () => {
  const ok = buildConfig({ awsProfile: " p ", intervalSec: "120", providers: ["aws"], envText: { all: "SSL_CERT_FILE=/s", gcloud: "", aws: "AWS_CA_BUNDLE=/ca.pem" }, paths: { gcloud: "", aws: "/usr/local/bin/aws" } });
  assert.deepEqual(ok, { config: { lang: "en", awsProfile: "p", intervalSec: 120, providers: ["aws"], env: { all: { SSL_CERT_FILE: "/s" }, aws: { AWS_CA_BUNDLE: "/ca.pem" } }, paths: { aws: "/usr/local/bin/aws" } } });
  assert.deepEqual(buildConfig({ intervalSec: "", providers: ["gcloud", "aws"], envText: {} }).config,
    { lang: "en", intervalSec: 300, providers: ["gcloud", "aws"], env: {} });
  const bad = buildConfig({ intervalSec: "5", providers: [], envText: { aws: "AWS_SESSION_TOKEN=x" }, paths: { gcloud: "gcloud" } });
  assert.equal(bad.errors.length, 4);
  assert.ok(bad.errors.some((e) => e.startsWith("AWS: ")));
  assert.ok(bad.errors.includes("Choose at least one service to show"));
  const badJa = buildConfig({ lang: "ja", intervalSec: "5", providers: ["aws"], envText: { all: "nonsense" } });
  assert.deepEqual(badJa.errors, ["確認間隔は 30 秒以上の数字にしてください", "共通: 「nonsense」: 名前=値 の形で書いてください"]);
  // What buildConfig writes, parseConfig reads back.
  assert.deepEqual(parseConfig(JSON.stringify(ok.config)).env, { all: { SSL_CERT_FILE: "/s" }, gcloud: {}, aws: { AWS_CA_BUNDLE: "/ca.pem" } });
});

import {
  parseAwsSessions,
  profileStartUrl,
  awsTokenExpiry,
  parseGcloudExpiry,
  gcloudExpirySql,
  parseArn,
  formatWhen,
  tooltipText as tip,
  detailRows,
} from "../mods/cloud-login/model.js";

test("parseAwsSessions and profileStartUrl", () => {
  const sessions = parseAwsSessions(AWS_CONFIG);
  assert.deepEqual(sessions, { "my-sso": { startUrl: "https://example.awsapps.com/start", region: "ap-northeast-1" } });
  const ps = parseAwsProfiles(AWS_CONFIG);
  assert.equal(profileStartUrl(ps[1], sessions), "https://example.awsapps.com/start");
  assert.equal(profileStartUrl(ps[2], sessions), "https://legacy.awsapps.com/start");
  assert.equal(profileStartUrl(null, sessions), null);
});

test("awsTokenExpiry: the token for this start URL, registrations skipped", () => {
  const texts = [
    JSON.stringify({ startUrl: "https://example.awsapps.com/start", accessToken: "x", expiresAt: "2026-12-04T01:42:18Z" }),
    JSON.stringify({ clientId: "c", expiresAt: "2027-02-16T05:37:18Z" }),
    JSON.stringify({ startUrl: "https://other/start", accessToken: "y", expiresAt: "2026-12-05T00:00:00Z" }),
    "not json",
    null,
  ];
  assert.equal(awsTokenExpiry(texts, "https://example.awsapps.com/start"), Date.parse("2026-12-04T01:42:18Z"));
  assert.equal(awsTokenExpiry(texts, "https://none"), null);
});

test("parseGcloudExpiry reads naive UTC", () => {
  assert.equal(parseGcloudExpiry("2026-12-04 01:13:23.660535\n"), Date.parse("2026-12-04T01:13:23Z"));
  assert.equal(parseGcloudExpiry(""), null);
  assert.equal(gcloudExpirySql("o'k@x"), "select token_expiry from access_tokens where account_id = 'o''k@x'");
});

test("parseArn", () => {
  assert.deepEqual(parseArn("arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_PowerUserAccess_0123456789abcdef/me@example.com"),
    { account: "123456789012", role: "PowerUserAccess", user: "me@example.com" });
  assert.deepEqual(parseArn(null), { account: null, role: null, user: null });
});

test("formatWhen: time today, date otherwise", () => {
  const now = new Date(2026, 11, 4, 9, 0).getTime();
  assert.equal(formatWhen(new Date(2026, 11, 4, 11, 11).getTime(), now), "11:11");
  assert.equal(formatWhen(new Date(2026, 11, 5, 8, 5).getTime(), now), "12/5 08:05");
  assert.equal(formatWhen(0, now), "--");
});

test("tooltipText: one line, in the chosen language", () => {
  const now = new Date(2026, 11, 4, 9, 0).getTime();
  const end = new Date(2026, 11, 4, 11, 11).getTime();
  assert.equal(tip("aws", { state: "ok", sessionEnd: end }, now), "AWS: logged in (until 11:11)");
  assert.equal(tip("aws", { state: "expired" }, now), "AWS: expired");
  assert.equal(tip("aws", undefined, now), "AWS: checking…");
  assert.equal(tip("aws", { state: "ok", sessionEnd: end }, now, "ja"), "AWS: ログイン中（期限: 11:11）");
  assert.equal(tip("gcloud", { state: "expired" }, now, "ja"), "GCP: 切れています");
});

test("detailRows", () => {
  const now = new Date(2026, 11, 4, 9, 0).getTime();
  const aws = {
    state: "ok", profile: "my-profile", session: "my-sso", checkedAt: now,
    until: new Date(2026, 11, 4, 10, 42).getTime(),
    detail: "arn:aws:sts::1:assumed-role/AWSReservedSSO_Power_0123456789abcdef/me@example.com",
  };
  assert.deepEqual(detailRows("aws", aws, now, "ja"), [
    ["プロファイル", "my-profile"], ["SSO セッション", "my-sso"], ["アカウント", "1"], ["ロール", "Power"],
    ["ユーザー", "me@example.com"], ["セッション期限", "学習中（一度切れると分かります）"],
    ["トークン期限", "10:42（自動更新）"], ["最終確認", "09:00"],
  ]);
  assert.deepEqual(detailRows("aws", aws, now), [
    ["Profile", "my-profile"], ["SSO session", "my-sso"], ["Account", "1"], ["Role", "Power"],
    ["User", "me@example.com"], ["Session ends", "Learning (known after it first expires)"],
    ["Token expiry", "10:42 (auto-refresh)"], ["Last check", "09:00"],
  ]);
  assert.deepEqual(detailRows("gcloud", { state: "expired", account: "me@x" }, now), [["Account", "me@x"]]);
});

import { popupHeight } from "../mods/cloud-login/model.js";

test("popupHeight grows with rows and the error box", () => {
  const now = Date.now();
  const ok = popupHeight("gcloud", { state: "ok", account: "a", project: "p", until: now, checkedAt: now }, now);
  const bad = popupHeight("gcloud", { state: "expired", account: "a", project: "p", checkedAt: now, detail: "Reauthentication failed" }, now);
  assert.equal(ok, 42 + 16 + 30 + 5 * 22 + 50);
  assert.equal(bad, 42 + 16 + 30 + 3 * 22 + 44 + 50);
});

import {
  emptyLearn,
  parseLearn,
  observe,
  estimateSessionMs,
  sessionEnd,
  isEndingSoon,
  formatDuration,
  TOKEN_LIFETIME_MS,
} from "../mods/cloud-login/model.js";

const H = 60 * 60 * 1000;
const M = 60 * 1000;

/** Simulates checks every 5 min; the CLI refreshes its 1h token when it runs out, until the session ends. */
function simulate(learn, { loginAt, sessionMs, from, to, loginHint = null }) {
  let l = learn;
  let issued = loginAt;
  for (let now = from; now <= to; now += 5 * M) {
    if (now >= issued + TOKEN_LIFETIME_MS) {
      if (now < loginAt + sessionMs) issued = now;
    }
    const alive = now < issued + TOKEN_LIFETIME_MS;
    l = observe(l, { now, state: alive ? "ok" : "expired", until: alive ? issued + TOKEN_LIFETIME_MS : null, loginHint });
  }
  return l;
}

test("learning: one full AWS session teaches an 8h length", () => {
  const t0 = Date.UTC(2026, 11, 4, 0, 42);
  let l = simulate(emptyLearn(), { loginAt: t0, sessionMs: 8 * H, from: t0, to: t0 + 10 * H });
  assert.equal(l.loginAt, t0);
  assert.ok(l.lower < 8 * H && l.upper >= 8 * H, JSON.stringify(l));
  assert.equal(estimateSessionMs(l), 8 * H);

  // Next login (after expiry) gives an end time right away.
  const t1 = t0 + 24 * H;
  l = observe(l, { now: t1 + M, state: "ok", until: t1 + TOKEN_LIFETIME_MS });
  assert.equal(l.loginAt, t1);
  assert.equal(sessionEnd(l), t1 + 8 * H);
});

test("learning: gcloud uses the credential file time as the login", () => {
  const t0 = Date.UTC(2026, 11, 4, 0, 20);
  const l = simulate(emptyLearn(), { loginAt: t0, sessionMs: 16 * H, from: t0 + 30 * M, to: t0 + 18 * H, loginHint: t0 });
  assert.equal(l.loginAt, t0);
  assert.equal(estimateSessionMs(l), 16 * H);
});

test("learning: no estimate before the first expiry", () => {
  const t0 = Date.UTC(2026, 11, 4, 0, 0);
  const l = simulate(emptyLearn(), { loginAt: t0, sessionMs: 8 * H, from: t0, to: t0 + 3 * H });
  assert.equal(estimateSessionMs(l), null);
  assert.equal(sessionEnd(l), null);
});

test("learning: a re-login while still logged in starts a new session (AWS)", () => {
  const t0 = Date.UTC(2026, 11, 4, 0, 0);
  let l = observe(emptyLearn(), { now: t0, state: "ok", until: t0 + H });
  // 10 minutes later a new token appears while the old one had 50 minutes left: a login.
  l = observe(l, { now: t0 + 10 * M, state: "ok", until: t0 + 10 * M + H });
  assert.equal(l.loginAt, t0 + 10 * M);
  // A refresh near the old token's expiry is not a login.
  l = observe(l, { now: t0 + 70 * M, state: "ok", until: t0 + 70 * M + H });
  assert.equal(l.loginAt, t0 + 10 * M);
});

test("learning: an expiry seen right after a restart still counts (lastState is kept)", () => {
  const t0 = Date.UTC(2026, 11, 4, 0, 0);
  let l = observe({ ...emptyLearn(), loginAt: t0 }, { now: t0 + 7 * H + 30 * M, state: "ok", until: t0 + 8 * H });
  assert.equal(l.lower, 7 * H);
  l = parseLearn(JSON.stringify(l));
  l = observe(l, { now: t0 + 9 * H, state: "expired", until: null });
  assert.equal(l.upper, 9 * H);
  assert.equal(estimateSessionMs(l), 8 * H);
});

test("learning: contradicting bounds (policy changed) keep the newest evidence", () => {
  const t0 = Date.UTC(2026, 11, 4, 0, 0);
  let l = { ...emptyLearn(), loginAt: t0, lower: 7 * H, upper: 8 * H, lastState: "ok", lastUntil: t0 + 11 * H + 5 * M };
  l = observe(l, { now: t0 + 12 * H, state: "ok", until: t0 + 12 * H });
  assert.equal(l.lower, 11 * H);
  assert.equal(l.upper, null);
});

test("isEndingSoon and formatDuration", () => {
  assert.ok(isEndingSoon("ok", 10 * H, 10 * H - 20 * M));
  assert.ok(!isEndingSoon("ok", 10 * H, 10 * H - 40 * M));
  assert.ok(!isEndingSoon("expired", 10 * H, 10 * H));
  assert.ok(!isEndingSoon("ok", null, 0));
  assert.equal(formatDuration(8 * H), "8h");
  assert.equal(formatDuration(7 * H + 30 * M), "7h 30m");
  assert.equal(formatDuration(45 * M), "45m");
});

test("tooltip and popup show the session estimate", () => {
  const now = new Date(2026, 11, 4, 10, 0).getTime();
  const end = new Date(2026, 11, 4, 17, 42).getTime();
  assert.equal(tip("aws", { state: "ok", sessionEnd: end }, now), "AWS: logged in (until 17:42)");
  assert.equal(tip("aws", { state: "ok" }, now), "AWS: logged in (until learning…)");
  const s = { state: "ok", account: "a", loginAt: now - H, sessionEnd: end, sessionMs: 8 * H };
  assert.deepEqual(detailRows("gcloud", s, now).find((r) => r[0] === "Session ends"), ["Session ends", "17:42 (est. 8h)"]);
  assert.deepEqual(detailRows("gcloud", s, now, "ja").find((r) => r[0] === "セッション期限"), ["セッション期限", "17:42（推定 8h）"]);
});

import { loginFailureText } from "../mods/cloud-login/model.js";

test("loginFailureText keeps the last lines", () => {
  assert.equal(loginFailureText({ code: 1, stderr: "a\n\nb\nc\nd\n", stdout: "" }), "b\nc\nd");
  assert.equal(loginFailureText({ code: 2, stderr: "", stdout: "" }), "exit 2");
});

import { loginFinished } from "../mods/cloud-login/model.js";

test("loginFinished: a check shows the login went through (even if it came from elsewhere)", () => {
  assert.equal(loginFinished({ state: "expired" }, { state: "ok", until: 5 }), true);
  assert.equal(loginFinished({ state: "expired" }, { state: "expired" }), false);
  // A re-login while still logged in: done once a new token appears.
  assert.equal(loginFinished({ state: "ok", until: 5 }, { state: "ok", until: 5 }), false);
  assert.equal(loginFinished({ state: "ok", until: 5 }, { state: "ok", until: 9 }), true);
  assert.equal(loginFinished(null, { state: "ok", until: 1 }), true);
});

import { dotColor, dotKind, VIVID } from "../mods/cloud-login/model.js";

test("dot colours: vivid by default, theme on request; grey for the rest", () => {
  const t = { ansi2: "#a6bd91", ansi3: "#d8be87", blocked: "#f0705f", dim: "#696a6d" };
  assert.equal(dotColor("ok", "vivid", t, true), VIVID.dark.ok);
  assert.equal(dotColor("ok", "vivid", t, false), VIVID.light.ok);
  assert.equal(dotColor("ok", "theme", t), "#a6bd91");
  assert.equal(dotColor("soon", "theme", t), "#d8be87");
  assert.equal(dotColor("expired", "theme", t), "#f0705f");
  assert.equal(dotColor("other", "vivid", t), "#696a6d");
  assert.equal(parseConfig('{"dotColors":"theme"}').dotColors, "theme");
  assert.equal(parseConfig('{"dotColors":"neon"}').dotColors, "vivid");
  assert.equal(buildConfig({ intervalSec: "300", providers: ["aws"], envText: {}, dotColors: "theme" }).config.dotColors, "theme");
});

test("dotKind", () => {
  const now = 1000 * 60 * 60 * 10;
  assert.equal(dotKind({ state: "ok" }, now), "ok");
  assert.equal(dotKind({ state: "ok", sessionEnd: now + 10 * 60 * 1000 }, now), "soon");
  assert.equal(dotKind({ state: "expired" }, now), "expired");
  assert.equal(dotKind({ state: "error" }, now), "other");
});

import { pathProblem, cliFiles, splitStatus, hasErrorBox, canLogin, stateText } from "../mods/cloud-login/model.js";

test("pathProblem and paths in config.json", () => {
  assert.equal(pathProblem("/usr/local/bin/aws"), null);
  assert.ok(pathProblem("aws"));
  assert.ok(pathProblem("/opt/a=b/aws"));
  assert.deepEqual(parseConfig(JSON.stringify({ paths: { aws: "/opt/a=b/aws", gcloud: "/g" } })).paths, { gcloud: "/g", aws: null });
  assert.ok(buildConfig({ intervalSec: "300", providers: ["aws"], envText: {}, paths: { aws: "/x=y/aws" } }).errors);
});

test("cliFiles: CLOUDSDK_CONFIG and AWS_CONFIG_FILE move the files", () => {
  assert.deepEqual(cliFiles("/h", {}, {}), { gcloudDir: "/h/.config/gcloud", awsConfig: "/h/.aws/config", awsSsoCache: "/h/.aws/sso/cache" });
  const f = cliFiles("/h", { CLOUDSDK_CONFIG: "~/gc" }, { AWS_CONFIG_FILE: "/etc/aws.conf" });
  assert.equal(f.gcloudDir, "/h/gc");
  assert.equal(f.awsConfig, "/etc/aws.conf");
});

test("splitStatus keeps who-is-logged-in out of the persisted part", () => {
  const { shared, memory } = splitStatus({ state: "ok", until: 5, detail: "arn:...", account: "me@example.com", profile: "p" });
  assert.deepEqual(shared, { state: "ok", until: 5 });
  assert.deepEqual(memory, { detail: "arn:...", account: "me@example.com", profile: "p" });
});

test("no SSO profile: its own message, no login button", () => {
  const s = { state: "noprofile", detail: "~/.aws/config has no profile that uses SSO" };
  assert.equal(tooltipText("aws", s), "AWS: no SSO profile");
  assert.equal(hasErrorBox(s), true);
  assert.equal(canLogin(s), false);
  assert.equal(canLogin({ state: "missing" }), false);
  assert.equal(canLogin({ state: "expired" }), true);
  assert.equal(stateText("noprofile"), "No SSO profile found");
  assert.equal(stateText("noprofile", "ja"), "SSO プロファイルが見つかりません");
  assert.equal(stateText("bogus"), "Checking…");
});

import { MESSAGES, LANGS, DEFAULT_LANG, langOf, tr } from "../mods/cloud-login/i18n.js";

test("i18n: every language has every message, of the same kind", () => {
  const keys = Object.keys(MESSAGES.en).sort();
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(MESSAGES[lang]).sort(), keys, lang);
    for (const k of keys) assert.equal(typeof MESSAGES[lang][k], typeof MESSAGES.en[k], `${lang}.${k}`);
  }
});

test("i18n: language in config.json, lookups and fallbacks", () => {
  assert.equal(DEFAULT_LANG, "en");
  assert.equal(parseConfig(null).lang, "en");
  assert.equal(parseConfig('{"lang":"ja"}').lang, "ja");
  assert.equal(parseConfig('{"lang":"fr"}').lang, "en");
  assert.equal(buildConfig({ lang: "ja", intervalSec: "300", providers: ["aws"], envText: {} }).config.lang, "ja");
  assert.equal(langOf("xx"), "en");
  assert.equal(tr("ja", "save"), "保存");
  assert.equal(tr("xx", "save"), "Save");
  assert.equal(tr("en", "importDone", 1), "Filled in 1 variable. Check them and press Save.");
  assert.equal(tr("en", "no-such-key"), "no-such-key");
});
