// Phase B — High / Low during trade (B6, from cloud Phase B1–B3).
//  1. _computeTradeMetrics: drawdown / runup from the High / Low, NeedsData
//     flags, unit label; open trades stay blank.
//  2. Webull sync rounds High / Low and keeps them through a planImport.
//  3. Reflection save / load, merge, drafts. Local stores trades in the
//     encrypted journal JSON, so there is no row mapping or SQL to test.
//
// Same approach as planned-levels.test.js: the real functions are cut out of
// the source and run inside a `with` scope.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../js/services/webull-sync.js');

const ROOT = path.join(__dirname, '..');
const APP  = fs.readFileSync(path.join(ROOT, 'Denarii.js'), 'utf8');
const JNL  = fs.readFileSync(path.join(ROOT, 'js', 'pages', 'journal.js'), 'utf8');
const clone = v => JSON.parse(JSON.stringify(v));


function extractFunction(src, name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error(name + ' not found');
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(name + ': unbalanced braces');
}

function load(names, vals) {
    const code = names.map(n => extractFunction(APP, n)).join('\n');
    return new Function('scope', 'with (scope) { ' + code + '\nreturn {' + names.join(',') + '}; }')(vals || {});
}

const { _computeTradeMetrics } = load(['_computeTradeMetrics', '_contractMultiplier']);
const metrics = (o) => _computeTradeMetrics(o.entry, o.exit, 1, o.side || 'long', 0, [], [], o.asset || 'stock',
    o.range);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b);

// ── 1. Compute ──────────────────────────────────────────────────────────────

test('long: entry 10, exit 11, H 12, L 9.5 → drawdown 0.5, runup 2', () => {
    const m = metrics({ entry: 10, exit: 11, range: { high: 12, low: 9.5 } });
    near(m.drawdown, 0.5);
    near(m.runup, 2);
    assert.equal(m.drawdownNeedsData, false);
    assert.equal(m.runupNeedsData, false);
    assert.equal(m.unitLabel, 'share');
});

test('short: entry 10, exit 9, H 10.8, L 8.5 → drawdown 0.8, runup 1.5', () => {
    const m = metrics({ entry: 10, exit: 9, side: 'short', range: { high: 10.8, low: 8.5 } });
    near(m.drawdown, 0.8);
    near(m.runup, 1.5);
});

test('option: same per-share arithmetic, unit label "contract"', () => {
    const m = metrics({ entry: 1.2, exit: 1.5, asset: 'option', range: { high: 1.8, low: 1.05 } });
    near(m.drawdown, 0.15);
    near(m.runup, 0.6);
    assert.equal(m.unitLabel, 'contract');
});

test('no range: both null and both flags set', () => {
    const m = metrics({ entry: 10, exit: 11 });
    assert.equal(m.drawdown, null);
    assert.equal(m.runup, null);
    assert.equal(m.drawdownNeedsData, true);
    assert.equal(m.runupNeedsData, true);
});

test('only High on a long: runup set, drawdown needs data', () => {
    const m = metrics({ entry: 10, exit: 11, range: { high: 12, low: null } });
    near(m.runup, 2);
    assert.equal(m.drawdown, null);
    assert.equal(m.drawdownNeedsData, true);
    assert.equal(m.runupNeedsData, false);
});

test('only High on a short: drawdown set, runup needs data', () => {
    const m = metrics({ entry: 10, exit: 9, side: 'short', range: { high: 10.4 } });
    near(m.drawdown, 0.4);
    assert.equal(m.runupNeedsData, true);
});

test('Low equal to entry is a real 0, not missing', () => {
    const m = metrics({ entry: 10, exit: 11, range: { high: 11, low: 10 } });
    assert.equal(m.drawdown, 0);
    assert.equal(m.drawdownNeedsData, false);
});

test('prices beyond entry on the wrong side clamp to 0', () => {
    const m = metrics({ entry: 10, exit: 11, range: { high: 9.8, low: 10.2 } });
    assert.equal(m.drawdown, 0);
    assert.equal(m.runup, 0);
});

test('open trade (no exit): blank, no flags', () => {
    const m = metrics({ entry: 10, exit: null, range: { high: 12, low: 9 } });
    assert.equal(m.drawdown, null);
    assert.equal(m.runup, null);
    assert.equal(m.drawdownNeedsData, false);
    assert.equal(m.runupNeedsData, false);
});

