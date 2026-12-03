// Per-trade strategy rule snapshots: editing a strategy's rules never loses
// or misattributes the answers saved on existing trades.
// Same approach as reflection-open-trade.test.js: the real functions are cut
// out of the source and run inside a `with` scope where unknown globals are inert.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'Denarii.js'), 'utf8');
const JNL = fs.readFileSync(path.join(__dirname, '..', 'js', 'pages', 'journal.js'), 'utf8');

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

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});

const APP_FNS = ['calculateStrategyScore', '_strategyScorePrevRules', '_effectiveStars',
    'calculateGradeWithMandatory', 'renderGroupedChecklist', '_ruleChecklistView', 'getStarDisplay', 'escapeHtml',
    '_noStrategyGradeHtml', '_strategyVersions', '_strategyPinnedVersion', '_strategyRulesFor', '_rulesChanged',
    '_strategyVersionLabel', '_strategyVersionLabelHtml'];
const JNL_FNS = ['_jnlLoadStrategyRules', '_jnlMarkRuleAnswered', '_jnlUpdateRuleScore', '_jnlRuleScore'];

// A rules list whose innerHTML becomes checkbox elements, like the browser.
function makeDocument() {
    const els = {};
    const mk = id => ({ id, value: '', style: {}, innerHTML: '' });
    const list = mk('jnl-rules-list');
    let html = '';
    Object.defineProperty(list, 'innerHTML', {
        get: () => html,
        set(v) {
            html = v;
            Object.keys(els).filter(k => k.startsWith('jnl-rule-')).forEach(k => delete els[k]);
            for (const m of v.matchAll(/<input type="checkbox" id="(jnl-rule-[^"]+)"[^>]*>/g)) {
                const attrs = {};
                if (/ data-unanswered="true"/.test(m[0])) attrs['data-unanswered'] = 'true';
                els[m[1]] = {
                    id: m[1], checked: / checked/.test(m[0]), attrs,
                    hasAttribute: k => k in attrs, removeAttribute: k => { delete attrs[k]; },
                    parentNode: { querySelector: () => null },
                };
            }
        },
    });
    els['jnl-rules-list'] = list;
    return { els, getElementById: id => (els[id] = els[id] || mk(id)) };
}

