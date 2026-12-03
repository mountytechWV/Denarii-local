// Strategy versioning migration, journal schema v3 (SCHEMA_MIGRATIONS[3]):
// archives saved answers outside each trade's pinned version (never deleted),
// reconstructs Version 0 for trades answered only against old rules, and
// recomputes the stored scores. journalData.version is the done flag; a throw
// anywhere in unlockApp's migration block restores the pre-migration snapshot.
// Same harness as session-guards.test.js: real functions are cut out of the
// source and run inside a `with` scope where unknown globals are inert.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const APP = read('Denarii.js');
const MAIN = read('electron/main.js');
const JNL = read('js/pages/journal.js');

function extractFrom(src, start, label) {
    if (start < 0) throw new Error(label + ' not found');
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(label + ': unbalanced braces');
}
function extractFunction(src, name) {
    let start = src.indexOf('function ' + name + '(');
    if (start >= 6 && src.slice(start - 6, start) === 'async ') start -= 6;
    return extractFrom(src, start, name);
}

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});

const FNS = ['calculateStrategyScore', '_strategyScorePrevRules', '_effectiveStars', 'calculateGradeWithMandatory',
    '_strategyVersions', '_strategyPinnedVersion', '_strategyRulesFor', '_strategyVersionLabel', '_ruleChecklistView',
    '_strategyVersioningPlan', '_strategyVersioningSummary', '_contractMultiplier', 'unlockApp', 'importFromJSON'];
const SCHEMA_LINE = APP.match(/const CURRENT_SCHEMA_VERSION = \d+;/)[0];
const MIGRATIONS = extractFrom(APP, APP.indexOf('const SCHEMA_MIGRATIONS = {'), 'SCHEMA_MIGRATIONS') + ';';
const DRY_RUN = extractFrom(APP, APP.indexOf('window.denariiVersioningDryRun = function'), 'dry run') + ';';

// vals override the defaults; calls records saves (as copies) and alerts.
function sandbox(jd, vals) {
    const calls = { saves: [], alerts: [] };
    const win = { migrateBrokerAccounts: () => false, populateBrokerAccountDropdowns() {}, renderBrokerAccountsList() {},
        showPromptModal: async () => null };
    const target = Object.assign({
        journalData: jd, window: win,
        console: { log() {}, table() {}, warn() {}, info() {}, error() {} },
        getAuthRecord: async () => ({ id: 'acct', username: 'u' }),
        sessionDek: 'dek', sessionPassword: 'pw', currentUsername: 'u',
        ensureDemoStrategiesExist: () => false, backfillStrategiesFromExistingTrades: () => false,
        ensureStarterTags: () => false, migrateNotesFields: () => false, seedSystemTemplates: () => false,
        _clearDeletedNamesInUse: () => false,
        saveToIndexedDB: async () => { calls.saves.push(JSON.parse(JSON.stringify(target.journalData))); return { ok: true }; },
        alert: m => { calls.alerts.push(String(m)); },
        _runCloudMigration: undefined, _startBackfillIfNeeded: undefined, _runStrategyVersioningMigration: undefined,
        setTimeout: () => 0,
    }, vals);
    const scope = new Proxy(target, {
        has: (t, k) => typeof k === 'string',
        get: (t, k) => {
            if (typeof k !== 'string') return undefined;
            if (k in t) return t[k];
            if (k in globalThis) return globalThis[k];
            return inert;
        },
    });
    const code = SCHEMA_LINE + '\n' + MIGRATIONS + '\n' + FNS.map(n => extractFunction(APP, n)).join('\n') + '\n' + DRY_RUN;
    const fns = new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + FNS.join(',') + ', SCHEMA_MIGRATIONS, CURRENT_SCHEMA_VERSION };\n})(); }')(scope);
    return { fns, calls, win, g: target };
}

const clone = v => JSON.parse(JSON.stringify(v));
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 40); i++) await tick(); }

