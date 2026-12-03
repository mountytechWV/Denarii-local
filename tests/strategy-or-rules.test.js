// OR rules, Phase 1: data and scoring only. A rule with 2+ options is
// followed when at least one option is selected, and scored once.
// Same harness as rule-snapshot.test.js: the real functions are cut out of
// the source and run inside a `with` scope where unknown globals are inert.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'Denarii.js'), 'utf8');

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
    'calculateGradeWithMandatory', '_strategyVersions', '_strategyPinnedVersion', '_strategyRulesFor',
    '_rulesChanged', '_ruleSetChanges'];

function sandbox() {
    const code = APP_FNS.map(n => extractFunction(APP, n)).join('\n');
    const scope = new Proxy({}, {
        has: (t, k) => typeof k === 'string',
        get: (t, k) => {
            if (typeof k !== 'string') return undefined;
            if (k in globalThis) return globalThis[k];
            return inert;
        },
    });
    return new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + APP_FNS.join(',') + '};\n})(); }')(scope);
}

const fns = sandbox();
const clone = v => JSON.parse(JSON.stringify(v));

const OPTS = [{ id: 'o1-1', text: '3 min CBC break' }, { id: 'o1-2', text: '8 EMA break' }];

// Rule 1 normal (3), rule 2 OR (4), rule 3 mandatory normal (5 -> 6).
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
const entry = (score, id) => score.rules.find(e => String(e.id) === String(id));

test('OR rule with one option selected: followed, scored once at its stars', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50, { selected: { 2: ['o1-1'] } });
    assert.equal(entry(score, 2).followed, true);
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-1']);
    assert.deepEqual(entry(score, 2).options, OPTS);
    assert.equal(score.actualScore, 3 + 4 + 6);
    assert.equal(score.maxScore, 3 + 4 + 6);
});

test('OR rule with both options selected still earns its stars once', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50, { selected: { 2: ['o1-1', 'o1-2'] } });
    assert.equal(entry(score, 2).followed, true);
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-1', 'o1-2']);
    assert.equal(score.actualScore, 3 + 4 + 6);
    assert.equal(score.maxScore, 3 + 4 + 6);
});

test('OR rule with none selected: not followed, adds to max', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50, { selected: { 2: [] } });
    assert.equal(entry(score, 2).followed, false);
    assert.equal(entry(score, 2).answered, true);
    assert.deepEqual(entry(score, 2).selectedOptions, []);
    assert.equal(score.actualScore, 3 + 6);
    assert.equal(score.maxScore, 3 + 4 + 6);
    assert.equal(score.allMandatoryFollowed, true);
});

test('mandatory OR rule with none selected sets allMandatoryFollowed false', () => {
    const s = strategy(r => { r[1].isMandatory = true; r[1].stars = 5; });
    const none = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 2: [] } });
    assert.equal(none.allMandatoryFollowed, false);
    assert.equal(none.maxScore, 3 + 6 + 6);
    const one = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 2: ['o1-2'] } });
    assert.equal(one.allMandatoryFollowed, true);
    assert.equal(one.actualScore, 3 + 6 + 6);
});

test('the rule id in followedRuleIds does not make an OR rule followed', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 2, 3], 50, { selected: { 2: [] } });
    assert.equal(entry(score, 2).followed, false);
    assert.ok(!score.followedRules.includes(2));
});

test('selected ids that are not options of the rule never count', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50, { selected: { 2: ['o9-9'] } });
    assert.equal(entry(score, 2).followed, false);
});

test('unanswered OR rule is left out of the score like a normal rule', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50, { answered: [1, 3], selected: { 2: [] } });
    assert.equal(entry(score, 2).answered, false);
    assert.equal(entry(score, 2).followed, false);
    assert.equal(score.maxScore, 3 + 6);
    assert.equal(score.allMandatoryFollowed, true);
    // A selection answers it.
    const ticked = fns.calculateStrategyScore(strategy(), [1, 3], 50, { answered: [1, 3], selected: { 2: ['o1-1'] } });
    assert.equal(entry(ticked, 2).answered, true);
    assert.equal(ticked.maxScore, 3 + 4 + 6);
});

