// Strategy versioning: Save Strategy detects rule changes on a strategy trades
// use and offers a new version or a new strategy; new trades and trades moved
// to another strategy are stamped with strategyVersion. Local save only: a save
// result other than { ok: true } undoes the new version or the new strategy.
// ("Apply to all past trades" is a later port.)
// Same harness as system-strategy-convert.test.js: real functions are cut out
// of the browser scripts and run in a `with` scope (unknown globals are inert).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const APP = read('Denarii.js');
const AUTH = read('js/auth.js');
const JNL = read('js/pages/journal.js');
const HTML = read('index.html');

function extractFunction(src, name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error(name + ' not found');
    const isAsync = src.slice(start - 6, start) === 'async ';
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return (isAsync ? 'async ' : '') + src.slice(start, i + 1);
    }
    throw new Error(name + ': unbalanced braces');
}

function extractStrategySubmit() {
    const head = "document.getElementById('strategy-form')?.addEventListener('submit', async (e) => {";
    const start = APP.indexOf(head);
    if (start < 0) throw new Error('strategy submit not found');
    let depth = 0;
    for (let i = start + head.length - 1; i < APP.length; i++) {
        if (APP[i] === '{') depth++;
        else if (APP[i] === '}' && --depth === 0) {
            return 'async function _strategySubmit(e) ' + APP.slice(start + head.length - 1, i + 1);
        }
    }
    throw new Error('strategy submit: unbalanced braces');
}

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});

function sandbox(code, names, vals) {
    const target = Object.assign({}, vals);
    const scope = new Proxy(target, {
        has: (t, k) => typeof k === 'string',
        get: (t, k) => {
            if (typeof k !== 'string') return undefined;
            if (k in t) return t[k];
            if (k in globalThis) return globalThis[k];
            return inert;
        },
    });
    const fns = new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + names.join(',') + '};\n})(); }')(scope);
    return { fns, g: target };
}

const clone = v => JSON.parse(JSON.stringify(v));

const HELPERS = ['normalizeStrategyName', '_isSystemStrategy', '_noteConvertedSystemName', '_systemSeedNameFor', 'getDemoStrategySeedList',
    '_tradeOnStrategy', '_strategyTradeCount', '_systemConvertQuestion', '_rulesChanged', '_strategyUsedTradeCount',
    '_pushStrategyVersion', '_newStrategyNameProblem', '_saveRulesAsNewStrategy', '_stampStrategyVersion',
    '_strategyVersions', '_strategyRulesFor', '_strategyUsedTrades', '_strategyPinnedVersion', '_strategyScorePrevRules',
    'calculateStrategyScore', '_effectiveStars', 'calculateGradeWithMandatory'];

function mine(over) {
    return Object.assign({
        id: 501, name: 'Breakout', description: 'desc', color: '#111111', created: '2026-01-05T10:00:00.000Z',
        createdBy: 'test4', isFavorite: true,
        groups: [{ id: 10, name: 'Entry', rules: [
            { id: 1, text: 'Volume', stars: 2, isMandatory: false, showWhen: 'always' },
            { id: 2, text: 'Above VWAP', stars: 3, isMandatory: true, showWhen: 'always' },
        ] }],
    }, over || {});
}

// Trade on the strategy: by name, with a score for it.
const tradeOn = (s, extra) => Object.assign({ id: 't' + Math.random(), setupType: s.name,
    strategyScore: { strategyId: s.id, strategyName: s.name, rules: [] } }, extra || {});

