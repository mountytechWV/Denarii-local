const THEMES = [
    { key: 'denarii-forged', label: 'Denarii Forged' },
    { key: 'soft-dark',      label: 'Soft Dark'      },
    { key: 'harbor-light',   label: 'Harbor Light'   },
    { key: 'sage-journal',   label: 'Sage Journal'   },
    { key: 'dawn-ember',     label: 'Dawn Ember'     },
    { key: 'warm-midnight',  label: 'Warm Midnight'  },
    { key: 'blush-power',    label: 'Blush Power'    }
];

function initTheme() {
    let saved = localStorage.getItem('denarii-theme') || 'denarii-forged';
    // Remap removed Light Mode to Harbor Light
    if (saved === 'light') { saved = 'harbor-light'; localStorage.setItem('denarii-theme', saved); }
    applyTheme(saved, false);
}

function applyTheme(key, save) {
    document.documentElement.setAttribute('data-theme', key);
    if (save) localStorage.setItem('denarii-theme', key);
    const t = THEMES.find(t => t.key === key) || THEMES[0];
    const lbl = document.getElementById('theme-label');
    if (lbl) lbl.textContent = t.label;
    // Update popup theme label
    const popupLbl = document.getElementById('popup-theme-label');
    if (popupLbl) popupLbl.textContent = t.label;
    // Update theme submenu active states
    document.querySelectorAll('.theme-option').forEach(btn => {
        btn.classList.toggle('active-theme', btn.getAttribute('data-theme-key') === key);
    });
}

function toggleThemeSubmenu() {
    document.getElementById('theme-submenu').classList.toggle('active');
}

function selectThemeFromPopup(key) {
    applyTheme(key, true);
    try {
        const uid = window._denariiSupabaseUid;
        if (!uid) return;
        localStorage.setItem('denarii-theme-pending', uid);
        localStorage.setItem('denarii-theme-owner', uid);
        _saveAccountTheme(uid, key);
    } catch (e) {
        console.warn('[Denarii] Theme account save skipped:', e.message || e);
    }
}

// ── Account theme sync ───────────────────────────────────────────
// localStorage stays the working copy; the account copy (user_meta row
// 'themePref') follows the user between browsers. Failures only log.
//   denarii-theme-pending: uid whose pick has not reached the account yet
//   denarii-theme-owner:   uid the localStorage theme belongs to
var _THEME_SYNC_TIMEOUT_MS = 1500;

function isKnownTheme(key) {
    return THEMES.some(t => t.key === key);
}

// read: { ok, theme } from _fetchAccountTheme, or null when not read.
// Returns what to do: apply (theme key), store (keep it in localStorage),
// save (theme key to send to the account).
function resolveSignInTheme(uid, read, local, owner, pending) {
    const localKnown = isKnownTheme(local);
    if (pending === uid && localKnown) return { save: local };
    // A failed read is not "no account theme": change nothing.
    if (!read || !read.ok) return {};
    if (read.theme !== null && read.theme !== undefined) {
        if (isKnownTheme(read.theme)) return { apply: read.theme, store: true };
        return { apply: 'denarii-forged' };
    }
    if (localKnown && (!owner || owner === uid)) return { save: local };
    return { apply: 'denarii-forged' };
}

async function syncThemeOnSignIn(auth) {
    const uid = auth && auth.supabaseUid;
    if (!uid) return;
    let timer = null;
    try {
        const local = localStorage.getItem('denarii-theme');
        const owner = localStorage.getItem('denarii-theme-owner');
        const pending = localStorage.getItem('denarii-theme-pending');
        let read = null;
        // A pick still waiting to be saved is sent as is, so no read is needed.
        if (!(pending === uid && isKnownTheme(local))) {
            read = await Promise.race([
                _fetchAccountTheme(uid),
                new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false }), _THEME_SYNC_TIMEOUT_MS); })
            ]);
        }
        const action = resolveSignInTheme(uid, read, local, owner, pending);
        if (action.apply) {
            applyTheme(action.apply, !!action.store);
            if (action.store) {
                localStorage.setItem('denarii-theme-owner', uid);
                localStorage.removeItem('denarii-theme-pending');
            }
        }
        if (action.save) {
            localStorage.setItem('denarii-theme-owner', uid);
            _saveAccountTheme(uid, action.save);
        }
    } catch (e) {
        console.warn('[Denarii] Theme sign-in sync skipped:', e.message || e);
    } finally {
        clearTimeout(timer);
    }
}

