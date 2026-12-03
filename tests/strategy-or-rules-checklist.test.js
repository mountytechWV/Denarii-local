// OR rules, Phase 3: the Trade Journal and New Trade checklists. Both render
// an OR rule with _orRuleChecklistHtml (a header without a checkbox, one
// checkbox per option) and pass the checked options to calculateStrategyScore.
// Same harness as rule-snapshot.test.js: the real functions (and the draft
// save/restore code, cut out by its marker lines) run inside a `with` scope
// where unknown globals are inert, against a small fake DOM.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'Denarii.js'), 'utf8').replace(/\r\n/g, '\n');
const JNL = fs.readFileSync(path.join(__dirname, '..', 'js', 'pages', 'journal.js'), 'utf8').replace(/\r\n/g, '\n');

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

// The source from `from` up to (not including) `to`, closing any open braces.
function extractSnippet(src, from, to, includeTo) {
    const a = src.indexOf(from);
    if (a < 0) throw new Error('snippet start not found: ' + from);
    let b = src.indexOf(to, a);
    if (b < 0) throw new Error('snippet end not found: ' + to);
    if (includeTo) b += to.length;
    const code = src.slice(a, b);
    const open = (code.match(/{/g) || []).length - (code.match(/}/g) || []).length;
    return code + '}'.repeat(Math.max(0, open));
}

const inert = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
});

const APP_FNS = ['calculateStrategyScore', '_strategyScorePrevRules', '_effectiveStars',
    'calculateGradeWithMandatory', 'renderGroupedChecklist', '_orRuleChecklistHtml', '_ruleChecklistView',
    '_orRulePickOne', 'getStarDisplay', 'escapeHtml', '_strategyVersions', '_strategyPinnedVersion', '_strategyRulesFor',
    '_strategyVersionLabel', '_strategyVersionLabelHtml', '_noStrategyGradeHtml',
    'loadStrategyRules', 'updateRuleScore'];
const JNL_FNS = ['_jnlLoadStrategyRules', '_jnlMarkRuleAnswered', '_jnlUpdateRuleScore', '_jnlRuleScore'];

// The real draft code, wrapped as functions.
const SNIPPETS = [
    'function __jnlDraftRules() {\n' +
        extractSnippet(JNL, "var rulesEl = document.getElementById('jnl-rules-list');", '// Core trade fields') +
        '\nreturn { rules: rules, answered: answered };\n}',
    'function __jnlRestoreRules(_draft) {\n' +
        extractSnippet(JNL, "var _rulesListEl = document.getElementById('jnl-rules-list');",
            "if (typeof _jnlUpdateRuleScore === 'function') _jnlUpdateRuleScore();", true) + '\n}',
    'function __ntDraftRules() {\n' +
        extractSnippet(APP, "var rulesEl = document.getElementById('rules-list');", 'Autosave.save(_NT_DRAFT_KEY') +
        '\nreturn rules;\n}',
    'function __ntRestoreRules(draft) {\n' +
        extractSnippet(APP, "var rulesListEl = document.getElementById('rules-list');",
            "if (typeof updateRuleScore === 'function') updateRuleScore();", true) + '\n}',
    // The New Trade save's scoring call (existingId: the trade being edited, or null)
    'function __ntSaveScore(pnl, existingId) {\nvar strategyScore = null;\n' +
        extractSnippet(APP, 'var _ntPrev = existingId', '_stampStrategyVersion(strategyScore') +
        '\nreturn strategyScore;\n}',
];
const SNIPPET_FNS = ['__jnlDraftRules', '__jnlRestoreRules', '__ntDraftRules', '__ntRestoreRules', '__ntSaveScore'];