function formBox(over) {
    const log = { idb: 0, closed: 0, dialogs: [], renames: [], listed: 0, confirms: [], alerts: [] };
    const strategy = over.strategy || mine();
    const groups = over.groups || clone(strategy.groups);
    const fields = {
        'strategy-name': { value: over.name !== undefined ? over.name : strategy.name },
        'strategy-description': { value: over.description !== undefined ? over.description : strategy.description },
    };
    const vals = {
        journalData: { strategies: [strategy].concat(over.others || []), trades: over.trades || [] },
        editingStrategyId: strategy.id,
        selectedStrategyColor: over.color || strategy.color,
        currentStrategyGroups: groups,
        currentUsername: 'test4',
        DenariiFilters: { NO_STRATEGY: '__none__', forgetStrategyRename: () => {} },
        _editorGuardStale: () => false,
        _isCloudPrimarySave: () => false,
        _clearDeletedStrategyName: () => false,
        // Like the real rename: trades named exactly the old name move to the new one.
        _renameStrategyFlow: async (existing, updated) => {
            log.renames.push({ existing: clone(existing), updated: clone(updated) });
            vals.journalData.trades.forEach(t => { if (t.setupType === existing.name) t.setupType = updated.name; });
            return true;
        },
        _strategyRuleSaveDialog: async (name, count, suggested) => {
            log.dialogs.push({ name, count, suggested });
            return over.pick === undefined ? { choice: 'version' } : over.pick;
        },
        saveToIndexedDB: async () => { log.idb++; return over.saveResult !== undefined ? over.saveResult : { ok: true }; },
        closeStrategyEditor: () => { log.closed++; },
        updateStrategiesList: () => { log.listed++; },
        updateStrategyDropdown: () => {},
        alert: m => { log.alerts.push(m); },
        confirm: m => { log.confirms.push({ m, afterDialogs: log.dialogs.length }); return over.declineConvert !== true; },
        _seOpenSig: 'open',
        _seFormSig: () => 'edited',
        document: { getElementById: id => fields[id] || null, querySelector: () => null },
    };
    const code = extractStrategySubmit() + '\n' + HELPERS.map(n => extractFunction(APP, n)).join('\n');
    const box = sandbox(code, ['_strategySubmit'].concat(HELPERS), vals);
    return { box, log, strategy };
}

const ev = { preventDefault: () => {} };
const stored = box => box.g.journalData.strategies[0];
const withEditedRule = s => {
    const g = clone(s.groups);
    g[0].rules[0].stars = 5;
    return g;
};

// ── Save Strategy: rule change on a used strategy ──────────────────────────

test('rule change on a used strategy asks, with the right count, and saves a new version', async () => {
    const s = mine();
    const old = clone(s.groups);
    const trades = [tradeOn(s), tradeOn(s), { id: 'x', setupType: 'Other' }];
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 1);
    assert.equal(log.dialogs[0].name, 'Breakout');
    assert.equal(log.dialogs[0].count, 2);
    const saved = stored(box);
    assert.equal(saved.currentVersion, 2);
    assert.equal(saved.versions.length, 2);
    assert.deepEqual(saved.versions[0], { v: 1, created: '2026-01-05T10:00:00.000Z', groups: old }, 'implicit V1 kept from the OLD rules');
    assert.equal(saved.versions[1].v, 2);
    assert.equal(saved.versions[1].groups[0].rules[0].stars, 5);
    assert.ok(saved.versions[1].created);
    assert.deepEqual(saved.groups, saved.versions[1].groups, 'top-level groups are the current rules');
    assert.notEqual(saved.versions[1].groups, saved.groups, 'version groups are a copy');
    assert.equal(log.closed, 1);
    assert.equal(log.idb, 1);
    assert.equal(log.alerts.length, 0);
});

test('a strategy that already has versions gets the next number appended', async () => {
    const s = mine({ currentVersion: 2, versions: [
        { v: 1, created: 'a', groups: [{ id: 9, name: 'Old', rules: [{ id: 7, text: 'x', stars: 1, showWhen: 'always' }] }] },
        { v: 2, created: 'b', groups: mine().groups },
    ] });
    const { box } = formBox({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s)] });
    await box.fns._strategySubmit(ev);
    const saved = stored(box);
    assert.equal(saved.currentVersion, 3);
    assert.deepEqual(saved.versions.map(v => v.v), [1, 2, 3]);
    assert.deepEqual(saved.versions.slice(0, 2), s.versions, 'earlier versions untouched');
    assert.equal(saved.versions[2].groups[0].rules[0].stars, 5);
});

test('Cancel saves nothing and keeps the editor open with the edits', async () => {
    const s = mine();
    const before = clone(s);
    const groups = withEditedRule(s);
    const { box, log } = formBox({ strategy: s, groups, trades: [tradeOn(s)], pick: null });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 1);
    assert.deepEqual(stored(box), before);
    assert.equal(log.idb, 0);
    assert.equal(log.closed, 0, 'editor stays open');
    assert.equal(box.g.currentStrategyGroups, groups);
    assert.equal(box.g.currentStrategyGroups[0].rules[0].stars, 5, 'edits intact');
});

