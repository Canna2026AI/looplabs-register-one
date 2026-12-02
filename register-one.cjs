'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline/promises');
function loadSignupUrl() {
  const fromEnv = process.env.SIGNUP_URL;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const local = path.join(__dirname, 'config.local.json');
  if (fs.existsSync(local)) {
    const cfg = JSON.parse(fs.readFileSync(local, 'utf8').replace(/^\uFEFF/, ''));
    if (cfg && typeof cfg.signupUrl === 'string' && cfg.signupUrl.trim()) return cfg.signupUrl.trim();
  }
  return 'https://join.looplabs.meme/zh/light';
}
const SIGNUP_URL = loadSignupUrl();
const ORIGIN = 'https://join.looplabs.meme';
const STATE_DIR = path.join(__dirname, '.private');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function assertAccount(value) {
  if (typeof value !== 'string' || /[\r\n,;\s]/.test(value) || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(value)) throw Error('本助手只处理一个格式正确的单个邮箱。');
  return value.toLowerCase();
}
function emailStateFile(email, dir = STATE_DIR) {
  const account = assertAccount(email);
  const safe = account.replace(/[^a-z0-9]/g, ch => '_' + ch.charCodeAt(0).toString(16) + '_');
  return path.join(dir, 'single-account-state-' + safe + '.json');
}
function listEmailStates(dir = STATE_DIR) {
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/^single-account-state-.+\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    const state = loadState(file);
    if (!state.email) continue;
    found.push({ file, email: assertAccount(state.email) });
  }
  return found;
}
function resolveEmailAndState(mode, emailArg, dir = STATE_DIR) {
  if (emailArg !== undefined) {
    const email = assertAccount(emailArg);
    return { email, file: emailStateFile(email, dir) };
  }
  if (mode === 'start') throw Error('--start 必须通过 --email 指定单个邮箱。');
  const states = listEmailStates(dir);
  if (states.length === 1) return { email: states[0].email, file: states[0].file };
  if (states.length === 0) throw Error('没有找到已保存的邮箱状态，请使用 --email 指定单个邮箱。');
  throw Error('存在多个邮箱状态，请使用 --email 指定要继续的单个邮箱。');
}
function validatePageUrl(value) {
  const url = new URL(value);
  if (url.origin !== ORIGIN || url.username || url.password) throw Error('网页已离开指定平台，操作已暂停。');
  return true;
}
function loadState(file) {
  if (!fs.existsSync(file)) return {};
  const state = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (state.email) assertAccount(state.email);
  return state;
}
function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp-' + process.pid;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}
async function withRunLock(file, action) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + '.run.lock';
  let handle;
  try { handle = fs.openSync(lock, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Error('单账号助手已有运行锁，请返回原来的窗口继续。若旧窗口已关闭，请联系我继续处理；不会自动清除旧锁。');
  }
  try {
    fs.writeFileSync(handle, JSON.stringify({pid:process.pid}));
    return await action();
  } finally { fs.closeSync(handle); fs.unlinkSync(lock); }
}
function normalizeEmailCode(value) {
  if (typeof value !== 'string' || !/^\s*\d{6}\s*$/.test(value)) throw Error('请只提供本次收到的一组6位数字邮箱验证码。');
  return value.trim();
}
function beginRequest(file, targetId, email) {
  const account = assertAccount(email);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lockFile = file + '.lock';
  let handle;
  try {
    handle = fs.openSync(lockFile, 'wx');
    const old = loadState(file);
    if (old.email && assertAccount(old.email) !== account) throw Error('状态文件中的邮箱与指定邮箱不一致。');
    if (old.requestIntentAt || old.completed) throw Error('此本人账号已有发码记录；请使用继续验证，不会再次自动发码。');
    const next = { schemaVersion: 1, email: account, signupUrl: SIGNUP_URL, targetId, stage: 'request_intent', requestIntentAt: new Date().toISOString(), completed: false };
    saveState(file, next);
    return next;
  } finally {
    if (handle !== undefined) { fs.closeSync(handle); fs.unlinkSync(lockFile); }
  }
}
function recordOutcome(file, outcome, email) {
  const account = assertAccount(email);
  const state = loadState(file);
  if (state.email && assertAccount(state.email) !== account) throw Error('状态文件中的邮箱与指定邮箱不一致。');
  if (outcome.signOutVisible && outcome.authenticatedEmail && outcome.authenticatedEmail !== account) throw Error('网页账号与指定本人邮箱不一致；没有记录成功。');
  const currentAuthenticated = outcome.signOutVisible === true && outcome.authenticatedEmail === account;
  const completed = !!state.completed || currentAuthenticated;
  const next = { ...state, email: account, stage: currentAuthenticated ? 'authenticated' : String(outcome.stage || 'waiting_for_verification'), completed, currentAuthenticated, updatedAt: new Date().toISOString() };
  saveState(file, next);
  return next;
}
function sessionAction(view, email) {
  const account = assertAccount(email);
  if (!view.signOutVisible) return 'continue_form';
  return view.authenticatedEmail === account ? 'already_authenticated' : 'manual_existing_session';
}
function classifyIntervention(text) {
  if (/请完成.{0,8}人机验证|请确认.{0,8}真人|verify you are human|security check|complete the captcha/i.test(text)) return 'human_verification';
  if (/连接钱包|钱包.{0,8}签名|助记词|私钥|支付|转账|sign.{0,20}transaction|connect.{0,12}wallet|seed phrase|private key/i.test(text)) return 'wallet_or_payment';
  return null;
}
async function connect(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Error('无法读取现有浏览器连接。');
  const version = await response.json();
  const endpoint = new URL(version.webSocketDebuggerUrl);
  if (endpoint.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) throw Error('只允许连接本机浏览器。');
  const socket = new WebSocket(endpoint.href);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('连接现有浏览器超时。')), 8000);
    socket.onopen = () => { clearTimeout(timer); resolve(); };
    socket.onerror = () => { clearTimeout(timer); reject(Error('现有浏览器连接失败。')); };
  });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    message.error ? entry.reject(Error('浏览器未能完成本次界面操作。')) : entry.resolve(message.result);
  };
  socket.onclose = () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('浏览器连接已断开。')); } pending.clear(); };
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('网页界面操作超时。')); }, 20000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  return { call, close() { for (const entry of pending.values()) clearTimeout(entry.timer); socket.close(); } };
}
async function evaluate(browser, sessionId, fn, value) {
  const expression = '(' + fn.toString() + ')(' + JSON.stringify(value) + ')';
  const result = await browser.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (result.exceptionDetails) throw Error('网页结构已变化或需要本人操作；已停止自动点击。');
  return result.result.value;
}
async function snapshot(browser, sessionId, email) {
  const account = assertAccount(email);
  return evaluate(browser, sessionId, function (email) {
    if (location.origin !== 'https://join.looplabs.meme') return {url:location.origin+location.pathname,wrongOrigin:true,registrationVisible:false,dialogVisible:false,signOutVisible:false,authenticatedEmail:null,dialogText:''};
    const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
    const dialog = document.querySelector('[data-testid="light-login"][role="dialog"]');
    const input = dialog?.querySelector('#light-email');
    const submit = dialog?.querySelector('button[type="submit"]');
    const checks = dialog ? [...dialog.querySelectorAll('input[type="checkbox"]')].filter(visible) : [];
    const registration = [...document.querySelectorAll('button')].find(e => visible(e) && e.innerText.trim() === '注册并点亮');
    const inputs = [...document.querySelectorAll('input')].filter(visible);
    const privyCodeVisible = dialogs.some(scope => {
      if (!/Enter confirmation code/i.test(scope.innerText) || !(scope.innerText.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).some(value => value.toLowerCase() === email)) return false;
      const fields = [...scope.querySelectorAll('input')].filter(visible);
      return fields.length === 6 && new Set(fields.map(field => field.name)).size === 6 && fields.every(field => /^code-[0-5]$/.test(field.name) && field.type === 'text' && field.inputMode === 'numeric' && field.autocomplete === 'off' && field.maxLength === -1);
    });
    const otpVisible = inputs.some(e => e.autocomplete === 'one-time-code') || privyCodeVisible;
    const signOutVisible = [...document.querySelectorAll('button,a,[role="menuitem"]')].some(e => /^(退出登录|登出|Sign out|Log out)$/i.test(e.textContent.trim()));
    const text = dialogs.map(e => e.innerText).join('\n');
    return { url: location.origin + location.pathname, title: document.title, registrationVisible: !!registration, dialogVisible: visible(dialog), emailVisible: visible(input), checkboxCount: checks.length, checkboxChecked: checks[0]?.checked === true, submitPresent: visible(submit), submitEnabled: visible(submit) && !submit.disabled, submitText: submit?.innerText?.trim(), emailMatches: visible(input) && input.value.toLowerCase() === email, otpVisible, dialogText: text, signOutVisible, authenticatedEmail: null };
  }, account);
}
async function waitForUi(browser, sessionId, predicate, email, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const data = await snapshot(browser, sessionId, email); if (data.url.startsWith(ORIGIN)) { validatePageUrl(data.url); if (predicate(data)) return data; } }
    catch (error) { if (Date.now() + 500 >= deadline) throw error; }
    await wait(300);
  }
  throw Error('等待网页界面超时，请查看打开的网页。');
}
function generateUsername() {
  const left = ['Niko', 'Mira', 'Soren', 'Kira', 'Nova', 'Remy', 'Ivo', 'Wren', 'Pax', 'Lune'];
  const right = ['Vale', 'Hart', 'Lane', 'Moss', 'Quinn', 'Yale', 'Frost', 'Shore'];
  return left[Math.floor(Math.random() * left.length)] + right[Math.floor(Math.random() * right.length)] + String(Math.floor(10 + Math.random() * 90));
}
async function usernameStep(browser, sessionId, name) {
  return evaluate(browser, sessionId, function (name) {
    if (location.origin !== 'https://join.looplabs.meme') throw Error('Wrong origin');
    const visible = e => !!e && e.getClientRects().length > 0;
    const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find(e => /设置用户名|起.{0,8}名字|你的用户名|choose.{0,12}username/i.test(e.innerText));
    if (!dialog || /签名|支付|连接钱包|助记词|private key|seed phrase/i.test(dialog.innerText)) return { action: 'none' };
    const fields = [...dialog.querySelectorAll('input')].filter(e => visible(e) && ['text', ''].includes(e.type));
    const buttons = [...dialog.querySelectorAll('button')].filter(e => visible(e) && !e.disabled && /^(完成注册|完成|继续|确定|保存并继续)$/.test(e.innerText.trim()));
    if (fields.length !== 1 || buttons.length !== 1) return { action: 'manual_username_review' };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(fields[0], name);
    fields[0].dispatchEvent(new Event('input', { bubbles: true }));
    fields[0].dispatchEvent(new Event('change', { bubbles: true }));
    return { action: 'username_filled_review_required' };
  }, name);
}
function emailCodeDialogAction(data) {
  if (location.origin !== 'https://join.looplabs.meme') return {ready:false};
  const visible = element => !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible).filter(scope => {
    const recipients = scope.innerText.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
    return recipients.length > 0 && recipients.every(email => email.toLowerCase() === data.email) && /验证码|verification code|one.time code|check your email|Enter confirmation code/i.test(scope.innerText);
  });
  if (dialogs.length !== 1) return {ready:false};
  const scope = dialogs[0];
  if (/人机验证|captcha|verify you are human|security check|连接钱包|签名|支付|转账|wallet|transaction|seed phrase|private key/i.test(scope.innerText)) return {ready:false};
  const fields = [...scope.querySelectorAll('input')].filter(visible);
  const single = fields.filter(field => field.autocomplete === 'one-time-code');
  let targets;
  if (single.length === 1 && (single[0].maxLength <= 0 || single[0].maxLength === 6)) targets = single;
  else if (/Enter confirmation code/i.test(scope.innerText) && fields.length === 6 && new Set(fields.map(field => field.name)).size === 6 && fields.every(field => /^code-[0-5]$/.test(field.name) && field.type === 'text' && field.inputMode === 'numeric' && field.autocomplete === 'off' && field.maxLength === -1)) targets = fields.sort((left, right) => left.name.localeCompare(right.name));
  else return {ready:false};
  if (targets.some(field => field.disabled || field.readOnly)) return {ready:false};
  if (data.code === undefined) return {ready:true};
  if (typeof data.code !== 'string' || !/^\d{6}$/.test(data.code)) return {ready:false};
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  for (let index = 0; index < targets.length; index++) {
    setter.call(targets[index], targets.length === 1 ? data.code : data.code[index]);
    targets[index].dispatchEvent(new Event('input', {bubbles:true}));
    targets[index].dispatchEvent(new Event('change', {bubbles:true}));
  }
  return {ready:true,filled:true};
}
async function fillEmailCode(browser, sessionId, value, email, file) {
  const account = assertAccount(email);
  let code = normalizeEmailCode(value);
  try {
    const view = await snapshot(browser, sessionId, account);
    validatePageUrl(view.url);
    if (classifyIntervention(view.dialogText)) throw Error('页面要求本人安全验证或钱包操作，已暂停填码。');
    const ready = await evaluate(browser, sessionId, emailCodeDialogAction, {email:account});
    if (!ready.ready) throw Error('没有识别到明确对应本人邮箱的验证码弹窗；请直接在网页填写。');
    const state = loadState(file);
    if (state.otpFillAttemptAt) throw Error('此页面已经自动填码一次，请在网页检查；不会自动重试。');
    saveState(file, {...state,otpFillAttemptAt:new Date().toISOString()});
    const result = await evaluate(browser, sessionId, emailCodeDialogAction, {email:account,code});
    if (!result.filled) throw Error('验证码弹窗已变化，请直接在网页检查；不会自动重试。');
    return result;
  } finally { code = ''; }
}
function parseArgs(argv) {
  let mode = 'check'; let port = 54537; let explicitMode = false; let emailArg; let help = false;
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i];
    if (['--check', '--start', '--resume'].includes(argument)) { if (explicitMode) throw Error('一次只能选择一种运行方式。'); mode = argument.slice(2); explicitMode = true; }
    else if (argument === '--port') { port = Number(argv[++i]); if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('浏览器端口无效。'); }
    else if (argument === '--email') {
      if (emailArg !== undefined) throw Error('只能指定一个邮箱。');
      const value = argv[++i];
      if (value === undefined || String(value).startsWith('--')) throw Error('请在 --email 后提供单个邮箱。');
      emailArg = value;
    }
    else if (argument === '--help') help = true;
    else throw Error('不支持该参数；此助手没有批量或切换邮箱功能。');
  }
  return { mode, port, emailArg, help };
}
async function run(options, email, stateFile) {
  const { mode, port } = options;
  const old = loadState(stateFile);
  if (old.email && assertAccount(old.email) !== email) throw Error('状态文件中的邮箱与指定邮箱不一致。');
  if (mode === 'start' && (old.requestIntentAt || old.completed)) throw Error('此本人邮箱已发起过验证，请双击“继续网页验证.cmd”。');
  if (mode === 'resume' && !old.targetId) throw Error('还没有可以继续的本人验证页面。');
  const browser = await connect(port);
  let sessionId;
  try {
    let targetId = old.targetId;
    if (targetId) {
      try { ({ sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true })); }
      catch { if (old.requestIntentAt) throw Error('原验证标签已关闭；请本人从网页继续，不会自动重新发码。'); targetId = null; }
    }
    if (!targetId) {
      ({ targetId } = await browser.call('Target.createTarget', { url: SIGNUP_URL, background: mode === 'check' }));
      ({ sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true }));
      saveState(stateFile, { email, signupUrl: SIGNUP_URL, targetId, stage: 'prepared', completed: false });
    }
    let view = await waitForUi(browser, sessionId, s => s.registrationVisible || s.dialogVisible || s.otpVisible || s.signOutVisible, email);
    const initialAction = sessionAction(view, email);
    if (initialAction !== 'continue_form') {
      recordOutcome(stateFile,{stage:'manual_existing_session',authenticatedEmail:view.authenticatedEmail,signOutVisible:view.signOutVisible}, email);
      console.log(initialAction === 'already_authenticated' ? '已确认本人账号已登录，没有发起重复注册。' : '浏览器已有登录会话，但页面未确认是指定本人邮箱；请本人核对，自动流程已暂停。');
      return;
    }
    if (!view.dialogVisible && view.registrationVisible && !old.requestIntentAt) {
      await browser.call('Target.activateTarget', {targetId});
      console.log('请先在打开的网页点击“注册并点亮”，显示邮箱登录弹窗后，再运行本助手。');
      return;
    }
    const intervention = classifyIntervention(view.dialogText);
    if (intervention) { recordOutcome(stateFile, { stage: intervention }, email); console.log('网页要求本人安全验证或钱包操作；自动流程已暂停，请本人查看网页。'); return; }
    if (view.authenticatedEmail === email && view.signOutVisible) { recordOutcome(stateFile, { ...view, stage: 'authenticated' }, email); console.log('已确认此本人账号处于登录状态，没有创建重复账号。'); return; }
    if (mode === 'check') {
      if (!view.emailVisible || view.checkboxCount !== 1 || !view.submitPresent || view.submitText !== '继续验证邮箱 →') throw Error('预检查未通过：网页表单与已核对版本不一致。');
      console.log(JSON.stringify({ mode: 'check', formReady: true, email, verificationRequested: false, accountCreated: false }));
      return;
    }
    await browser.call('Target.activateTarget', { targetId });
    if (mode === 'start') {
      if (!view.emailVisible || view.checkboxCount !== 1 || !view.submitPresent) throw Error('没有找到唯一的正常邮箱注册表单。');
      await evaluate(browser, sessionId, function (email) {
        if (location.origin !== 'https://join.looplabs.meme') throw Error('Wrong origin');
        const dialog = document.querySelector('[data-testid="light-login"][role="dialog"]');
        const input = dialog?.querySelector('#light-email');
        const checks = dialog ? [...dialog.querySelectorAll('input[type="checkbox"]')].filter(e => e.getClientRects().length) : [];
        if (!input || checks.length !== 1) throw Error('Form changed');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, email);
        input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
        if (!checks[0].checked) checks[0].click();
        return true;
      }, email);
      view = await waitForUi(browser, sessionId, s => s.emailMatches && s.checkboxChecked && s.submitEnabled, email);
      if (classifyIntervention(view.dialogText)) throw Error('出现本人安全验证，已暂停。');
      beginRequest(stateFile, targetId, email);
      await evaluate(browser, sessionId, function (email) {
        if (location.origin !== 'https://join.looplabs.meme') throw Error('Wrong origin');
        const dialog = document.querySelector('[data-testid="light-login"][role="dialog"]');
        const input = dialog?.querySelector('#light-email');
        const consent = dialog?.querySelector('input[type="checkbox"]');
        const submit = dialog?.querySelector('button[type="submit"]');
        if (!input || input.value.toLowerCase() !== email || !consent?.checked || !submit || submit.disabled || submit.innerText.trim() !== '继续验证邮箱 →') throw Error('Form changed');
        submit.click(); return true;
      }, email);
      recordOutcome(stateFile, { stage: 'verification_requested_result_pending' }, email);
      console.log('已提交这个本人邮箱的验证请求。请查看网页是否提示验证码已发送。');
    }
    console.log('收到本人邮箱验证码后，可以在这里粘贴一组6位数字，脚本只填一次。也可以在网页手动填写后按回车。');
    const input = createInterface({ input: process.stdin, output: process.stdout });
    try {
      let code = await input.question('本次邮箱验证码（留空表示已手动填写）：');
      if (code.trim()) {
        try { await fillEmailCode(browser, sessionId, code, email, stateFile); console.log('已填入邮箱验证码，请查看网页是否自动验证；如有确认按钮，请在网页点击。'); }
        finally { code = ''; }
        await wait(1000);
      }
    } finally { input.close(); }
    view = await snapshot(browser, sessionId, email); validatePageUrl(view.url);
    const risk = classifyIntervention(view.dialogText);
    if (risk) { recordOutcome(stateFile, { stage: risk }, email); console.log('仍有需要本人处理的安全/钱包步骤，已暂停。'); return; }
    const username = generateUsername();
    const nickname = await usernameStep(browser, sessionId, username);
    if (nickname.action === 'username_filled_review_required') console.log('已填写用户名 ' + username + '，请本人核对并点击网页的完成按钮。');
    else if (nickname.action === 'manual_username_review') console.log('网页出现用户名步骤，请在网页填写并完成。');
    view = await snapshot(browser, sessionId, email);
    const result = recordOutcome(stateFile, { stage: 'manual_confirmation_required', authenticatedEmail: view.authenticatedEmail, signOutVisible: view.signOutVisible }, email);
    console.log(result.currentAuthenticated ? '已确认本人邮箱对应的账号处于登录状态。' : '尚未自动确认注册/登录成功；请以网页账号页为准。可用“继续网页验证.cmd”再次检查，不会重新发码。');
  } finally { browser.close(); }
}
async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('单账号助手：默认预检查；--start 自动填写并请求一次验证码；--resume 继续已有验证页面。请通过 --email 指定单个邮箱。');
    return;
  }
  const resolved = resolveEmailAndState(options.mode, options.emailArg);
  return withRunLock(resolved.file, () => run(options, resolved.email, resolved.file));
}
module.exports = { assertAccount, validatePageUrl, beginRequest, recordOutcome, classifyIntervention, sessionAction, withRunLock, normalizeEmailCode, emailCodeDialogAction, emailStateFile, resolveEmailAndState, parseArgs, generateUsername, loadSignupUrl };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