function sandbox(vals) {
    const code = APP_FNS.map(n => extractFunction(APP, n)).join('\n') + '\n' +
        JNL_FNS.map(n => extractFunction(JNL, n)).join('\n');
    const names = APP_FNS.concat(JNL_FNS);
    const target = Object.assign({
        _jnlFollowedRules: [], _jnlAnsweredRules: [], _jnlSelectedStrategy: null, _jnlPrevScore: null,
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
    const fns = new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + names.join(',') + '};\n})(); }')(scope);
    return { fns, g: target };
}

const clone = v => JSON.parse(JSON.stringify(v));

// Rule 1 and 2 are scored, 3 is mandatory, 5 applies to losers only.
function strategy(over) {
    return Object.assign({
        id: 1700000000001, name: 'Breakout',
        groups: [
            { id: 1, name: 'Entry', rules: [
                { id: 1, text: 'Clean break', stars: 3, isMandatory: false, showWhen: 'always' },
                { id: 2, text: 'Volume', stars: 2, isMandatory: false, showWhen: 'always' },
                { id: 3, text: 'Stop below range', stars: 5, isMandatory: true, showWhen: 'always' },
            ] },
            { id: 2, name: 'Exit', rules: [
                { id: 5, text: 'Cut fast', stars: 5, isMandatory: true, showWhen: 'loser' },
            ] },
        ],
    }, over);
}

function withRules(s, edit) {
    const c = clone(s);
    edit(c.groups);
    return c;
}

function journal(strat, trade) {
    const doc = makeDocument();
    const box = sandbox({
        document: doc,
        window: { _jnlSelectedTradeId: trade.id },
        journalData: { strategies: [strat], trades: [trade] },
    });
    box.doc = doc;
    box.cb = id => doc.els['jnl-rule-' + id];
    return box;
}

test('a save stores a rule snapshot and keeps every existing score field', () => {
    const { fns } = sandbox({});
    const s = strategy();
    const score = fns.calculateStrategyScore(s, [1, 3], 50);
    assert.deepEqual(score.followedRules, [1, 3]);
    assert.equal(score.actualScore, 3 + 6);
    assert.equal(score.maxScore, 3 + 2 + 6);
    assert.equal(score.allMandatoryFollowed, true);
    assert.equal(score.strategyId, s.id);
    assert.equal(score.strategyName, 'Breakout');
    assert.equal(typeof score.grade, 'string');
    assert.deepEqual(score.rules.map(e => [e.id, e.text, e.groupName, e.followed, e.answered]), [
        [1, 'Clean break', 'Entry', true, true],
        [2, 'Volume', 'Entry', false, true],
        [3, 'Stop below range', 'Entry', true, true],
    ]);
    assert.deepEqual(Object.keys(score.rules[0]).sort(),
        ['answered', 'followed', 'groupName', 'id', 'isMandatory', 'showWhen', 'stars', 'text']);
});

test('a saved rule outside the pinned version is not shown or scored, and stays saved as it was', () => {
    const s = strategy();
    const { fns } = sandbox({});
    const saved = fns.calculateStrategyScore(s, [1, 2, 3], 50);
    const edited = withRules(s, g => { g[0].rules = g[0].rules.filter(r => r.id !== 2); });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(saved) };

    const j = journal(edited, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    const html = j.doc.els['jnl-rules-list'].innerHTML;
    assert.doesNotMatch(html, /Retired/);
    assert.doesNotMatch(html, /Volume/);
    assert.doesNotMatch(html, /disabled/);

    const resaved = j.fns._jnlRuleScore(trade.pnl);
    assert.deepEqual(resaved.rules.find(e => e.id === 2), saved.rules.find(e => e.id === 2));
    assert.ok(!resaved.followedRules.includes(2));
    assert.equal(resaved.maxScore, 3 + 6);
    assert.equal(resaved.grade, saved.grade);
    // Saved twice more: the entry still survives, unchanged.
    trade.strategyScore = resaved;
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.deepEqual(j.fns._jnlRuleScore(trade.pnl).rules.find(e => e.id === 2), saved.rules.find(e => e.id === 2));
});

test('a reworded rule keeps its answer and shows the old wording', () => {
    const s = strategy();
    const { fns } = sandbox({});
    const saved = fns.calculateStrategyScore(s, [1], 50);
    const edited = withRules(s, g => { g[0].rules[0].text = 'Clean break above range high'; });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: saved };

    const j = journal(edited, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.equal(j.cb(1).checked, true);
    assert.match(j.doc.els['jnl-rules-list'].innerHTML, /Answered as: Clean break</);
});

test('a new rule shows unanswered on an old trade and does not lower its grade', () => {
    const s = strategy();
    const { fns } = sandbox({});
    const saved = fns.calculateStrategyScore(s, [1, 2, 3], 50);
    const edited = withRules(s, g => {
        g[0].rules.push({ id: 4, text: 'Wait for retest', stars: 5, isMandatory: true, showWhen: 'always' });
    });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: saved };

    const j = journal(edited, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.equal(j.cb(4).hasAttribute('data-unanswered'), true);
    assert.match(j.doc.els['jnl-rules-list'].innerHTML, /\(unanswered\)/);

    let next = j.fns._jnlRuleScore(trade.pnl);
    assert.equal(next.grade, saved.grade);
    assert.equal(next.maxScore, saved.maxScore);
    assert.equal(next.allMandatoryFollowed, true);
    assert.equal(next.rules.find(e => e.id === 4).answered, false);

    // Ticking then unticking answers it as not followed.
    j.cb(4).checked = true;
    j.fns._jnlUpdateRuleScore(j.cb(4));
    j.cb(4).checked = false;
    j.fns._jnlUpdateRuleScore(j.cb(4));
    next = j.fns._jnlRuleScore(trade.pnl);
    const e4 = next.rules.find(e => e.id === 4);
    assert.equal(e4.answered, true);
    assert.equal(e4.followed, false);
    assert.equal(next.allMandatoryFollowed, false);
    assert.equal(next.maxScore, saved.maxScore + 6);
});

test('a trade saved before snapshots keeps unknown followed ids, unshown and unscored', () => {
    const s = strategy();
    // The pre-snapshot shape: no rules array, 99 no longer in the strategy.
    const legacy = { strategyId: s.id, strategyName: 'Breakout', followedRules: [1, 99],
        actualScore: 3, maxScore: 11, percentage: 27.27, grade: 'F', allMandatoryFollowed: false };
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(legacy) };

    const j = journal(s, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    // Every current rule counts as answered, as before.
    assert.equal(j.cb(2).hasAttribute('data-unanswered'), false);
    assert.doesNotMatch(j.doc.els['jnl-rules-list'].innerHTML, /Unknown \(rule removed\)/);

    const resaved = j.fns._jnlRuleScore(trade.pnl);
    assert.deepEqual(resaved.followedRules, [1]);
    const unknown = resaved.rules.find(e => e.id === 99);
    assert.equal(unknown.text, 'Unknown (rule removed)');
    assert.equal(unknown.followed, true);
    // Same numbers the old scoring gave for these answers.
    assert.equal(resaved.actualScore, legacy.actualScore);
    assert.equal(resaved.maxScore, legacy.maxScore);
    assert.equal(resaved.allMandatoryFollowed, false);
});

test('opening a trade leaves its stored score untouched', () => {
    const s = strategy();
    const { fns } = sandbox({});
    const saved = fns.calculateStrategyScore(s, [1, 3], 50);
    const edited = withRules(s, g => {
        g[0].rules = g[0].rules.filter(r => r.id !== 1);
        g[0].rules[0].text = 'Volume above average';
        g[0].rules.push({ id: 4, text: 'New', stars: 3, isMandatory: true, showWhen: 'always' });
    });
    const legacy = { strategyId: s.id, strategyName: 'Breakout', followedRules: [1, 99],
        actualScore: 3, maxScore: 11, percentage: 27.27, grade: 'F', allMandatoryFollowed: false };
    [saved, legacy].forEach(score => {
        const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(score) };
        const before = clone(trade);
        const j = journal(edited, trade);
        j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
        j.fns._jnlUpdateRuleScore();
        assert.deepEqual(trade, before);
        assert.equal(trade.strategyScore.grade, score.grade);
    });
});

