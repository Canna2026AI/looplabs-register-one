const fs = require("fs");
const path = require("path");
const net = require("net");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] && !String(process.argv[i + 1]).startsWith("--")) return process.argv[i + 1];
  return fallback;
}
function firstVal(...vals) {
  for (const v of vals) {
    if (v == null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}
function loadLocalConfig() {
  const local = path.join(__dirname, "config.local.json");
  if (!fs.existsSync(local)) return {};
  try {
    const cfg = JSON.parse(fs.readFileSync(local, "utf8").replace(/^\uFEFF/, ""));
    return cfg && typeof cfg === "object" ? cfg : {};
  } catch {
    return {};
  }
}

const LOCAL_CONFIG = loadLocalConfig();
const PORT = Number(arg("--port", String(LOCAL_CONFIG.debugPort || process.env.DEBUG_PORT || "54539")));
const DIR = arg("--dir", path.join(__dirname, ".private"));
const EMAILS_FILE = arg("--emails", path.join(DIR, "emails.txt"));
const URL_FILE = arg("--url-file", path.join(DIR, "signup-url.txt"));
const CREDS_FILE = arg("--creds", path.join(DIR, "cloudmail-creds.txt"));
const RESULTS_FILE = path.join(DIR, "batch-results.jsonl");
const USED_FILE = path.join(DIR, "used-usernames.txt");
const LIMIT = Number(arg("--limit", "50"));
const START = Number(arg("--start", "0"));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MAIL_BASE = firstVal(arg("--mail-base", ""), process.env.MAIL_BASE, process.env.CLOUDMAIL_BASE, LOCAL_CONFIG.mailBase);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function safePath(url) {
  try { const u = new URL(url); return u.host + u.pathname; } catch { return "unparsed"; }
}
function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port }, () => { s.end(); resolve(true); });
    s.on("error", () => resolve(false));
    s.setTimeout(2000, () => { s.destroy(); resolve(false); });
  });
}
function appendResult(row) {
  fs.appendFileSync(RESULTS_FILE, JSON.stringify(row) + "\n");
}
function loadUsed() {
  const set = new Set();
  if (fs.existsSync(USED_FILE)) {
    for (const line of fs.readFileSync(USED_FILE, "utf8").split(/\r?\n/)) {
      if (line.trim()) set.add(line.trim());
    }
  }
  return set;
}
function saveUsed(name) {
  fs.appendFileSync(USED_FILE, name + "\n");
}
function generateUsername(used) {
  const left = ["Niko", "Mira", "Soren", "Kira", "Nova", "Remy", "Ivo", "Wren", "Pax", "Lune"];
  const right = ["Vale", "Hart", "Lane", "Moss", "Quinn", "Yale", "Frost", "Shore"];
  let name, n = 0;
  do {
    name = left[Math.floor(Math.random() * left.length)] + right[Math.floor(Math.random() * right.length)] + String(Math.floor(10 + Math.random() * 90));
    n++;
  } while (used.has(name) && n < 200);
  used.add(name);
  saveUsed(name);
  return name;
}
function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    let id = 0;
    const timer = setTimeout(() => reject(new Error("ws timeout")), 10000);
    ws.onopen = () => {
      clearTimeout(timer);
      const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
        const mid = ++id;
        const t = setTimeout(() => { pending.delete(mid); rej(new Error("cdp timeout " + method)); }, 25000);
        pending.set(mid, { res, rej, t });
        const msg = { id: mid, method, params };
        if (sessionId) msg.sessionId = sessionId;
        ws.send(JSON.stringify(msg));
      });
      resolve({ ws, send });
    };
    ws.onerror = (err) => { clearTimeout(timer); reject(err); };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej, t } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(t);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      }
    };
  });
}

