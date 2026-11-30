// Shared site chrome. The brand name comes from /brand.js, which the sign-in
// page also uses, so it is defined in exactly one place. Edit the links here
// and every page picks them up.
const APP_NAME = (window.APP_BRAND && window.APP_BRAND.name) || 'Agastya';

const NAV_LINKS = [
  { href: '/', label: 'Users' },
  { href: '/volunteers.html', label: 'Volunteer' },
  { href: '/cohort.html', label: 'Cohort' },
  { href: '/batch-distribution.html', label: 'Batch Distribution' },
  { href: '/audits.html', label: 'Audit' },
];

/**
 * The signed-in user, available to any page as `window.currentUser` once
 * `whenSignedIn` resolves. Also holds the CSRF token that state-changing
 * requests must echo back.
 */
window.currentUser = null;
window.csrfToken = null;

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

window.whenSignedIn = fetch('/api/auth/me')
  .then((res) => {
    if (res.status === 401) {
      location.replace('/login.html?next=' + encodeURIComponent(location.pathname));
      return null;
    }
    return res.json();
  })
  .then((body) => {
    if (!body || body.error) return null;
    window.currentUser = body.user;
    window.csrfToken = body.csrfToken;
    renderUserMenu(body.user, body.session);
    return body.user;
  })
  .catch(() => null);

/* ------------------------------------------------------------------ navbar */

(function renderNav() {
  injectMenuStyles();

  const path = location.pathname.replace(/\/index\.html$/, '/') || '/';

  const links = NAV_LINKS.map((link) => {
    const active = link.href === path;
    return `<a class="app-nav-link${active ? ' active' : ''}"`
      + `${active ? ' aria-current="page"' : ''} href="${link.href}">${link.label}</a>`;
  }).join('');

  const navbar = `
    <nav class="app-nav">
      <div class="app-nav-inner">
        <a class="app-brand" href="/">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M2 9.6 12 4l10 5.6" stroke="#60a5fa" stroke-width="1.8"
                  stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M4 10.8V20h16v-9.2" stroke="#93c5fd" stroke-width="1.8"
                  stroke-linecap="round" stroke-linejoin="round"/>
            <rect x="7" y="13" width="4.2" height="3.1" rx=".5" fill="#60a5fa" opacity=".85"/>
            <rect x="12.8" y="13" width="4.2" height="3.1" rx=".5" fill="#60a5fa" opacity=".5"/>
          </svg>
          <span>${escapeHtml(APP_NAME)}</span>
        </a>

        <div class="app-nav-links">${links}</div>

        <div class="app-user" id="userMenu"></div>
      </div>
    </nav>`;

  const mount = document.getElementById('nav');
  if (mount) mount.outerHTML = navbar;

  const page = document.body.dataset.page;
  document.title = page ? `${page} \u00b7 ${APP_NAME}` : APP_NAME;
})();

/* --------------------------------------------------------------- user menu */

/** Up to two initials, used for the avatar. */
function initialsOf(user) {
  const source = (user.name || user.email || '?').trim();
  const words = source.split(/[\s.@_-]+/).filter(Boolean);
  const letters = words.length >= 2
    ? words[0][0] + words[1][0]
    : source.slice(0, 2);
  return letters.toUpperCase();
}

/** Stable avatar colour per account, so it is recognisable between visits. */
function avatarTone(user) {
  const tones = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#c2410c', '#be185d', '#4f46e5'];
  const seed = Number(user.id) || String(user.name || '').length;
  return tones[Math.abs(seed) % tones.length];
}

function formatWhen(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

function renderUserMenu(user, session) {
  const slot = document.getElementById('userMenu');
  if (!slot || !user) return;

  const tone = avatarTone(user);
  const name = user.name || user.email || `User ${user.id}`;

  // Rows shown inside the dropdown, skipping anything the record lacks.
  const facts = [
    ['Account ID', user.id],
    ['Role', user.role],
    ['Region', user.region],
    ['Area', user.area],
    ['Signed in', formatWhen(session && session.createdAt)],
  ].filter(([, value]) => value !== null && value !== undefined && value !== '');

  const ambiguity = user.ambiguousEmail
    ? `<div class="app-menu-warn">
         This email matches ${user.matchedRowCount} active accounts.
         You are signed in as the lowest ID.
       </div>`
    : '';

  slot.innerHTML = `
    <button class="app-user-btn" id="userMenuBtn" aria-haspopup="menu" aria-expanded="false">
      <span class="app-avatar" style="background:${tone}">${escapeHtml(initialsOf(user))}</span>
      <span class="app-user-text">
        <span class="app-user-name">${escapeHtml(name)}</span>
        <span class="app-user-role">${escapeHtml(user.role || 'No role')}</span>
      </span>
      <svg class="app-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2.2"
              stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>

    <div class="app-menu" id="userMenuPanel" role="menu" hidden>
      <div class="app-menu-head">
        <span class="app-avatar lg" style="background:${tone}">${escapeHtml(initialsOf(user))}</span>
        <div class="app-menu-id">
          <div class="app-menu-name">${escapeHtml(name)}</div>
          <div class="app-menu-mail">${escapeHtml(user.email || 'No email on record')}</div>
        </div>
      </div>

      ${ambiguity}

      <dl class="app-menu-facts">
        ${facts.map(([label, value]) => `
          <dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`).join('')}
      </dl>

      <button class="app-signout" id="signOut" role="menuitem">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M15 17l5-5-5-5M20 12H9M12 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h6"
                stroke="currentColor" stroke-width="2"
                stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        Sign out
      </button>
    </div>`;

  wireMenu();
}

/** Open/close behaviour. Written here so no Bootstrap JS is required. */
function wireMenu() {
  const button = document.getElementById('userMenuBtn');
  const panel = document.getElementById('userMenuPanel');
  if (!button || !panel) return;

  const close = () => {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  const open = () => {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  };

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    panel.hidden ? open() : close();
  });

  // Clicking anywhere else, or pressing Escape, dismisses the menu.
  document.addEventListener('click', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && e.target !== button) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) { close(); button.focus(); }
  });

  document.getElementById('signOut').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Signing out...';
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': window.csrfToken || '' },
      });
    } finally {
      location.replace('/login.html');
    }
  });
}