test('a new version that fails to save is undone: old rules kept, editor open, user told', async () => {
    for (const saveResult of [{ ok: false, error: 'Session not ready.' }, undefined, null, {}]) {
        const s = mine();
        const before = clone(s);
        const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s)],
            saveResult: saveResult === undefined ? { ok: 'yes' } : saveResult });
        await box.fns._strategySubmit(ev);
        assert.equal(log.idb, 1);
        assert.equal(box.g.journalData.strategies.length, 1);
        assert.deepEqual(stored(box), before, 'strategy as it was, no versions');
        assert.equal(log.closed, 0, 'editor stays open');
        assert.equal(log.alerts.length, 1);
        assert.match(log.alerts[0], /could not be saved/);
    }
});

test('a failed System conversion with a new version also forgets the converted name', async () => {
    const s = mine({ isDemoSeed: true, createdBy: 'System', ruleVersion: 3 });
    const before = clone(s);
    const { box } = formBox({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s)], saveResult: { ok: false } });
    await box.fns._strategySubmit(ev);
    assert.deepEqual(stored(box), before);
    assert.equal(box.g.journalData._convertedSystemStrategyKeys, undefined);
});

test('a rename with a rule change on a used strategy versions it, then renames', async () => {
    const s = mine();
    const { box, log } = formBox({ strategy: s, name: 'Breakout Pro', groups: withEditedRule(s), trades: [tradeOn(s)] });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 1);
    assert.equal(log.dialogs[0].suggested, 'Breakout Pro');
    assert.equal(log.renames.length, 1);
    assert.equal(log.renames[0].updated.name, 'Breakout Pro');
    assert.equal(log.renames[0].updated.currentVersion, 2);
    assert.equal(log.renames[0].existing.versions, undefined, 'existing passed to the rename is the old one');
});

// ── No modal, no version ────────────────────────────────────────────────────

test('color, description or name only: no modal and no version', async () => {
    const s = mine();
    const trades = [tradeOn(s)];
    let { box, log } = formBox({ strategy: s, color: '#ff0000', description: 'new words', trades });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    assert.equal(stored(box).color, '#ff0000');
    assert.equal(stored(box).description, 'new words');
    assert.equal(stored(box).versions, undefined);
    assert.equal(stored(box).currentVersion, undefined);

    ({ box, log } = formBox({ strategy: mine(), name: 'Renamed', trades: [tradeOn(mine())] }));
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    assert.equal(log.renames.length, 1);
    assert.equal(log.renames[0].updated.versions, undefined);
});

test('group name or order only is not a rule change', async () => {
    const s = mine({ groups: [
        { id: 10, name: 'Entry', rules: [{ id: 1, text: 'Volume', stars: 2, showWhen: 'always' }] },
        { id: 11, name: 'Exit', rules: [{ id: 2, text: 'Target', stars: 1, showWhen: 'winner' }] },
    ] });
    const groups = clone(s.groups).reverse();
    groups[0].name = 'Exits';
    const { box, log } = formBox({ strategy: s, groups, trades: [tradeOn(s)] });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    assert.equal(stored(box).versions, undefined);
});

test('rule edit on a strategy no trade uses: saved directly, no version', async () => {
    const s = mine();
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades: [{ id: 'x', setupType: 'Other' }] });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    assert.equal(stored(box).groups[0].rules[0].stars, 5);
    assert.equal(stored(box).versions, undefined);
    assert.equal(stored(box).currentVersion, undefined);
    assert.equal(log.idb, 1);
});

test('rule edit on an unused strategy that has versions updates the current one in place', async () => {
    const s = mine({ currentVersion: 2, versions: [
        { v: 1, created: 'a', groups: [{ id: 9, name: 'Old', rules: [{ id: 7, text: 'x', stars: 1, showWhen: 'always' }] }] },
        { v: 2, created: 'b', groups: mine().groups },
    ] });
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s) });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    const saved = stored(box);
    assert.equal(saved.currentVersion, 2);
    assert.deepEqual(saved.versions.map(v => v.v), [1, 2]);
    assert.deepEqual(saved.versions[0], s.versions[0]);
    assert.equal(saved.versions[1].created, 'b');
    assert.deepEqual(saved.versions[1].groups, saved.groups);
});

const system = () => mine({ isDemoSeed: true, createdBy: 'System', ruleVersion: 3 });