test('OR rule hidden by applies-to is not shown, scored or followed', () => {
    const s = strategy(r => { r[1].showWhen = 'loser'; r[1].isMandatory = true; });
    const score = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 2: [] } });
    assert.equal(entry(score, 2), undefined);
    assert.equal(score.maxScore, 3 + 6);
    assert.equal(score.allMandatoryFollowed, true);
    const loser = fns.calculateStrategyScore(s, [1, 3], -50, { selected: { 2: [] } });
    assert.equal(loser.allMandatoryFollowed, false);
});

test('OR note (0 stars) is never scored but its selectedOptions are saved', () => {
    const s = strategy(r => { r[1].stars = 0; });
    const score = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 2: ['o1-2'] } });
    assert.deepEqual(entry(score, 2).selectedOptions, ['o1-2']);
    assert.equal(entry(score, 2).followed, true);
    assert.equal(score.maxScore, 3 + 6);
    assert.equal(score.actualScore, 3 + 6);
});

test('followedRules holds the OR rule id, never option ids', () => {
    const score = fns.calculateStrategyScore(strategy(), [1], 50, { selected: { 2: ['o1-1', 'o1-2'] } });
    assert.deepEqual(score.followedRules, [1, 2]);
    assert.ok(!score.followedRules.some(id => String(id).startsWith('o')));
});

test('without opts.selected, selectedOptions come from the previous entry; followed is recomputed', () => {
    const s = strategy();
    const saved = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 2: ['o1-2'] } });
    const again = fns.calculateStrategyScore(s, [1, 3], 50, { prev: clone(saved) });
    assert.deepEqual(entry(again, 2).selectedOptions, ['o1-2']);
    assert.equal(entry(again, 2).followed, true);
    assert.deepEqual(again.followedRules, [1, 2, 3]);

    // A tampered followed flag on the saved entry is not trusted.
    const bad = clone(saved);
    entry(bad, 2).followed = false;
    assert.equal(entry(fns.calculateStrategyScore(s, [1, 3], 50, { prev: bad }), 2).followed, true);
    const bad2 = clone(saved);
    entry(bad2, 2).followed = true;
    entry(bad2, 2).selectedOptions = [];
    assert.equal(entry(fns.calculateStrategyScore(s, [1, 3], 50, { prev: bad2 }), 2).followed, false);

    // opts.selected for the rule wins over the saved selections.
    const changed = fns.calculateStrategyScore(s, [1, 3], 50, { prev: clone(saved), selected: { 2: [] } });
    assert.deepEqual(entry(changed, 2).selectedOptions, []);
    assert.equal(entry(changed, 2).followed, false);
});

test('no opts.selected and no previous entry: nothing selected', () => {
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50);
    assert.deepEqual(entry(score, 2).selectedOptions, []);
    assert.equal(entry(score, 2).followed, false);
});

test('snapshot options are a copy that keeps unknown option fields', () => {
    const s = strategy(r => { r[1].options[0].carried = true; });
    const score = fns.calculateStrategyScore(s, [], 50, { selected: { 2: ['o1-1'] } });
    assert.equal(entry(score, 2).options[0].carried, true);
    assert.notEqual(entry(score, 2).options[0], s.groups[0].rules[1].options[0]);
    entry(score, 2).options[0].text = 'x';
    assert.equal(s.groups[0].rules[1].options[0].text, '3 min CBC break');
});

