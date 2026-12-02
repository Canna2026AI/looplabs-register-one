const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const entry = path.join(__dirname, 'register-one.cjs');
const api = fs.existsSync(entry) ? require(entry) : {};
const ACCOUNT = 'user@example.com';
const OTHER = 'other@example.org';
function have(name) { assert.equal(typeof api[name], 'function', `Missing required behavior: ${name}`); }
function withState(fn) {
  const dir = fs.mkdtempSync(path.join(__dirname, '.state-test-'));
  try { return fn(path.join(dir, 'state.json'), dir); }
  finally { for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name)); fs.rmdirSync(dir); }
}
test('accepts any single well-formed email and rejects lists or injection', () => {
  have('assertAccount');
  assert.equal(api.assertAccount('User@example.com'), ACCOUNT);
  assert.equal(api.assertAccount(OTHER), OTHER);
  assert.equal(api.assertAccount('User.Name+tag@Example.ORG'), 'user.name+tag@example.org');
  for (const input of [
    ['a@example.org', 'b@example.org'],
    'user@example.com\nBcc:other@example.org',
    'a@example.org,b@example.org',
    'a@example.org;b@example.org',
    'a@example.org b@example.org',
    'user@example.com other@example.org',
    'not-an-email',
    '',
    'foo@',
    '@example.org',
    'a@example.org\r\nCc:other@example.org'
  ]) assert.throws(() => api.assertAccount(input));
});
test('a persisted request intent prevents a second OTP request', () => {
  have('beginRequest');
  withState(file => {
    api.beginRequest(file, 'owned-target', ACCOUNT);
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(JSON.parse(before).completed, false);
    assert.throws(() => api.beginRequest(file, 'another-target', ACCOUNT));
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });
});
test('two different emails keep separate states and one can start after the other', () => {
  have('beginRequest');
  have('recordOutcome');
  withState((_, dir) => {
    const fileA = path.join(dir, 'state-a.json');
    const fileB = path.join(dir, 'state-b.json');
    api.beginRequest(fileA, 'owned-target', ACCOUNT);
    api.recordOutcome(fileA, {stage:'confirmed',signOutVisible:true,authenticatedEmail:ACCOUNT}, ACCOUNT);
    assert.equal(JSON.parse(fs.readFileSync(fileA,'utf8')).completed, true);
    api.beginRequest(fileB, 'other-target', OTHER);
    const stateB = JSON.parse(fs.readFileSync(fileB,'utf8'));
    assert.equal(stateB.email, OTHER);
    assert.equal(stateB.completed, false);
    assert.ok(stateB.requestIntentAt);
    assert.throws(() => api.beginRequest(fileA, 'second-target', ACCOUNT));
    assert.throws(() => api.beginRequest(fileB, 'second-other-target', OTHER));
    assert.equal(JSON.parse(fs.readFileSync(fileA,'utf8')).completed, true);
  });
});
test('start requires --email; resume uses the only state or asks when several exist', () => {
  have('resolveEmailAndState');
  have('emailStateFile');
  withState((_, dir) => {
    assert.throws(() => api.resolveEmailAndState('start', undefined, dir));
    assert.throws(() => api.resolveEmailAndState('resume', undefined, dir));
    assert.throws(() => api.resolveEmailAndState('check', undefined, dir));
    const fileA = api.emailStateFile(ACCOUNT, dir);
    api.beginRequest(fileA, 't1', ACCOUNT);
    const one = api.resolveEmailAndState('resume', undefined, dir);
    assert.equal(one.email, ACCOUNT);
    assert.equal(one.file, fileA);
    const fileB = api.emailStateFile(OTHER, dir);
    api.beginRequest(fileB, 't2', OTHER);
    assert.throws(() => api.resolveEmailAndState('resume', undefined, dir));
    assert.throws(() => api.resolveEmailAndState('check', undefined, dir));
    const picked = api.resolveEmailAndState('resume', 'Other@example.org', dir);
    assert.equal(picked.email, OTHER);
    assert.equal(picked.file, fileB);
    const startA = api.resolveEmailAndState('start', 'User@example.com', dir);
    assert.equal(startA.email, ACCOUNT);
    assert.equal(startA.file, fileA);
    assert.equal(path.dirname(fileA), dir);
    assert.match(path.basename(fileA), /^single-account-state-[a-z0-9_]+\.json$/);
    assert.equal(path.basename(fileA).includes('..'), false);
  });
});
test('a lookalike host or unsafe scheme cannot receive the personal address', () => {
  have('validatePageUrl');
  assert.equal(api.validatePageUrl('https://join.looplabs.meme/zh/light?invite=DEMO'), true);
  for (const url of ['http://join.looplabs.meme/zh/light','https://join.looplabs.meme.evil.example/','https://join.looplabs.meme@evil.example/','javascript:alert(1)']) assert.throws(() => api.validatePageUrl(url));
});
test('a login prompt containing the email does not count as completed registration', () => {
  have('recordOutcome');
  withState(file => {
    api.beginRequest(file,'owned-target', ACCOUNT);
    api.recordOutcome(file,{stage:'waiting_for_verification',authenticatedEmail:ACCOUNT,signOutVisible:false}, ACCOUNT);
    assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).completed,false);
    assert.throws(() => api.recordOutcome(file,{stage:'confirmed',authenticatedEmail:OTHER,signOutVisible:true}, ACCOUNT));
    assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).completed,false);
  });
});
test('verification codes and page bodies are never copied into persistent state', () => {
  have('recordOutcome');
  withState(file => {
    api.beginRequest(file,'owned-target', ACCOUNT);
    api.recordOutcome(file,{stage:'waiting_for_verification',otp:'582901',pageBody:'secret body 582901'}, ACCOUNT);
    const saved=fs.readFileSync(file,'utf8');
    assert.equal(saved.includes('582901'),false);
    assert.equal(saved.includes('secret body'),false);
  });
});
test('human challenges and wallet signatures pause; ordinary email consent continues', () => {
  have('classifyIntervention');
  assert.equal(api.classifyIntervention('请完成人机验证'), 'human_verification');
  assert.equal(api.classifyIntervention('Please verify you are human'), 'human_verification');
  assert.equal(api.classifyIntervention('请连接钱包并签名'), 'wallet_or_payment');
  assert.equal(api.classifyIntervention('我已阅读并同意服务条款和隐私政策'), null);
});
test('an existing unknown or different signed-in account is never sent through signup again', () => {
  have('sessionAction');
  assert.equal(api.sessionAction({signOutVisible:true,authenticatedEmail:null}, ACCOUNT), 'manual_existing_session');
  assert.equal(api.sessionAction({signOutVisible:true,authenticatedEmail:OTHER}, ACCOUNT), 'manual_existing_session');
  assert.equal(api.sessionAction({signOutVisible:true,authenticatedEmail:ACCOUNT}, ACCOUNT), 'already_authenticated');
  assert.equal(api.sessionAction({signOutVisible:true,authenticatedEmail:OTHER}, OTHER), 'already_authenticated');
  assert.equal(api.sessionAction({signOutVisible:false,authenticatedEmail:null}, ACCOUNT), 'continue_form');
});
test('a signed-in session with hidden email stays unconfirmed without being called a wrong account', () => {
  have('recordOutcome');
  withState(file => {
    api.beginRequest(file,'owned-target', ACCOUNT);
    assert.doesNotThrow(() => api.recordOutcome(file,{stage:'manual_confirmation_required',signOutVisible:true,authenticatedEmail:null}, ACCOUNT));
    assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).completed,false);
  });
});
test('only a matching personal email and signed-in control confirms the outcome', () => {
  have('recordOutcome');
  withState(file => {
    api.beginRequest(file,'owned-target', ACCOUNT);
    api.recordOutcome(file,{stage:'confirmed',signOutVisible:true,authenticatedEmail:ACCOUNT}, ACCOUNT);
    assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).completed,true);
    assert.throws(() => api.beginRequest(file,'second-target', ACCOUNT));
  });
});
test('the run lock prevents a concurrent process from replacing request state', async () => {
  have('withRunLock');
  const dir = fs.mkdtempSync(path.join(__dirname, '.state-test-'));
  const file = path.join(dir, 'state.json');
  try {
    await api.withRunLock(file, async () => {
      api.beginRequest(file, 'owned-target', ACCOUNT);
      const before = fs.readFileSync(file, 'utf8');
      await assert.rejects(api.withRunLock(file, async () => fs.writeFileSync(file, '{}')));
      assert.equal(fs.readFileSync(file, 'utf8'), before);
    });
    await api.withRunLock(file, async () => assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).requestIntentAt));
  } finally { for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name)); fs.rmdirSync(dir); }
});
test('historical completion never reports a currently unconfirmed session as authenticated', () => {
  withState(file => {
    api.beginRequest(file, 'owned-target', ACCOUNT);
    api.recordOutcome(file, {signOutVisible:true,authenticatedEmail:ACCOUNT}, ACCOUNT);
    const result = api.recordOutcome(file, {stage:'manual_confirmation_required',signOutVisible:false,authenticatedEmail:null}, ACCOUNT);
    assert.equal(result.completed, true);
    assert.equal(result.currentAuthenticated, false);
    assert.equal(result.stage, 'manual_confirmation_required');
  });
});
test('only one six-digit user-supplied email code is accepted', () => {
  have('normalizeEmailCode');
  assert.equal(api.normalizeEmailCode(' 123456 '), '123456');
  for (const value of ['12345','1234567','123456,234567','123456\n234567','abc123',null]) assert.throws(() => api.normalizeEmailCode(value));
});