test('System conversion: same id, V1 = the System rules before the edit, V2 = converted rules', async () => {
    const s = system();
    const systemRules = clone(s.groups);
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s), tradeOn(s)] });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 1);
    assert.equal(log.dialogs[0].count, 2);
    assert.equal(log.confirms.length, 1);
    assert.equal(log.confirms[0].afterDialogs, 1, 'conversion question asked after the choice');
    const saved = stored(box);
    assert.equal(saved.id, s.id, 'conversion keeps the id, so trades still match by strategyId');
    assert.equal(saved.convertedFromSystem, true);
    assert.equal(saved.isDemoSeed, false);
    assert.equal(saved.currentVersion, 2);
    assert.deepEqual(saved.versions[0], { v: 1, created: s.created, groups: systemRules });
    assert.deepEqual(saved.versions[1].groups, saved.groups);
    assert.equal(saved.groups[0].rules[0].stars, 5);
    assert.equal(log.idb, 1);
});

test('System conversion: "Save as a new strategy" leaves the System strategy unconverted', async () => {
    const s = system();
    const before = clone(s);
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s)],
        pick: { choice: 'strategy', name: 'My Breakout' } });
    await box.fns._strategySubmit(ev);
    assert.equal(log.confirms.length, 0, 'no conversion question');
    assert.deepEqual(box.g.journalData.strategies[0], before);
    assert.equal(box.g.journalData._convertedSystemStrategyKeys, undefined);
    const added = box.g.journalData.strategies[1];
    assert.equal(added.name, 'My Breakout');
    assert.equal(added.isDemoSeed, undefined);
    assert.equal(added.createdBy, 'test4');
});

test('System conversion: Cancel, or declining the conversion question, saves nothing', async () => {
    for (const over of [{ pick: null }, { declineConvert: true }]) {
        const s = system();
        const before = clone(s);
        const { box, log } = formBox(Object.assign({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s)] }, over));
        await box.fns._strategySubmit(ev);
        assert.deepEqual(stored(box), before);
        assert.equal(log.idb, 0);
    }
});

test('System conversion with no trades: no modal, no version, still converts', async () => {
    const s = system();
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s) });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    assert.equal(log.confirms.length, 1);
    assert.equal(stored(box).convertedFromSystem, true);
    assert.equal(stored(box).versions, undefined);
});

test('System conversion with description only: no modal, no version', async () => {
    const s = system();
    const { box, log } = formBox({ strategy: s, description: 'mine now', trades: [tradeOn(s)] });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0);
    assert.equal(stored(box).convertedFromSystem, true);
    assert.equal(stored(box).versions, undefined);
});

test('groups Save Strategy drops are left out of the comparison on both sides', async () => {
    const s = mine();
    s.groups.push({ id: 12, name: '', rules: [{ id: 8, text: 'stray', stars: 1, showWhen: 'always' }] });
    s.groups.push({ id: 13, name: 'Empty', rules: [{ id: 9, text: '', stars: 0, showWhen: 'always' }] });
    const { box, log } = formBox({ strategy: s, trades: [tradeOn(s)] });
    assert.equal(box.fns._rulesChanged(s.groups, s.groups.filter(g => g.name && g.rules.some(r => r.text))), false);
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 0, 'unchanged save: no modal');
    assert.equal(stored(box).versions, undefined, 'and no version');
    assert.equal(box.fns._rulesChanged(s.groups, withEditedRule(s)), true, 'a real edit still counts');
});

// ── Save as a new strategy ──────────────────────────────────────────────────

test('"Save as a new strategy" adds one with the new rules and leaves the original untouched', async () => {
    const s = mine();
    const before = clone(s);
    const trades = [tradeOn(s)];
    const tradesBefore = clone(trades);
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades, color: '#00ff00',
        pick: { choice: 'strategy', name: 'Breakout B' } });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs[0].suggested, 'Breakout (Copy)');
    const list = box.g.journalData.strategies;
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], before, 'original completely unchanged');
    const added = list[1];
    assert.equal(added.name, 'Breakout B');
    assert.notEqual(String(added.id), String(s.id));
    assert.equal(added.color, '#00ff00');
    assert.equal(added.description, 'desc');
    assert.equal(added.groups[0].rules[0].stars, 5);
    assert.deepEqual(added.groups[0].rules.map(r => r.text), ['Volume', 'Above VWAP']);
    assert.ok(added.groups[0].rules.every(r => r.id !== 1 && r.id !== 2), 'new rule ids, as Duplicate does');
    assert.equal(added.versions, undefined);
    assert.equal(added.convertedFromSystem, undefined);
    assert.deepEqual(box.g.journalData.trades, tradesBefore, 'no trade touched');
    assert.equal(log.idb, 1);
    assert.equal(log.renames.length, 0);
    assert.equal(log.closed, 1);
});

