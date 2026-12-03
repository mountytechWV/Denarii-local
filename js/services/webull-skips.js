// Webull skipped-orders alert: a banner above every page, a badge on the
// Dashboard nav item, and a Review window with Ignore per order.
//
// Records live in journalData.webullSkipped (see webull-sync.js "Skipped
// orders"): applyBatch adds them in the same save as the trades and removes
// them once a later sync imports the order. This file only reads them, and
// Ignore goes through WebullSync.ignoreSkip. No network calls; the linked
// journals come from denariiWebull.status() (local database).
//
// The pure helpers (reasonText, describe, bannerText, accountLabel,
// fillTimeET) have no browser dependencies and are exported for Node tests.
(function (root) {
    'use strict';

    // Engine reason codes (applyFills) in plain words. A CANCELLED order that
    // partly filled is imported, so it is never a skip.
    const REASON_TEXT = Object.freeze({
        'skipped: opened before start date': 'It closes a position opened before this account\'s import start date.',
        'skipped: opposite position open': 'Denarii has the opposite position open for this contract.',
        'skipped: short while long open': 'Denarii has a long position open, so this short wasn\'t opened.',
        'skipped: unknown position intent': 'Webull didn\'t say whether this opens or closes a position.',
        'skipped: unknown side': 'Webull didn\'t say whether this was a buy or a sell.',
        'skipped: multi-leg order': 'Multi-leg option orders aren\'t imported yet.',
        'skipped: nonstandard multiplier': 'The option contract isn\'t the standard 100 shares.',
        'skipped: unreadable option contract': 'The option contract details couldn\'t be read.',
        'skipped: missing symbol': 'Webull sent the order without a symbol.',
    });
    const UNLINKED = 'Removed Webull link';
    const IGNORE_CONFIRM = 'Ignore this order? It won\'t alert again. Your trades stay as they are, and a later sync can still import it.';

    function reasonText(reason) {
        const r = String(reason || '');
        if (REASON_TEXT[r]) return REASON_TEXT[r];
        const m = /^skipped: status (.+)$/.exec(r);
        if (m) return 'Webull reported the order as ' + m[1] + '.';
        return r.replace(/^skipped:\s*/, '') || 'Unknown reason.';
    }

    function etParts(iso, opts) {
        const ms = Date.parse(iso || '');
        if (!Number.isFinite(ms)) return null;
        return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'America/New_York' }, opts)).format(new Date(ms));
    }

    // "7/1/2026, 10:00:05 AM ET"; '' when unknown.
    function fillTimeET(iso) {
        const s = etParts(iso, { year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', second: '2-digit' });
        return s ? s + ' ET' : '';
    }

    function num(v) {
        const n = Number(v);
        return Number.isFinite(n) ? String(Math.round(n * 1e4) / 1e4) : '';
    }

    function sideWord(d) {
        const intent = String(d.positionIntent || '');
        if (intent) return intent.startsWith('BUY') ? 'buy' : 'sell';
        return String(d.side || '').toLowerCase() || 'order';
    }

    // "AAA $50C" for an option, "AAA" for a stock.
    function contractLabel(d) {
        const sym = String(d.symbol || '?');
        if (d.assetType !== 'option') return sym;
        const t = String(d.optionType || '').toUpperCase();
        const strike = d.strike != null && Number(d.strike) > 0 ? '$' + num(d.strike) : '';
        return (sym + ' ' + strike + (t === 'CALL' ? 'C' : t === 'PUT' ? 'P' : '')).trim();
    }

    // "AAA $50C sell 2 @ 1.5 on 7/1" from a record's details.
    function describe(row) {
        const d = (row && row.details) || {};
        const qty = num(Number(d.skippedQty) > 0 ? d.skippedQty : d.filledQty);
        const price = d.price != null ? num(d.price) : '';
        const day = etParts(d.filledAt, { month: 'numeric', day: 'numeric' });
        return contractLabel(d) + ' ' + sideWord(d) + (qty ? ' ' + qty : '') + (price ? ' @ ' + price : '') + (day ? ' on ' + day : '');
    }

    // Banner lines for the open records. [] → no banner.
    function bannerText(rows) {
        const n = Array.isArray(rows) ? rows.length : 0;
        if (n === 1) return ['1 Webull order wasn\'t imported: ' + describe(rows[0]) + '. This trade may show the wrong qty or P&L.'];
        if (n > 1) return [n + ' Webull orders weren\'t imported. These trades may show the wrong qty or P&L.'];
        return [];
    }

    // Broker account name while the journal is still linked to Webull,
    // otherwise "Removed Webull link". linkedIds: null when unknown.
    function accountLabel(journalId, accounts, linkedIds) {
        const id = String(journalId);
        if (linkedIds && !linkedIds.has(id)) return UNLINKED;
        const a = (Array.isArray(accounts) ? accounts : []).find(x => x && String(x.id) === id);
        if (!a) return UNLINKED;
        return a.displayName || a.name || id;
    }

    // ── Browser part ────────────────────────────────────────────────────

    // linked: journal ids linked to Webull (null until status() answers).
    const state = { linked: null, busy: false, gen: 0 };

    function data() {
        return typeof journalData !== 'undefined' && journalData ? journalData : null;
    }

    function accounts() {
        const d = data();
        return d && Array.isArray(d.brokerAccounts) ? d.brokerAccounts : [];
    }

    // Open records of journals that still exist. Never throws.
    function rows(journalId) {
        try {
            const ws = root.WebullSync;
            const d = data();
            if (!d || !ws || typeof ws.openSkips !== 'function') return [];
            const ids = new Set(accounts().map(a => a && String(a.id)));
            return ws.openSkips(d).filter(r => ids.has(String(r.journalId)) && (journalId == null || r.journalId === journalId));
        } catch (e) { return []; }
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function render() {
        if (typeof document === 'undefined') return;
        const open = rows();
        const lines = bannerText(open);
        const banner = document.getElementById('wb-skip-banner');
        const text = document.getElementById('wb-skip-banner-text');
        if (banner && text) {
            text.innerHTML = lines.map(l => '<div>' + esc(l) + '</div>').join('');
            banner.hidden = !lines.length;
        }
        const badge = document.getElementById('wb-skip-badge');
        if (badge) {
            const n = open.length;
            badge.textContent = n > 9 ? '9+' : String(n);
            badge.hidden = !n;
            badge.title = n ? n + (n === 1 ? ' Webull order wasn\'t imported' : ' Webull orders weren\'t imported') : '';
        }
        const modal = document.getElementById('wb-skip-modal');
        if (modal && modal.classList.contains('active')) renderList();
    }

    // Which journals are still linked (local status, no Webull call).
    async function loadLinked() {
        const gen = ++state.gen;
        let linked = null;
        try {
            const wb = root.denariiWebull;
            const s = wb && typeof wb.status === 'function' ? await wb.status() : null;
            if (s && Array.isArray(s.links)) linked = new Set(s.links.filter(l => l && l.journalId).map(l => String(l.journalId)));
        } catch (e) { linked = null; }
        if (gen !== state.gen) return;
        state.linked = linked;
        render();
    }

    // Called once after unlock (Denarii.js), not awaited.
    function start() {
        state.linked = null;
        state.busy = false;
        render();
        return loadLinked();
    }

    function setError(msg) {
        const el = typeof document !== 'undefined' ? document.getElementById('wb-skip-error') : null;
        if (!el) return;
        el.textContent = msg || '';
        el.hidden = !msg;
    }

    function renderList() {
        const list = document.getElementById('wb-skip-list');
        if (!list) return;
        const open = rows();
        if (!open.length) {
            list.innerHTML = '<p class="wb-skip-empty">No skipped orders need review.</p>';
            return;
        }
        const accts = accounts();
        const busy = state.busy ? ' disabled' : '';
        list.innerHTML = open.map((r, i) => {
            const d = r.details || {};
            const contract = d.assetType === 'option' ? (d.contractName || contractLabel(d)) : (d.symbol || '');
            const qty = num(Number(d.skippedQty) > 0 ? d.skippedQty : d.filledQty);
            const filled = num(d.filledQty);
            const qtyText = filled && qty !== filled ? qty + ' of ' + filled : qty;
            const field = (label, value) => '<div><dt>' + label + '</dt><dd>' + esc(value || '—') + '</dd></div>';
            return '<div class="wb-skip-row">' +
                '<div class="wb-skip-row-head"><strong>' + esc(describe(r)) + '</strong>' +
                '<button type="button" class="btn btn-secondary btn-small" data-wb-skip-ignore="' + i + '"' + busy + '>Ignore</button></div>' +
                '<dl class="wb-skip-fields">' +
                    field('Symbol', d.symbol) + field('Contract', contract) + field('Side', d.positionIntent || d.side) +
                    field('Qty', qtyText) + field('Price', d.price != null ? num(d.price) : '') +
                    field('Filled', fillTimeET(d.filledAt)) + field('Account', accountLabel(r.journalId, accts, state.linked)) +
                '</dl>' +
                '<p class="wb-skip-reason">' + esc(reasonText(r.reason)) + '</p>' +
            '</div>';
        }).join('');
        list.querySelectorAll('[data-wb-skip-ignore]').forEach(b => {
            b.addEventListener('click', () => ignore(open[Number(b.getAttribute('data-wb-skip-ignore'))]));
        });
    }

    // Ignore one record ({ journalId, orderId }). Also used by the Broker
    // Accounts list. → { ok, error }, or null when cancelled.
    async function ignore(row) {
        if (!row || state.busy) return null;
        if (typeof confirm === 'function' && !confirm(IGNORE_CONFIRM)) return null;
        const ws = root.WebullSync;
        if (!ws || typeof ws.ignoreSkip !== 'function') {
            const res = { ok: false, error: 'Ignore isn\'t available right now. Reload Denarii and try again.' };
            setError(res.error);
            return res;
        }
        setError(null);
        state.busy = true;
        render();
        let res;
        try { res = await ws.ignoreSkip(row.journalId, row.orderId); } catch (e) { res = { ok: false, error: e.message || String(e) }; }
        state.busy = false;
        if (!res || !res.ok) setError('Couldn\'t ignore this order: ' + ((res && res.error) || 'unknown error'));
        render();
        return res;
    }

    function openReview() {
        if (typeof document === 'undefined') return;
        setError(null);
        renderList();
        if (typeof openModal === 'function') openModal('wb-skip-modal');
        loadLinked();
    }

    const api = {
        reasonText, describe, bannerText, accountLabel, fillTimeET, REASON_TEXT, UNLINKED,
        start, render, rows, ignore, openReview,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.WebullSkips = api;
})(typeof window !== 'undefined' ? window : globalThis);
