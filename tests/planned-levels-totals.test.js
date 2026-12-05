// Planned Levels Phase A3 (display only):
//  1. Total $ and % per level, Planned reward, signed money format.
//  2. Stop row Qty shows the trade's Quantity but is never saved into stopLosses.
//
// Same approach as planned-levels.test.js: the real functions are cut out of
// the source and run inside a `with` scope.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP  = fs.readFileSync(path.join(ROOT, 'Denarii.js'), 'utf8');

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

const MATH = ['_planLevelTotals', '_planRewardTotal', '_fmtPlanMoney', '_fmtPlanPct', '_setPlanCell', '_contractMultiplier'];
const { _planLevelTotals, _planRewardTotal, _fmtPlanMoney, _fmtPlanPct } = load(MATH);
const cells = (entry, price, qty, side, asset) => {
    const lv = _planLevelTotals(entry, price, qty, side || 'long', asset || 'stock');
    return [lv.total == null ? '—' : _fmtPlanMoney(lv.total), lv.pct == null ? '—' : _fmtPlanPct(lv.pct)];
};

// ── 1. Math and format ──────────────────────────────────────────────────────

test('BE 12/1 long: stop -$306.67 / -1.54%, T1 +$1,058.33 / +5.33%', () => {
    assert.deepEqual(cells(218.37, 215, 91), ['-$306.67', '-1.54%']);
    assert.deepEqual(cells(218.37, 230, 91), ['+$1,058.33', '+5.33%']);
    assert.equal(_fmtPlanMoney(_planRewardTotal(218.37, [{ price: 230, qty: 91 }], 'long', 'stock')), '+$1,058.33');
});

test('long, two targets: stop -$500 / -5%, +$500 / +10%, +$1,000 / +20%, reward +$1,500', () => {
    assert.deepEqual(cells(100, 95, 100), ['-$500.00', '-5.00%']);
    assert.deepEqual(cells(100, 110, 50), ['+$500.00', '+10.00%']);
    assert.deepEqual(cells(100, 120, 50), ['+$1,000.00', '+20.00%']);
    const t = [{ price: 110, qty: 50 }, { price: 120, qty: 50 }];
    assert.equal(_fmtPlanMoney(_planRewardTotal(100, t, 'long', 'stock')), '+$1,500.00');
});

test('option long uses the 100 multiplier: stop -$200 / -23.81%, T1 +$360 / +42.86%', () => {
    assert.deepEqual(cells(2.10, 1.60, 4, 'long', 'option'), ['-$200.00', '-23.81%']);
    assert.deepEqual(cells(2.10, 3.00, 4, 'long', 'option'), ['+$360.00', '+42.86%']);
});

test('short reverses the direction', () => {
    assert.deepEqual(cells(100, 105, 10, 'short'), ['-$50.00', '-5.00%']);
    assert.deepEqual(cells(100, 90, 10, 'short'), ['+$100.00', '+10.00%']);
    assert.equal(_planRewardTotal(100, [{ price: 90, qty: 10 }, { price: 80, qty: 5 }], 'short', 'stock'), 200);
});

test('target on the losing side of entry is negative', () => {
    assert.deepEqual(cells(100, 98, 10), ['-$20.00', '-2.00%']);
});

test('no Qty → Total $ "—" but % still shown; no price or entry → both "—"', () => {
    assert.deepEqual(cells(100, 110, null), ['—', '+10.00%']);
    assert.deepEqual(cells(100, 110, 0), ['—', '+10.00%']);
    assert.deepEqual(cells(100, null, 10), ['—', '—']);
    assert.deepEqual(cells(null, 110, 10), ['—', '—']);
});

test('Planned reward skips rows without price or Qty; null when none count', () => {
    const t = [{ price: 110, qty: 50 }, { price: 120, qty: null }, { price: null, qty: 50 }];
    assert.equal(_planRewardTotal(100, t, 'long', 'stock'), 500);
    assert.equal(_planRewardTotal(100, [{ price: 110, qty: null }], 'long', 'stock'), null);
    assert.equal(_planRewardTotal(100, [], 'long', 'stock'), null);
});

