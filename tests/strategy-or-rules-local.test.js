// OR rules in Denarii Local: Apply to all carries OR answers (and counts the
// ones it hides), the Trade Reflection editor open during Apply to all does
// not re-pin the trade on save, a New Trade draft re-save keeps its earlier
// score, and the AI formatter sends the stored grade.
// Same harness as strategy-version-save.test.js: real functions are cut out
// of the browser scripts and run in a `with` scope (unknown globals are inert).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const APP = read('Denarii.js');
const JNL = read('js/pages/journal.js');
const FMT = read('js/services/ai/formatter.js');
const GEM = read('js/services/ai/gemini.js');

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

// The source from `from` up to (not including) `to`, closing any open braces.
function extractSnippet(src, from, to) {
    const a = src.indexOf(from);
    if (a < 0) throw new Error('snippet start not found: ' + from);
    const b = src.indexOf(to, a);
    if (b < 0) throw new Error('snippet end not found: ' + to);
    const code = src.slice(a, b);
    const open = (code.match(/{/g) || []).length - (code.match(/}/g) || []).length;
    return code + '}'.repeat(Math.max(0, open));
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

const APP_FNS = ['calculateStrategyScore', '_strategyScorePrevRules', '_effectiveStars', 'calculateGradeWithMandatory',
    '_strategyVersions', '_strategyPinnedVersion', '_strategyRulesFor', '_tradeOnStrategy', '_strategyUsedTrades',
    '_pushStrategyVersion', '_applyRulesToPastTradesPlan', '_applyRulesToPastTradesInMemory', '_carryOrAnswer',
    '_orAnswersHiddenCount', '_stampStrategyVersion', '_keepEarlierScores', 'normalizeStrategyName',
    'renderGroupedChecklist', '_orRuleChecklistHtml', '_ruleChecklistView', 'getStarDisplay', 'escapeHtml',
    '_strategyVersionLabel', '_strategyVersionLabelHtml', '_noStrategyGradeHtml', '_strategyRuleSaveDialog'];

const OPTS = [{ id: 'o1', text: '3 min CBC break' }, { id: 'o2', text: '8 EMA break' }];

// V1: rule 1 normal (3), rule 2 OR "Exit" (4).
function strategy() {
    return {
        id: 701, name: 'Breakout', created: '2026-01-05T10:00:00.000Z',
        groups: [{ id: 10, name: 'Entry', rules: [
            { id: 1, text: 'Clean break', stars: 3, isMandatory: false, showWhen: 'always' },
            { id: 2, text: 'Exit', stars: 4, isMandatory: false, showWhen: 'always', options: clone(OPTS) },
        ] }],
    };
}

function box(vals) {
    const code = APP_FNS.map(n => extractFunction(APP, n)).join('\n');
    return sandbox(code, APP_FNS, Object.assign({ console: { warn: () => {}, log: () => {} } }, vals));
}

const entry = (score, id) => score.rules.find(e => String(e.id) === String(id));

// ── Apply to all with OR rules ──────────────────────────────────────────────

test('Apply to all: OR selections carry by option id; a removed option moves to archivedSelectedOptions', () => {
    const s = strategy();
    const { fns, g } = box({ journalData: { strategies: [s], trades: [] } });
    const kept = { id: 'a', setupType: 'Breakout', pnl: 50, strategyScore: fns.calculateStrategyScore(s, [1], 50, { selected: { 2: ['o2'] } }) };
    const gone = { id: 'b', setupType: 'Breakout', pnl: 50, strategyScore: fns.calculateStrategyScore(s, [1], 50, { selected: { 2: ['o1'] } }) };
    g.journalData.trades.push(kept, gone);

    // V2: option o1 removed, o3 added
    const edited = clone(s.groups);
    edited[0].rules[1].options = [OPTS[1], { id: 'o3', text: 'VWAP loss' }];
    const next = fns._pushStrategyVersion(Object.assign(clone(s), { groups: edited, updated: '2026-02-01T00:00:00.000Z' }), s);
    const beforeA = clone(kept.strategyScore), beforeB = clone(gone.strategyScore);
    const plan = fns._applyRulesToPastTradesPlan(next);
    assert.deepEqual(kept.strategyScore, beforeA, 'worked out on copies');
    assert.deepEqual(gone.strategyScore, beforeB);

    const a = plan.find(p => p.t === kept).after;
    assert.equal(a.strategyVersion, 2);
    assert.deepEqual(entry(a, 2).selectedOptions, ['o2']);
    assert.equal(entry(a, 2).followed, true);
    assert.deepEqual(entry(a, 2).options.map(o => o.id), ['o2', 'o3']);
    assert.equal(entry(a, 2).archivedSelectedOptions, undefined);

    const b = plan.find(p => p.t === gone).after;
    assert.deepEqual(entry(b, 2).selectedOptions, []);
    assert.deepEqual(entry(b, 2).archivedSelectedOptions, [{ id: 'o1', text: '3 min CBC break' }]);
    assert.equal(entry(b, 2).answered, false, 'unanswered, not a miss');
    assert.equal(entry(b, 2).followed, false);
    assert.equal(b.maxScore, 3, 'the hidden answer is left out of the score');
    assert.equal(b.grade, 'A+');
});

test('Apply to all: a followed normal rule turned OR takes its carried option, or is archived as archivedAnswer', () => {
    const s = strategy();
    s.groups[0].rules.splice(1, 1); // V1 has only the normal rule 1
    const { fns, g } = box({ journalData: { strategies: [s], trades: [] } });
    const t = { id: 'a', setupType: 'Breakout', pnl: 50, strategyScore: fns.calculateStrategyScore(s, [1], 50, {}) };
    g.journalData.trades.push(t);

    const carry = clone(s.groups);
    carry[0].rules[0].options = [{ id: 'c1', text: 'Clean break', carried: true }, { id: 'c2', text: 'Retest' }];
    const p1 = fns._applyRulesToPastTradesPlan(fns._pushStrategyVersion(Object.assign(clone(s), { groups: carry }), s));
    assert.deepEqual(entry(p1[0].after, 1).selectedOptions, ['c1']);
    assert.equal(entry(p1[0].after, 1).followed, true);

    const reworded = clone(carry);
    reworded[0].rules[0].options[0].text = 'Clean break on volume';
    const p2 = fns._applyRulesToPastTradesPlan(fns._pushStrategyVersion(Object.assign(clone(s), { groups: reworded }), s));
    assert.deepEqual(entry(p2[0].after, 1).archivedAnswer, { text: 'Clean break', followed: true });
    assert.equal(entry(p2[0].after, 1).answered, false);
});

test('Apply to all: "N answers hidden" counts archived option answers; nothing for normal edits', () => {
    const s = strategy();
    const { fns, g } = box({ journalData: { strategies: [s], trades: [] } });
    g.journalData.trades.push(
        { id: 'a', setupType: 'Breakout', pnl: 50, strategyScore: fns.calculateStrategyScore(s, [1], 50, { selected: { 2: ['o1'] } }) },
        { id: 'b', setupType: 'Breakout', pnl: 20, strategyScore: fns.calculateStrategyScore(s, [1], 20, { selected: { 2: ['o1'] } }) },
        { id: 'c', setupType: 'Breakout', pnl: 20, strategyScore: fns.calculateStrategyScore(s, [1], 20, { selected: { 2: ['o2'] } }) });
    const before = clone(g.journalData);
    const edited = clone(s.groups);
    edited[0].rules[1].options = [OPTS[1], { id: 'o3', text: 'VWAP loss' }];
    assert.equal(fns._orAnswersHiddenCount(s, edited), 2);
    assert.deepEqual(g.journalData, before, 'counting changes nothing');
    const starsOnly = clone(s.groups);
    starsOnly[0].rules[0].stars = 5;
    assert.equal(fns._orAnswersHiddenCount(s, starsOnly), 0);
});

test('Apply to all dialog: shows "N answers hidden, not deleted" only when some are', () => {
    const els = {};
    const el = id => (els[id] = els[id] || { id, style: {}, textContent: '', value: '', focus() {}, select() {} });
    const modal = el('strategy-version-modal');
    modal.addEventListener = () => {};
    modal.removeEventListener = () => {};
    const { fns } = box({ document: { getElementById: el }, openModal: () => {}, closeModal: () => {} });
    fns._strategyRuleSaveDialog('Breakout', 3, 'x', { added: 0, removed: 0, addedMandatory: 0, optionAnswersHidden: 2 });
    assert.match(el('strategy-version-apply-summary').textContent, /rules removed\. Answers for removed rules are hidden, not deleted\. 2 answers hidden, not deleted\.$/);
    fns._strategyRuleSaveDialog('Breakout', 3, 'x', { added: 0, removed: 0, addedMandatory: 0, optionAnswersHidden: 1 });
    assert.match(el('strategy-version-apply-summary').textContent, / 1 answer hidden, not deleted\.$/);
    fns._strategyRuleSaveDialog('Breakout', 3, 'x', { added: 1, removed: 0, addedMandatory: 0, optionAnswersHidden: 0 });
    assert.doesNotMatch(el('strategy-version-apply-summary').textContent, /answers? hidden, not deleted/);
});

// ── Trade Reflection editor open during Apply to all ────────────────────────

const JNL_FNS = ['_jnlLoadStrategyRules', '_jnlMarkRuleAnswered', '_jnlUpdateRuleScore', '_jnlRuleScore', '_jnlRebaseOnNewerScore'];

// The editor's strategy save step, cut out of _jnlCommitTrade.
const JNL_SAVE = 'function __jnlSaveScore(trade) {\nvar stayOpen = false;\n' +
    extractSnippet(JNL, 'if (_jnlSelectedStrategy && !stayOpen) {', "trade.tradeGrade = document.getElementById('jnl-trade-grade').value;") + '\n}';

// A rules list whose innerHTML becomes checkbox / OR-wrapper elements.
function makeDocument() {
    const els = {};
    const mk = id => ({ id, value: '', style: {}, innerHTML: '' });
    const list = mk('jnl-rules-list');
    let html = '';
    let owned = [];
    Object.defineProperty(list, 'innerHTML', {
        get: () => html,
        set(v) {
            html = v;
            owned.forEach(k => delete els[k]);
            owned = [];
            for (const m of v.matchAll(/<(input|div)\b([^>]*)>/g)) {
                const idm = / id="([^"]+)"/.exec(m[2]);
                if (!idm || !(m[1] === 'input' || / class="rule-or-wrap"/.test(m[2]))) continue;
                const attrs = {};
                for (const a of m[2].matchAll(/ (data-[a-z-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
                els[idm[1]] = { id: idm[1], checked: / checked(\s|>|$)/.test(m[2]), attrs,
                    hasAttribute: k => k in attrs, getAttribute: k => (k in attrs ? attrs[k] : null),
                    removeAttribute: k => { delete attrs[k]; }, parentNode: { querySelector: () => null }, querySelector: () => null };
                owned.push(idm[1]);
            }
        },
    });
    els['jnl-rules-list'] = list;
    // Like the browser, a rule element that isn't rendered is null
    return { els, getElementById: id => (id in els ? els[id] : /^jnl-rule-/.test(id) ? null : (els[id] = mk(id))) };
}

function editorBox(s, trade) {
    const doc = makeDocument();
    const journalData = { strategies: [s], trades: [trade] };
    const code = APP_FNS.map(n => extractFunction(APP, n)).join('\n') + '\n' +
        JNL_FNS.map(n => extractFunction(JNL, n)).join('\n') + '\n' + JNL_SAVE;
    const made = sandbox(code, APP_FNS.concat(JNL_FNS, ['__jnlSaveScore']), {
        document: doc, journalData, console: { warn: () => {}, log: () => {} },
        window: { _jnlSelectedTradeId: trade.id },
        _jnlFollowedRules: [], _jnlAnsweredRules: [], _jnlSelectedOptions: {}, _jnlSelectedStrategy: null, _jnlPrevScore: null,
    });
    return Object.assign(made, { doc, journalData });
}

test('editor open during Apply to all: saving afterwards keeps the trade on the newer version', () => {
    const s = strategy();
    const { fns: f0 } = box({});
    const trade = { id: 't1', setupType: 'Breakout', pnl: 50,
        strategyScore: f0.calculateStrategyScore(s, [1], 50, { selected: { 2: ['o2'] } }) };
    const ed = editorBox(s, trade);
    ed.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.equal(ed.g._jnlPrevScore, trade.strategyScore);

    // While the editor is open: V2 adds rule 3 and Apply to all moves the trade.
    const v2 = clone(s.groups);
    v2[0].rules.push({ id: 3, text: 'Stop below range', stars: 2, isMandatory: false, showWhen: 'always' });
    const next = ed.fns._pushStrategyVersion(Object.assign(clone(s), { groups: v2, updated: '2026-02-01T00:00:00.000Z' }), s);
    // Save Strategy stores a new strategy object; the editor still holds the old one
    ed.journalData.strategies[0] = next;
    assert.equal(ed.g._jnlSelectedStrategy, s);
    ed.fns._applyRulesToPastTradesInMemory(next);
    const applied = trade.strategyScore;
    assert.equal(applied.strategyVersion, 2);
    assert.equal(applied.appliedFrom.length, 1);

    // The user ticks rule 1 off on the still-open (V1) form, then saves.
    ed.doc.els['jnl-rule-1'].checked = false;
    ed.fns.__jnlSaveScore(trade);
    const saved = trade.strategyScore;
    assert.equal(saved.strategyVersion, 2, 'not re-pinned to Version 1');
    assert.deepEqual(saved.appliedFrom, applied.appliedFrom, 'Apply to all record kept');
    assert.equal(entry(saved, 1).followed, false, 'the on-screen answer is saved');
    assert.deepEqual(entry(saved, 2).selectedOptions, ['o2']);
    assert.equal(entry(saved, 3).answered, false, 'the new rule stays unanswered');
    assert.equal(ed.g._jnlSelectedStrategy, next, 'the editor uses the saved strategy');
    // The checklist now shows the newer version's rules, from the saved score
    assert.equal(ed.g._jnlPrevScore, saved);
    assert.ok(ed.doc.els['jnl-rule-3'], 'rule 3 rendered after the save');
});

test('editor save without Apply to all in between pins nothing new', () => {
    const s = strategy();
    const { fns: f0 } = box({});
    const trade = { id: 't1', setupType: 'Breakout', pnl: 50,
        strategyScore: Object.assign(f0.calculateStrategyScore(s, [1], 50, { selected: { 2: ['o1'] } }), { strategyVersion: 1 }) };
    const ed = editorBox(s, trade);
    ed.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    ed.fns.__jnlSaveScore(trade);
    const first = trade.strategyScore;
    assert.equal(first.strategyVersion, 1);
    // A second save (trade.strategyScore is now the editor's own) still does not rebase
    assert.equal(ed.fns._jnlRebaseOnNewerScore(trade), false);
    ed.fns.__jnlSaveScore(trade);
    assert.equal(trade.strategyScore.strategyVersion, 1);
    assert.deepEqual(entry(trade.strategyScore, 2).selectedOptions, ['o1']);
});

// ── New Trade draft re-save ─────────────────────────────────────────────────

// The New Trade save's scoring step, cut out of _ntBuildTrade.
const NT_SCORE = 'function __ntScore(isOpen, pnl, existingId) {\n' +
    extractSnippet(APP, 'var strategyScore = null;', '// Multi-fill mode') + '\nreturn strategyScore;\n}';

function ntBox(s, trades) {
    const code = APP_FNS.map(n => extractFunction(APP, n)).join('\n') + '\n' + NT_SCORE;
    return sandbox(code, APP_FNS.concat(['__ntScore']), {
        journalData: { strategies: [s], trades }, selectedStrategyForTrade: s, followedRules: [1], selectedRuleOptions: { 2: ['o2'] },
        console: { warn: () => {}, log: () => {} },
    });
}

test('New Trade draft: re-saving as open or with no strategy keeps the earlier score', () => {
    const s = strategy();
    const trade = { id: 'n1', setupType: 'Breakout', pnl: 50 };
    const nt = ntBox(s, [trade]);
    const scored = nt.fns.__ntScore(false, 50, 'n1');
    assert.equal(scored.grade, 'A+');
    assert.deepEqual(entry(scored, 2).selectedOptions, ['o2']);
    trade.strategyScore = scored;

    // Exit price cleared: open again. The score is kept, not nulled.
    assert.equal(nt.fns.__ntScore(true, null, 'n1'), scored);
    // Strategy cleared.
    nt.g.selectedStrategyForTrade = null;
    assert.equal(nt.fns.__ntScore(false, 50, 'n1'), scored);
    // A new trade (no earlier save) still has no score.
    assert.equal(nt.fns.__ntScore(true, null, null), null);
    assert.equal(nt.fns.__ntScore(false, 50, 'unknown'), null);
});

test('New Trade draft: an OR option picked, saved, re-opened and re-scored keeps the pick', () => {
    const s = strategy();
    const trade = { id: 'n1', setupType: 'Breakout', pnl: 50 };
    const nt = ntBox(s, [trade]);
    trade.strategyScore = nt.fns.__ntScore(false, 50, 'n1');
    // Open again, then closed again with the same pick on screen
    trade.strategyScore = nt.fns.__ntScore(true, null, 'n1');
    const again = nt.fns.__ntScore(false, 50, 'n1');
    assert.deepEqual(entry(again, 2).selectedOptions, ['o2']);
    assert.equal(again.grade, 'A+');
});

// ── AI formatter: the stored grade ──────────────────────────────────────────

function normalise(raw) {
    return new Function(extractFunction(FMT, '_normaliseTrade') + '\nreturn _normaliseTrade;')()(raw);
}

test('formatter sends the stored grade, "no grade" for null, never NaN or the rule list', () => {
    const base = { symbol: 'aaa', pnl: 10, entryTime: '2026-07-01T14:00:00Z', exitTime: '2026-07-01T15:00:00Z', setupType: 'Breakout' };
    const graded = normalise(Object.assign({}, base, { strategyScore: { grade: 'B', maxScore: 8, actualScore: 6,
        rules: [{ id: 1, text: 'private rule text' }] } }));
    assert.equal(graded.strategyScore, 'B');
    assert.ok(!JSON.stringify(graded).includes('private rule text'));
    const none = normalise(Object.assign({}, base, { strategyScore: { grade: null, maxScore: 0, actualScore: 0 } }));
    assert.equal(none.strategyScore, 'no grade');
    const zero = normalise(Object.assign({}, base, { strategyScore: { grade: 'F', maxScore: 0, actualScore: 0 } }));
    assert.equal(zero.strategyScore, 'no grade');
    // Taken off its strategy, or no score: not sent
    assert.ok(!('strategyScore' in normalise(Object.assign({}, base, { setupType: '', strategyScore: { grade: 'B', maxScore: 8 } }))));
    assert.ok(!('strategyScore' in normalise(base)));
    [graded, none, zero].forEach(t => assert.ok(!Number.isNaN(t.strategyScore)));
    assert.ok(!/NaN|null/.test(JSON.stringify([graded.strategyScore, none.strategyScore])));
});

test('Gemini compact trades pass the formatted grade through', () => {
    const compact = new Function('COMPACT_THRESHOLD', extractFunction(GEM, '_compactTradesForPrompt') + '\nreturn _compactTradesForPrompt;')(0);
    const base = { symbol: 'AAA', pnl: 10, entryTime: '2026-07-01T14:00:00Z', exitTime: '2026-07-01T15:00:00Z', setupType: 'Breakout' };
    const out = compact([
        normalise(Object.assign({}, base, { strategyScore: { grade: 'A', maxScore: 4 } })),
        normalise(Object.assign({}, base, { strategyScore: { grade: null, maxScore: 0 } })),
        normalise(Object.assign({}, base, { setupType: '', strategyScore: { grade: 'A', maxScore: 4 } })),
    ]);
    assert.equal(out[0].score, 'A');
    assert.equal(out[1].score, 'no grade');
    assert.ok(!('score' in out[2]));
});