// Lists whose innerHTML becomes checkbox and OR-wrapper elements, like the browser.
function makeDocument() {
    const els = {};
    const mk = id => ({ id, value: '', style: {}, innerHTML: '' });
    function element(id, tag, attrStr) {
        const attrs = {};
        for (const a of attrStr.matchAll(/ (data-[a-z-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
        const el = {
            id, tag, attrs, type: tag === 'input' ? 'checkbox' : undefined,
            checked: / checked(\s|>|$)/.test(attrStr),
            hasAttribute: k => k in attrs, getAttribute: k => (k in attrs ? attrs[k] : null),
            removeAttribute: k => { delete attrs[k]; },
            parentNode: { querySelector: () => null },
            // An OR wrapper holds its "(unanswered)" tag
            hasTag: 'data-unanswered' in attrs,
            querySelector: sel => (sel === '.rule-unanswered' && el.hasTag ? { remove: () => { el.hasTag = false; } } : null),
        };
        return el;
    }
    function list(id) {
        const l = mk(id);
        let html = '';
        let owned = [];
        Object.defineProperty(l, 'innerHTML', {
            get: () => html,
            set(v) {
                html = v;
                owned.forEach(k => delete els[k]);
                owned = [];
                for (const m of v.matchAll(/<(input|div)\b([^>]*)>/g)) {
                    const idm = / id="([^"]+)"/.exec(m[2]);
                    if (!idm) continue;
                    if (m[1] === 'input' || / class="rule-or-wrap"/.test(m[2])) {
                        const el = els[idm[1]] = element(idm[1], m[1], m[2]);
                        owned.push(idm[1]);
                        if ('data-or-rule' in el.attrs) {
                            const rid = el.attrs['data-or-rule'];
                            el.closest = sel => (sel !== '.rule-or-options' ? null : {
                                querySelectorAll: () => owned.map(k => els[k]).filter(e => e && e.tag === 'input' && e.attrs['data-or-rule'] === rid),
                            });
                        }
                    }
                }
            },
        });
        l.querySelectorAll = () => owned.map(k => els[k]).filter(e => e.tag === 'input');
        els[id] = l;
    }
    list('jnl-rules-list');
    list('rules-list');
    return { els, getElementById: id => (els[id] = els[id] || mk(id)) };
}

function sandbox(vals) {
    const code = APP_FNS.map(n => extractFunction(APP, n)).join('\n') + '\n' +
        JNL_FNS.map(n => extractFunction(JNL, n)).join('\n') + '\n' + SNIPPETS.join('\n');
    const names = APP_FNS.concat(JNL_FNS, SNIPPET_FNS);
    const target = Object.assign({
        _jnlFollowedRules: [], _jnlAnsweredRules: [], _jnlSelectedOptions: {}, _jnlSelectedStrategy: null,
        _jnlPrevScore: null, selectedStrategyForTrade: null, followedRules: [], selectedRuleOptions: {},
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
const OPTS = [{ id: 'o1-1', text: '3 min CBC break' }, { id: 'o1-2', text: '8 EMA break' }];

// Rule 1 normal (3), rule 2 OR "Exit" (4), rule 3 mandatory normal (5 -> 6).
function strategy(edit) {
    const s = {
        id: 1700000000001, name: 'Breakout',
        groups: [{ id: 1, name: 'Entry', rules: [
            { id: 1, text: 'Clean break', stars: 3, isMandatory: false, showWhen: 'always' },
            { id: 2, text: 'Exit', stars: 4, isMandatory: false, showWhen: 'always', options: clone(OPTS) },
            { id: 3, text: 'Stop below range', stars: 5, isMandatory: true, showWhen: 'always' },
        ] }],
    };
    if (edit) edit(s.groups[0].rules);
    return s;
}

function env(strat, trade) {
    const doc = makeDocument();
    const box = sandbox({
        document: doc,
        window: { _jnlSelectedTradeId: trade ? trade.id : null },
        journalData: { strategies: [strat], trades: trade ? [trade] : [] },
    });
    box.doc = doc;
    box.el = id => doc.els[id];
    box.jcb = id => doc.els['jnl-rule-' + id];
    box.jopt = (rid, oid) => doc.els['jnl-rule-' + rid + '-opt-' + oid];
    box.jwrap = rid => doc.els['jnl-rule-' + rid + '-or'];
    box.ncb = id => doc.els['rule-' + id];
    box.jclick = cb => { cb.checked = !cb.checked; box.fns._orRulePickOne(cb); box.fns._jnlUpdateRuleScore(cb); };
    box.nclick = cb => { cb.checked = !cb.checked; box.fns._orRulePickOne(cb); box.fns.updateRuleScore(); };
    box.nopt = (rid, oid) => doc.els['rule-' + rid + '-opt-' + oid];
    return box;
}
const entry = (score, id) => score.rules.find(e => String(e.id) === String(id));

test('shared helper: both checklists render an OR rule with the same markup', () => {
    const s = strategy();
    const rule = s.groups[0].rules[1];
    const j = env(s, { id: 't1', pnl: 50, setupType: 'Breakout' });
    const jHtml = j.fns.renderGroupedChecklist(s.groups, 'winner', [], 'jnl-rule-', '_jnlUpdateRuleScore', null);
    assert.ok(jHtml.includes(j.fns._orRuleChecklistHtml(rule, 'jnl-rule-', '_jnlUpdateRuleScore(this)', [], false)));
    j.fns.loadStrategyRules('Breakout');
    assert.ok(j.el('rules-list').innerHTML.includes(j.fns._orRuleChecklistHtml(rule, 'rule-', 'updateRuleScore()', [], false)));

    const html = j.fns._orRuleChecklistHtml(Object.assign({}, rule, { isMandatory: true }), 'jnl-rule-', 'f(this)', ['o1-2'], true);
    // Header row: no checkbox; label, stars, MANDATORY, hint, unanswered
    const header = html.slice(0, html.indexOf('rule-or-options'));
    assert.match(header, /class="rule-checklist-item rule-or"/);
    assert.doesNotMatch(header, /<input/);
    assert.match(header, /Exit/);
    assert.match(header, /\(MANDATORY\)/);
    assert.match(header, /rule-stars">★★★★★★/);
    assert.match(header, /\(pick one\)/);
    assert.match(header, /\(unanswered\)/);
    assert.match(header, /id="jnl-rule-2-or" data-unanswered="true"/);
    // One indented option checkbox each, the selected one checked
    assert.equal((html.match(/class="rule-checklist-item rule-or-option"/g) || []).length, 2);
    assert.match(html, /<input type="checkbox" id="jnl-rule-2-opt-o1-1" data-or-rule="2" onchange="_orRulePickOne\(this\);f\(this\)">/);
    assert.match(html, /<input type="checkbox" id="jnl-rule-2-opt-o1-2" data-or-rule="2" onchange="_orRulePickOne\(this\);f\(this\)" checked>/);
    assert.match(html, /<label for="jnl-rule-2-opt-o1-2">8 EMA break<\/label>/);
});

test('normal rules render exactly as before', () => {
    const s = strategy(r => r.splice(1, 1));
    const { fns } = env(s, null);
    const html = fns.renderGroupedChecklist(s.groups, 'winner', [1], 'jnl-rule-', '_jnlUpdateRuleScore', null);
    assert.doesNotMatch(html, /rule-or/);
    assert.ok(html.includes('<div class="rule-checklist-item"><input type="checkbox" id="jnl-rule-1" onchange="_jnlUpdateRuleScore(this)" checked>' +
        '<label for="jnl-rule-1">Clean break <span class="rule-stars">★★★</span></label></div>'));
});

test('Trade Journal: pick one; checking another option swaps; unchecking goes back to none', () => {
    const s = strategy();
    const j = env(s, { id: 't1', pnl: 50, setupType: 'Breakout' });
    j.fns._jnlLoadStrategyRules('Breakout', null);
    j.jcb(1).checked = true; j.jcb(3).checked = true;
    j.jclick(j.jopt(2, 'o1-2'));
    let score = j.fns._jnlRuleScore(50);
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-2']);
    assert.equal(entry(score, 2).followed, true);
    assert.equal(score.actualScore, 3 + 4 + 6);
    assert.deepEqual(score.followedRules, [1, 2, 3]);

    // Swap: checking option 1 unchecks option 2
    j.jclick(j.jopt(2, 'o1-1'));
    assert.equal(j.jopt(2, 'o1-1').checked, true);
    assert.equal(j.jopt(2, 'o1-2').checked, false);
    score = j.fns._jnlRuleScore(50);
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-1']);
    assert.equal(score.actualScore, 3 + 4 + 6);
    assert.equal(score.maxScore, 3 + 4 + 6);
    // Normal rules are untouched by a swap
    assert.equal(j.jcb(1).checked, true);
    assert.equal(j.jcb(3).checked, true);

    // Clicking the checked option again: none checked, answered, not followed
    j.jclick(j.jopt(2, 'o1-1'));
    assert.equal(j.jopt(2, 'o1-1').checked, false);
    assert.equal(j.jopt(2, 'o1-2').checked, false);
    score = j.fns._jnlRuleScore(50);
    assert.deepEqual(entry(score, 2).selectedOptions, []);
    assert.equal(entry(score, 2).followed, false);
    assert.equal(entry(score, 2).answered, true);
    assert.equal(score.actualScore, 3 + 6);
    assert.equal(score.maxScore, 3 + 4 + 6);
    assert.equal(score.allMandatoryFollowed, true);
});

test('a mandatory OR rule with nothing checked: "Mandatory rule(s) not followed" on both pages', () => {
    const s = strategy(r => { r[1].isMandatory = true; });
    const j = env(s, { id: 't1', pnl: 50, setupType: 'Breakout' });
    j.fns._jnlLoadStrategyRules('Breakout', null);
    j.jcb(1).checked = true; j.jcb(3).checked = true;
    j.fns._jnlUpdateRuleScore(j.jcb(3));
    const score = j.fns._jnlRuleScore(50);
    assert.equal(score.allMandatoryFollowed, false);
    assert.match(j.el('jnl-strategy-score').innerHTML, /Mandatory rule\(s\) not followed/);

    j.fns.loadStrategyRules('Breakout');
    j.ncb(1).checked = true; j.ncb(3).checked = true;
    j.fns.updateRuleScore();
    assert.match(j.el('strategy-score').innerHTML, /Mandatory rule\(s\) not followed/);
    assert.equal(j.fns.__ntSaveScore(50, null).allMandatoryFollowed, false);
    j.nopt(2, 'o1-1').checked = true;
    j.fns.updateRuleScore();
    assert.doesNotMatch(j.el('strategy-score').innerHTML, /Mandatory rule\(s\) not followed/);
    assert.match(j.el('strategy-score').innerHTML, /14\/14 points/); // mandatory OR rule: 4 -> 6
});

test('an unanswered OR rule is left out of the score; ticking or unticking any option answers it', () => {
    const plain = strategy(r => r.splice(1, 1));
    const { fns } = env(plain, null);
    const saved = fns.calculateStrategyScore(plain, [1, 3], 50);
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(saved) };
    const s = strategy(); // the OR rule is new to this trade

    const j = env(s, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.equal(j.jwrap(2).hasAttribute('data-unanswered'), true);
    assert.match(j.el('jnl-rules-list').innerHTML, /\(unanswered\)/);
    let next = j.fns._jnlRuleScore(50);
    assert.equal(entry(next, 2).answered, false);
    assert.equal(next.maxScore, saved.maxScore);
    assert.equal(next.grade, saved.grade);

    // Tick then untick option 1: the whole rule is answered, not followed
    j.jopt(2, 'o1-1').checked = true;
    j.fns._jnlUpdateRuleScore(j.jopt(2, 'o1-1'));
    assert.equal(j.jwrap(2).hasAttribute('data-unanswered'), false);
    assert.equal(j.jwrap(2).hasTag, false);
    j.jopt(2, 'o1-1').checked = false;
    j.fns._jnlUpdateRuleScore(j.jopt(2, 'o1-1'));
    next = j.fns._jnlRuleScore(50);
    assert.equal(entry(next, 2).answered, true);
    assert.equal(entry(next, 2).followed, false);
    assert.equal(next.maxScore, saved.maxScore + 4);
});

test('selectedOptions save in strategy_score.rules and show checked on reopen; opening writes nothing', () => {
    const s = strategy();
    const j = env(s, { id: 't1', pnl: 50, setupType: 'Breakout' });
    j.fns._jnlLoadStrategyRules('Breakout', null);
    j.jcb(1).checked = true;
    j.jopt(2, 'o1-2').checked = true;
    j.fns._jnlUpdateRuleScore(j.jopt(2, 'o1-2'));
    const saved = j.fns._jnlRuleScore(50);
    assert.deepEqual(entry(saved, 2).selectedOptions, ['o1-2']);
    assert.deepEqual(entry(saved, 2).options, OPTS);

    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(saved) };
    const before = clone(trade);
    const r = env(s, trade);
    r.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.equal(r.jopt(2, 'o1-2').checked, true);
    assert.equal(r.jopt(2, 'o1-1').checked, false);
    assert.equal(r.jwrap(2).hasAttribute('data-unanswered'), false);
    assert.doesNotMatch(r.el('jnl-rules-list').innerHTML, /Answered as/);
    r.fns._jnlUpdateRuleScore();
    assert.deepEqual(trade, before);
    // Re-saving unchanged gives the same score
    const resaved = r.fns._jnlRuleScore(50);
    assert.deepEqual(entry(resaved, 2), entry(saved, 2));
    assert.equal(resaved.grade, saved.grade);
});

test('"Answered as" for a selected option whose wording changed', () => {
    const s = strategy();
    const { fns } = env(s, null);
    const saved = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 2: ['o1-2'] } });
    // Reworded in place (a test of the view; the editor makes a new version on a used strategy)
    const edited = strategy(r => { r[1].options[1].text = '9 EMA break'; r[1].options[0].text = '5 min CBC break'; });
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: clone(saved) };
    const j = env(edited, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    const html = j.el('jnl-rules-list').innerHTML;
    assert.ok(html.includes('<label for="jnl-rule-2-opt-o1-2">9 EMA break</label><div class="rule-old-text"'));
    assert.ok(html.includes('Answered as: 8 EMA break'));
    // An option that wasn't picked has no "Answered as"
    assert.ok(!html.includes('Answered as: 3 min CBC break'));
    // Auto text that follows the options doesn't repeat it at rule level
    const auto = s => { s.groups[0].rules[1].text = s.groups[0].rules[1].options.map(o => o.text).join(' OR '); s.groups[0].rules[1].autoText = true; return s; };
    const s2 = auto(strategy());
    const saved2 = fns.calculateStrategyScore(s2, [1, 3], 50, { selected: { 2: ['o1-2'] } });
    const e2 = auto(strategy(r => { r[1].options[1].text = '9 EMA break'; }));
    const v = fns._ruleChecklistView(e2, saved2);
    assert.equal(v.oldText[2], undefined);
    assert.deepEqual(v.optOldText[2], { 'o1-2': '8 EMA break' });
});

test('New Trade: only Always rules, every one answered; the save passes the selections', () => {
    const s = strategy(r => r.push({ id: 4, text: 'Win exit', stars: 2, showWhen: 'winner',
        options: [{ id: 'o4-1', text: 'A' }, { id: 'o4-2', text: 'B' }] }));
    const n = env(s, null);
    n.fns.loadStrategyRules('Breakout');
    assert.equal(n.nopt(4, 'o4-1'), undefined, 'winner-only OR rule is not shown');
    n.ncb(1).checked = true; n.ncb(3).checked = true;
    n.nopt(2, 'o1-1').checked = true;
    n.fns.updateRuleScore();
    assert.deepEqual(n.g.selectedRuleOptions, { 2: ['o1-1'] });
    assert.match(n.el('strategy-score').innerHTML, /13\/13 points/);
    const score = n.fns.__ntSaveScore(50, null);
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-1']);
    assert.equal(entry(score, 2).followed, true);
    assert.equal(entry(score, 4).answered, false);
    assert.equal(score.actualScore, 3 + 4 + 6);
    assert.equal(score.maxScore, 3 + 4 + 6);

    // Swap on New Trade, then click the checked one again: nothing checked
    n.nclick(n.nopt(2, 'o1-2'));
    assert.equal(n.nopt(2, 'o1-1').checked, false);
    assert.deepEqual(n.g.selectedRuleOptions, { 2: ['o1-2'] });
    assert.deepEqual(entry(n.fns.__ntSaveScore(50, null), 2).selectedOptions, ['o1-2']);
    n.nclick(n.nopt(2, 'o1-2'));
    const none = n.fns.__ntSaveScore(50, null);
    assert.equal(entry(none, 2).answered, true);
    assert.equal(entry(none, 2).followed, false);
    assert.deepEqual(entry(none, 2).selectedOptions, []);
    assert.equal(none.maxScore, 3 + 4 + 6);
    assert.match(n.el('strategy-score').innerHTML, /9\/13 points/);
});

test('New Trade draft: checked options restore, and option names never pass for rule ids', () => {
    // Rule 2's option id looks like rule 21's id would if names were split loosely
    const s = strategy(r => r.push({ id: 21, text: 'Other', stars: 1, showWhen: 'always' }));
    const n = env(s, null);
    n.fns.loadStrategyRules('Breakout');
    n.ncb(1).checked = true;
    n.nclick(n.nopt(2, 'o1-1'));
    n.nclick(n.nopt(2, 'o1-2')); // swap: the draft sees only option 2
    assert.equal(n.nopt(2, 'o1-1').checked, false);
    assert.deepEqual(n.g.selectedRuleOptions, { 2: ['o1-2'] });
    const rules = n.fns.__ntDraftRules();
    assert.deepEqual(rules, ['1', '2-opt-o1-2']);

    const back = env(s, null);
    // The restore loads the strategy's list first, then sets the boxes
    back.fns.loadStrategyRules('Breakout');
    back.fns.__ntRestoreRules({ rules });
    assert.equal(back.ncb(1).checked, true);
    assert.equal(back.nopt(2, 'o1-2').checked, true);
    assert.equal(back.nopt(2, 'o1-1').checked, false);
    assert.equal(back.ncb(21).checked, false);
    assert.equal(back.ncb(3).checked, false);
    assert.ok(!back.el('rules-list').querySelectorAll().some(cb => cb.id === 'rule-2'), 'no rule-2 checkbox: the OR rule has none');
    assert.deepEqual(back.g.selectedRuleOptions, { 2: ['o1-2'] });
    assert.deepEqual(back.g.followedRules, [1, 2]);
});

test('Trade Journal draft: option answers restore with the whole OR rule answered', () => {
    const plain = strategy(r => r.splice(1, 1));
    const { fns } = env(plain, null);
    const trade = { id: 't1', pnl: 50, setupType: 'Breakout', strategyScore: fns.calculateStrategyScore(plain, [1, 3], 50) };
    const s = strategy();

    const j = env(s, trade);
    j.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    // Untouched, the unanswered OR rule's options are not saved as answered
    assert.deepEqual(j.fns.__jnlDraftRules().answered, ['1', '3']);
    j.jclick(j.jopt(2, 'o1-1'));
    j.jclick(j.jopt(2, 'o1-2')); // swap
    const draft = j.fns.__jnlDraftRules();
    assert.deepEqual(draft.rules, ['1', '2-opt-o1-2', '3']);
    assert.deepEqual(draft.answered, ['1', '2-opt-o1-1', '2-opt-o1-2', '3']);

    const back = env(s, trade);
    back.fns._jnlLoadStrategyRules('Breakout', trade.strategyScore);
    assert.equal(back.jwrap(2).hasAttribute('data-unanswered'), true);
    back.fns.__jnlRestoreRules(draft);
    assert.equal(back.jopt(2, 'o1-2').checked, true);
    assert.equal(back.jopt(2, 'o1-1').checked, false);
    assert.equal(back.jwrap(2).hasAttribute('data-unanswered'), false);
    const score = back.fns._jnlRuleScore(50);
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-2']);
    assert.equal(entry(score, 2).answered, true);
    assert.equal(score.actualScore, 3 + 4 + 6);
});

test('trades and strategies without OR rules score and save as before', () => {
    const s = strategy(r => r.splice(1, 1));
    const n = env(s, null);
    n.fns.loadStrategyRules('Breakout');
    n.ncb(1).checked = true; n.ncb(3).checked = true;
    n.fns.updateRuleScore();
    assert.deepEqual(n.g.selectedRuleOptions, {});
    const ntScore = n.fns.__ntSaveScore(50, null);
    assert.deepEqual(ntScore, n.fns.calculateStrategyScore(s, [1, 3], 50, { answered: [1, 3] }));
    assert.ok(ntScore.rules.every(e => !('selectedOptions' in e) && !('options' in e)));

    const j = env(s, { id: 't1', pnl: 50, setupType: 'Breakout' });
    j.fns._jnlLoadStrategyRules('Breakout', null);
    j.jcb(1).checked = true; j.jcb(3).checked = true;
    j.fns._jnlUpdateRuleScore(j.jcb(3));
    const score = j.fns._jnlRuleScore(50);
    assert.deepEqual(score, j.fns.calculateStrategyScore(s, [1, 3], 50, { answered: [1, 3] }));
    assert.deepEqual(j.fns.__jnlDraftRules(), { rules: ['1', '3'], answered: ['1', '3'] });
});