let mailToken = null;
async function mailReq(method, url, body, token) {
  const headers = {
    "User-Agent": UA,
    "Accept": "application/json,text/plain,*/*",
    "Origin": MAIL_BASE,
    "Referer": MAIL_BASE + "/",
  };
  if (token) headers.Authorization = token;
  const opts = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const resp = await fetch(url, opts);
  const text = await resp.text();
  return { status: resp.status, text };
}
async function mailLogin(creds) {
  const { status, text } = await mailReq("POST", MAIL_BASE + "/api/login", { email: creds.email, password: creds.password });
  if (status !== 200) throw new Error("mail login failed " + status);
  const obj = JSON.parse(text);
  let token = null;
  if (obj && typeof obj === "object") {
    for (const k of ["token", "jwt", "accessToken", "access_token", "data", "result"]) {
      const v = obj[k];
      if (typeof v === "string" && v.length > 40) { token = v; break; }
      if (v && typeof v === "object") {
        for (const k2 of ["token", "jwt", "accessToken", "access_token"]) {
          if (typeof v[k2] === "string" && v[k2].length > 40) { token = v[k2]; break; }
        }
      }
    }
  }
  if (!token) throw new Error("mail token missing");
  mailToken = token;
  return token;
}
function extractCode(item) {
  const blob = ["subject", "text", "content", "html"].map((k) => String(item[k] || "")).join("\n");
  const m = blob.match(/(?:login code|confirmation code|verification code|验证码)[^\d]{0,40}(\d{6})/i);
  if (m) return m[1];
  const codes = [...blob.matchAll(/\b(\d{6})\b/g)].map((x) => x[1]).filter((c) => !c.startsWith("202"));
  return codes[0] || null;
}
async function fetchOtp(creds, email, notBefore) {
  if (!mailToken) await mailLogin(creds);
  for (let attempt = 0; attempt < 15; attempt++) {
    let { status, text } = await mailReq("GET", MAIL_BASE + "/api/allEmail/list?full=1", undefined, mailToken);
    if (status === 401) {
      await mailLogin(creds);
      ({ status, text } = await mailReq("GET", MAIL_BASE + "/api/allEmail/list?full=1", undefined, mailToken));
    }
    if (status !== 200) throw new Error("mail list failed " + status);
    let obj = JSON.parse(text);
    let items = obj;
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      for (const k of ["data", "list", "rows", "result", "emails"]) {
        if (Array.isArray(obj[k])) { items = obj[k]; break; }
        if (obj[k] && typeof obj[k] === "object") {
          for (const k2 of ["list", "rows", "data", "records"]) {
            if (Array.isArray(obj[k][k2])) { items = obj[k][k2]; break; }
          }
        }
      }
    }
    if (!Array.isArray(items)) items = [];
    const matches = items.filter((item) => {
      if (!item || typeof item !== "object") return false;
      const to = String(item.toEmail || item.to || "").toLowerCase();
      const subj = String(item.subject || "");
      const blob = subj + " " + String(item.text || "");
      return to.includes(email) && /LOOP|privy|login code/i.test(blob);
    }).sort((a, b) => String(b.createTime || "").localeCompare(String(a.createTime || "")));
    if (matches.length) {
      const item = matches[0];
      const ts = String(item.createTime || "");
      if (!notBefore || ts >= notBefore) {
        const code = extractCode(item);
        if (code && /^\d{6}$/.test(code)) return { code, createTime: ts, subject: String(item.subject || "").slice(0, 80) };
      }
    }
    await sleep(2000);
  }
  throw new Error("otp not found");
}

async function attachToLoop(signupUrl) {
  const targets = await (await fetch("http://127.0.0.1:" + PORT + "/json/list")).json();
  const pages = targets.filter((t) => t.type === "page");
  let pick = pages.find((p) => /join\.looplabs\.meme/.test(p.url || ""));
  if (!pick) {
    const ver = await (await fetch("http://127.0.0.1:" + PORT + "/json/version")).json();
    const browser = await connectWs(ver.webSocketDebuggerUrl);
    const created = await browser.send("Target.createTarget", { url: signupUrl });
    const attached = await browser.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
    const send = (method, params = {}) => browser.send(method, params, attached.sessionId);
    await send("Runtime.enable");
    await send("Page.enable");
    return { send, ws: browser.ws, targetId: created.targetId, browser };
  }
  let session;
  try { session = await connectWs(pick.webSocketDebuggerUrl); }
  catch {
    const ver = await (await fetch("http://127.0.0.1:" + PORT + "/json/version")).json();
    const browser = await connectWs(ver.webSocketDebuggerUrl);
    const attached = await browser.send("Target.attachToTarget", { targetId: pick.id, flatten: true });
    session = { ws: browser.ws, send: (method, params = {}) => browser.send(method, params, attached.sessionId), browser };
  }
  await session.send("Runtime.enable");
  await session.send("Page.enable");
  try { await session.send("Page.bringToFront"); } catch {}
  return { ...session, targetId: pick.id };
}

function evFn(send) {
  return async (expression, value) => {
    const expr = value === undefined ? expression : ("(" + expression + ")(" + JSON.stringify(value) + ")");
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error("evaluate failed");
    return r.result && r.result.value;
  };
}