test('New Trade build keeps a real 0 and always carries High / Low', () => {
    const src = extractFunction(APP, '_ntBuildTrade');
    assert.match(src, /drawdown:\s+tm\.drawdown \?\? null/);
    assert.match(src, /runup:\s+tm\.runup \?\? null/);
    assert.match(src, /highDuringTrade:\s+_sfId\('nt-high-during'\)/);
    assert.match(src, /lowDuringTrade:\s+_sfId\('nt-low-during'\)/);
});


// ── 3. Webull sync ──────────────────────────────────────────────────────────

test('roundTrade rounds High / Low to 4 decimals; null passes through', () => {
    const r = engine.roundTrade({ id: 1, entryPrice: 10, highDuringTrade: 12.123456, lowDuringTrade: 9.87654321 });
    assert.equal(r.highDuringTrade, 12.1235);
    assert.equal(r.lowDuringTrade, 9.8765);
    const n = engine.roundTrade({ id: 1, highDuringTrade: null });
    assert.equal(n.highDuringTrade, null);
    assert.equal('lowDuringTrade' in n, false);
});

test('planImport update keeps High / Low while the entry changes', () => {
    const J = 'J1', ext = 'webull:J1:abc';
    const current = { id: '2', source: 'webull', brokerAccountId: J, externalId: ext, type: 'long',
        entryPrice: 10, exitPrice: 11, highDuringTrade: 12.4, lowDuringTrade: 9.5, notes: 'n' };
    const after = { brokerAccountId: J, type: 'long', entryPrice: 10.1, exitPrice: 11 };
    const plan = engine.planImport({ create: [], update: [{ id: '2', externalId: ext, after }] }, [current], J);
    assert.equal(plan.error, undefined);
    const t = plan.updates[0].trade;
    assert.equal(t.entryPrice, 10.1);
    assert.equal(t.highDuringTrade, 12.4);
    assert.equal(t.lowDuringTrade, 9.5);
});


// ── 3. Reflection save, merge, drafts ─────────────────────────────────────────

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});
function sandbox(src, names, vals) {
    const code = names.map(n => {
        const at = src.indexOf('function ' + n + '(');
        return (src.slice(at - 6, at) === 'async ' ? 'async ' : '') + extractFunction(src, n);
    }).join('\n');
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
    return new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + names.join(',') + '};\n})(); }')(scope);
}

const JNL_CONSTS = new Function(
    JNL.match(/var _JNL_EXEC_IDS[\s\S]*?var _JNL_RANGE_FIELDS\s*=[^;]*;/)[0] +
    '\nreturn { _JNL_EXEC_IDS, _JNL_PNL_IDS, _JNL_RANGE_FIELDS };')();

function makeDocument() {
    const els = {};
    const mk = id => ({ id, value: '', style: {}, dataset: {}, textContent: '', innerHTML: '', disabled: false,
        addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [],
        focus() {}, click() {}, remove() {}, appendChild() {}, closest: () => null });
    return { els, getElementById: id => (els[id] = els[id] || mk(id)), querySelectorAll: () => [],
        createElement: () => mk('') };
}

const isOpenTrade = t => !t.exitTime || t.exitPrice == null;
const closedTrade = (extra) => Object.assign({ id: 9, symbol: 'ZZTESTB3', type: 'long', quantity: 1,
    entryPrice: 10, exitPrice: 11, entryTime: '2026-10-25T14:00:00.000Z', exitTime: '2026-10-25T15:00:00.000Z',
    pnl: 1, commissionFees: 0, notes: '' }, extra || {});

