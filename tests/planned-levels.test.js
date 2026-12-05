// Planned Levels redesign (B4, from cloud Phase A + A2):
//  1. Blended Planned R in _computeTradeMetrics (Qty-weighted when every
//     priced target has Qty > 0; otherwise the first target's R).
//  2. Stop save rule: the Stop Loss field sets stopLosses[0].price; its qty,
//     other fields and every later stop are kept.
//  3. Both pages use the shared builder; "+ Add target" marks Reflection dirty.
//  4. Round trips through the real builder (small fake DOM): old trades save
//     back unchanged, extra stops are kept and listed, nothing carries over
//     to the next New Trade.
//
// Same approach as batch-a2.test.js: the real functions are cut out of the
// source and run inside a `with` scope.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP  = fs.readFileSync(path.join(ROOT, 'Denarii.js'), 'utf8');
const JNL  = fs.readFileSync(path.join(ROOT, 'js', 'pages', 'journal.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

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

function load(names, vals) {
    const code = names.map(n => extractFunction(APP, n)).join('\n');
    return new Function('scope', 'with (scope) { ' + code + '\nreturn {' + names.join(',') + '}; }')(vals || {});
}

const { _computeTradeMetrics } = load(['_computeTradeMetrics', '_contractMultiplier']);
const metrics = (targets, stops, opts) => {
    const o = Object.assign({ entry: 100, exit: null, qty: null, side: 'long' }, opts || {});
    return _computeTradeMetrics(o.entry, o.exit, o.qty, o.side, 0, targets, stops, 'stock');
};

// ── 1. Blended Planned R ────────────────────────────────────────────────────

test('blended: 110 x 50 and 120 x 50, stop 95 → 3.00R blended', () => {
    const m = metrics([{ price: 110, qty: 50 }, { price: 120, qty: 50 }], [{ price: 95, qty: null }]);
    assert.equal(m.tradeRisk, 5);
    assert.equal(m.plannedRMultiple.toFixed(2), '3.00');
    assert.equal(m.plannedRBlended, true);
    assert.equal(m.plannedRNeedsQty, false);
});

test('blended: weights follow Qty', () => {
    const m = metrics([{ price: 110, qty: 75 }, { price: 120, qty: 25 }], [{ price: 95 }]);
    assert.equal(m.plannedRMultiple.toFixed(2), '2.50');   // 2R*0.75 + 4R*0.25
});

test('one Qty missing → first target R (2.00R) and the Qty hint', () => {
    const m = metrics([{ price: 110, qty: 50 }, { price: 120, qty: null }], [{ price: 95 }]);
    assert.equal(m.plannedRMultiple.toFixed(2), '2.00');
    assert.equal(m.plannedRBlended, false);
    assert.equal(m.plannedRNeedsQty, true);
});

test('zero Qty counts as missing', () => {
    const m = metrics([{ price: 110, qty: 50 }, { price: 120, qty: 0 }], [{ price: 95 }]);
    assert.equal(m.plannedRMultiple.toFixed(2), '2.00');
    assert.equal(m.plannedRNeedsQty, true);
});

test('rows without a price are ignored for blending', () => {
    const m = metrics([{ price: 110, qty: 50 }, { price: 120, qty: 50 }, { price: null, qty: null }], [{ price: 95 }]);
    assert.equal(m.plannedRBlended, true);
    assert.equal(m.plannedRMultiple.toFixed(2), '3.00');
});

test('short side blends the same way', () => {
    const m = metrics([{ price: 90, qty: 1 }, { price: 80, qty: 1 }], [{ price: 105 }], { side: 'short' });
    assert.equal(m.plannedRMultiple.toFixed(2), '3.00');
});

test('single target is exactly today\'s R, with or without Qty, and no hint', () => {
    // BE 12/1: target 230, stop 215, Trade Risk 3.37.
    const entry = 218.37;
    const today = (230 - entry) / (entry - 215);
    for (const qty of [null, 10]) {
        const m = metrics([{ price: 230, qty }], [{ price: 215, qty: null }], { entry });
        assert.equal(m.plannedRMultiple, today);
        assert.equal(m.tradeRisk.toFixed(2), '3.37');
        assert.equal(m.plannedRMultiple.toFixed(2), '3.45');
        assert.equal(m.plannedRBlended, false);
        assert.equal(m.plannedRNeedsQty, false);
    }
});

test('metrics still use only the first stop', () => {
    const m = metrics([{ price: 110 }], [{ price: 95, qty: 10 }, { price: 90, qty: 5 }]);
    assert.equal(m.tradeRisk, 5);
    assert.equal(m.plannedRMultiple, 2);
});

test('no stop or no entry → no Planned R', () => {
    assert.equal(metrics([{ price: 110, qty: 1 }, { price: 120, qty: 1 }], [{ price: null }]).plannedRMultiple, null);
    assert.equal(metrics([{ price: 110 }], [{ price: 95 }], { entry: null }).plannedRMultiple, null);
});

// ── 2. Stop save rule ───────────────────────────────────────────────────────

function stopContainer(orig, fieldValue) {
    return {
        _planOrigStops: orig,
        querySelector: sel => (sel === '.plan-stop-price' ? { value: fieldValue } : null),
    };
}
function getPlanStops(container) {
    const document = { getElementById: id => (id === 'jnl-plan-rows' ? container : null) };
    return load(['_getPlanStops', '_sf'], { document })._getPlanStops('jnl-plan-rows');
}

test('save rule: field sets stop 1 price; stop qty and older stops kept', () => {
    const orig = [{ price: 95, qty: 10 }, { price: 90, qty: 5 }, { price: 85, qty: null }];
    const out = getPlanStops(stopContainer(orig, '96'));
    assert.deepEqual(out, [{ price: 96, qty: 10 }, { price: 90, qty: 5 }, { price: 85, qty: null }]);
    assert.equal(orig[0].price, 95, 'original array not mutated');
});

test('save rule: unknown properties on the first stop survive', () => {
    const out = getPlanStops(stopContainer([{ price: 95, qty: 3, note: 'x' }], '95'));
    assert.deepEqual(out, [{ price: 95, qty: 3, note: 'x' }]);
});

test('save rule: no saved stops → [{price, qty: null}]', () => {
    assert.deepEqual(getPlanStops(stopContainer(undefined, '95')), [{ price: 95, qty: null }]);
    assert.deepEqual(getPlanStops(stopContainer([], '')), [{ price: null, qty: null }]);
});

test('save rule: clearing the field keeps the older stops', () => {
    const out = getPlanStops(stopContainer([{ price: 95, qty: 10 }, { price: 90, qty: 5 }], ''));
    assert.deepEqual(out, [{ price: null, qty: 10 }, { price: 90, qty: 5 }]);
});

// ── 3. Wiring ───────────────────────────────────────────────────────────────

test('both saves and drafts read stops through _getPlanStops; no per-row stop inputs', () => {
    assert.ok(!/['."]stop-(price|qty)/.test(APP), 'Denarii.js has no per-row stop classes');
    assert.ok(!/['."]stop-(price|qty)/.test(JNL), 'journal.js has no per-row stop classes');
    // Local's B1 guard: stops from the rows when present, stored ones otherwise.
    const save = extractFunction(JNL, '_jnlCommitTrade');
    const branch = save.slice(save.indexOf('if (_planRowsPresent) {'));
    const elseIdx = branch.indexOf('} else {');
    assert.ok(elseIdx > 0);
    assert.match(branch.slice(0, elseIdx), /stopLosses\s+= _getPlanStops\('jnl-plan-rows'\);/);
    assert.match(branch.slice(elseIdx), /stopLosses\s+= trade\.stopLosses \|\| \[\];/);
    assert.match(APP, /var stopLosses\s+= _getPlanStops\('plan-rows'\);/);
    assert.match(extractFunction(APP, '_ntSaveDraft'), /stops:\s+_getPlanStops\('plan-rows'\)/);
    assert.match(extractFunction(JNL, '_jnlSaveDraft'), /_getPlanStops\('jnl-plan-rows'\)/);
});

test('both _jnlRecalcMetrics copies read stops through _getPlanStops and render the summary', () => {
    for (const [src, name] of [[APP, 'Denarii.js'], [JNL, 'journal.js']]) {
        const fn = extractFunction(src, '_jnlRecalcMetrics');
        assert.match(fn, /_getPlanStops\('jnl-plan-rows'\)/, name);
        assert.match(fn, /_renderPlanSummary\('jnl-plan-rows', (_m|m)\)/, name);
    }
    // journal.js renders after the open-trade override, so it gets the final m.
    const live = extractFunction(JNL, '_jnlRecalcMetrics');
    assert.ok(live.indexOf('_renderPlanSummary') > live.indexOf("_applyMetrics('jnl-metric-', m);"));
});

test('add / remove target dispatch an input event; Reflection listens on jnl-plan-rows', () => {
    assert.match(extractFunction(APP, 'addPlanRow'), /_planEdited\(c\)/);
    assert.match(extractFunction(APP, 'removePlanRow'), /_planEdited\(c\)/);
    assert.match(extractFunction(APP, '_planEdited'), /dispatchEvent\(new Event\('input', \{ bubbles: true \}\)\)/);
    assert.ok(!/_planEdited/.test(extractFunction(APP, '_rehydratePlanRows')), 'loading a trade is not an edit');
    assert.match(JNL, /'jnl-tag-rows', 'jnl-plan-rows',/);
});

test('both pages: helper line, no old "+" button, shared builder', () => {
    const help = 'Your plan before entry. Sets Trade Risk and Planned R.';
    assert.equal(HTML.split(help).length - 1, 2);
    assert.ok(!/onclick="addPlanRow\('(jnl-)?plan-rows'\)">\+<\/button>/.test(HTML));
    assert.match(extractFunction(APP, '_planSection'), /\+ Add target/);
    assert.match(extractFunction(JNL, '_jnlRecalcMetrics'), /_renderPlanSummary\('jnl-plan-rows', m\)/);
});

test('New Trade init and reset use _rehydratePlanRows, not addPlanRow', () => {
    const reset = extractFunction(APP, '_ntResetForm');
    assert.match(reset, /_rehydratePlanRows\('plan-rows'\);/);
    assert.ok(!/addPlanRow/.test(reset));
    assert.match(APP, /\(function \(\) \{\r?\n {12}_rehydratePlanRows\('plan-rows'\);/);
});

test('blended / needs-Qty flags are never saved', () => {
    for (const [src, name] of [[APP, '_ntBuildTrade'], [JNL, '_jnlCommitTrade']]) {
        assert.ok(!/plannedRBlended|plannedRNeedsQty/.test(extractFunction(src, name)), name);
    }
});

test('A2 layout: one grid head, Stop row with a display-only qty, "+ Add target" and Planned R in the foot', () => {
    const sec = extractFunction(APP, '_planSection');
    assert.match(sec, /plan-grid-head"><span><\/span><span>Price<\/span><span>Qty<\/span><span>R \/ Risk<\/span>/);
    assert.match(sec, /<span class="plan-stop-qty" aria-hidden="true">—<\/span>/);
    assert.ok(!/plan-target-head/.test(sec));
    assert.match(sec, /<div class="plan-foot">.*\+ Add target.*plan-summary-label">Planned R</s);
    assert.ok(!/plan-stop-qty/.test(extractFunction(APP, '_getPlanStops')), 'stop qty is never read for saving');
    assert.match(extractFunction(APP, '_recalcPlanRowRR'), /rr\.toFixed\(2\) \+ 'R'/);
});

// ── 4. Round trips through the real builder ─────────────────────────────────
// A tiny DOM: enough HTML parsing for the Planned Levels markup, class / id
// selectors, closest, and bubbling input events.

class FakeEl {
    constructor(tag) {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.attrs = {};
        this.style = {};
        this.value = '';
        this._text = '';
        this.listeners = {};
        this.dispatched = [];
        const self = this;
        this.classList = {
            add: c => { if (!self.classList.contains(c)) self.attrs.class = (self.className + ' ' + c).trim(); },
            contains: c => self.className.split(/\s+/).includes(c),
            toggle: (c, on) => {
                const has = self.classList.contains(c);
                if (on && !has) self.classList.add(c);
                if (!on && has) self.attrs.class = self.className.split(/\s+/).filter(x => x !== c).join(' ');
            },
        };
    }
    get id() { return this.attrs.id || ''; }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = v; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { this.children = []; this._text = String(v); }
    get innerHTML() { return ''; }
    set innerHTML(html) { this.children = []; this._text = ''; parseInto(this, html); }
    appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(x => x !== this);
        this.parentNode = null;
    }
    matches(sel) { return sel[0] === '#' ? this.id === sel.slice(1) : this.classList.contains(sel.slice(1)); }
    closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches(sel)) return e; return null; }
    querySelectorAll(sel) {
        // '.a .b' (one descendant step) or a single class / id selector.
        const parts = sel.split(' ');
        const last = parts[parts.length - 1];
        const ok = c => c.matches(last) && (parts.length === 1 || (c.parentNode && c.parentNode.closest(parts[0])));
        const out = [];
        const walk = e => e.children.forEach(c => { if (ok(c)) out.push(c); walk(c); });
        walk(this);
        return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    dispatchEvent(ev) {
        this.dispatched.push(ev.type);
        for (let e = this; e; e = ev.bubbles ? e.parentNode : null) {
            (e.listeners[ev.type] || []).forEach(fn => fn({ type: ev.type, target: this }));
        }
        return true;
    }
}

function parseInto(root, html) {
    const stack = [root];
    const re = /<(\/?)([a-zA-Z0-9]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g;
    let m;
    while ((m = re.exec(html))) {
        const top = stack[stack.length - 1];
        if (m[4] != null) { if (m[4].trim()) top._text += m[4]; continue; }
        if (m[1]) { stack.pop(); continue; }
        const el = new FakeEl(m[2]);
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let a;
        while ((a = attrRe.exec(m[3]))) el.attrs[a[1]] = a[2] != null ? a[2] : '';
        if (/display:\s*none/.test(el.attrs.style || '')) el.style.display = 'none';
        top.appendChild(el);
        if (!/^(input|br)$/i.test(m[2])) stack.push(el);
    }
}

function planDom() {
    const body = new FakeEl('body');
    body.innerHTML =
        '<div id="trade-form"><input id="entry-price"><input id="trade-type"><input id="asset-type"><div id="plan-rows"></div></div>' +
        '<div id="journal-editor-card"><input id="jnl-entry-price"><input id="jnl-quantity"><input id="jnl-trade-type"><input id="jnl-asset-type"><div id="jnl-plan-rows"></div></div>';
    const document = {
        body,
        getElementById: id => body.querySelector('#' + id),
        createElement: tag => new FakeEl(tag),
    };
    document.getElementById('trade-type').value = 'long';
    document.getElementById('jnl-trade-type').value = 'long';
    document.getElementById('entry-price').value = '100';
    document.getElementById('jnl-entry-price').value = '100';
    const recalcs = { nt: 0, jnl: 0 };
    const fns = load(['_planSection', '_makePlanTargetRow', '_planContext', '_recalcPlanRowRR', '_recalcAllPlanRowRR',
        '_renderPlanSummary', '_renderPlanStopsNote', '_syncPlanRows', '_planEdited', '_getRecalcFn', 'addPlanRow',
        'removePlanRow', '_rehydratePlanRows', '_getPlanStops', '_getRowData', '_sf', '_sfId', '_contractMultiplier',
        '_planLevelTotals', '_planRewardTotal', '_planCoverage', '_planWrongSide', '_fmtPlanMoney', '_fmtPlanPct', '_setPlanCell'], {
        document, Event,
        _recalcNewMetrics: () => { recalcs.nt++; },
        _jnlRecalcMetrics: () => { recalcs.jnl++; },
    });
    const c = id => document.getElementById(id);
    const save = id => ({
        targets: fns._getRowData(id, 'target-price', 'target-qty'),
        stops: fns._getPlanStops(id),
    });
    return { document, fns, c, save, recalcs };
}

const clone = v => JSON.parse(JSON.stringify(v));

test('round trip: old combined-row trade saves back exactly (blank target and stop rows included)', () => {
    const { fns, c, save } = planDom();
    const targets = [{ price: 110, qty: 5 }, { price: null, qty: null }];
    const stops = [{ price: 95, qty: 10 }, { price: null, qty: null }];
    const before = clone({ targets, stops });
    fns._rehydratePlanRows('jnl-plan-rows', targets, stops);
    assert.deepEqual(save('jnl-plan-rows'), before);
    assert.deepEqual({ targets, stops }, before, 'inputs not mutated');
    assert.equal(c('jnl-plan-rows').querySelectorAll('.plan-row').length, 2);
    assert.equal(c('jnl-plan-rows').querySelector('.plan-stops-note').style.display, 'none', 'blank extra stop is not counted');
});

test('round trip: editing the Stop field changes only stop 1; extras are kept and listed with prices', () => {
    const { fns, c, save } = planDom();
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 110, qty: null }],
        [{ price: 95, qty: 10 }, { price: 90, qty: 5 }, { price: 85, qty: null }]);
    const box = c('jnl-plan-rows');
    assert.equal(box.querySelector('.plan-stop-price').value, 95);
    box.querySelector('.plan-stop-price').value = '96';
    assert.deepEqual(save('jnl-plan-rows').stops, [{ price: 96, qty: 10 }, { price: 90, qty: 5 }, { price: 85, qty: null }]);
    const note = box.querySelector('.plan-stops-note');
    assert.equal(note.textContent, '2 more stops saved from earlier: $90.00, $85.00 (not used in metrics)');
    assert.equal(note.style.display, '');
});

test('round trip: a stop that sat on row 2 stays in place and its price shows in the note', () => {
    const { fns, c, save } = planDom();
    const stops = [{ price: null, qty: null }, { price: 212.5, qty: 10 }];
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 230, qty: null }, { price: null, qty: null }], stops);
    const box = c('jnl-plan-rows');
    assert.equal(box.querySelector('.plan-stop-price').value, '');
    assert.equal(box.querySelector('.plan-stops-note').textContent, '1 more stop saved from earlier: $212.50 (not used in metrics)');
    assert.deepEqual(save('jnl-plan-rows').stops, stops, 'stop 2 is not promoted');
});

test('round trip: missing or empty stops save as one blank stop', () => {
    for (const stops of [undefined, []]) {
        const { fns, c, save } = planDom();
        fns._rehydratePlanRows('jnl-plan-rows', [{ price: 110, qty: 1 }], stops);
        assert.deepEqual(save('jnl-plan-rows').stops, [{ price: null, qty: null }]);
        assert.equal(c('jnl-plan-rows').querySelector('.plan-stops-note').style.display, 'none');
    }
});

test('round trip: stop 1 without qty gains qty: null; other keys kept', () => {
    const { fns, save } = planDom();
    fns._rehydratePlanRows('jnl-plan-rows', [], [{ price: 95, note: 'x' }]);
    assert.deepEqual(save('jnl-plan-rows'), { targets: [{ price: null, qty: null }], stops: [{ price: 95, note: 'x', qty: null }] });
});

test('loading trade B after trade A carries none of A\'s stops', () => {
    const { fns, c, save } = planDom();
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 110, qty: 5 }], [{ price: 95, qty: 10 }, { price: 90, qty: 5 }]);
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 50, qty: null }], [{ price: 45, qty: null }]);
    assert.deepEqual(save('jnl-plan-rows'), { targets: [{ price: 50, qty: null }], stops: [{ price: 45, qty: null }] });
    assert.equal(c('jnl-plan-rows').querySelector('.plan-stops-note').style.display, 'none');
});