test('money format: sign before $, thousands separators, no sign at zero', () => {
    assert.equal(_fmtPlanMoney(1234567.891), '+$1,234,567.89');
    assert.equal(_fmtPlanMoney(-0.001), '$0.00');
    assert.equal(_fmtPlanMoney(0), '$0.00');
    assert.equal(_fmtPlanPct(-0.004), '0.00%');
});

// ── 2. Rendered grid and the stop Qty not being saved ───────────────────────

function el(value) {
    return { value: value == null ? '' : String(value), textContent: '', style: {} };
}

// Minimal Planned Levels container: stop line + target rows, with a form
// around it supplying entry / quantity / side / asset type.
function makeForm(opts) {
    const stop = { price: el(opts.stop), qty: el(), risk: el(), total: el(), pct: el() };
    const rows = opts.targets.map(t => {
        const r = { price: el(t.price), qty: el(t.qty), rr: el(), total: el(), pct: el() };
        const map = { '.target-price': r.price, '.target-qty': r.qty, '.plan-rr': r.rr, '.plan-total': r.total, '.plan-pct': r.pct };
        r.node = { querySelector: s => map[s] || null, closest: s => (s === '.plan-levels' ? container : null) };
        return r;
    });
    const summary = { label: el(), value: el(), hint: el(), reward: el(), stopSide: el(), targetSide: el() };
    const cmap = {
        '.plan-stop-price': stop.price, '.plan-stop-qty': stop.qty, '.plan-stop-risk': stop.risk,
        '.plan-stop-total': stop.total, '.plan-stop-pct': stop.pct,
        '.plan-summary-label': summary.label, '.plan-summary-value': summary.value,
        '.plan-qty-hint': summary.hint, '.plan-reward-value': summary.reward,
        '.plan-stop-side-hint': summary.stopSide, '.plan-target-side-hint': summary.targetSide,
    };
    const container = {
        _planOrigStops: opts.origStops,
        querySelector: s => cmap[s] || null,
        querySelectorAll: s => (s === '.plan-row' ? rows.map(r => r.node)
            : s === '.plan-row .target-price' ? rows.map(r => r.price) : []),
        closest: () => null,
    };
    const ids = {
        'plan-rows': container, 'entry-price': el(opts.entry), 'quantity': el(opts.qty),
        'trade-type': el(opts.side || 'long'), 'asset-type': el(opts.asset || 'stock'),
    };
    const document = { getElementById: id => ids[id] || null };
    const fns = load(MATH.concat(['_planContext', '_recalcPlanRowRR', '_recalcAllPlanRowRR',
        '_renderPlanSummary', '_planWrongSide', '_getRowData', '_getPlanStops', '_sf', '_sfId']), { document });
    return { fns, stop, rows, summary, ids };
}

test('BE 12/1 rendered: stop 91 | $3.37 / share | -$306.67 | -1.54%; T1 3.45R | +$1,058.33 | +5.33%', () => {
    const f = makeForm({ entry: 218.37, qty: 91, stop: 215, targets: [{ price: 230, qty: 91 }],
        origStops: [{ price: 215, qty: null }] });
    f.fns._renderPlanSummary('plan-rows', { plannedRMultiple: (230 - 218.37) / (218.37 - 215) });
    assert.deepEqual([f.stop.qty.textContent, f.stop.risk.textContent, f.stop.total.textContent, f.stop.pct.textContent],
        ['91', '$3.37 / share', '-$306.67', '-1.54%']);
    assert.equal(f.stop.total.style.color, 'var(--danger)');
    const t1 = f.rows[0];
    assert.deepEqual([t1.rr.textContent, t1.total.textContent, t1.pct.textContent], ['3.45R', '+$1,058.33', '+5.33%']);
    assert.equal(t1.total.style.color, 'var(--success)');
    assert.equal(f.summary.reward.textContent, '+$1,058.33');
    assert.equal(f.summary.value.textContent, '3.45R');
});