function jnlHarness(trade) {
    const document = makeDocument();
    const saves = [], ranges = [];
    const real = load(['_computeTradeMetrics', '_contractMultiplier', '_sf', '_sfId'], { document });
    const fns = sandbox(JNL, ['_jnlFmtLocal', '_jnlReadExecInputs', '_jnlChanged', '_jnlShowOpenHint',
        '_jnlSideLabel', '_jnlFmtPnl', '_jnlRenderEditorHeader', '_jnlCommitTrade', '_jnlIsWebull',
        '_jnlRecalcMetrics', 'selectTradeForJournal'], Object.assign({}, JNL_CONSTS, {
        document, window: { _isOpenTrade: isOpenTrade, scrollTo() {} },
        console: { warn() {}, log() {}, error() {} },
        journalData: { trades: [trade], brokerAccounts: [], strategies: [] },
        _jnlDirty: false, _jnlFillsDirty: false, _jnlSplitting: false, _jnlLoaded: {},
        _JNL_STATUS_ID: 'jnl-autosave-status', _jnlSelectedStrategy: null,
        _jnlLoadDraft: () => null, _jnlSaveDraft: () => {}, _jnlClearDraft: () => {},
        _jnlGetNotes: () => document.getElementById('jnl-notes').innerHTML,
        _jnlSetNotes: html => { document.getElementById('jnl-notes').innerHTML = html; },
        _jnlGetTagsFromRows: () => [], _getRowData: () => [], _getPlanStops: () => [],
        _contractMultiplier: real._contractMultiplier,
        _computeTradeMetrics: function () { ranges.push(arguments[8]); return real._computeTradeMetrics.apply(null, arguments); },
        _applyMetrics: () => {}, _showRangeHint: () => {}, _sfId: real._sfId,
        Autosave: { showStatus() {} },
        _isCloudPrimarySave: () => true,
        _saveTradeToSupabase: async t => { saves.push(JSON.parse(JSON.stringify(t))); return { success: true }; },
        _restoreTradeInPlace: () => {}, _triggerCloudDashRefresh: () => {},
        saveToIndexedDB: async () => {}, renderJournalTradeList: () => {}, updateDashboard: () => {},
    }));
    fns.selectTradeForJournal(trade.id);
    return { fns, saves, ranges, $: id => document.getElementById(id) };
}
const lastSave = h => h.saves[h.saves.length - 1];

test('reflection: loader fills the inputs from the trade', () => {
    const h = jnlHarness(closedTrade({ highDuringTrade: 12.4, lowDuringTrade: 0 }));
    assert.equal(h.$('jnl-high-during').value, 12.4);
    assert.equal(h.$('jnl-low-during').value, 0);
});

test('reflection: a notes-only save does not add the keys', async () => {
    const h = jnlHarness(closedTrade());
    h.$('jnl-notes').innerHTML = 'thoughts';
    await h.fns._jnlCommitTrade({ explicit: true });
    const s = lastSave(h);
    assert.ok(s, 'saved');
    assert.equal('highDuringTrade' in s, false);
    assert.equal('lowDuringTrade' in s, false);
    assert.equal(s.drawdown, null);
});

test('reflection: entered values are saved and drive drawdown / runup', async () => {
    const h = jnlHarness(closedTrade());
    h.$('jnl-high-during').value = '12';
    h.$('jnl-low-during').value = '9.5';
    await h.fns._jnlCommitTrade({ explicit: true });
    const s = lastSave(h);
    assert.equal(s.highDuringTrade, 12);
    assert.equal(s.lowDuringTrade, 9.5);
    near(s.drawdown, 0.5);
    near(s.runup, 2);
    assert.deepEqual(h.ranges[h.ranges.length - 1], { high: 12, low: 9.5 });
});

test('reflection: clearing a value writes null', async () => {
    const h = jnlHarness(closedTrade({ highDuringTrade: 12, lowDuringTrade: 9.5 }));
    h.$('jnl-high-during').value = '';
    await h.fns._jnlCommitTrade({ explicit: true });
    const s = lastSave(h);
    assert.equal(s.highDuringTrade, null);
    assert.equal(s.lowDuringTrade, 9.5);
    assert.equal(s.runup, null);
});

test('reflection: Webull trade (execution locked) still saves High / Low', async () => {
    const h = jnlHarness(closedTrade({ source: 'webull', externalId: 'webull:J:x' }));
    h.$('jnl-high-during').value = '12';
    h.$('jnl-entry-price').value = '99';          // locked: ignored
    await h.fns._jnlCommitTrade({ explicit: true });
    const s = lastSave(h);
    assert.equal(s.highDuringTrade, 12);
    assert.equal(s.entryPrice, 10);
});

test('reflection: a value that triggers the hint still saves', async () => {
    const h = jnlHarness(closedTrade());
    h.$('jnl-high-during').value = '10.5';        // below exit 11
    await h.fns._jnlCommitTrade({ explicit: true });
    assert.equal(lastSave(h).highDuringTrade, 10.5);
});