test('New Trade: restore a draft, then reset → empty form, no stop qty or extra stops', () => {
    const { fns, c, save } = planDom();
    fns._rehydratePlanRows('plan-rows');
    fns._rehydratePlanRows('plan-rows', [{ price: 110, qty: 5 }, { price: 120, qty: 5 }],
        [{ price: 95, qty: 10 }, { price: 90, qty: 5 }]);
    fns._rehydratePlanRows('plan-rows');   // what _ntResetForm runs
    assert.deepEqual(save('plan-rows'), { targets: [{ price: null, qty: null }], stops: [{ price: null, qty: null }] });
    assert.equal(c('plan-rows').querySelectorAll('.plan-row').length, 1);
    assert.equal(c('plan-rows').querySelector('.plan-stops-note').style.display, 'none');
});

test('loading is not an edit; add and remove each dispatch one input event', () => {
    const { fns, c, save, recalcs } = planDom();
    const box = c('jnl-plan-rows');
    let heard = 0;
    box.addEventListener('input', () => { heard++; });   // as Reflection's delegated listener
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 110, qty: 5 }], [{ price: 95, qty: null }]);
    assert.equal(box.dispatched.length, 0);
    assert.ok(recalcs.jnl > 0 && recalcs.nt === 0, 'Reflection rows recalc the Reflection metrics');
    fns.addPlanRow('jnl-plan-rows');
    assert.equal(heard, 1);
    const rows = box.querySelectorAll('.plan-row');
    assert.deepEqual(rows.map(r => r.querySelector('.plan-row-label').textContent), ['T1', 'T2']);
    assert.equal(rows[0].querySelector('.plan-remove-btn').style.visibility, 'visible');
    fns.removePlanRow(rows[0].querySelector('.plan-remove-btn'));
    assert.equal(heard, 2);
    const left = box.querySelectorAll('.plan-row');
    assert.equal(left[0].querySelector('.plan-row-label').textContent, 'T1');
    assert.equal(left[0].querySelector('.plan-remove-btn').style.visibility, 'hidden');
    assert.deepEqual(save('jnl-plan-rows').targets, [{ price: null, qty: null }]);
});