test('"Save as a new strategy" that fails to save adds nothing and keeps the editor open', async () => {
    const s = mine();
    const before = clone(s);
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades: [tradeOn(s)],
        pick: { choice: 'strategy', name: 'Breakout B' }, saveResult: { ok: false } });
    await box.fns._strategySubmit(ev);
    assert.equal(box.g.journalData.strategies.length, 1);
    assert.deepEqual(stored(box), before);
    assert.equal(log.closed, 0);
    assert.equal(log.alerts.length, 1);
    assert.match(log.alerts[0], /could not be saved/);
});

test('new strategy names follow the name rules, System names included', () => {
    const { box } = formBox({ strategy: mine() });
    const p = box.fns._newStrategyNameProblem;
    assert.equal(p('Fresh Idea'), '');
    assert.match(p('  breakout '), /already exists/);
    assert.match(p(''), /enter a strategy name/);
    assert.match(p('__none__'), /reserved/);
    const seedName = box.fns.getDemoStrategySeedList()[0].name;
    assert.match(p(seedName), /already exists/, 'a System name the seed still adds is taken');
    box.g.journalData._convertedSystemStrategyKeys = [box.fns.normalizeStrategyName(seedName).toLowerCase()];
    assert.equal(p(seedName), '', 'a released System name is free');
});

// ── Trade count ─────────────────────────────────────────────────────────────

test('trade count uses the trade\'s current strategy name only; the score strategyId never adds a trade', () => {
    const s = mine();
    const { box } = formBox({ strategy: s, trades: [
        tradeOn(s),                                                                  // name and id
        { id: 'a', setupType: 'Old Name', strategyScore: { strategyId: 501 } },      // id only: not counted
        { id: 'b', setupType: 'Breakout', strategyScore: { strategyId: 999 } },      // name, other id: counted
        { id: 'c', setupType: ' breakout ' },                                        // spacing variant: separate
        { id: 'd', setupType: 'Breakout', strategyScore: { strategyName: 'Breakout' } }, // name, legacy score
        { id: 'f', setupType: 'Breakout' },                                          // name, open trade, no score
        { id: 'e', setupType: 'Other' },
    ] });
    assert.equal(box.fns._strategyUsedTradeCount(s), 4);
    assert.deepEqual(box.fns._strategyUsedTrades(s).map(t => t.id).slice(1), ['b', 'd', 'f']);
    assert.equal(box.fns._strategyTradeCount('Breakout'), 4, 'System convert question counts the same');
});

test('the version modal counts what Strategy Management counts (taken off its strategy: not counted)', async () => {
    const s = mine();
    const on = [1, 2, 3].map(i => tradeOn(s, { id: 'on' + i, pnl: 5 }));
    const off = [4, 5].map(i => Object.assign(tradeOn(s, { id: 'off' + i, pnl: 5 }), { setupType: '' }));
    const { box, log } = formBox({ strategy: s, groups: withEditedRule(s), trades: on.concat(off) });
    await box.fns._strategySubmit(ev);
    assert.equal(log.dialogs.length, 1);
    assert.equal(log.dialogs[0].count, 3);
});

test('after a rename the strategy still matches its trades; a spacing variant stays separate', () => {
    const s = mine();
    const variant = { id: 'variant', setupType: ' Breakout', pnl: 5 };
    const { box } = formBox({ strategy: s, trades: [tradeOn(s), tradeOn(s), variant] });
    const renameLocal = new Function('journalData', extractFunction(AUTH, '_applyStrategyNameToLocal') +
        '\nreturn _applyStrategyNameToLocal;')(box.g.journalData);
    renameLocal('Breakout', 'Breakout Pro');
    assert.equal(box.fns._strategyUsedTradeCount(Object.assign(clone(s), { name: 'Breakout Pro' })), 2);
    assert.equal(box.fns._strategyUsedTradeCount(s), 0, 'nothing left on the old name');
});

// ── strategyVersion stamp ───────────────────────────────────────────────────

