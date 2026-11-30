// Premium on the desktop, used by both windows: the plan dialog, why a paused
// project won't start, the "pick your projects" dialog when the trial ends,
// and the locks drawn over Premium features. Rules: core/plan.js.
//
// Premium can't be bought here yet: it's bought once, for life, in the phone
// app, and comes to this computer with the account (Cloud sync).
import { escapeHtml, fmtHM } from './format.js';
import { FEATURES, FREE_PROJECTS, activateProject, chooseActiveProjects, takesSlot } from './plan.js';

const ONE_TIME = 'One payment, yours for good: no subscription. It unlocks every device signed in to your account.';
const WHERE = 'Get it in the TimeTrack app on your phone: Settings → TimeTrack Premium.';

/** A dialog built once per window and reused. */
function dialogOnce(cls) {
  let d = document.querySelector(`dialog.${cls}`);
  if (!d) {
    d = document.createElement('dialog');
    d.className = `dialog premium-dialog ${cls}`;
    document.body.append(d);
  }
  return d;
}

/** "PRO", next to a locked control. */
export const proBadge = () => '<span class="pro-badge" aria-label="Premium">PRO</span>';

/** A lock card in place of a Premium feature. Its button opens the plan dialog (wire with onLockClick). */
export function lockedHtml(feature) {
  return `<div class="locked-card">
    <div class="locked-title">🔒 ${escapeHtml(FEATURES[feature] || 'This')} is part of Premium</div>
    <div class="locked-hint">${escapeHtml(ONE_TIME)}</div>
    <button type="button" class="btn-primary" data-premium="${escapeHtml(feature)}">See Premium</button>
  </div>`;
}

/** Opens the plan dialog from any [data-premium] button inside `host`. */
export function onLockClick(host, getPlan) {
  host.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-premium]');
    if (btn) openPremium(getPlan(), btn.dataset.premium || null);
  });
}

function statusLine(plan) {
  if (plan.tier === 'premium') return '<b class="plan-on">Premium</b> · yours for good.';
  if (plan.tier === 'trial') {
    return `<b class="plan-on">Free trial</b> · ${plan.trialDaysLeft} day${plan.trialDaysLeft === 1 ? '' : 's'} left with everything unlocked.`;
  }
  const paused = plan.paused.length ? ` ${plan.paused.length} project${plan.paused.length === 1 ? ' is' : 's are'} locked.` : '';
  return `<b>Free plan</b> · up to ${FREE_PROJECTS} projects with the timer.${paused}`;
}

/** The plan: where you stand, what Premium adds, and where to get it. `feature`: what was tapped, if anything. */
export function openPremium(plan, feature = null) {
  const d = dialogOnce('plan-dialog');
  const rows = [
    ['Timer, history and Cloud sync', '✓', '✓'],
    ['Projects with the timer', String(FREE_PROJECTS), 'Unlimited'],
    ['Stats: today and 7 days', '✓', '✓'],
    ...Object.entries(FEATURES).filter(([k]) => k !== 'projects').map(([, label]) => [label, '—', '✓']),
  ];
  d.innerHTML = `
    <form method="dialog">
      <div class="premium-hero"><span class="premium-mark">✦</span><h2>TimeTrack Premium</h2></div>
      ${feature && FEATURES[feature] ? `<p class="premium-why">${escapeHtml(FEATURES[feature])} is part of Premium.</p>` : ''}
      <p class="plan-status">${statusLine(plan)}</p>
      <table class="plan-table">
        <thead><tr><th></th><th>Free</th><th>Premium</th></tr></thead>
        <tbody>${rows.map(([l, f, p]) => `<tr><td>${escapeHtml(l)}</td><td>${f}</td><td class="plan-on">${p}</td></tr>`).join('')}</tbody>
      </table>
      ${plan.tier === 'premium' ? '' : `
        <div class="premium-offer compact">
          <div class="premium-ribbon">ONE PAYMENT · YOURS FOR GOOD</div>
          <p>${escapeHtml(WHERE)}</p>
          <p class="field-hint">${escapeHtml(ONE_TIME)}</p>
          ${plan.signedIn ? '' : '<p class="field-hint">Bought it already? Sign in to Cloud sync with the same account (Settings ☰ → Cloud sync).</p>'}
        </div>`}
      <div class="dialog-actions"><button type="submit" class="btn-secondary">Close</button></div>
    </form>`;
  d.showModal();
}

/**
 * Why the timer won't start on a locked (paused) project, with the ways out: take a
 * free slot, or Premium. `after` runs once a slot was taken.
 */