// Current rules: 1, 2, 3 (mandatory) and 5 (mandatory, losses only).
function strategy(over) {
    return Object.assign({
        id: 501, name: 'Sample Strategy', created: '2026-01-01T00:00:00.000Z',
        groups: [
            { id: 1, name: 'Entry', rules: [
                { id: 1, text: 'Rule one', stars: 3, isMandatory: false, showWhen: 'always' },
                { id: 2, text: 'Rule two', stars: 2, isMandatory: false, showWhen: 'always' },
                { id: 3, text: 'Rule three', stars: 5, isMandatory: true, showWhen: 'always' },
            ] },
            { id: 2, name: 'Exit', rules: [
                { id: 5, text: 'Rule five', stars: 5, isMandatory: true, showWhen: 'loser' },
            ] },
        ],
    }, over);
}
const entry = (id, over) => Object.assign({ id, text: 'Rule ' + id, groupName: 'Old', stars: 3, isMandatory: false,
    showWhen: 'always', followed: true, answered: true }, over);
const snap = (rules, over) => Object.assign({ strategyId: 501, strategyName: 'Sample Strategy', followedRules: rules.filter(e => e.followed).map(e => e.id),
    actualScore: 0, maxScore: 54, percentage: 52, grade: 'F', allMandatoryFollowed: false, rules }, over);
const trade = (id, date, score, pnl) => ({ id, entryTime: date, pnl: pnl == null ? 50 : pnl, setupType: 'Sample Strategy', strategyScore: score });
const afterOf = (plan, id) => plan.trades.find(p => p.id === id).after;

// A v2 journal with one mixed trade (t1) and one answered only against old rules (t2).
const v2Journal = () => ({ version: 2, strategies: [strategy()], trades: [
    trade('t1', '2026-03-01T14:00:00Z', snap([entry(1, { groupName: 'Entry' }), entry(3, { groupName: 'Entry', stars: 5, isMandatory: true }),
        entry(10, { stars: 5, isMandatory: true, followed: false })])),
    trade('t2', '2026-03-03T14:00:00Z', snap([entry(10, { stars: 5, isMandatory: true }), entry(11, { followed: false, groupName: 'Exit old' })])),
] });

// ── Plan (pure) ─────────────────────────────────────────────────────────────