test('a new trade gets the strategy current version, or 1 without versions', () => {
    const { box } = formBox({ strategy: mine() });
    const stamp = box.fns._stampStrategyVersion;
    assert.equal(stamp({ strategyId: 501 }, mine({ currentVersion: 3 }), null).strategyVersion, 3);
    assert.equal(stamp({ strategyId: 501 }, mine(), null).strategyVersion, 1);
});

test('a trade moved to a different strategy is stamped with that one', () => {
    const { box } = formBox({ strategy: mine() });
    const other = mine({ id: 777, name: 'Momentum', currentVersion: 4 });
    const prev = { strategyId: 501, strategyName: 'Breakout', strategyVersion: 2 };
    assert.equal(box.fns._stampStrategyVersion({ strategyId: 777 }, other, prev).strategyVersion, 4);
});

test('re-saving with the same strategy does not add strategyVersion, and keeps one it had', () => {
    const { box } = formBox({ strategy: mine() });
    const stamp = box.fns._stampStrategyVersion;
    const s = mine({ currentVersion: 5 });
    assert.equal('strategyVersion' in stamp({ strategyId: 501 }, s, { strategyId: 501 }), false);
    assert.equal('strategyVersion' in stamp({ strategyId: 501 }, s, { strategyName: 'Breakout' }), false, 'legacy score, same name');
    assert.equal(stamp({ strategyId: 501 }, s, { strategyId: 501, strategyVersion: 2 }).strategyVersion, 2, 'pinned version kept');
});

test('New Trade and Trade Reflection saves stamp the score', () => {
    assert.match(APP, /_stampStrategyVersion\(strategyScore, selectedStrategyForTrade, _ntPrev \? _ntPrev\.strategyScore : null\);/);
    assert.match(JNL, /var _prevScore = trade\.strategyScore;\s*trade\.strategyScore = _stampStrategyVersion\(_jnlRuleScore\(trade\.pnl\), _jnlSelectedStrategy, _prevScore\);/);
});

// ── Pre-versioning journals ─────────────────────────────────────────────────

test('a pre-versioning journal loads and grades exactly as before', () => {
    const { box } = formBox({ strategy: mine() });
    const f = box.fns;
    const s = mine({ groups: [{ id: 10, name: 'Entry', rules: [
        { id: 1, text: 'Volume', stars: 2, isMandatory: false, showWhen: 'always' },
        { id: 2, text: 'Above VWAP', stars: 3, isMandatory: true, showWhen: 'always' },
        { id: 3, text: 'Cut fast', stars: 4, isMandatory: false, showWhen: 'loser' },
    ] }] });
    // Scores as the earlier build saved them: a snapshot score and a legacy (followedRules only) one.
    const snap = f.calculateStrategyScore(s, [1, 2], 50);
    const legacy = { strategyId: s.id, strategyName: s.name, followedRules: [2], actualScore: 4, maxScore: 7,
        percentage: 57.14, grade: 'F', allMandatoryFollowed: true };
    assert.equal('strategyVersion' in snap, false, 'nothing new on a score without a stamp');
    // No versions: Version 1 is the current rules, for every score.
    assert.deepEqual(f._strategyVersions(s), [{ v: 1, created: s.created, groups: s.groups }]);
    assert.equal(f._strategyRulesFor(s, snap), s.groups);
    assert.equal(f._strategyRulesFor(s, legacy), s.groups);
    assert.equal(f._strategyRulesFor(s, null), s.groups);
    // Re-scoring the same answers gives the same numbers and grade.
    for (const [prev, ids, pnl] of [[snap, [1, 2], 50], [legacy, [2], 50], [legacy, [2], -20]]) {
        const before = clone(prev);
        const again = f.calculateStrategyScore(s, ids, pnl, { prev });
        const fresh = f.calculateStrategyScore(s, ids, pnl);
        ['actualScore', 'maxScore', 'percentage', 'grade', 'allMandatoryFollowed', 'followedRules']
            .forEach(k => assert.deepEqual(again[k], fresh[k], k));
        assert.deepEqual(prev, before, 'the saved score is not changed');
        assert.equal('strategyVersion' in f._stampStrategyVersion(again, s, prev), false, 'a re-save adds no stamp');
    }
    assert.equal(f.calculateStrategyScore(s, [1, 2], 50, { prev: snap }).grade, snap.grade);
});

// ── The modal ───────────────────────────────────────────────────────────────