test('a rule with fewer than 2 options is a normal rule', () => {
    const s = strategy(r => { r[1].options = [OPTS[0]]; });
    const score = fns.calculateStrategyScore(s, [1, 2, 3], 50, { selected: { 2: [] } });
    assert.equal(entry(score, 2).followed, true);
    assert.deepEqual(Object.keys(entry(score, 2)).sort(),
        ['answered', 'followed', 'groupName', 'id', 'isMandatory', 'showWhen', 'stars', 'text']);
});

test('normal rules score and save exactly as before', () => {
    const s = strategy(r => { r.splice(1, 1); });
    const score = fns.calculateStrategyScore(s, [1, 3], 50, { selected: { 1: ['o1-1'] } });
    assert.deepEqual(score.followedRules, [1, 3]);
    assert.equal(score.actualScore, 3 + 6);
    score.rules.forEach(e => assert.deepEqual(Object.keys(e).sort(),
        ['answered', 'followed', 'groupName', 'id', 'isMandatory', 'showWhen', 'stars', 'text']));
});

test('legacy score with only followedRules: same entries, no option fields', () => {
    const s = strategy(r => { r.splice(1, 1); });
    const prev = { strategyId: s.id, strategyName: 'Breakout', followedRules: [1, 99], grade: 'A' };
    const rules = fns._strategyScorePrevRules(s, prev);
    assert.deepEqual(rules.map(e => [e.id, e.followed]), [[1, true], [99, true]]);
    rules.forEach(e => { assert.ok(!('options' in e)); assert.ok(!('selectedOptions' in e)); });
    const score = fns.calculateStrategyScore(s, [1], 50, { prev });
    assert.deepEqual(score.followedRules, [1]);
    assert.equal(entry(score, 99).text, 'Unknown (rule removed)');
});

test('_strategyScorePrevRules passes selectedOptions (and unknown fields) through', () => {
    const s = strategy(r => { r.splice(1, 1); }); // the OR rule is gone from the pinned version
    const prev = { strategyId: s.id, rules: [{ id: 2, text: 'Exit', stars: 4, followed: true, answered: true,
        options: clone(OPTS), selectedOptions: ['o1-1'], archivedSelectedOptions: [{ id: 'o0', text: 'old' }] }] };
    assert.deepEqual(fns._strategyScorePrevRules(s, prev), prev.rules);
    const score = fns.calculateStrategyScore(s, [1], 50, { prev: clone(prev) });
    assert.deepEqual(entry(score, 2), prev.rules[0]);
    assert.ok(!score.followedRules.includes(2));
});

test('_rulesChanged: option add, remove, edit and OR <-> normal count; option order does not', () => {
    const g = strategy().groups;
    const same = edit => fns._rulesChanged(g, strategy(edit).groups);
    assert.equal(same(() => {}), false);
    assert.equal(same(r => { r[1].options.reverse(); }), false, 'option order alone');
    assert.equal(same(r => { r[1].options.push({ id: 'o1-3', text: 'VWAP loss' }); }), true, 'option added');
    assert.equal(same(r => { r[1].options.push({ id: 'o1-3', text: 'VWAP loss' }); r[1].options.shift(); }), true, 'option swapped');
    assert.equal(same(r => { r[1].options[0].text = '5 min CBC break'; }), true, 'option edited');
    assert.equal(same(r => { r[1].options.pop(); }), true, 'OR turned back into a normal rule');
    assert.equal(same(r => { delete r[1].options; }), true, 'options removed');
    assert.equal(same(r => { r[0].options = clone(OPTS); }), true, 'normal turned into an OR rule');
    assert.equal(same(r => { r[0].options = [OPTS[0]]; }), false, 'one option is still a normal rule');
    assert.equal(same(r => { r[1].text = 'Exit trigger'; }), true, 'label change');
});