test('row R and Planned R summary render from the metrics', () => {
    const { fns, c } = planDom();
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 110, qty: 50 }, { price: 120, qty: 50 }], [{ price: 95, qty: null }]);
    const box = c('jnl-plan-rows');
    fns._renderPlanSummary('jnl-plan-rows', metrics([{ price: 110, qty: 50 }, { price: 120, qty: 50 }], [{ price: 95 }]));
    assert.match(box.querySelector('.plan-summary-label').textContent, /^Planned R \(blended\)/);
    assert.equal(box.querySelector('.plan-summary-value').textContent, '3.00R');
    assert.equal(box.querySelector('.plan-qty-hint').style.display, 'none');
    assert.match(box.querySelector('.plan-stop-risk').textContent, /\$5\.00 \/ share$/);
    fns._renderPlanSummary('jnl-plan-rows', metrics([{ price: 110, qty: 50 }, { price: 120, qty: null }], [{ price: 95 }]));
    assert.match(box.querySelector('.plan-summary-label').textContent, /^Planned R:?$/);
    assert.equal(box.querySelector('.plan-qty-hint').style.display, '');
});

test('wrong-side hint and coverage update live in the real builder', () => {
    const { fns, c, document } = planDom();
    document.getElementById('jnl-quantity').value = '91';
    fns._rehydratePlanRows('jnl-plan-rows', [{ price: 225, qty: 46 }, { price: 240, qty: 25 }], [{ price: 220, qty: null }]);
    const box = c('jnl-plan-rows');
    const hint = box.querySelector('.plan-stop-side-hint');
    const m = () => metrics(fns._getRowData('jnl-plan-rows', 'target-price', 'target-qty'), fns._getPlanStops('jnl-plan-rows'));
    fns._renderPlanSummary('jnl-plan-rows', m());
    assert.equal(hint.textContent, 'For a long, the stop should be below entry.');
    assert.equal(hint.style.display, '');
    assert.equal(box.querySelector('.plan-target-side-hint').style.display, 'none');
    const cov = box.querySelector('.plan-coverage');
    assert.equal(cov.textContent, 'Targets: 71 / 91 shares');
    assert.ok(cov.classList.contains('plan-coverage-off'));
    box.querySelector('.plan-stop-price').value = '95';
    box.querySelectorAll('.plan-row')[1].querySelector('.target-qty').value = '45';
    fns._renderPlanSummary('jnl-plan-rows', m());
    assert.equal(hint.style.display, 'none');
    assert.equal(cov.textContent, 'Targets: 91 / 91 shares');
    assert.ok(!cov.classList.contains('plan-coverage-off'));
    assert.deepEqual(fns._getPlanStops('jnl-plan-rows'), [{ price: 95, qty: null }], 'stop Qty display (91) never saved');
});