const INSPECT = `(() => {
  const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const text = (e) => (e.innerText || e.textContent || "").trim().replace(/\\s+/g, " ");
  const body = (document.body && document.body.innerText || "");
  const dialogs = [...document.querySelectorAll("[role=dialog]")].filter(visible).map(el => text(el).slice(0, 400));
  const buttons = [...document.querySelectorAll("button, [role=button], [role=menuitem]")].filter(visible).map(el => ({
    text: text(el).slice(0, 80), disabled: !!el.disabled, role: el.getAttribute("role") || ""
  }));
  const allBtnText = [...document.querySelectorAll("button")].map(el => (el.innerText || "").trim()).filter(Boolean);
  return {
    origin: location.origin,
    path: location.host + location.pathname,
    buttons,
    allBtnText,
    dialogs,
    readyState: document.readyState,
    navAgeMs: (() => { const n = performance.getEntriesByType("navigation")[0]; return n ? Math.round(performance.now() - n.startTime) : null; })(),
    hasReg: buttons.some(b => b.text === "注册并点亮"),
    hasEmail: !!(document.querySelector("#light-email") || document.querySelector("input[type=email]") || document.querySelector('input[name="email"]')),
    hasSubmit: buttons.some(b => b.text === "继续验证邮箱 →" && !b.disabled),
    hasPrivy: dialogs.some(d => /登录或预注册 LOOP/.test(d)),
    hasConfirmation: /Enter confirmation code/i.test(body),
    hasUsername: /起个用户名|设置用户名|你的用户名/i.test(body),
    hasComplete: buttons.some(b => /^(完成注册|完成)$/.test(b.text) && !b.disabled),
    hasSuccess: /点亮成功|你已加入/.test(body),
    hasLogout: buttons.some(b => b.text === "退出登录"),
    hasUserMenu: buttons.some(b => /^[A-Za-z]{3,12}[A-Za-z]{3,12}\\d{2}$/.test(b.text)),
    risk: /人机验证|captcha|verify you are human|security check|连接钱包|助记词|seed phrase|private key|Connect Wallet/i.test(body + dialogs.join("\\n"))
  };
})()`;

async function inspect(ev) { return ev(INSPECT); }
async function waitFor(ev, pred, timeout, label) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    last = await inspect(ev);
    if (last.origin && last.origin !== "https://join.looplabs.meme") return { ok: false, error: "wrong origin", state: last };
    if (last.risk) return { ok: false, risk: true, state: last, timeout: label };
    if (pred(last)) return { ok: true, state: last };
    await sleep(400);
  }
  return { ok: false, state: last, timeout: label };
}

async function logoutIfNeeded(ev) {
  let state = await inspect(ev);
  if (!state.hasSuccess && !state.hasUserMenu && !/已加入/.test((state.dialogs || []).join(" "))) {
    if (state.hasReg || !state.hasSuccess) return { ok: true, already: true, state };
  }
  if (!state.hasLogout) {
    await ev(`(() => {
      const visible = e => !!e && e.getClientRects().length > 0;
      const btn = [...document.querySelectorAll("button")].find(e => visible(e) && /^[A-Za-z]{3,12}[A-Za-z]{3,12}\\d{2}$/.test(e.innerText.trim()));
      if (btn) btn.click();
      return !!btn;
    })()`);
    await sleep(700);
    state = await inspect(ev);
  }
  if (state.hasLogout) {
    await ev(`(() => {
      const visible = e => !!e && e.getClientRects().length > 0;
      const text = (e) => (e.innerText || e.textContent || "").trim().replace(/\\s+/g, " ");
      const el = [...document.querySelectorAll("[role=menuitem], button, a, [role=button]")].find(e => visible(e) && text(e) === "退出登录");
      if (el) el.click();
      return !!el;
    })()`);
  }
  const done = await waitFor(ev, (s) => s.hasReg && !s.hasSuccess, 15000, "logout");
  return { ok: !!done.ok, state: done.state, risk: done.risk };
}