/* ------------------------------------------------------------------ styles */

function injectMenuStyles() {
  if (document.getElementById('appNavStyles')) return;
  const style = document.createElement('style');
  style.id = 'appNavStyles';
  style.textContent = `
    .app-nav { background: #0f1729; color: #e8eefb; }
    .app-nav-inner {
      max-width: 1500px; margin: 0 auto; padding: .55rem 1.5rem;
      display: flex; align-items: center; gap: 1.25rem;
    }
    .app-brand {
      display: inline-flex; align-items: center; gap: .5rem;
      color: #fff; font-weight: 640; font-size: 1rem;
      text-decoration: none; letter-spacing: -.01em; white-space: nowrap;
    }
    .app-brand:hover { color: #fff; }

    .app-nav-links { display: flex; align-items: center; gap: .25rem; margin-left: .5rem; }
    .app-nav-link {
      color: #a9bddd; text-decoration: none; font-size: .875rem; font-weight: 500;
      padding: .4rem .7rem; border-radius: .4rem; white-space: nowrap;
    }
    .app-nav-link:hover { color: #fff; background: rgba(255,255,255,.07); }
    .app-nav-link.active { color: #fff; background: rgba(96,165,250,.16); font-weight: 600; }

    .app-user { position: relative; margin-left: auto; }

    .app-user-btn {
      display: flex; align-items: center; gap: .55rem;
      background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.1);
      border-radius: 999px; padding: .25rem .6rem .25rem .3rem;
      color: #e8eefb; cursor: pointer; max-width: 15rem;
    }
    .app-user-btn:hover { background: rgba(255,255,255,.12); border-color: rgba(255,255,255,.2); }
    .app-user-btn[aria-expanded="true"] { background: rgba(255,255,255,.14); }

    .app-avatar {
      flex: none; width: 28px; height: 28px; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: .7rem; font-weight: 650; color: #fff; letter-spacing: .02em;
    }
    .app-avatar.lg { width: 40px; height: 40px; font-size: .9rem; }

    .app-user-text {
      display: flex; flex-direction: column; align-items: flex-start;
      line-height: 1.15; min-width: 0;
    }
    .app-user-name {
      font-size: .82rem; font-weight: 550; color: #fff;
      max-width: 9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .app-user-role {
      font-size: .68rem; color: #93a9ce; text-transform: uppercase; letter-spacing: .04em;
    }
    .app-caret { color: #93a9ce; flex: none; }

    .app-menu {
      position: absolute; right: 0; top: calc(100% + .5rem); z-index: 1050;
      width: 18rem; background: #fff; color: #101828;
      border: 1px solid #e4e7ec; border-radius: .6rem;
      box-shadow: 0 12px 28px rgba(16,24,40,.16);
      overflow: hidden;
    }
    .app-menu-head {
      display: flex; align-items: center; gap: .65rem;
      padding: .85rem; border-bottom: 1px solid #f0f2f5; background: #fbfcfd;
    }
    .app-menu-id { min-width: 0; }
    .app-menu-name { font-weight: 600; font-size: .9rem; }
    .app-menu-mail {
      font-size: .78rem; color: #667085;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }

    .app-menu-warn {
      margin: 0; padding: .55rem .85rem; font-size: .73rem;
      background: #fffaeb; color: #b54708; border-bottom: 1px solid #fedf89;
    }

    .app-menu-facts {
      display: grid; grid-template-columns: auto 1fr; gap: .4rem .75rem;
      margin: 0; padding: .8rem .85rem; font-size: .8rem;
    }
    .app-menu-facts dt { color: #667085; font-weight: 500; white-space: nowrap; }
    .app-menu-facts dd {
      margin: 0; text-align: right; font-weight: 500;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }

    .app-signout {
      width: 100%; display: flex; align-items: center; justify-content: center; gap: .45rem;
      padding: .65rem; font-size: .85rem; font-weight: 550;
      background: #fff; color: #b42318; border: 0; border-top: 1px solid #f0f2f5;
      cursor: pointer;
    }
    .app-signout:hover { background: #fef3f2; }
    .app-signout:disabled { opacity: .6; cursor: default; }

    @media (max-width: 720px) {
      .app-nav-inner { padding: .5rem .9rem; gap: .5rem; }
      .app-nav-links { margin-left: 0; }
      .app-user-text { display: none; }
      .app-menu { width: 16rem; }
    }
  `;
  document.head.appendChild(style);
}