test('New Trade: an added or removed target saves the draft and marks the form dirty', () => {
    const start = APP.indexOf('        // Form-scoped delegation');
    const block = APP.slice(start, APP.indexOf('})();', start) + 5);
    const listeners = {};
    const form = { dataset: {}, addEventListener: (t, fn) => { listeners[t] = fn; } };
    const scope = {
        document: { getElementById: id => (id === 'trade-form' ? form : null) },
        _ntFormDirty: false, drafts: 0,
        _ntSaveDraft() { scope.drafts++; },
        Autosave: { showStatus() {} }, _ntCanCreate: () => false, _ntScheduleCommit() {}, _ntFlushCommit() {},
    };
    new Function('scope', 'with (scope) { ' + block + ' }')(scope);
    listeners.input({ target: { tagName: 'DIV', id: 'jnl-other' } });
    assert.equal(scope.drafts, 0, 'other non-field events still ignored');
    listeners.input({ target: { tagName: 'DIV', id: 'plan-rows' } });
    assert.equal(scope.drafts, 1);
    assert.equal(scope._ntFormDirty, true);
});

// ── 5. Reflection save: stored Planned R ────────────────────────────────────

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});

function commitHarness(trade, targets, stops) {
    const parts = [[JNL, ['_jnlCommitTrade', '_jnlIsWebull']],
        [APP, ['_restoreTradeInPlace', '_roundTradeForSave', '_contractMultiplier', '_computeTradeMetrics']]];
    const names = [];
    const code = parts.map(([src, fns]) => fns.map(n => { names.push(n); return extractFunction(src, n); }).join('\n')).join('\n');
    const val = v => Object.assign({ value: v, disabled: false, checked: false, style: {}, dataset: {}, textContent: '',
        classList: { add() {}, remove() {} }, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} });
    const els = {
        'jnl-trade-type': val(trade.type), 'jnl-asset-type': val('stock'), 'jnl-symbol': val(trade.symbol),
        'jnl-entry-price': val(String(trade.entryPrice)), 'jnl-exit-price': val(String(trade.exitPrice)),
        'jnl-quantity': val(String(trade.quantity)),
    };
    const saved = [];
    const target = {
        _jnlFillsDirty: false, _jnlSplitting: false, WebullSync: undefined,
        journalData: { trades: [trade] },
        window: { _jnlSelectedTradeId: trade.id, scrollTo() {} },
        _JNL_STATUS_ID: 'jnl-autosave-status', _JNL_PNL_IDS: [], _jnlChanged: () => false,
        _jnlGetNotes: () => '', _jnlGetTagsFromRows: () => [], _jnlSelectedStrategy: null,
        _getRowData: () => clone(targets), _getPlanStops: () => clone(stops),
        document: { getElementById: id => els[id] || (els[id] = val('')), querySelector: () => val(''), addEventListener() {} },
        Autosave: { showStatus() {} },
        _isCloudPrimarySave: () => true,
        _saveTradeToSupabase: async t => { saved.push(clone(t)); return { success: true, error: null }; },
        saveToIndexedDB: async () => {},
    };
    const scope = new Proxy(target, {
        has: (t, k) => typeof k === 'string',
        get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : k in globalThis ? globalThis[k] : inert),
    });
    const fns = new Function('scope', 'with (scope) { return (function () {\n' + code + '\nreturn {' + names.join(',') + '};\n})(); }')(scope);
    return { fns, saved };
}