function isSignupReady(s) {
  if (!s || s.origin !== "https://join.looplabs.meme") return false;
  const pathOk = /\/zh\/(light|i\/)/.test(s.path || "");
  return pathOk && (s.hasReg || s.hasEmail || s.hasSuccess);
}
async function ensureSignupPage(send, ev, signupUrl) {
  const t0 = Date.now();
  await send("Page.navigate", { url: signupUrl });
  await send("Page.enable");
  const loaded = await waitFor(ev, (s) => {
    const fresh = typeof s.navAgeMs === "number" && s.navAgeMs < 20000 && s.navAgeMs <= (Date.now() - t0 + 1500);
    return isSignupReady(s) && s.readyState === "complete" && fresh;
  }, 20000, "navigate");
  if (!loaded.ok) throw new Error("navigate failed");
  await sleep(500);
  return loaded.state;
}

async function startSignup(ev, email) {
  let state = await inspect(ev);
  if (!state.hasEmail && state.hasReg) {
    let waited = { ok: false };
    for (let i = 0; i < 3 && !waited.ok; i++) {
      const clicked = await ev(`(() => {
        const visible = e => !!e && e.getClientRects().length > 0;
        const btn = [...document.querySelectorAll("button")].find(e => visible(e) && e.innerText.trim().replace(/\s+/g, "") === "注册并点亮");
        if (!btn) return { ok: false, reason: "no button" };
        btn.scrollIntoView({ block: "center" });
        btn.click();
        return { ok: true };
      })()`);
      if (!clicked || !clicked.ok) {
        await sleep(800);
        continue;
      }
      waited = await waitFor(ev, (s) => s.hasEmail, 8000, "login-dialog");
      if (waited.risk) return waited;
    }
    if (!waited.ok) return { ok: false, error: "login dialog not found", state: waited.state };
    state = waited.state;
  }
  if (!state.hasEmail) return { ok: false, error: "email field not found", state };

  await ev(function (email) {
    if (location.origin !== "https://join.looplabs.meme") throw new Error("origin");
    const dialog = document.querySelector("[data-testid=light-login][role=dialog]") || document.querySelector("[role=dialog]");
    const input = (dialog && dialog.querySelector("#light-email")) || document.querySelector("#light-email");
    const checks = document.querySelectorAll("[data-testid=light-login] input[type=checkbox], [role=dialog] input[type=checkbox]");
    const visibleChecks = [...checks].filter((e) => e.getClientRects().length);
    if (!input) throw new Error("no email");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, email);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (visibleChecks[0] && !visibleChecks[0].checked) visibleChecks[0].click();
    return true;
  }.toString(), email);

  const ready = await waitFor(ev, (s) => s.hasEmail && s.hasSubmit, 8000, "submit-ready");
  if (ready.risk) return ready;
  await ev(function (email) {
    if (location.origin !== "https://join.looplabs.meme") throw new Error("origin");
    const dialog = document.querySelector("[data-testid=light-login][role=dialog]");
    const input = dialog && dialog.querySelector("#light-email");
    const consent = dialog && dialog.querySelector('input[type="checkbox"]');
    const submit = dialog && dialog.querySelector('button[type="submit"]');
    if (!input || input.value.toLowerCase() !== email || !consent || !consent.checked || !submit || submit.disabled || submit.innerText.trim() !== "继续验证邮箱 →") throw new Error("form changed");
    submit.click();
    return true;
  }.toString(), email);

  const after = await waitFor(ev, (s) => s.hasPrivy || s.hasConfirmation, 20000, "privy-or-otp");
  if (after.risk) return after;
  if (!after.state.hasConfirmation) {
    // Click Continue with Email and/or Submit even if 0-sized
    for (let i = 0; i < 3 && !(await inspect(ev)).hasConfirmation; i++) {
      const clicked = await ev(function (email) {
        const dialog = [...document.querySelectorAll("[role=dialog]")].find((el) => /登录或预注册 LOOP/i.test(el.innerText || ""));
        if (!dialog) return { ok: false, reason: "no privy dialog" };
        const input = dialog.querySelector("#email-input, input[type=email]");
        if (input && (input.value || "").toLowerCase() !== email) {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, email);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
        const buttons = [...dialog.querySelectorAll("button")].filter((b) => /^(Submit|Continue with Email|提交|Continue|继续)$/i.test((b.innerText || "").trim()) && !b.disabled);
        const submit = buttons.find((b) => /^Submit$/i.test((b.innerText || "").trim()) && b.getBoundingClientRect().width > 0)
          || buttons.find((b) => /Continue with Email/i.test((b.innerText || "").trim()))
          || buttons[0];
        if (!submit) return { ok: false, reason: "no continue/submit" };
        submit.click();
        return { ok: true, text: (submit.innerText || "").trim() };
      }.toString(), email);
      if (!clicked || !clicked.ok) break;
      const otp = await waitFor(ev, (s) => s.hasConfirmation, 8000, "otp-after-privy");
      if (otp.ok || otp.risk) return otp;
    }
  }
  const otp = await waitFor(ev, (s) => s.hasConfirmation, 8000, "otp-dialog");
  return otp;
}