export function explainPaused(plan, p, after = () => {}) {
  const d = dialogOnce('paused-dialog');
  const free = plan.freeSlots > 0;
  d.innerHTML = `
    <form method="dialog">
      <h2>🔒 ${escapeHtml(p.name)} is locked</h2>
      <p class="end-intro">${free
        ? `On the free plan the timer runs on ${FREE_PROJECTS} of your projects, and you have a free slot. Use it for this one?`
        : `On the free plan the timer runs on ${FREE_PROJECTS} of your projects. End one of them to free its slot, or get Premium to track all of them.`}</p>
      <p class="field-hint">Its hours and history are all still here.</p>
      <div class="dialog-actions">
        <button type="button" class="btn-secondary" data-close>Cancel</button>
        ${free
          ? '<button type="button" class="btn-primary" data-use>Use this project</button>'
          : '<button type="button" class="btn-primary" data-see>See Premium</button>'}
      </div>
    </form>`;
  d.querySelector('[data-close]').onclick = () => d.close();
  const see = d.querySelector('[data-see]');
  if (see) see.onclick = () => { d.close(); openPremium(plan, 'projects'); };
  const use = d.querySelector('[data-use]');
  if (use) {
    use.onclick = async () => {
      use.disabled = true;
      try {
        await activateProject(plan, p.id);
        d.close();
        after();
      } catch (err) {
        alert(String(err));
        use.disabled = false;
      }
    };
  }
  d.showModal();
}

/**
 * When the trial is over with more projects of your own than the free plan
 * keeps: Premium first, or pick the FREE_PROJECTS that keep the timer.
 * `projects`: your active ones. `after` runs once chosen.
 */
export function openChooseProjects(plan, projects, after = () => {}) {
  const d = dialogOnce('choose-dialog');
  const owned = projects.filter(takesSlot);
  const picked = new Set(plan.active);
  const total = owned.length;

  function draw() {
    const pausing = total - picked.size;
    d.innerHTML = `
      <form method="dialog">
        <div class="choose-hero">
          <div class="choose-icon">⏳</div>
          <h2>Oops! Your trial is over</h2>
          <p>Don't worry, nothing is lost: your projects, hours and history are all here.
             Pick the ${FREE_PROJECTS} projects you want to keep tracking, or keep all of them with Premium.</p>
        </div>
        <div class="premium-offer">
          <div class="premium-ribbon">ONE PAYMENT · YOURS FOR GOOD</div>
          <div class="offer-title">Keep all ${total} projects going with Premium</div>
          <ul class="offer-perks">
            <li>✓ Unlimited projects, all with the timer</li>
            <li>✓ Stats over 30 days and 12 weeks, active hours</li>
            <li>✓ Progress reports and your organization's dashboard</li>
            <li>✓ On your phone and this computer, for life</li>
          </ul>
          <p class="offer-where">${escapeHtml(WHERE)}</p>
        </div>
        <div class="or-row"><span></span>or keep going free<span></span></div>
        <div class="pick-head"><b>Pick ${FREE_PROJECTS} to keep free</b><span>${picked.size}/${FREE_PROJECTS}</span></div>
        <div class="pick-list">${owned.map((p) => {
          const on = picked.has(p.id);
          const full = !on && picked.size >= FREE_PROJECTS;
          return `<label class="pick-row${on ? ' on' : ''}${full ? ' full' : ''}">
            <input type="checkbox" data-id="${escapeHtml(p.id)}" ${on ? 'checked' : ''} ${full ? 'disabled' : ''} />
            <span class="pick-name">${escapeHtml(p.name)}</span>
            <span class="pick-meta">${on ? fmtHM(p.total_seconds) : '🔒 Locked'}</span>
          </label>`;
        }).join('')}</div>
        ${pausing > 0 ? `<p class="pick-warn">${pausing} project${pausing === 1 ? '' : 's'} will be locked (${pausing === 1 ? 'its' : 'their'} hours are kept).</p>` : ''}
        <div class="dialog-actions">
          <button type="button" class="btn-secondary" data-later>Later</button>
          <button type="button" class="btn-ghost" data-keep ${picked.size ? '' : 'disabled'}>Keep ${picked.size === 1 ? 'this one' : `these ${picked.size}`} free</button>
        </div>
      </form>`;
    d.querySelectorAll('input[data-id]').forEach((box) => {
      box.onchange = () => {
        if (box.checked) picked.add(box.dataset.id); else picked.delete(box.dataset.id);
        draw();
      };
    });
    d.querySelector('[data-later]').onclick = () => d.close();
    d.querySelector('[data-keep]').onclick = async (e) => {
      e.target.disabled = true;
      try {
        await chooseActiveProjects(owned.filter((p) => picked.has(p.id)).map((p) => p.id));
        d.close();
        after();
      } catch (err) {
        alert(String(err));
        e.target.disabled = false;
      }
    };
  }
  draw();
  if (!d.open) d.showModal();
}