test('changing Quantity updates the stop Qty and Total $ on the next recalc', () => {
    const f = makeForm({ entry: 100, qty: 100, stop: 95, targets: [{ price: 110, qty: 50 }, { price: 120, qty: 50 }],
        origStops: undefined });
    f.fns._renderPlanSummary('plan-rows', null);
    assert.equal(f.stop.qty.textContent, '100');
    assert.equal(f.stop.total.textContent, '-$500.00');
    assert.equal(f.summary.reward.textContent, '+$1,500.00');
    f.ids['quantity'].value = '40';
    f.fns._renderPlanSummary('plan-rows', null);
    assert.equal(f.stop.qty.textContent, '40');
    assert.equal(f.stop.total.textContent, '-$200.00');
});

test('stop Qty display is never written into stopLosses', () => {
    for (const orig of [[{ price: 215, qty: null }], [{ price: 215, qty: 7 }, { price: 210, qty: 3 }], undefined]) {
        const snapshot = JSON.stringify(orig);
        const f = makeForm({ entry: 218.37, qty: 91, stop: 214, targets: [{ price: 230, qty: 91 }], origStops: orig });
        f.fns._renderPlanSummary('plan-rows', null);
        assert.equal(f.stop.qty.textContent, '91');
        const saved = f.fns._getPlanStops('plan-rows');
        const expected = orig ? orig.map((s, i) => (i === 0 ? Object.assign({}, s, { price: 214 }) : s))
                              : [{ price: 214, qty: null }];
        assert.deepEqual(saved, expected, 'only the stop price changes');
        assert.equal(JSON.stringify(orig), snapshot, 'saved stops not mutated');
    }
});

test('grid: header and rows carry the Total $ and % cells', () => {
    assert.match(extractFunction(APP, '_planSection'),
        /<span>R \/ Risk<\/span><span>Total \$<\/span><span>%<\/span><span><\/span>/);
    assert.match(extractFunction(APP, '_planSection'), /plan-stop-total[\s\S]*plan-stop-pct/);
    assert.match(extractFunction(APP, '_makePlanTargetRow'), /plan-rr[\s\S]*plan-total[\s\S]*plan-pct[\s\S]*plan-remove-btn/);
    assert.match(extractFunction(APP, '_planSection'), /Planned reward[\s\S]*Planned R/);
});

// ── Target quantity coverage (footer) ───────────────────────────────────────

const { _planCoverage } = load(['_planCoverage']);

test('coverage: option qty 10, T1 x 5 → "Targets: 5 / 10 contracts" flagged; T2 x 5 → 10 / 10; T2 x 8 → 13 / 10 flagged', () => {
    assert.deepEqual(_planCoverage([5], 10, 'option'), { text: 'Targets: 5 / 10 contracts', mismatch: true });
    assert.deepEqual(_planCoverage([5, 5], 10, 'option'), { text: 'Targets: 10 / 10 contracts', mismatch: false });
    assert.deepEqual(_planCoverage([5, 8], 10, 'option'), { text: 'Targets: 13 / 10 contracts', mismatch: true });
});

test('coverage: BE 12/1 T1 x 46 + T2 x 45 of 91 → "Targets: 91 / 91 shares", not flagged', () => {
    assert.deepEqual(_planCoverage([46, 45], 91, 'stock'), { text: 'Targets: 91 / 91 shares', mismatch: false });
});

test('coverage: blank target Qty counts as 0', () => {
    assert.deepEqual(_planCoverage([46, null], 91, 'stock'), { text: 'Targets: 46 / 91 shares', mismatch: true });
});