// ── Colorblind-friendly colors ───────────────────────────────────
// data-cvd="on" on <html> swaps profit/loss to blue/orange in every theme
// (css/denarii-ds.css). Off removes the attribute, so nothing changes.
// Kept in localStorage only (never synced, never in the journal or SQLite);
// it never reads or writes the theme.
//   denarii-cvd:       'on' | 'off'
//   denarii-cvd-owner: local account id the choice belongs to
function isCvdValue(v) {
    return v === 'on' || v === 'off';
}

function initCvd() {
    applyCvd(localStorage.getItem('denarii-cvd') === 'on', false);
}

function applyCvd(on, save) {
    if (on) document.documentElement.setAttribute('data-cvd', 'on');
    else document.documentElement.removeAttribute('data-cvd');
    if (save) localStorage.setItem('denarii-cvd', on ? 'on' : 'off');
    const sw = document.getElementById('cvd-switch');
    if (sw) sw.setAttribute('aria-checked', on ? 'true' : 'false');
}

function _currentCvdAccountId() {
    return typeof currentAccountId !== 'undefined' && currentAccountId ? String(currentAccountId) : null;
}

function toggleCvdFromPopup() {
    const on = document.documentElement.getAttribute('data-cvd') !== 'on';
    applyCvd(on, true);
    try {
        const id = _currentCvdAccountId();
        if (id) localStorage.setItem('denarii-cvd-owner', id);
    } catch (e) {
        console.warn('[Denarii] Colorblind setting owner skipped:', e.message || e);
    }
    _redrawOpenPageForCvd();
}

// Charts read their colors when drawn, so the open page is redrawn with its
// existing render function. Pages without one update on the next visit.
function _redrawOpenPageForCvd() {
    try {
        const tab = document.querySelector('.tab-content.active');
        const render = tab && {
            'dashboard':   'updateDashboard',
            'snapshot':    'renderSnapshot',
            'perf-trends': 'renderTrends',
            'setups':      'renderSetups',
            'timing':      'renderTiming',
            'symbols':     'renderSymbols',
            'risk':        'renderRisk',
            'discipline':  'renderDisc'
        }[tab.id];
        if (render && typeof window[render] === 'function') window[render]();
    } catch (e) {
        console.warn('[Denarii] Redraw after colorblind switch skipped:', e.message || e);
    }
}

// Which value a local account sees after sign-in. The stored choice belongs
// to its owner; another account sees it off and the stored value is left alone.
function resolveSignInCvd(id, local, owner) {
    if (!isCvdValue(local)) return 'off';
    if (owner && owner !== id) return 'off';
    return local;
}

// Local only: no account read or save. Called from unlockApp before the app shows.
function applyCvdOnSignIn(auth) {
    try {
        const id = auth && auth.id ? String(auth.id) : null;
        const local = localStorage.getItem('denarii-cvd');
        const owner = localStorage.getItem('denarii-cvd-owner');
        applyCvd(resolveSignInCvd(id, local, owner) === 'on', false);
        // First sign-in after turning it on with no owner recorded: claim it.
        if (id && !owner && isCvdValue(local)) localStorage.setItem('denarii-cvd-owner', id);
    } catch (e) {
        console.warn('[Denarii] Colorblind setting sign-in skipped:', e.message || e);
    }
}