test('an old run lock is preserved and cannot start another action', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, '.state-test-'));
  const file = path.join(dir, 'state.json');
  const lock = file + '.run.lock';
  const exitedPid = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {encoding:'utf8'}));
  const oldLock = JSON.stringify({pid:exitedPid});
  let ran = false;
  try {
    fs.writeFileSync(lock, oldLock);
    await assert.rejects(api.withRunLock(file, async () => { ran = true; }));
    assert.equal(ran, false);
    assert.equal(fs.readFileSync(lock, 'utf8'), oldLock);
  } finally { for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name)); fs.rmdirSync(dir); }
});

function codeFixture(options = {}) {
  const email = options.email || ACCOUNT;
  class Field {
    constructor(properties) { Object.assign(this, {type:'text',inputMode:'numeric',autocomplete:'off',maxLength:-1,disabled:false,readOnly:false,events:[],hidden:false}, properties); }
    get value() { return this.currentValue || ''; }
    set value(value) { this.currentValue = value; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    dispatchEvent(event) { this.events.push(event.type); }
    click() { throw Error('No OTP or resend button may be clicked'); }
  }
  const fields = options.single ? [new Field({autocomplete:'one-time-code',name:'email-code',maxLength:6})] : [0,1,2,3,4,5].map(i => new Field({name:'code-' + i}));
  const dialog = {
    innerText: options.single ? `Email verification code for ${email}` : `Enter confirmation code\nPlease check ${email} for an email from privy.io and enter your code below.`,
    getClientRects() { return options.hidden ? [] : [{}]; },
    querySelectorAll(selector) { if (selector === 'input') return fields; throw Error('Unexpected fixture selector: ' + selector); }
  };
  if (options.mutate) options.mutate(fields, dialog);
  const context = vm.createContext({
    location:{origin:options.origin || 'https://join.looplabs.meme'},
    document:{querySelectorAll(selector) { if (selector === '[role="dialog"]') return options.formOnly ? [] : options.duplicate ? [dialog,dialog] : [dialog]; throw Error('Unexpected fixture selector: ' + selector); }},
    getComputedStyle:element => ({visibility:element.hidden ? 'hidden' : 'visible'}),
    HTMLInputElement:Field,
    Event:class { constructor(type) { this.type = type; } }
  });
  return {fields, inspect(data = {}) { return vm.runInContext('(' + api.emailCodeDialogAction.toString() + ')(' + JSON.stringify({email:ACCOUNT,...data}) + ')', context); }};
}

test('the observed Privy six-box dialog fills each digit without clicking buttons', () => {
  have('emailCodeDialogAction');
  const fixture = codeFixture();
  assert.equal(fixture.inspect().ready, true);
  assert.equal(fixture.inspect({code:'123456'}).filled, true);
  assert.deepEqual(fixture.fields.map(field => field.value), ['1','2','3','4','5','6']);
  assert.deepEqual(fixture.fields.map(field => field.events), Array.from({length:6}, () => ['input','change']));
});

test('the original explicit one-time-code dialog still accepts one complete code', () => {
  have('emailCodeDialogAction');
  const fixture = codeFixture({single:true});
  assert.equal(fixture.inspect({code:'123456'}).filled, true);
  assert.equal(fixture.fields[0].value, '123456');
});

test('OTP filling works for another runtime email when the dialog matches it', () => {
  have('emailCodeDialogAction');
  const fixture = codeFixture({email:OTHER});
  assert.equal(fixture.inspect({email:OTHER,code:'123456'}).filled, true);
  assert.deepEqual(fixture.fields.map(field => field.value), ['1','2','3','4','5','6']);
});

test('OTP filling refuses body forms, hidden or ambiguous dialogs, wrong origins and recipients', () => {
  have('emailCodeDialogAction');
  for (const options of [{formOnly:true},{hidden:true},{duplicate:true},{origin:'https://evil.example'},{email:OTHER},{email:'prefixuser@example.com'}]) {
    const fixture = codeFixture(options);
    assert.equal(fixture.inspect({code:'123456'}).filled, undefined);
    assert.ok(fixture.fields.every(field => field.value === ''));
  }
});

test('six-box filling rejects changed fields and human verification before writing any digit', () => {
  have('emailCodeDialogAction');
  for (const mutate of [fields => { fields[5].name = 'another-code'; }, fields => { fields[3].readOnly = true; }, (fields, dialog) => { dialog.innerText += '\nPlease verify you are human'; }]) {
    const fixture = codeFixture({mutate});
    assert.equal(fixture.inspect({code:'123456'}).filled, undefined);
    assert.ok(fixture.fields.every(field => field.value === ''));
  }
});

test('generateUsername returns a random name instead of Leo', () => {
  const { generateUsername } = api;
  const names = new Set(Array.from({ length: 20 }, () => generateUsername()));
  for (const name of names) {
    assert.match(name, /^[A-Za-z]+\d{2}$/);
    assert.notEqual(name, 'Leo');
  }
  assert.ok(names.size >= 2);
});