test('_ruleSetChanges counts options added and removed', () => {
    const g = strategy().groups;
    const ch = edit => fns._ruleSetChanges(g, strategy(edit).groups);
    assert.deepEqual(ch(() => {}), { added: 0, removed: 0, addedMandatory: 0, optionsAdded: 0, optionsRemoved: 0 });
    assert.deepEqual(ch(r => { r[1].options.reverse(); }), { added: 0, removed: 0, addedMandatory: 0, optionsAdded: 0, optionsRemoved: 0 });
    const swap = ch(r => { r[1].options.push({ id: 'o1-3', text: 'a' }, { id: 'o1-4', text: 'b' }); r[1].options.shift(); });
    assert.equal(swap.optionsAdded, 2);
    assert.equal(swap.optionsRemoved, 1);
    assert.equal(ch(r => { r[1].options.pop(); }).optionsRemoved, 2, 'OR back to normal removes its options');
    assert.equal(ch(r => { r[0].options = clone(OPTS); }).optionsAdded, 2, 'normal to OR adds its options');
    const removedRule = ch(r => { r.splice(1, 1); });
    assert.equal(removedRule.removed, 1);
    assert.equal(removedRule.optionsRemoved, 0, 'options of a removed rule count with the rule');
});

// ---- Phase 2: editor, save normalization and Strategy Preview ----

const EDITOR_FNS = ['_seNewOptionId', '_seOrAutoText', '_seFindRule', 'addRuleOption', 'removeRuleOption',
    'updateRuleOptionText', 'updateRuleLabel', 'updateRuleText', '_seNormalizeOrRules',
    '_seRenderGroupEditor', '_seRenderPreview', '_rulesChanged'];

// The editor functions over a fake document: two elements whose innerHTML
// is recorded. State lives on `env`, read and written through the scope.
function editor(groups) {
    const els = { 'se-group-editor': { innerHTML: '' }, 'se-preview-body': { innerHTML: '' } };
    const env = {
        currentStrategyGroups: groups, _seSelectedGroupId: groups[0].id, _seOptionSeq: 0,
        document: { getElementById: id => els[id] || null },
        escapeHtml: t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    };
    const code = EDITOR_FNS.map(n => extractFunction(APP, n)).join('\n') +
        '\nfunction _seRenderAll() { _seRenderGroupEditor(); _seRenderPreview(); }';
    const scope = new Proxy(env, {
        has: (t, k) => typeof k === 'string',
        get: (t, k) => {
            if (typeof k !== 'string') return undefined;
            if (k in t) return t[k];
            if (k in globalThis) return globalThis[k];
            return inert;
        },
    });
    const fnsE = new Function('scope', 'with (scope) { return (function () {\n' + code +
        '\nreturn {' + EDITOR_FNS.join(',') + ',_seRenderAll};\n})(); }')(scope);
    return { env, els, fns: fnsE, rule: id => env.currentStrategyGroups[0].rules.find(r => r.id === id) };
}

const plainGroups = () => [{ id: 10, name: 'Exit', rules: [
    { id: 1, text: '3 min CBC break', stars: 4, isMandatory: false, showWhen: 'always', custom: 'keep' },
    { id: 2, text: 'Stop hit', stars: 3, isMandatory: true, showWhen: 'loser' },
] }];