test('merge: highest High and lowest Low across all merged trades; absent when none has one', () => {
    const { _dashMergedPriceRange } = load(['_dashMergedPriceRange']);
    assert.deepEqual(_dashMergedPriceRange([{ highDuringTrade: 12, lowDuringTrade: 10 },
        { highDuringTrade: 13.5 }, { lowDuringTrade: 9.2, highDuringTrade: null }]), { high: 13.5, low: 9.2 });
    assert.deepEqual(_dashMergedPriceRange([{ lowDuringTrade: 0 }, {}]), { high: null, low: 0 });
    assert.deepEqual(_dashMergedPriceRange([{}, { highDuringTrade: null }]), { high: null, low: null });
    const merge = extractFunction(APP, 'dashConfirmMerge');
    assert.match(merge, /_dashMergedPriceRange\(\[primary\]\.concat\(others\)\)/);
    assert.ok(merge.indexOf('_dashMergedPriceRange') < merge.indexOf('_roundTradeForSave(primary)'), 'set before rounding');
});


test('drafts and listeners include the new inputs on both pages', () => {
    const nt = extractFunction(APP, '_ntSaveDraft');
    assert.ok(nt.includes("'nt-high-during'") && nt.includes("'nt-low-during'"));
    const jd = extractFunction(JNL, '_jnlSaveDraft');
    assert.ok(jd.includes("'jnl-high-during'") && jd.includes("'jnl-low-during'"));
    assert.match(APP, /'commission-fees', 'nt-high-during', 'nt-low-during'\]\.forEach/);
    assert.match(JNL, /'jnl-broker-account', 'jnl-high-during', 'jnl-low-during'\]\.forEach/);
});

// ── Local additions ─────────────────────────────────────────────────────────

test('New Trade save: drawdown / runup come from the High / Low inputs; a real 0 is kept', () => {
    // Cloud computed New Trade metrics without the range; Local passes it.
    const els = {
        symbol: 'zzb6', quantity: '1', 'trade-type': 'long', 'entry-price': '218.37', 'exit-price': '230',
        'commission-fees': '0', 'entry-time': '2026-12-01T10:00', 'exit-time': '2026-12-01T11:00', 'asset-type': 'stock',
        'nt-high-during': '228', 'nt-low-during': '216',
    };
    const build = (over) => {
        const vals = Object.assign({}, els, over || {});
        const document = makeDocument();
        Object.keys(vals).forEach(id => { document.getElementById(id).value = vals[id]; });
        const real = load(['_computeTradeMetrics', '_contractMultiplier', '_sf', '_sfId'], { document });
        return sandbox(APP, ['_ntBuildTrade'], {
            document, WebullSync: undefined, _sf: real._sf, _sfId: real._sfId,
            _computeTradeMetrics: real._computeTradeMetrics, _contractMultiplier: real._contractMultiplier,
            _getRowData: () => [], _getPlanStops: () => [], _roundTradeForSave: t => t,
            selectedStrategyForTrade: null, _ntFillsEnabled: false, _ntGetTagsFromRows: () => [], _ntGetNotes: () => '',
            finalizeTradeSummary: t => t,
        })._ntBuildTrade(null);
    };
    let t = build();
    assert.equal(t.highDuringTrade, 228);
    assert.equal(t.lowDuringTrade, 216);
    near(t.drawdown, 2.37);
    near(t.runup, 9.63);
    t = build({ 'nt-low-during': '218.37' });
    assert.equal(t.drawdown, 0, 'a real 0 is kept');
    t = build({ 'nt-high-during': '', 'nt-low-during': '' });
    assert.equal(t.highDuringTrade, null);
    assert.equal(t.drawdown, null);
    assert.equal(t.runup, null);
    t = build({ 'exit-price': '', 'exit-time': '' });
    assert.equal(t.drawdown, null, 'open trade: no drawdown');
    assert.equal(t.highDuringTrade, 228, 'values kept on an open trade');
});

test('reflection: re-saving an old trade without High / Low clears the old exit-based drawdown / runup', async () => {
    const h = jnlHarness(closedTrade({ drawdown: 0.4, runup: 1, custom: 'kept' }));
    h.$('jnl-notes').innerHTML = 'edit';
    await h.fns._jnlCommitTrade({ explicit: true });
    const s = lastSave(h);
    assert.equal(s.drawdown, null);
    assert.equal(s.runup, null);
    assert.equal(s.custom, 'kept', 'unknown properties stay');
});

test('reflection: values survive a reopen (loader → inputs → unchanged save)', async () => {
    const h = jnlHarness(closedTrade({ highDuringTrade: 12, lowDuringTrade: 9.5 }));
    await h.fns._jnlCommitTrade({ explicit: true });
    const s = lastSave(h);
    assert.equal(s.highDuringTrade, 12);
    assert.equal(s.lowDuringTrade, 9.5);
    near(s.drawdown, 0.5);
    near(s.runup, 2);
});