test('a mixed trade: stray entries archived, pinned to current, mandatory warning gone, preVersioning kept', () => {
    const original = snap([
        entry(1, { groupName: 'Entry' }), entry(3, { groupName: 'Entry', stars: 5, isMandatory: true }),
        entry(10, { stars: 5, isMandatory: true, followed: false }), entry(11, { stars: 4, followed: false }),
    ]);
    const jd = { strategies: [strategy()], trades: [trade('t1', '2026-03-01T14:00:00Z', clone(original))] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    const a = afterOf(plan, 't1');
    assert.equal(a.strategyVersion, 1);
    assert.deepEqual(a.rules.map(e => e.id), [1, 3]);
    assert.deepEqual(a.archivedRules.map(e => e.id), [10, 11]);
    assert.deepEqual(a.archivedRules[0], original.rules[2], 'archived entry unchanged');
    assert.equal(a.allMandatoryFollowed, true);
    assert.equal(a.maxScore, 3 + 6);
    assert.equal(a.grade, 'A+');
    assert.deepEqual(a.followedRules, [1, 3]);
    assert.deepEqual(a.preVersioning, original);
    assert.equal(plan.gradesChanged, 1);
    assert.equal(plan.strategies.length, 0, 'no version needed');
    assert.deepEqual(jd.trades[0].strategyScore, original, 'planning writes nothing');
});

test('the same old rule set shares one reconstructed version; another set gets -1, by earliest trade', () => {
    const setA = () => snap([entry(10), entry(11, { followed: false })]);
    const setB = () => snap([entry(20), entry(21)]);
    const jd = { strategies: [strategy()], trades: [
        trade('a1', '2026-05-01T14:00:00Z', setA()),
        trade('b1', '2026-02-01T14:00:00Z', setB()),
        trade('a2', '2026-04-01T14:00:00Z', setA()),
    ] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    assert.equal(plan.reconstructed, 2);
    assert.equal(afterOf(plan, 'b1').strategyVersion, 0, 'earliest set first');
    assert.equal(afterOf(plan, 'a1').strategyVersion, -1);
    assert.equal(afterOf(plan, 'a2').strategyVersion, -1);
    const vs = plan.strategies[0].versions;
    assert.deepEqual(vs.map(x => x.v), [1, 0, -1]);
    assert.equal(vs[2].created, '2026-04-01T14:00:00.000Z', 'set A dates from its earliest trade');
});

test('a strategy that already has versions keeps them and adds reconstructed ones below', () => {
    const v1 = strategy().groups;
    const s = strategy({ versions: [{ v: 1, created: 'a', groups: v1 }, { v: 2, created: 'b', groups: clone(v1) }], currentVersion: 2 });
    const jd = { strategies: [s], trades: [trade('t1', '2026-03-03T14:00:00Z', snap([entry(10)]))] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    assert.deepEqual(plan.strategies[0].versions.map(x => x.v), [1, 2, 0]);
    assert.equal(plan.strategies[0].currentVersion, 2);
    assert.equal(afterOf(plan, 't1').strategyVersion, 0);
});

test('a hidden current-rule entry is not archived', () => {
    const jd = { strategies: [strategy()], trades: [trade('t1', '2026-03-01T14:00:00Z', snap([
        entry(1), entry(5, { stars: 5, isMandatory: true, followed: false }), entry(10),
    ]))] };
    const { fns } = sandbox(jd);
    const a = afterOf(fns._strategyVersioningPlan(jd), 't1');
    assert.deepEqual(a.rules.map(e => e.id), [1, 5]);
    assert.deepEqual(a.archivedRules.map(e => e.id), [10]);
    assert.equal(a.allMandatoryFollowed, true, 'rule 5 does not apply to a win');
});

test('legacy Unknown ids move to archivedRules and the score does not change', () => {
    const legacy = { strategyId: 501, strategyName: 'Sample Strategy', followedRules: [1, 99, 3],
        actualScore: 9, maxScore: 11, percentage: 81.8, grade: 'B', allMandatoryFollowed: true };
    const jd = { strategies: [strategy()], trades: [trade('t1', '2026-03-01T14:00:00Z', clone(legacy))] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    const a = afterOf(plan, 't1');
    assert.deepEqual(a.followedRules, [1, 3]);
    assert.deepEqual(a.archivedRules, [{ id: 99, text: 'Unknown (rule removed)', groupName: '', stars: null,
        isMandatory: false, showWhen: 'always', followed: true, answered: true }]);
    ['actualScore', 'maxScore', 'percentage', 'grade', 'allMandatoryFollowed'].forEach(k => assert.equal(a[k], legacy[k], k));
    assert.equal('strategyVersion' in a, false);
    assert.equal('rules' in a, false, 'stays legacy shape');
    assert.deepEqual(a.preVersioning, legacy);
    assert.equal(plan.gradesChanged, 0);
});

test('an existing strategyVersion stamp and preVersioning copy are never overwritten', () => {
    const v1 = strategy().groups;
    const s = strategy({ versions: [{ v: 1, created: 'a', groups: v1 }, { v: 2, created: 'b', groups: clone(v1) }], currentVersion: 2 });
    const keep = { marker: 'first backup' };
    const jd = { strategies: [s], trades: [
        trade('t1', '2026-03-01T14:00:00Z', snap([entry(10)], { strategyVersion: 1, preVersioning: keep })),
    ] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    const a = afterOf(plan, 't1');
    assert.equal(a.strategyVersion, 1, 'stamped trades are never reconstructed or re-stamped');
    assert.deepEqual(a.preVersioning, keep);
    assert.deepEqual(a.archivedRules.map(e => e.id), [10]);
    assert.equal(a.grade, null, 'nothing left to score');
    assert.equal(plan.reconstructed, 0);
});

test('trades without a score, or for an unknown strategy, are untouched', () => {
    const jd = { strategies: [strategy()], trades: [
        { id: 'n', pnl: 5 },
        trade('x', '2026-03-01T14:00:00Z', snap([entry(10)], { strategyId: 777 })),
    ] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    assert.equal(plan.scanned, 1);
    assert.equal(plan.trades.length, 0);
});

test('a reconstructed version keeps an OR rule\'s options', () => {
    const opts = [{ id: 'o1', text: 'A' }, { id: 'o2', text: 'B' }];
    const original = snap([entry(10, { text: 'A OR B', options: clone(opts), selectedOptions: ['o2'] }), entry(11, { followed: false })]);
    const jd = { strategies: [strategy()], trades: [trade('t1', '2026-03-03T14:00:00Z', clone(original))] };
    const { fns } = sandbox(jd);
    const plan = fns._strategyVersioningPlan(jd);
    const v0 = plan.strategies[0].versions.find(v => v.reconstructed);
    assert.deepEqual(v0.groups[0].rules[0], { id: 10, text: 'A OR B', stars: 3, isMandatory: false, showWhen: 'always', options: opts });
    assert.equal('options' in v0.groups[0].rules[1], false, 'a normal rule gets no options');
    assert.deepEqual(afterOf(plan, 't1').rules.find(x => x.id === 10).selectedOptions, ['o2']);
});

// ── SCHEMA_MIGRATIONS[3] ────────────────────────────────────────────────────

test('schema: CURRENT_SCHEMA_VERSION is 3 and SCHEMA_MIGRATIONS[3] is the versioning migration', () => {
    const { fns } = sandbox({});
    assert.equal(fns.CURRENT_SCHEMA_VERSION, 3);
    assert.equal(typeof fns.SCHEMA_MIGRATIONS[3], 'function');
});

test('migration v3: Version 0 reconstructed, scores rewritten, archived answers preserved', () => {
    const jd = v2Journal();
    const before = clone(jd);
    const { fns } = sandbox(jd);
    assert.equal(fns.SCHEMA_MIGRATIONS[3](jd), true);
    const ns = jd.strategies[0];
    assert.equal(ns.currentVersion, 1);
    assert.deepEqual(ns.versions[0], { v: 1, created: before.strategies[0].created, groups: strategy().groups }, 'V1 = current groups');
    const v0 = ns.versions[1];
    assert.equal(v0.v, 0);
    assert.equal(v0.reconstructed, true);
    assert.equal(v0.created, '2026-03-03T14:00:00.000Z');
    assert.deepEqual(v0.groups.map(g => [g.name, g.rules.map(r => r.id)]), [['Old', [10]], ['Exit old', [11]]]);
    assert.deepEqual(ns.groups, strategy().groups, 'current rules untouched');

    const s1 = jd.trades[0].strategyScore;
    assert.equal(s1.strategyVersion, 1);
    assert.deepEqual(s1.archivedRules, [before.trades[0].strategyScore.rules[2]], 'stray answer archived as saved');
    assert.deepEqual(s1.preVersioning, before.trades[0].strategyScore);

    const s2 = jd.trades[1].strategyScore;
    assert.equal(s2.strategyVersion, 0);
    assert.equal(s2.maxScore, 6 + 3);
    assert.equal(s2.actualScore, 6);
    assert.deepEqual(s2.archivedRules, []);
    assert.deepEqual(s2.preVersioning, before.trades[1].strategyScore);
    assert.deepEqual(fns._ruleChecklistView(ns, s2).unanswered, {});
    assert.equal(fns._strategyVersionLabel(ns, s2), 'Version 0 (reconstructed) · rules as of Mar 3, 2026 · Updated since');

    // No answer is lost: every original entry is in rules or archivedRules.
    jd.trades.forEach((t, i) => {
        const ids = t.strategyScore.rules.concat(t.strategyScore.archivedRules).map(e => e.id).sort();
        assert.deepEqual(ids, before.trades[i].strategyScore.rules.map(e => e.id).sort());
    });
});

test('migration v3 is idempotent: a second pass changes nothing', () => {
    const jd = v2Journal();
    const { fns } = sandbox(jd);
    fns.SCHEMA_MIGRATIONS[3](jd);
    const once = clone(jd);
    const again = fns._strategyVersioningPlan(jd);
    assert.equal(again.trades.length, 0);
    assert.equal(again.strategies.length, 0);
    assert.equal(fns.SCHEMA_MIGRATIONS[3](jd), false);
    assert.deepEqual(jd, once);
});

test('a journal with nothing to migrate is unchanged (simple journal and the demo bundle)', () => {
    const simple = { version: 2, strategies: [strategy()], trades: [
        trade('ok', '2026-03-01T14:00:00Z', snap([entry(1, { groupName: 'Entry' }), entry(2, { groupName: 'Entry', followed: false })])),
        { id: 'plain', pnl: -4 },
    ] };
    const before = clone(simple);
    const { fns } = sandbox(simple);
    assert.equal(fns.SCHEMA_MIGRATIONS[3](simple), false);
    assert.deepEqual(simple, before);

    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(read('js/demo-bundle.js') + ';this.B = DEMO_BUNDLE;', ctx);
    const demo = { strategies: clone(ctx.B.strategies), trades: clone(ctx.B.trades) };
    const demoBefore = clone(demo);
    assert.ok(fns._strategyVersioningPlan(demo).scanned > 0);
    assert.equal(fns.SCHEMA_MIGRATIONS[3](demo), false);
    assert.deepEqual(demo, demoBefore);
});

// ── unlockApp runner ────────────────────────────────────────────────────────

test('unlockApp: a v2 journal migrates to v3 once and is saved once; the next unlock does not re-run it', async () => {
    const h = sandbox(v2Journal());
    const real = h.fns.SCHEMA_MIGRATIONS[3];
    let runs = 0;
    h.fns.SCHEMA_MIGRATIONS[3] = d => { runs++; return real(d); };
    await h.fns.unlockApp();
    await settle();
    assert.equal(runs, 1);
    assert.equal(h.g.journalData.version, 3);
    assert.equal(h.g.journalData.trades[1].strategyScore.strategyVersion, 0);
    assert.equal(h.calls.saves.length, 1);
    assert.equal(h.calls.saves[0].version, 3);
    assert.deepEqual(h.calls.alerts, []);

    const once = clone(h.g.journalData);
    await h.fns.unlockApp();
    await settle();
    assert.equal(runs, 1, 'version 3 is the done flag');
    assert.deepEqual(h.g.journalData, once);
    assert.equal(h.calls.saves.length, 1, 'nothing to save');
});

test('unlockApp: a v1 journal runs v2 then v3', async () => {
    const jd = v2Journal();
    delete jd.version;
    const h = sandbox(jd);
    await h.fns.unlockApp();
    await settle();
    assert.equal(h.g.journalData.version, 3);
    assert.equal(h.g.journalData.strategies[0].versions.length, 2);
});

test('unlockApp: a throw inside the v3 migration rolls back to the snapshot, version stays 2, nothing saved', async () => {
    const jd = v2Journal();
    const before = clone(jd);
    // An id that cannot be read (as a stand-in for any unexpected data).
    jd.trades[0].strategyScore.rules[2].id = { toString() { throw new Error('boom'); } };
    const h = sandbox(jd);
    await h.fns.unlockApp();
    await settle();
    assert.equal(h.g.journalData.version, 2);
    assert.equal(h.calls.saves.length, 0);
    assert.equal(h.calls.alerts.length, 1);
    assert.match(h.calls.alerts[0], /has not been changed[\s\S]*boom/);
    assert.equal(h.g.journalData.strategies[0].versions, undefined);
    assert.deepEqual(h.g.journalData.trades[1].strategyScore, before.trades[1].strategyScore);
});

test('unlockApp: a later step failing also undoes v3 (snapshot taken before every migration)', async () => {
    const jd = v2Journal();
    const before = clone(jd);
    const h = sandbox(jd, { ensureDemoStrategiesExist: () => { throw new Error('later'); } });
    await h.fns.unlockApp();
    await settle();
    assert.deepEqual(h.g.journalData, before);
    assert.equal(h.calls.saves.length, 0);
});

test('wiring: schema migrations run inside the snapshot block before strategy seeding', () => {
    const unlock = extractFunction(APP, 'unlockApp');
    const snapAt = unlock.indexOf('const _preMigrationSnapshot');
    const tryAt = unlock.indexOf('try {', snapAt);
    const runAt = unlock.indexOf('SCHEMA_MIGRATIONS[v](journalData)');
    assert.ok(snapAt > 0 && tryAt > snapAt && runAt > tryAt);
    assert.ok(runAt < unlock.indexOf('ensureDemoStrategiesExist()'));
    assert.ok(runAt < unlock.indexOf('backfillStrategiesFromExistingTrades('));
    assert.ok(unlock.indexOf('journalData = _preMigrationSnapshot') > runAt);
});

test('wiring: the launch auto-backup is taken before the window (and so the migration) exists', () => {
    const ready = extractFrom(MAIN, MAIN.indexOf('app.whenReady().then('), 'whenReady');
    const open = ready.indexOf('openDatabaseWithDialogs()');
    assert.ok(open > 0 && open < ready.indexOf('createWindow()'));
    const opener = extractFunction(MAIN, 'openDatabaseWithDialogs');
    assert.match(opener, /store\.autoBackup\(database, dir\)/);
});

// ── JSON import ─────────────────────────────────────────────────────────────
// An exported backup (exportBackup): format v1 wrapper, journal encrypted
// inside. decrypt is faked as JSON.parse; the DEK unwrap succeeds.
function importBox(journal) {
    const io = { reader: null, input: { click() {}, onchange: null } };
    const h = sandbox(null, {
        document: { getElementById: id => (id === 'json-input' ? io.input : inert) },
        FileReader: class { readAsText() { io.reader = this; } },
        currentAccountId: null,
        initDB: async () => {},
        DekCrypto: { isWrapReadable: () => true, unwrapDekAny: async () => ({ dek: 'import-dek' }) },
        decrypt: data => JSON.parse(data),
        getAuthRecordByUsername: async () => null,
        saveAuthRecord: async r => Object.assign({}, r, { id: 'acct-new' }),
        setActiveAccount: async () => {},
        getAuthRecordById: async id => (id === 'acct-new' ? { id, legalAcceptedVersion: 'L1' } : null),
        LEGAL_BUNDLE_VERSION: 'L1',
        CURRENT_EXPORT_VERSION: 1,
    });
    h.win.showPromptModal = async () => 'password123';
    const file = { version: 1, encrypted: true, exportedAt: '2026-06-01T00:00:00.000Z', data: JSON.stringify(journal),
        auth: { username: 'importer' }, dekExport: { wrappedDekByPassword: 'w', dekPasswordSalt: null } };
    h.run = async () => {
        await h.fns.importFromJSON();
        await io.input.onchange({ target: { files: [{ name: 'backup.json' }] } });
        await io.reader.onload({ target: { result: JSON.stringify(file) } });
        await settle();
    };
    return h;
}

test('import: a v2 journal backup is migrated to v3 by the unlock that follows', async () => {
    const journal = v2Journal();
    const h = importBox(journal);
    await h.run();
    assert.deepEqual(h.calls.alerts, []);
    assert.equal(h.calls.saves.length, 2);
    assert.equal(h.calls.saves[0].version, 2, 'imported as is first');
    const last = h.calls.saves[1];
    assert.equal(last.version, 3);
    assert.equal(last.trades[1].strategyScore.strategyVersion, 0);
    assert.deepEqual(last.trades[0].strategyScore.archivedRules.map(e => e.id), [10]);
    assert.deepEqual(last.trades[0].strategyScore.preVersioning, journal.trades[0].strategyScore);
    assert.equal(h.g.journalData.version, 3);
});

test('import: a backup from a newer schema (v4) is refused', async () => {
    const h = importBox({ version: 4, trades: [] });
    await h.run();
    assert.match(h.calls.alerts[0], /newer version of Denarii \(schema v4\)/);
    assert.equal(h.calls.saves.length, 0);
});

// ── Dry run and later saves ─────────────────────────────────────────────────

test('the dry-run helper reports and writes nothing', () => {
    const jd = v2Journal();
    const before = clone(jd);
    const { win, calls } = sandbox(jd);
    const out = win.denariiVersioningDryRun();
    assert.deepEqual(jd, before);
    assert.equal(calls.saves.length, 0);
    assert.equal(out.tradesScanned, 2);
    assert.equal(out.tradesChanged, 2);
    assert.equal(out.versionsReconstructed, 1);
    assert.equal(out.alreadyDone, false);
    assert.deepEqual(out.trades.map(r => [r.trade, r.version]).sort(), [['t1', 1], ['t2', 0]]);
});

test('re-saving a migrated trade keeps archivedRules and preVersioning; a move keeps preVersioning', () => {
    const jd = { strategies: [strategy(), strategy({ id: 777, name: 'Other Strategy' })],
        trades: [trade('t1', '2026-03-01T14:00:00Z', snap([entry(1), entry(10, { followed: false })]))] };
    const { fns } = sandbox(jd);
    fns.SCHEMA_MIGRATIONS[3](jd);
    const migrated = jd.trades[0].strategyScore;
    const resaved = fns.calculateStrategyScore(jd.strategies[0], [1, 3], 50, { prev: migrated });
    assert.deepEqual(resaved.archivedRules, migrated.archivedRules);
    assert.deepEqual(resaved.preVersioning, migrated.preVersioning);
    assert.equal(resaved.strategyVersion, 1);
    assert.equal(resaved.grade, 'B', 'scored fresh, not carried');
    const moved = fns.calculateStrategyScore(jd.strategies[1], [1], 50, { prev: migrated });
    assert.deepEqual(moved.preVersioning, migrated.preVersioning);
    assert.equal('archivedRules' in moved, false, 'archived answers belong to the old strategy');
    assert.deepEqual(moved.priorStrategyScores[0].archivedRules, migrated.archivedRules, 'kept with the old score');
    assert.match(JNL, /_keepEarlierScores\(trade\.strategyScore, _prevScore\);/);
});