test('Add OR option: the rule text becomes option 1 (carried) plus an empty option 2', () => {
    const ed = editor(plainGroups());
    ed.fns.addRuleOption(10, 1);
    const r = ed.rule(1);
    assert.equal(r.options.length, 2);
    assert.deepEqual([r.options[0].text, r.options[0].carried, r.options[1].text], ['3 min CBC break', true, '']);
    assert.ok(r.options.every(o => /^o\d+-\d+$/.test(o.id)));
    assert.notEqual(r.options[0].id, r.options[1].id);
    assert.equal(r.autoText, true);
    assert.equal(r.text, '3 min CBC break');
    assert.equal(r.custom, 'keep');
    const html = ed.els['se-group-editor'].innerHTML;
    assert.match(html, /placeholder="Label \(optional\), e\.g\. Exit"/);
    assert.match(html, /class="rule-or-options"/);
    assert.equal((html.match(/removeRuleOption\(/g) || []).length, 2);
    assert.equal((html.match(/\+ Add OR option/g) || []).length, 2, 'link on every rule');
    // Stars, Mandatory and Applies-to stay on the rule's row (one set per rule)
    assert.equal((html.match(/updateRuleShowWhen\(/g) || []).length, 2);
    const ids = r.options.map(o => o.id);
    ed.fns.addRuleOption(10, 1);
    assert.deepEqual(ed.rule(1).options.slice(0, 2).map(o => o.id), ids, 'ids never change');
    assert.equal(ed.rule(1).options.length, 3);
});

test('Removing options down to 1 restores a normal rule with that text', () => {
    const ed = editor(plainGroups());
    ed.fns.addRuleOption(10, 1);
    const [a, b] = ed.rule(1).options;
    ed.fns.updateRuleOptionText(10, 1, b.id, '8 EMA break');
    ed.fns.updateRuleLabel(10, 1, 'Exit');
    ed.fns.removeRuleOption(10, 1, a.id);
    const r = ed.rule(1);
    assert.equal(r.text, '8 EMA break');
    assert.ok(!('options' in r));
    assert.ok(!('autoText' in r));
    assert.equal(r.custom, 'keep');
    assert.match(ed.els['se-group-editor'].innerHTML, /placeholder="E\.g\., Stock gapped up/);
});

test('Auto text is generated and regenerated from the options; a typed label keeps its value', () => {
    const ed = editor(plainGroups());
    ed.fns.addRuleOption(10, 1);
    const [a, b] = ed.rule(1).options;
    ed.fns.updateRuleOptionText(10, 1, b.id, '8 EMA break');
    assert.equal(ed.rule(1).text, '3 min CBC break OR 8 EMA break');
    ed.fns.updateRuleOptionText(10, 1, a.id, '5 min CBC break');
    assert.equal(ed.rule(1).text, '5 min CBC break OR 8 EMA break');
    ed.fns.updateRuleLabel(10, 1, 'Exit');
    assert.deepEqual([ed.rule(1).text, ed.rule(1).autoText], ['Exit', false]);
    ed.fns.updateRuleOptionText(10, 1, a.id, '3 min CBC break');
    assert.equal(ed.rule(1).text, 'Exit', 'label survives option edits');
    ed.fns.updateRuleLabel(10, 1, '  ');
    assert.deepEqual([ed.rule(1).text, ed.rule(1).autoText], ['3 min CBC break OR 8 EMA break', true]);
});

test('Save normalization: blank options dropped, one option collapses, never empty text', () => {
    const { fns: f } = editor(plainGroups());
    const groups = [{ id: 10, name: 'Exit', extra: 1, rules: [
        { id: 1, text: '', autoText: true, stars: 4, options: [{ id: 'o1-1', text: 'A', carried: true }, { id: 'o1-2', text: ' ' }, { id: 'o1-3', text: 'B' }] },
        { id: 2, text: 'Label', autoText: false, options: [{ id: 'o2-1', text: 'Only' }, { id: 'o2-2', text: '' }] },
        { id: 3, text: 'x', autoText: true, options: [{ id: 'o3-1', text: '' }, { id: 'o3-2', text: '' }] },
        { id: 4, text: 'Plain', stars: 2, z: 9 },
    ] }];
    const before = clone(groups);
    const out = f._seNormalizeOrRules(groups);
    assert.deepEqual(groups, before, 'input not mutated');
    const [r1, r2, r3, r4] = out[0].rules;
    assert.deepEqual(r1.options.map(o => o.id), ['o1-1', 'o1-3']);
    assert.equal(r1.options[0].carried, true, 'unknown option fields kept');
    assert.deepEqual([r1.text, r1.autoText, r1.stars], ['A OR B', true, 4]);
    assert.deepEqual(r2, { id: 2, text: 'Only' });
    assert.deepEqual(r3, { id: 3, text: '' }, 'all-blank OR rule is an empty normal rule');
    assert.equal(r4, groups[0].rules[3], 'normal rules untouched');
    assert.equal(out[0].extra, 1);
    const plain = plainGroups();
    assert.equal(f._seNormalizeOrRules(plain)[0], plain[0], 'groups without options untouched');
    out[0].rules.filter(r => r.options).forEach(r => assert.ok(r.text));
});

test('Version modal check: an option change on a used strategy is a rule change; a no-op save is not', () => {
    const { fns: f } = editor(plainGroups());
    const saved = f._seNormalizeOrRules([{ id: 10, name: 'Exit', rules: [
        { id: 1, text: '', autoText: true, stars: 4, isMandatory: false, showWhen: 'always',
            options: [{ id: 'o1-1', text: 'A', carried: true }, { id: 'o1-2', text: 'B' }] },
        { id: 2, text: 'Exit', autoText: false, stars: 3, isMandatory: false, showWhen: 'always',
            options: [{ id: 'o2-1', text: 'C' }, { id: 'o2-2', text: 'D' }] },
    ] }]);
    // Re-saving the stored strategy as is (the editor holds a copy)
    assert.equal(f._rulesChanged(saved, f._seNormalizeOrRules(clone(saved))), false);
    // A blank option added and left empty is dropped, so still no change
    const blank = clone(saved); blank[0].rules[0].options.push({ id: 'o1-3', text: '' });
    assert.equal(f._rulesChanged(saved, f._seNormalizeOrRules(blank)), false);
    const edited = clone(saved); edited[0].rules[0].options[1].text = 'B2';
    assert.equal(f._rulesChanged(saved, f._seNormalizeOrRules(edited)), true);
    // A normal rule turned into an OR rule in the editor
    const ed = editor(plainGroups());
    const orig = clone(ed.env.currentStrategyGroups);
    assert.equal(ed.fns._rulesChanged(orig, ed.fns._seNormalizeOrRules(ed.env.currentStrategyGroups)), false);
    ed.fns.addRuleOption(10, 1);
    ed.fns.updateRuleOptionText(10, 1, ed.rule(1).options[1].id, '8 EMA break');
    assert.equal(ed.fns._rulesChanged(orig, ed.fns._seNormalizeOrRules(ed.env.currentStrategyGroups)), true);
});

test('Preview: labeled and unlabeled OR rules, with OR chips and the usual tags', () => {
    const ed = editor([{ id: 10, name: 'Exit', rules: [
        { id: 1, text: 'Exit', autoText: false, stars: 4, showWhen: 'always',
            options: [{ id: 'o1-1', text: '3 min CBC break' }, { id: 'o1-2', text: '8 EMA break' }] },
        { id: 2, text: 'A OR B', autoText: true, stars: 0, isMandatory: true, showWhen: 'winner',
            options: [{ id: 'o2-1', text: 'A' }, { id: 'o2-2', text: 'B' }] },
    ] }]);
    ed.fns._seRenderPreview();
    const html = ed.els['se-preview-body'].innerHTML;
    assert.ok(html.includes('Exit: 3 min CBC break <span class="se-pv-tag">OR</span> 8 EMA break'));
    assert.ok(html.includes('>A <span class="se-pv-tag">OR</span> B<'));
    assert.ok(!html.includes('A OR B'), 'auto text is not shown as a label');
    assert.match(html, /se-pv-tag-mandatory/);
    assert.match(html, /se-pv-tag-showwhen">Win</);
    assert.match(html, /se-pv-stars">★★★★</);
    assert.ok(!html.includes('Empty rule'));
});

test('Preview updates as the user types (no more "Empty rule" until blur)', () => {
    const ed = editor([{ id: 10, name: 'Entry', rules: [{ id: 1, text: '', stars: 3, showWhen: 'always' }] }]);
    ed.fns._seRenderAll();
    assert.match(ed.els['se-preview-body'].innerHTML, /Empty rule/);
    assert.match(ed.els['se-group-editor'].innerHTML, /oninput="updateRuleText\(10,1,this\.value\)"/);
    assert.ok(!/onchange="updateRuleText/.test(ed.els['se-group-editor'].innerHTML));
    ed.fns.updateRuleText(10, 1, 'Gap up');
    assert.ok(ed.els['se-preview-body'].innerHTML.includes('>Gap up<'));
    assert.ok(!ed.els['se-preview-body'].innerHTML.includes('Empty rule'));
    ed.fns.addRuleOption(10, 1);
    const editorHtml = ed.els['se-group-editor'].innerHTML;
    assert.match(editorHtml, /oninput="updateRuleLabel\(10,1,this\.value\)"/);
    assert.match(editorHtml, /oninput="updateRuleOptionText\(10,1,'o\d+-\d+',this\.value\)"/);
    ed.fns.updateRuleOptionText(10, 1, ed.rule(1).options[1].id, 'Volume');
    assert.ok(ed.els['se-preview-body'].innerHTML.includes('Gap up <span class="se-pv-tag">OR</span> Volume'));
    ed.fns.updateRuleLabel(10, 1, 'Entry trigger');
    assert.ok(ed.els['se-preview-body'].innerHTML.includes('Entry trigger: Gap up'));
});

// ── Phase 5: AI context names the OR option the trade used ──────────────────

test('AI trade context lists the OR option used; nothing extra without OR rules', () => {
    const JAI = fs.readFileSync(path.join(__dirname, '..', 'js', 'widgets', 'journal-ai.js'), 'utf8');
    const names = ['buildTradeContext', 'stripHtml', 'truncate'];
    const NOTES = 'Waited for the pullback to VWAP, entered on the reclaim, held to the 8 EMA and exited on the break. Plan followed. '.repeat(3);
    const run = trade => {
        const scope = new Proxy({ window: { _jnlSelectedTradeId: 't1' }, journalData: { trades: [trade] } }, {
            has: (t, k) => typeof k === 'string',
            get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : k in globalThis ? globalThis[k] : inert),
        });
        return new Function('scope', 'with (scope) { return (function () {\n' + names.map(n => extractFunction(JAI, n)).join('\n') +
            '\nreturn buildTradeContext;\n})(); }')(scope)();
    };
    const score = fns.calculateStrategyScore(strategy(), [1, 3], 50, { selected: { 2: ['o1-2'] } });
    const ctx = run({ id: 't1', symbol: 'AAPL', pnl: 50, setupType: 'Breakout', entryReason: NOTES, strategyScore: score });
    assert.match(ctx, /AAPL \| Win \| P&L/);
    assert.match(ctx, /\nOR Rule Choices: Exit: 8 EMA break\n/);
    // Unanswered or nothing picked: no line
    const none = fns.calculateStrategyScore(strategy(), [1, 3], 50, { selected: { 2: [] } });
    assert.doesNotMatch(run({ id: 't1', pnl: -5, setupType: 'Breakout', entryReason: NOTES, strategyScore: none }), /OR Rule Choices/);
    const plain = fns.calculateStrategyScore(strategy(r => r.splice(1, 1)), [1, 3], 50);
    const ctx2 = run({ id: 't1', pnl: -5, setupType: 'Breakout', entryReason: NOTES, strategyScore: plain });
    assert.match(ctx2, /\| Loss \|/);
    assert.doesNotMatch(ctx2, /OR Rule Choices/);
    // Taken off its strategy: the kept old score isn't in the context
    const off = run({ id: 't1', symbol: 'AAPL', pnl: 50, setupType: '', entryReason: NOTES, strategyScore: score });
    assert.match(off, /Setup: None assigned/);
    assert.doesNotMatch(off, /Strategy Rule Score|OR Rule Choices/);
});