test('New Trade: rules it does not show stay unanswered and are not missed', () => {
    const { fns } = sandbox({});
    const s = strategy();
    const always = [1, 2, 3];
    const score = fns.calculateStrategyScore(s, [1, 2, 3], -20, { answered: always });
    assert.equal(score.allMandatoryFollowed, true);
    assert.equal(score.maxScore, 3 + 2 + 6);
    assert.equal(score.rules.find(e => e.id === 5).answered, false);
    // Without the shown list (old call shape) the loser rule counts as missed.
    assert.equal(fns.calculateStrategyScore(s, [1, 2, 3], -20).allMandatoryFollowed, false);
});

test('answers saved for another strategy are not merged', () => {
    const { fns } = sandbox({});
    const s = strategy();
    const other = { strategyId: 42, followedRules: [77], rules: [{ id: 77, text: 'x', stars: 3, followed: true, answered: true, showWhen: 'always' }] };
    const score = fns.calculateStrategyScore(s, [1], 50, { prev: other });
    assert.deepEqual(score.followedRules, [1]);
    assert.equal(fns._ruleChecklistView(s, other), null);
});
// ── Port 8: hidden rules, no grade ──────────────────────────────────────────

test('a rule changed from Always to Losers is not missed on a winning trade', () => {
    const s = strategy();
    const { fns } = sandbox({});
    // Logged as a winner with the mandatory Always rule 3 answered not followed.
    const saved = fns.calculateStrategyScore(s, [1, 2], 50);
    assert.equal(saved.allMandatoryFollowed, false);
    const edited = withRules(s, g => { g[0].rules[2].showWhen = 'loser'; });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(saved) };
    const before = clone(trade);

    const j = journal(edited, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.doesNotMatch(j.doc.els['jnl-rules-list'].innerHTML, /Stop below range/);
    assert.doesNotMatch(j.doc.els['jnl-strategy-score'].innerHTML, /Mandatory rule\(s\) not followed/);
    const next = j.fns._jnlRuleScore(trade.pnl);
    assert.equal(next.allMandatoryFollowed, true);
    assert.equal(next.maxScore, 3 + 2);
    assert.equal(next.actualScore, 3 + 2);
    // The saved answer is kept, it just doesn't count.
    const e3 = next.rules.find(e => e.id === 3);
    assert.equal(e3.answered, true);
    assert.equal(e3.followed, false);
    assert.deepEqual(trade, before);

    // Same through the shared path New Trade uses, and on a breakeven trade.
    assert.equal(fns.calculateStrategyScore(edited, [1, 2], 50, { prev: saved }).allMandatoryFollowed, true);
    const be = fns.calculateStrategyScore(edited, [1, 2], 0, { prev: saved });
    assert.equal(be.allMandatoryFollowed, true);
    assert.equal(be.maxScore, 3 + 2);
    // On a loser it shows again and counts as missed.
    assert.equal(fns.calculateStrategyScore(edited, [1, 2], -20, { prev: saved }).allMandatoryFollowed, false);
});