const closedTrade = (targets, stops, plannedR) => ({
    id: 21, symbol: 'ZZB4', type: 'long', quantity: 100, entryPrice: 100, exitPrice: 115,
    entryTime: '2026-11-02T14:00:00.000Z', exitTime: '2026-11-02T15:00:00.000Z', pnl: 1500, commissionFees: 0,
    profitTargets: targets, stopLosses: stops, plannedRMultiple: plannedR, custom: 'kept',
});

test('Reflection save: 2 priced targets with Qty store the blended Planned R; flags are not saved', async () => {
    const targets = [{ price: 110, qty: 50 }, { price: 120, qty: 50 }];
    const stops = [{ price: 95, qty: null }, { price: 90, qty: 5 }];
    const h = commitHarness(closedTrade(targets, stops, 2), targets, stops);
    assert.equal(await h.fns._jnlCommitTrade(), true);
    const t = h.saved[h.saved.length - 1];
    assert.equal(t.plannedRMultiple, 3);
    assert.deepEqual(t.stopLosses, stops);
    assert.deepEqual(t.profitTargets, targets);
    assert.equal(t.custom, 'kept', 'unknown trade properties stay');
    assert.ok(!('plannedRBlended' in t) && !('plannedRNeedsQty' in t));
});

test('Reflection save: a single target keeps the first-target Planned R', async () => {
    const targets = [{ price: 110, qty: null }, { price: null, qty: null }];
    const stops = [{ price: 95, qty: null }];
    const h = commitHarness(closedTrade(targets, stops, 2), targets, stops);
    assert.equal(await h.fns._jnlCommitTrade(), true);
    assert.equal(h.saved[h.saved.length - 1].plannedRMultiple, 2);
});