test('the modal is in the page with its choices and Cancel, outside #app-container', () => {
    for (const id of ['strategy-version-modal', 'strategy-version-title', 'strategy-version-as-version',
        'strategy-version-as-strategy', 'strategy-version-cancel', 'strategy-version-name', 'strategy-version-back',
        'strategy-version-create', 'strategy-version-keep', 'strategy-version-error', 'strategy-version-choices',
        'strategy-version-name-step']) {
        assert.ok(HTML.includes('id="' + id + '"'), id);
    }
    assert.ok(HTML.indexOf('id="strategy-version-as-version"') < HTML.indexOf('id="strategy-version-as-strategy"'), 'new version comes first');
    assert.ok(!HTML.includes('strategy-version-apply'), '"Apply to all past trades" comes with its own port');
    assert.ok(HTML.indexOf('id="strategy-version-modal"') < HTML.indexOf('id="app-container"'), 'not inside #app-container');
    assert.equal((HTML.match(/<main\b/g) || []).length, (HTML.match(/<\/main>/g) || []).length);
});

// ── The dialog ──────────────────────────────────────────────────────────────

function dialogBox(strategies) {
    const els = {};
    const el = id => els[id] || (els[id] = { id, style: {}, textContent: '', value: '', onclick: null, focus() {}, select() {} });
    const listeners = {};
    const modal = Object.assign(el('strategy-version-modal'), {
        addEventListener: (t, f) => { listeners[t] = f; },
        removeEventListener: t => { delete listeners[t]; },
    });
    const log = { opened: 0, closed: 0 };
    const names = ['_strategyRuleSaveDialog', '_newStrategyNameProblem', 'normalizeStrategyName', 'getDemoStrategySeedList'];
    const box = sandbox(names.map(n => extractFunction(APP, n)).join('\n'), names, {
        journalData: { strategies },
        DenariiFilters: { NO_STRATEGY: '__none__' },
        document: { getElementById: el },
        openModal: () => { log.opened++; },
        closeModal: () => { log.closed++; },
    });
    return { box, el, modal, listeners, log };
}

test('dialog: title, new version, Cancel and Escape', async () => {
    let d = dialogBox([mine()]);
    let p = d.box.fns._strategyRuleSaveDialog('Breakout', 3, 'Breakout (Copy)');
    assert.equal(d.el('strategy-version-title').textContent, 'Breakout is used on 3 trades');
    assert.equal(d.el('strategy-version-name-step').style.display, 'none');
    assert.equal(d.log.opened, 1);
    d.el('strategy-version-as-version').onclick();
    assert.deepEqual(await p, { choice: 'version' });
    assert.equal(d.log.closed, 1);

    d = dialogBox([mine()]);
    p = d.box.fns._strategyRuleSaveDialog('Breakout', 1, 'x');
    assert.equal(d.el('strategy-version-title').textContent, 'Breakout is used on 1 trade');
    d.el('strategy-version-cancel').onclick();
    assert.equal(await p, null);

    d = dialogBox([mine()]);
    p = d.box.fns._strategyRuleSaveDialog('Breakout', 2, 'x');
    d.listeners.keydown({ key: 'Escape', target: d.modal });
    assert.equal(await p, null);
});

test('dialog: new strategy asks for a name and refuses a taken one; Back returns', async () => {
    const d = dialogBox([mine(), mine({ id: 2, name: 'Taken' })]);
    const p = d.box.fns._strategyRuleSaveDialog('Breakout', 2, 'Breakout (Copy)');
    d.el('strategy-version-as-strategy').onclick();
    assert.equal(d.el('strategy-version-name-step').style.display, '');
    assert.equal(d.el('strategy-version-choices').style.display, 'none');
    assert.equal(d.el('strategy-version-name').value, 'Breakout (Copy)', 'suggested name');
    d.el('strategy-version-back').onclick();
    assert.equal(d.el('strategy-version-choices').style.display, '');
    assert.equal(d.el('strategy-version-name-step').style.display, 'none');
    d.el('strategy-version-as-strategy').onclick();
    d.el('strategy-version-name').value = 'taken';
    d.el('strategy-version-create').onclick();
    assert.match(d.el('strategy-version-error').textContent, /already exists/);
    assert.equal(d.log.closed, 0, 'still open');
    d.el('strategy-version-name').value = '  Breakout B ';
    d.el('strategy-version-create').onclick();
    assert.deepEqual(await p, { choice: 'strategy', name: 'Breakout B' });
});