test('a visible rule scores with its current stars and mandatory, not the snapshot', () => {
    const s = strategy();
    const { fns } = sandbox({});
    const saved = fns.calculateStrategyScore(s, [1, 3], 50);
    const edited = withRules(s, g => { Object.assign(g[0].rules[1], { stars: 5, isMandatory: true }); });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(saved) };

    const j = journal(edited, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    const next = j.fns._jnlRuleScore(trade.pnl);
    assert.equal(next.maxScore, 3 + 6 + 6);
    assert.equal(next.actualScore, 3 + 6);
    assert.equal(next.allMandatoryFollowed, false);
    const direct = fns.calculateStrategyScore(edited, [1, 3], 50, { prev: saved });
    assert.equal(direct.maxScore, 3 + 6 + 6);
    assert.equal(direct.allMandatoryFollowed, false);
});

test('a saved rule the strategy no longer has does not score, even a missed mandatory', () => {
    const s = strategy();
    const { fns } = sandbox({});
    const saved = fns.calculateStrategyScore(s, [1, 2], 50);
    assert.equal(saved.allMandatoryFollowed, false);
    const edited = withRules(s, g => { g[0].rules = g[0].rules.filter(r => r.id !== 3); });
    const next = fns.calculateStrategyScore(edited, [1, 2], 50, { prev: saved });
    assert.equal(next.maxScore, 3 + 2);
    assert.equal(next.actualScore, 3 + 2);
    assert.equal(next.allMandatoryFollowed, true);
    assert.deepEqual(next.rules.find(e => e.id === 3), saved.rules.find(e => e.id === 3));
});

test('a hidden rule is not scored, not a missed mandatory, and not in followedRules', () => {
    const { fns } = sandbox({});
    const s = strategy();
    // Rule 5 (mandatory, losers only) on a winner, even ticked and saved as answered.
    const prev = { strategyId: s.id, followedRules: [1, 5], rules: [
        { id: 5, text: 'Cut fast', stars: 5, isMandatory: true, showWhen: 'always', followed: false, answered: true },
    ] };
    const score = fns.calculateStrategyScore(s, [1, 5], 50, { prev });
    assert.deepEqual(score.followedRules, [1]);
    assert.equal(score.maxScore, 3 + 2 + 6);
    assert.equal(score.allMandatoryFollowed, false, 'rule 3 unticked');
    assert.equal(fns.calculateStrategyScore(s, [1, 3, 5], 50, { prev }).allMandatoryFollowed, true);
    assert.deepEqual(score.rules.find(e => e.id === 5), prev.rules[0], 'saved entry kept');
});

test('zero applicable rules: no grade, "No rules apply to this trade", no F', () => {
    const s = strategy({ groups: [{ id: 1, name: 'Exit', rules: [
        { id: 5, text: 'Cut fast', stars: 5, isMandatory: true, showWhen: 'loser' },
    ] }] });
    const { fns } = sandbox({});
    const score = fns.calculateStrategyScore(s, [], 50);
    assert.equal(score.grade, null);
    assert.equal(score.maxScore, 0);
    assert.equal(score.percentage, 0);

    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: { strategyId: s.id, rules: [], followedRules: [] } };
    const j = journal(s, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.match(j.doc.els['jnl-rules-list'].innerHTML, /No rules apply to this trade/);
    const shown = j.doc.els['jnl-strategy-score'].innerHTML;
    assert.doesNotMatch(shown, /grade-badge|\bF\b|%/);
    assert.match(shown, /—/);
    assert.equal(j.fns._jnlRuleScore(trade.pnl).grade, null);

    // Only note rules (0 stars) apply: still nothing to grade.
    const notes = strategy({ groups: [{ id: 1, name: 'Notes', rules: [
        { id: 8, text: 'Journal the setup', stars: 0, isMandatory: false, showWhen: 'always' },
    ] }] });
    const n = fns.calculateStrategyScore(notes, [8], 50);
    assert.equal(n.grade, null);
    assert.equal(n.maxScore, 0);
});