test('coverage: hidden without a Quantity or without any target Qty', () => {
    assert.equal(_planCoverage([null, null], 10, 'stock'), null);
    assert.equal(_planCoverage([], 10, 'stock'), null);
    assert.equal(_planCoverage([5], null, 'stock'), null);
    assert.equal(_planCoverage([5], 0, 'stock'), null);
});

test('coverage: footer order is + Add target | Targets | Planned reward | Planned R, refreshed by the summary', () => {
    const sec = extractFunction(APP, '_planSection');
    const order = ['plan-add-target', 'plan-coverage', 'plan-reward', 'plan-summary-label'].map(k => sec.indexOf(k));
    order.forEach(i => assert.ok(i > 0));
    assert.deepEqual(order.slice().sort((a, b) => a - b), order);
    const sum = extractFunction(APP, '_renderPlanSummary');
    assert.ok(sum.includes('_planCoverage(') && sum.includes("'plan-coverage-off'"));
    const CSS = fs.readFileSync(path.join(ROOT, 'css', 'denarii-ds.css'), 'utf8');
    assert.match(CSS, /\.plan-coverage \{[^}]*color: var\(--text-muted\);[^}]*white-space: nowrap;/);
    assert.match(CSS, /\.plan-coverage\.plan-coverage-off \{[^}]*color: var\(--danger\);[^}]*font-weight: var\(--ds-weight-bold\);/);
});

// ── Wrong-side hints (display only) ─────────────────────────────────────────

const { _planWrongSide } = load(['_planWrongSide']);

test('wrong side: long stop at or above entry', () => {
    assert.equal(_planWrongSide(100, 101, [], 'long').stop, 'For a long, the stop should be below entry.');
    assert.equal(_planWrongSide(100, 100, [], 'long').stop, 'For a long, the stop should be below entry.');
    assert.equal(_planWrongSide(100, 95, [], 'long').stop, '');
});

test('wrong side: short stop at or below entry', () => {
    assert.equal(_planWrongSide(2.10, 1.60, [], 'short').stop, 'For a short, the stop should be above entry.');
    assert.equal(_planWrongSide(2.10, 2.10, [], 'short').stop, 'For a short, the stop should be above entry.');
    assert.equal(_planWrongSide(2.10, 2.60, [], 'short').stop, '');
});

test('wrong side: long target at or below entry (any priced target)', () => {
    assert.equal(_planWrongSide(100, null, [110, 99], 'long').target, 'For a long, targets should be above entry.');
    assert.equal(_planWrongSide(100, null, [100], 'long').target, 'For a long, targets should be above entry.');
    assert.equal(_planWrongSide(100, null, [110, null], 'long').target, '');
});

test('wrong side: short target at or above entry', () => {
    assert.equal(_planWrongSide(2.10, null, [2.30], 'short').target, 'For a short, targets should be below entry.');
    assert.equal(_planWrongSide(2.10, null, [1.80], 'short').target, '');
});

test('wrong side: hidden without entry or price', () => {
    assert.deepEqual(_planWrongSide(null, 300, [1], 'long'), { stop: '', target: '' });
    assert.deepEqual(_planWrongSide(100, null, [null], 'short'), { stop: '', target: '' });
    assert.deepEqual(_planWrongSide(100, null, [], 'long'), { stop: '', target: '' });
});

test('rendered: short 2.10 stop 1.60 shows the stop hint; 2.60 clears it and Risk is $0.50 / share', () => {
    const f = makeForm({ entry: 2.10, qty: 100, side: 'short', stop: 1.60, targets: [{ price: 2.30, qty: null }] });
    f.fns._renderPlanSummary('plan-rows', null);
    assert.equal(f.summary.stopSide.textContent, 'For a short, the stop should be above entry.');
    assert.equal(f.summary.stopSide.style.display, '');
    assert.equal(f.summary.targetSide.textContent, 'For a short, targets should be below entry.');
    f.stop.price.value = '2.60';
    f.rows[0].price.value = '1.80';
    f.fns._renderPlanSummary('plan-rows', null);
    assert.equal(f.summary.stopSide.style.display, 'none');
    assert.equal(f.summary.targetSide.style.display, 'none');
    assert.equal(f.stop.risk.textContent, '$0.50 / share');
});