async function fillOtpAndFinish(ev, email, code, username) {
  const filled = await ev(function (data) {
    const visible = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const body = (document.body && document.body.innerText) || "";
    if (!/Enter confirmation code/i.test(body) || body.toLowerCase().indexOf(data.email) === -1) return { ok: false, reason: "email or dialog mismatch" };
    const fields = [...document.querySelectorAll("input")].filter((e) => visible(e) && /^code-[0-5]$/.test(e.name) && e.type === "text" && !e.disabled && !e.readOnly);
    if (fields.length !== 6) return { ok: false, reason: "code fields", count: fields.length };
    fields.sort((a, b) => a.name.localeCompare(b.name));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (let i = 0; i < 6; i++) {
      setter.call(fields[i], data.code[i]);
      fields[i].dispatchEvent(new Event("input", { bubbles: true }));
      fields[i].dispatchEvent(new Event("change", { bubbles: true }));
      fields[i].dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: data.code[i] }));
    }
    return { ok: true, boxes: 6 };
  }.toString(), { email, code });
  if (!filled || !filled.ok) return { ok: false, error: "otp not filled", filled };

  const userWait = await waitFor(ev, (s) => s.hasUsername || s.hasComplete || s.hasSuccess, 20000, "username");
  if (userWait.risk) return userWait;
  if (userWait.state && userWait.state.hasSuccess) return { ok: true, state: userWait.state, username: null };

  if (userWait.state && (userWait.state.hasUsername || userWait.state.hasComplete)) {
    const named = await ev(function (name) {
      const visible = (e) => !!e && e.getClientRects().length > 0;
      const dialog = [...document.querySelectorAll("[role=dialog]")].filter(visible).find((e) => /设置用户名|起个用户名|起.{0,8}名字|你的用户名|choose.{0,12}username/i.test(e.innerText)) || document.body;
      const field = [...dialog.querySelectorAll("input")].filter((e) => visible(e) && (e.type === "text" || !e.type))[0];
      if (!field) return { ok: false, reason: "no username field" };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(field, name);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, value: field.value };
    }.toString(), username);
    await sleep(400);
    const clicked = await ev(`(() => {
      const visible = e => !!e && e.getClientRects().length > 0;
      const btn = [...document.querySelectorAll("button, [role=button]")].find(e => {
        const t = (e.innerText || "").trim().replace(/\\s+/g, " ");
        return visible(e) && !e.disabled && /^(完成注册|完成)$/.test(t);
      });
      if (!btn) return { ok: false, reason: "no complete button" };
      btn.click();
      return { ok: true };
    })()`);
    const done = await waitFor(ev, (s) => s.hasSuccess, 20000, "success");
    if (done.state && done.state.hasSuccess) {
      await ev(`(() => {
        const visible = e => !!e && e.getClientRects().length > 0;
        const dlg = [...document.querySelectorAll("[role=dialog]")].find(d => /All set!/i.test(d.innerText || ""));
        if (!dlg) return false;
        const close = [...dlg.querySelectorAll("button")].find(b => visible(b) && ((b.getAttribute("aria-label") || "").toLowerCase().includes("close") || b.innerText.trim() === ""));
        if (close) { close.click(); return true; }
        return false;
      })()`);
      await sleep(500);
    }
    return { ok: !!(done.ok && done.state && done.state.hasSuccess), risk: done.risk, state: done.state, named, clicked, username };
  }
  return { ok: false, error: "username step not found", state: userWait.state };
}