test('New Trade: no Always rules shows "—" and "No rules apply to this trade", never F', () => {
    const els = {};
    const doc = { getElementById: id => (els[id] = els[id] || { id, innerHTML: '', style: {}, checked: false }) };
    const s = strategy({ groups: [{ id: 1, name: 'Exit', rules: [
        { id: 5, text: 'Cut fast', stars: 5, isMandatory: true, showWhen: 'loser' },
    ] }] });
    const scope = { document: doc, journalData: { strategies: [s] }, selectedStrategyForTrade: null, followedRules: [] };
    const code = ['loadStrategyRules', 'updateRuleScore', '_noStrategyGradeHtml', '_effectiveStars',
        '_strategyVersionLabelHtml', '_strategyVersionLabel', '_strategyVersions', '_strategyPinnedVersion', 'escapeHtml',
        'calculateGradeWithMandatory', 'getStarDisplay'].map(n => extractFunction(APP, n)).join('\n');
    const fns = new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn { loadStrategyRules };\n})(); }')(scope);
    fns.loadStrategyRules('Breakout');
    assert.match(els['rules-list'].innerHTML, /No rules apply to this trade/);
    assert.match(els['strategy-score'].innerHTML, /—/);
    assert.doesNotMatch(els['strategy-score'].innerHTML, /grade-badge|F|%/);
});

// ── Port 9: strategy versions ───────────────────────────────────────────────

test('_strategyVersions: implicit Version 1 from the current groups', () => {
    const { fns } = sandbox({});
    const s = strategy({ created: '2026-01-02T00:00:00.000Z' });
    const vs = fns._strategyVersions(s);
    assert.equal(vs.length, 1);
    assert.equal(vs[0].v, 1);
    assert.equal(vs[0].created, s.created);
    assert.equal(vs[0].groups, s.groups);
    assert.equal(fns._strategyVersions(Object.assign(strategy(), { versions: [] }))[0].v, 1);
    const versions = [{ v: 1, created: 'a', groups: [] }, { v: 2, created: 'b', groups: s.groups }];
    assert.equal(fns._strategyVersions(Object.assign(strategy(), { versions, currentVersion: 2 })), versions);
});

test('_strategyRulesFor: the score version, else Version 1; a new answer takes the current rules', () => {
    const { fns } = sandbox({});
    const v1 = [{ id: 1, name: 'Old', rules: [] }];
    const v2 = strategy().groups;
    const s = strategy({ versions: [{ v: 1, groups: v1 }, { v: 2, groups: clone(v2) }], currentVersion: 2, groups: v2 });
    // The current version reads the top-level groups.
    assert.equal(fns._strategyRulesFor(s, { strategyVersion: 2 }), v2);
    assert.equal(fns._strategyRulesFor(s, { strategyVersion: '2' }), v2);
    assert.equal(fns._strategyRulesFor(s, { strategyVersion: 1 }), v1);
    assert.equal(fns._strategyRulesFor(s, { followedRules: [] }), v1);
    assert.equal(fns._strategyRulesFor(s, null), v2);
    assert.equal(fns._strategyRulesFor(s, { strategyId: 42, strategyVersion: 1 }), v2, 'saved for another strategy');
    // No versions: Version 1 is the current groups.
    const plain = strategy();
    assert.equal(fns._strategyRulesFor(plain, {}), plain.groups);
    const warn = console.warn;
    console.warn = () => {};
    try { assert.equal(fns._strategyRulesFor(plain, { strategyVersion: 3 }), plain.groups); }
    finally { console.warn = warn; }
});