test('rendered: BE 12/1 long, stop 215, targets 225 / 240 shows no hints', () => {
    const f = makeForm({ entry: 218.37, qty: 91, stop: 215, targets: [{ price: 225, qty: 45 }, { price: 240, qty: 46 }] });
    f.fns._renderPlanSummary('plan-rows', null);
    assert.equal(f.summary.stopSide.style.display, 'none');
    assert.equal(f.summary.targetSide.style.display, 'none');
});

test('hints: stop hint under the Stop row, target hint after the target rows, danger color not bold', () => {
    const sec = extractFunction(APP, '_planSection');
    const order = ['plan-stop-line', 'plan-stop-side-hint', 'plan-target-rows', 'plan-target-side-hint', 'plan-foot'].map(k => sec.indexOf('<div class="' + (k.endsWith('side-hint') ? 'plan-side-hint ' : '') + k + '"'));
    order.forEach(i => assert.ok(i > 0));
    assert.deepEqual(order.slice().sort((a, b) => a - b), order);
    const CSS = fs.readFileSync(path.join(ROOT, 'css', 'denarii-ds.css'), 'utf8');
    const rule = CSS.match(/\.plan-side-hint \{[^}]*\}/)[0];
    assert.match(rule, /color: var\(--danger\);/);
    assert.doesNotMatch(rule, /font-weight/);
});

// ── Local: acceptance example and save paths ───────────────────────────────

test('long 218.37 x 91, stop 215, T1 225 x 46, T2 240 x 25: totals, reward, blended R, coverage 71 / 91 flagged', () => {
    const targets = [{ price: 225, qty: 46 }, { price: 240, qty: 25 }];
    const f = makeForm({ entry: 218.37, qty: 91, stop: 215, targets, origStops: [{ price: 215, qty: null }] });
    const { _computeTradeMetrics } = load(['_computeTradeMetrics', '_contractMultiplier']);
    const m = _computeTradeMetrics(218.37, null, 91, 'long', 0, targets, [{ price: 215 }], 'stock');
    f.fns._renderPlanSummary('plan-rows', m);
    assert.deepEqual([f.stop.total.textContent, f.stop.pct.textContent], ['-$306.67', '-1.54%']);
    assert.deepEqual(f.rows.map(r => [r.rr.textContent, r.total.textContent]),
        [['1.97R', '+$304.98'], ['6.42R', '+$540.75']]);
    assert.equal(f.summary.reward.textContent, '+$845.73');
    assert.equal(f.summary.label.textContent, 'Planned R (blended)');
    assert.equal(f.summary.value.textContent, '3.53R');
    assert.deepEqual(_planCoverage([46, 25], 91, 'stock'), { text: 'Targets: 71 / 91 shares', mismatch: true });
    assert.equal(f.summary.stopSide.style.display, 'none');
});

test('B5 is display only: saves, drafts and metrics never read totals, coverage or hints', () => {
    const JNL = fs.readFileSync(path.join(ROOT, 'js', 'pages', 'journal.js'), 'utf8');
    const readers = [[APP, '_ntBuildTrade'], [APP, '_ntSaveDraft'], [APP, '_computeTradeMetrics'], [APP, '_getPlanStops'],
        [JNL, '_jnlCommitTrade'], [JNL, '_jnlSaveDraft']];
    for (const [src, name] of readers) {
        assert.doesNotMatch(extractFunction(src, name),
            /_planWrongSide|_planCoverage|_planLevelTotals|_planRewardTotal|plan-side-hint|plan-coverage|plan-total|plan-pct|plan-stop-qty/, name);
    }
});