async function registerOne(session, ev, signupUrl, creds, email, used) {
  const started = new Date().toISOString();
  let logout = await logoutIfNeeded(ev);
  if (logout.risk) return { ok: false, error: "intervention", stage: "logout", email };
  await ensureSignupPage(session.send, ev, signupUrl);
  logout = await logoutIfNeeded(ev);
  if (logout.risk) return { ok: false, error: "intervention", stage: "logout2", email };
  const page = await inspect(ev);
  if (!isSignupReady(page) || page.hasSuccess || page.hasUserMenu) {
    await ensureSignupPage(session.send, ev, signupUrl);
  }

  const otpBefore = new Date();
  // Cloud Mail timestamps have been like "2026-12-02 12:00:59" (UTC)
  const notBefore = new Date(otpBefore.getTime() - 30000).toISOString().replace("T", " ").slice(0, 19);

  const startedForm = await startSignup(ev, email);
  if (startedForm.risk) return { ok: false, error: "intervention", stage: "start", email };
  if (!startedForm.ok) return { ok: false, error: startedForm.error || startedForm.timeout || "start failed", stage: "start", email };

  let otp;
  try { otp = await fetchOtp(creds, email, notBefore); }
  catch (e) { return { ok: false, error: String(e.message || e), stage: "otp", email }; }
  const code = otp.code;
  const username = generateUsername(used);
  let result;
  try { result = await fillOtpAndFinish(ev, email, code, username); }
  finally { /* code dropped */ }
  if (result.risk) return { ok: false, error: "intervention", stage: "finish", email, username };
  if (!result.ok) return { ok: false, error: result.error || "finish failed", stage: "finish", email, username };
  return { ok: true, email, username, stage: "success", started };
}

async function main() {
  if (!(await portOpen(PORT))) {
    console.log(JSON.stringify({ ok: false, error: "debug port closed", port: PORT }));
    process.exit(1);
  }
  const signupUrl = firstVal(
    arg("--signup-url", ""),
    fs.existsSync(URL_FILE) ? fs.readFileSync(URL_FILE, "utf8") : "",
    process.env.SIGNUP_URL,
    LOCAL_CONFIG.signupUrl
  );
  if (!MAIL_BASE) {
    console.log(JSON.stringify({ ok: false, error: "missing Cloud Mail base URL; set mailBase in config.local.json, MAIL_BASE, or --mail-base" }));
    process.exit(1);
  }
  if (!signupUrl) {
    console.log(JSON.stringify({ ok: false, error: "missing signup URL; set signupUrl in config.local.json, SIGNUP_URL, --signup-url, or --url-file" }));
    process.exit(1);
  }
  if (!fs.existsSync(EMAILS_FILE) || !fs.existsSync(CREDS_FILE)) {
    console.log(JSON.stringify({ ok: false, error: "missing emails or creds file", emails: EMAILS_FILE, creds: CREDS_FILE }));
    process.exit(1);
  }
  const credLines = fs.readFileSync(CREDS_FILE, "utf8").split(/\r?\n/);
  const creds = { email: credLines[0].trim(), password: credLines[1].trim() };
  const emails = fs.readFileSync(EMAILS_FILE, "utf8").split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@")).slice(START, START + LIMIT);
  const used = loadUsed();

  const session = await attachToLoop(signupUrl);
  const ev = evFn(session.send);
  const summary = { ok: 0, fail: 0, stopped: null, results: [] };

  console.log(JSON.stringify({ event: "batch_start", count: emails.length, first: emails[0] || null, last: emails[emails.length - 1] || null }));

  for (let i = 0; i < emails.length; i++) {
    const email = emails[i];
    let row;
    try {
      row = await registerOne(session, ev, signupUrl, creds, email, used);
    } catch (e) {
      row = { ok: false, email, error: String(e && e.message ? e.message : e), stage: "exception" };
    }
    row.index = i + 1;
    row.at = new Date().toISOString();
    appendResult({ ok: row.ok, index: row.index, email: row.email, username: row.username || null, error: row.error || null, stage: row.stage, at: row.at });
    if (row.ok) {
      summary.ok++;
      console.log(JSON.stringify({ event: "success", index: row.index, total: emails.length, email: row.email, username: row.username, ok: summary.ok, fail: summary.fail }));
    } else {
      summary.fail++;
      console.log(JSON.stringify({ event: "fail", index: row.index, total: emails.length, email: row.email, error: row.error, stage: row.stage, ok: summary.ok, fail: summary.fail }));
      if (row.error === "intervention") {
        summary.stopped = "intervention";
        break;
      }
      if (summary.fail >= 3 && summary.ok === 0) {
        summary.stopped = "three initial failures";
        break;
      }
      if (summary.fail >= 5 && summary.ok < summary.fail) {
        summary.stopped = "too many failures";
        break;
      }
    }
    await sleep(2000);
  }

  try { session.ws.close(); } catch {}
  console.log(JSON.stringify({ event: "batch_done", ok: summary.ok, fail: summary.fail, stopped: summary.stopped, total: emails.length }));
  process.exit(summary.ok > 0 && !summary.stopped ? 0 : 1);
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }));
  process.exit(1);
});