test('_rulesChanged: rule edits count, group and strategy details do not', () => {
    const { fns } = sandbox({});
    const g = strategy().groups;
    const same = c => fns._rulesChanged(g, withRules(strategy(), c).groups);
    assert.equal(same(() => {}), false);
    assert.equal(same(x => { x[0].name = 'Setup'; }), false);
    assert.equal(same(x => { x.reverse(); }), false);
    assert.equal(same(x => { x[0].rules.reverse(); }), false);
    assert.equal(same(x => { x[0].color = 'red'; x[0].description = 'd'; }), false);
    assert.equal(same(x => { x[1].rules.push(x[0].rules.pop()); }), false);
    assert.equal(same(x => { x[0].rules[0].text = 'Clean break up'; }), true);
    assert.equal(same(x => { x[0].rules[0].stars = 4; }), true);
    assert.equal(same(x => { x[0].rules[0].isMandatory = true; }), true);
    assert.equal(same(x => { x[0].rules[0].showWhen = 'winner'; }), true);
    assert.equal(same(x => { x[0].rules.pop(); }), true);
    assert.equal(same(x => { x[0].rules.push({ id: 9, text: 'n', stars: 1, showWhen: 'always' }); }), true);
    assert.equal(same(x => { x[0].rules[0].id = 9; }), true);
    assert.equal(fns._rulesChanged(g, strategy({ name: 'X', color: 'blue' }).groups), false);
    assert.equal(fns._rulesChanged([], []), false);
    assert.equal(fns._rulesChanged(undefined, g), true);
});

// V1 has rules 1-3 (and loser-only 5); V2 drops 2 and adds 6.
function versioned(over) {
    const v1 = strategy().groups;
    const v2 = withRules(strategy(), g => {
        g[0].rules = g[0].rules.filter(r => r.id !== 2);
        g[0].rules.push({ id: 6, text: 'Wait for retest', stars: 4, isMandatory: false, showWhen: 'always' });
    }).groups;
    return strategy(Object.assign({
        versions: [{ v: 1, created: '2026-01-05T12:00:00.000Z', groups: v1 }, { v: 2, created: '2026-06-10T12:00:00.000Z', groups: clone(v2) }],
        currentVersion: 2, groups: v2,
    }, over));
}

test('a V1 trade shows and scores only V1 rules after V2; a new answer shows V2', () => {
    const s = versioned();
    const { fns } = sandbox({});
    const v1Score = Object.assign(fns.calculateStrategyScore(strategy(), [1, 2, 3], 50), { strategyVersion: 1 });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(v1Score) };
    const before = clone(trade);

    const j = journal(s, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    const html = j.doc.els['jnl-rules-list'].innerHTML;
    assert.match(html, /Volume/);
    assert.doesNotMatch(html, /Wait for retest/);
    assert.equal(j.cb(2).checked, true);
    const next = j.fns._jnlRuleScore(trade.pnl);
    assert.equal(next.maxScore, 3 + 2 + 6);
    assert.deepEqual(next.followedRules, [1, 2, 3]);
    assert.equal(next.strategyVersion, 1, 'a re-save keeps the pinned version');
    assert.deepEqual(trade, before, 'opening the trade wrote nothing');

    // A new answer (New Trade, or a trade just moved to this strategy): V2.
    const fresh = fns.calculateStrategyScore(s, [1, 3, 6], 50);
    assert.deepEqual(fresh.rules.map(e => e.id), [1, 3, 6]);
    assert.equal(fresh.maxScore, 3 + 6 + 4);
    const moved = { id: 't2', pnl: 50, setupType: 'Other', strategyScore: { strategyId: 42, strategyVersion: 1, followedRules: [] } };
    const m = journal(s, moved);
    m.fns._jnlLoadStrategyRules('Breakout');
    assert.match(m.doc.els['jnl-rules-list'].innerHTML, /Wait for retest/);
    assert.doesNotMatch(m.doc.els['jnl-rules-list'].innerHTML, /Volume/);
});

test('no strategyVersion is Version 1; a missing version is the current one, with a warning', () => {
    const s = versioned();
    const { fns } = sandbox({});
    const base = { strategyId: s.id, followedRules: [1] };
    assert.deepEqual(fns.calculateStrategyScore(s, [1], 50, { prev: base }).rules.map(e => e.id), [1, 2, 3]);
    const warns = [];
    const warn = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    try {
        const score = fns.calculateStrategyScore(s, [1], 50, { prev: Object.assign({}, base, { strategyVersion: 9 }) });
        assert.deepEqual(score.rules.slice(0, 3).map(e => e.id), [1, 3, 6]);
    } finally { console.warn = warn; }
    assert.ok(warns.some(w => /Version 9/.test(w)));
});

test('version label: only with 2+ versions, "Updated since" only when behind', () => {
    const { fns } = sandbox({});
    const s = versioned();
    assert.equal(fns._strategyVersionLabel(strategy(), null), '');
    assert.equal(fns._strategyVersionLabelHtml(strategy(), { strategyId: 1700000000001 }), '');
    assert.equal(fns._strategyVersionLabel(s, { strategyId: s.id }), 'Version 1 · rules as of Jan 5, 2026 · Updated since');
    assert.equal(fns._strategyVersionLabel(s, { strategyId: s.id, strategyVersion: 2 }), 'Version 2 · rules as of Jun 10, 2026');
    assert.equal(fns._strategyVersionLabel(s, null), 'Version 2 · rules as of Jun 10, 2026');
    assert.match(fns._strategyVersionLabelHtml(s, null), /class="rule-version-label" style="[^"]*var\(--text-secondary\)/);

    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: { strategyId: s.id, followedRules: [1] } };
    const j = journal(s, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.match(j.doc.els['jnl-rules-list'].innerHTML, /Version 1 · rules as of Jan 5, 2026 · Updated since/);
    const one = journal(strategy(), trade);
    one.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.doesNotMatch(one.doc.els['jnl-rules-list'].innerHTML, /rule-version-label/);
});

test('no Retired section is rendered anywhere', () => {
    assert.doesNotMatch(APP, /Retired<|Retired \(|rule-checklist-retired|\.retired\b/);
    assert.doesNotMatch(JNL, /Retired<|\.retired\b/);
});

test('Reviews: violations use the pinned version', () => {
    const RV = fs.readFileSync(path.join(__dirname, '..', 'js', 'pages', 'reviews.js'), 'utf8');
    const { fns } = sandbox({});
    const captured = {};
    const s = versioned();
    // Rule 3 is mandatory in both versions; 7 is a V2-only mandatory rule.
    s.groups[0].rules.push({ id: 7, text: 'Size to plan', stars: 5, isMandatory: true, showWhen: 'always' });
    const stubs = {
        journalData: { strategies: [s] },
        _rvSnap: { monthly: { layout: ['probe'], editMode: false } },
        RV_SNAP_LIB: { monthly: [{ id: 'probe', render: ctx => { Object.assign(captured, ctx); return ''; } }] },
        RV_SNAP_DEFAULT: { monthly: ['probe'] },
        escH: v => String(v),
        _strategyRulesFor: fns._strategyRulesFor,
    };
    const names = ['pad', 'todayISO', 'isoWeekNum', 'weekKey', 'sunWeekKey', 'defaultKey', 'periodRange',
        'periodLabel', 'stepKey', '_tradePnl', '_tradeDay', 'buildSnapshot'];
    const R = new Function(...Object.keys(stubs), names.map(n => extractFunction(RV, n)).join('\n') +
        '\nreturn { buildSnapshot };')(...Object.values(stubs));
    const day = '2026-11-02';
    const trades = [
        // Legacy V1 trades: followedRules only. Rule 7 is not in V1, so only 3 is missed.
        { date: day, pnl: 10, setupType: 'Breakout', strategyScore: { strategyId: s.id, followedRules: [1, 2],
            percentage: 50, grade: 'F', maxScore: 11, allMandatoryFollowed: false } },
        { date: day, pnl: 10, setupType: 'Breakout', strategyScore: { strategyId: s.id, followedRules: [1, 2],
            percentage: 50, grade: 'F', maxScore: 11, allMandatoryFollowed: false } },
        // V2 snapshot trade: entries outside V2 don't count; 7 does.
        { date: day, pnl: 10, setupType: 'Breakout', strategyScore: { strategyId: s.id, strategyVersion: 2, followedRules: [3],
            percentage: 60, grade: 'D', maxScore: 10, allMandatoryFollowed: false, rules: [
                { id: 3, isMandatory: true, answered: true, followed: true, showWhen: 'always', text: 'Stop below range' },
                { id: 7, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Size to plan' },
                { id: 99, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Old retired' },
                { id: 98, isMandatory: true, answered: true, followed: false, showWhen: 'always', text: 'Old retired' },
            ] } },
    ];
    R.buildSnapshot('monthly', { totalPnl: 30 }, trades, null);
    assert.equal(captured.planAdh, Math.round((50 + 50 + 60) / 3));
    assert.equal(captured.freqViolation, 'Stop below range');
});
