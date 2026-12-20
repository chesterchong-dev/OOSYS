/* Shipdeck UI: routing, views, modals, drag and drop. Depends on store.js. */
{
  const S = Store;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const VIEWS = ['dashboard', 'board', 'backlog', 'issues', 'roadmap', 'team'];
  const main = $('#main'), modalRoot = $('#modal-root'), toastEl = $('#toast');
  const ui = { q: '', who: new Set(), type: '', status: '', prio: '', assignee: '', sort: { k: 'updated', dir: -1 }, modal: null, tab: 'comments' };

  /* ---------- small helpers ---------- */
  const view = () => { const h = location.hash.slice(1); return VIEWS.includes(h) ? h : 'dashboard'; };
  const opts = (list, v, blank) => (blank != null ? `<option value="">${esc(blank)}</option>` : '') + list.map(([k, l]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const initials = n => String(n || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const av = (id, cls = '') => {
    const m = S.member(id);
    return m ? `<span class="av ${cls}" style="background:${esc(m.color)}" title="${esc(m.name)}">${esc(initials(m.name))}</span>`
      : `<span class="av none ${cls}" title="Unassigned">?</span>`;
  };
  const fmtDate = s => { if (!s) return ''; const d = S.parse(s); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
  const rel = iso => {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    if (s < 86400 * 7) return Math.floor(s / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const ICONS = {
    story: '<svg class="ti" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="var(--slate)"/><path d="M5 4h6v8l-3-2-3 2z" fill="#fff"/></svg>',
    bug: '<svg class="ti" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="var(--red)"/><circle cx="8" cy="8" r="3" fill="#fff"/></svg>',
    task: '<svg class="ti" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="var(--mute)"/><path d="M4.5 8.2l2.3 2.3 4.7-4.8" stroke="#fff" stroke-width="2" fill="none"/></svg>',
    epic: '<svg class="ti" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="var(--ink)"/><path d="M9 3L5 9h3l-1 4 4-6H8z" fill="var(--bg)"/></svg>'
  };
  const PRIO = {
    urgent: '<svg class="ti" viewBox="0 0 16 16" fill="none" stroke="var(--red)" stroke-width="2"><path d="M3 9l5-4 5 4M3 13l5-4 5 4"/></svg>',
    high: '<svg class="ti" viewBox="0 0 16 16" fill="none" stroke="var(--red)" stroke-width="2"><path d="M3 11l5-4 5 4"/></svg>',
    medium: '<svg class="ti" viewBox="0 0 16 16" fill="none" stroke="var(--slate)" stroke-width="2"><path d="M3 6h10M3 10h10"/></svg>',
    low: '<svg class="ti" viewBox="0 0 16 16" fill="none" stroke="var(--mute)" stroke-width="2"><path d="M3 6l5 4 5-4"/></svg>'
  };
  const typeIcon = t => `<span title="${esc(S.label(S.TYPES, t))}">${ICONS[t] || ICONS.task}</span>`;
  const prioIcon = p => `<span title="${esc(S.label(S.PRIORITIES, p))} priority">${PRIO[p] || ''}</span>`;
  const statusChip = s => `<span class="chip st st-${esc(s)}">${esc(S.label(S.STATUSES, s))}</span>`;
  const ptsPill = p => p == null || p === '' ? '' : `<span class="pts" title="Story points">${esc(p)}</span>`;
  const epicTag = id => { const e = id && S.issue(id); return e ? `<span class="epic-tag" title="Epic">${esc(e.title)}</span>` : ''; };
  const memberOpts = (v, blank = 'Unassigned') => opts(S.state.members.map(m => [m.id, m.name]), v, blank);
  const epicOpts = (v, pid) => opts(S.issues(pid).filter(i => i.type === 'epic').map(e => [e.id, e.title]), v, 'None');
  const sprintOpts = (v, pid) => opts(S.sprints(pid).filter(s => s.state !== 'completed' || s.id === v).map(s => [s.id, s.name + (s.state === 'active' ? ' (active)' : s.state === 'completed' ? ' (completed)' : '')]), v, 'Backlog');

  function matches(i) {
    if (ui.who.size && !ui.who.has(i.assigneeId || 'none')) return false;
    if (ui.type && i.type !== ui.type) return false;
    if (ui.q) {
      const q = ui.q.toLowerCase();
      if (!(i.title.toLowerCase().includes(q) || S.keyOf(i).toLowerCase().includes(q) || i.labels.some(l => l.toLowerCase().includes(q)) || i.description.toLowerCase().includes(q))) return false;
    }
    return true;
  }

  /* ---------- toast + undo ---------- */
  let toastTimer;
  function toast(msg, undo) {
    toastEl.innerHTML = `<span>${esc(msg)}</span>` + (undo ? '<button data-act="undo">Undo</button>' : '');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 5000);
  }
  function undo() { if (S.undo()) toast('Undone'); }

  /* ---------- header ---------- */
  function renderHeader() {
    const sel = $('#project');
    sel.innerHTML = S.state.projects.map(p => `<option value="${esc(p.id)}"${p.id === S.state.currentProjectId ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    const v = view();
    $$('nav.tabs a').forEach(a => { if (a.getAttribute('href') === '#' + v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  }

  /* ---------- dashboard ---------- */
  function dashboard() {
    const p = S.project();
    const all = S.issues().filter(i => i.type !== 'epic');
    const sp = S.activeSprint();
    const t = S.today();
    let title, sub;
    const sIssues = sp ? all.filter(i => i.sprintId === sp.id) : [];
    const total = S.pts(sIssues), done = S.pts(sIssues.filter(i => i.status === 'done'));
    const pct = total ? Math.round(done / total * 100) : 0;
    if (sp) {
      const left = Math.max(0, S.daysBetween(t, sp.end));
      const elapsed = Math.min(1, Math.max(0, S.daysBetween(sp.start, t) / Math.max(1, S.daysBetween(sp.start, sp.end))));
      const pace = pct / 100 >= elapsed - 0.05 ? 'on pace' : 'behind the ideal line';
      title = `${sp.name} is ${pct}% done with ${left} day${left === 1 ? '' : 's'} left`;
      sub = `${esc(sp.goal || 'No sprint goal set')} · ${fmtDate(sp.start)} to ${fmtDate(sp.end)} · ${pace}`;
    } else {
      title = `${p.name} has no active sprint`;
      sub = 'Start a sprint from the backlog to see a burndown.';
    }
    const open = all.filter(i => i.status !== 'done');
    const bugs = open.filter(i => i.type === 'bug');
    const urgent = open.filter(i => i.priority === 'urgent');
    const past = S.sprints().filter(s => s.state === 'completed').sort((a, b) => a.end < b.end ? 1 : -1).slice(0, 3);
    const vel = past.length ? Math.round(past.reduce((a, s) => a + (s.completedPoints || 0), 0) / past.length) : null;
    const review = sIssues.filter(i => i.status === 'review');
    const newBugs = bugs.filter(i => (Date.now() - new Date(i.createdAt)) < 7 * 864e5).length;

    const figs = [
      [`${done}<span class="mute" style="font-size:.55em"> / ${total}</span>`, 'Sprint points done'],
      [open.length, `Open issues · ${urgent.length} urgent`],
      [bugs.length, newBugs ? `<span class="up">+${newBugs} this week</span> · open bugs` : 'Open bugs'],
      [review.length, 'Waiting for review'],
      [vel == null ? '–' : vel, `Avg velocity, last ${past.length || 0} sprints`]
    ];

    // status distribution of sprint (or project)
    const base = sp ? sIssues : all;
    const sColors = { todo: 'var(--line)', progress: 'var(--slate)', review: 'var(--amber)', done: 'var(--ink)' };
    const dist = S.STATUSES.map(([k, l]) => ({ k, l, n: base.filter(i => i.status === k).length, p: S.pts(base.filter(i => i.status === k)) }));
    const distTotal = base.length || 1;

    // workload: open points per member in sprint (or project)
    const loadSrc = (sp ? sIssues : all).filter(i => i.status !== 'done');
    const loads = S.state.members.map(m => ({ m, p: S.pts(loadSrc.filter(i => i.assigneeId === m.id)), n: loadSrc.filter(i => i.assigneeId === m.id).length })).filter(x => x.n);
    const un = loadSrc.filter(i => !i.assigneeId);
    const maxLoad = Math.max(1, ...loads.map(x => x.p), S.pts(un));

    // activity feed
    const feed = S.issues().flatMap(i => [
      ...i.history.map(h => ({ at: h.at, by: h.by, text: h.text, i })),
      ...i.comments.map(c => ({ at: c.at, by: c.authorId, text: 'commented', i }))
    ]).sort((a, b) => a.at < b.at ? 1 : -1).slice(0, 9);

    // velocity history
    const velRows = S.sprints().filter(s => s.state === 'completed').sort((a, b) => a.end < b.end ? -1 : 1).slice(-6);
    const velMax = Math.max(1, ...velRows.map(s => s.committedPoints || 0));

    return `
    <div class="head"><div><h1>${esc(title)}</h1><p>${sub}</p></div>
      <div class="row"><a class="btn" href="#board">Open board</a></div></div>
    <div class="figs">${figs.map(([b, s]) => `<div class="fig"><b>${b}</b><span>${s}</span></div>`).join('')}</div>
    <div class="dgrid">
      <section class="panel burn">
        <div class="row"><h2>Burndown</h2><span class="spacer"></span><span class="small mute">${sp ? 'Story points remaining' : ''}</span></div>
        ${sp ? `<svg class="chart" id="burn" role="img" aria-label="Sprint burndown chart"></svg>
        <div class="legend"><span><i style="background:var(--red)"></i>Remaining</span><span><i style="background:var(--mute);height:2px"></i>Ideal</span></div>`
        : `<div class="empty"><p>No active sprint.</p><a class="btn" href="#backlog">Go to backlog</a></div>`}
      </section>
      <section class="panel">
        <h2>${sp ? 'Sprint status' : 'Project status'}</h2>
        <div class="stack-bar">${dist.map(d => d.n ? `<i style="width:${d.n / distTotal * 100}%;background:${sColors[d.k]}" title="${esc(d.l)}: ${d.n}"></i>` : '').join('')}</div>
        ${dist.map(d => `<div class="hbar"><span>${statusChip(d.k)}</span><span class="small mute">${d.n} issue${d.n === 1 ? '' : 's'}</span><b class="small">${d.p} pts</b></div>`).join('')}
        <h3 style="margin-top:22px">Open points by person</h3>
        ${loads.sort((a, b) => b.p - a.p).map(x => `<div class="hbar"><span class="row" style="gap:8px;flex-wrap:nowrap">${av(x.m.id, 'sm')}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.m.name.split(' ')[0])}</span></span><span class="track"><i style="width:${x.p / maxLoad * 100}%;background:var(--slate)"></i></span><b class="small">${x.p}</b></div>`).join('')}
        ${un.length ? `<div class="hbar"><span class="row" style="gap:8px">${av(null, 'sm')}<span>Unassigned</span></span><span class="track"><i style="width:${S.pts(un) / maxLoad * 100}%;background:var(--red)"></i></span><b class="small">${S.pts(un)}</b></div>` : ''}
      </section>
    </div>
    <div class="dgrid">
      <section>
        <h2 style="margin-bottom:8px">Recent activity</h2>
        <ul class="feed">${feed.map(f => {
          const m = S.member(f.by);
          return `<li>${av(f.by, 'sm')}<div><b>${esc(m ? m.name : 'Someone')}</b> ${esc(f.text)} on <a data-open="${esc(f.i.id)}">${esc(S.keyOf(f.i))} ${esc(f.i.title)}</a><div class="mute small">${rel(f.at)}</div></div></li>`;
        }).join('') || '<li class="mute">No activity yet.</li>'}</ul>
      </section>
      <section>
        <h2 style="margin-bottom:8px">Velocity</h2>
        ${velRows.length ? velRows.map(s => `<div class="hbar"><span class="small">${esc(s.name)}</span><span class="track" style="background:var(--panel)"><i style="width:${(s.completedPoints || 0) / velMax * 100}%;background:var(--ink)"></i><i style="width:${Math.max(0, (s.committedPoints || 0) - (s.completedPoints || 0)) / velMax * 100}%;background:var(--line)"></i></span><b class="small">${s.completedPoints || 0}/${s.committedPoints || 0}</b></div>`).join('')
          + '<p class="small mute">Completed / committed points per finished sprint.</p>'
          : '<p class="mute">Velocity appears after the first completed sprint.</p>'}
        <h2 style="margin:24px 0 8px">Urgent and open</h2>
        <ul class="feed">${urgent.slice(0, 6).map(i => `<li>${typeIcon(i.type)}<div><a data-open="${esc(i.id)}">${esc(S.keyOf(i))} ${esc(i.title)}</a><div class="small mute">${esc(S.label(S.STATUSES, i.status))} · ${esc(S.member(i.assigneeId)?.name || 'Unassigned')}</div></div></li>`).join('') || '<li class="mute">Nothing urgent. Nice.</li>'}</ul>
      </section>
    </div>`;
  }

  function drawBurndown() {
    const svg = $('#burn'), sp = S.activeSprint();
    if (!svg || !sp) return;
    const W = svg.clientWidth || 600, H = svg.clientHeight || 280, L = 36, R = 12, T = 12, B = 28;
    const issues = S.issues().filter(i => i.sprintId === sp.id && i.type !== 'epic');
    const total = S.pts(issues);
    const days = Math.max(1, S.daysBetween(sp.start, sp.end));
    const t = S.today();
    const upto = Math.min(days, Math.max(0, S.daysBetween(sp.start, t)));
    const x = d => L + d / days * (W - L - R);
    const y = v => T + (1 - v / Math.max(1, total)) * (H - T - B);
    const pts = [];
    for (let d = 0; d <= upto; d++) {
      const day = S.addDays(sp.start, d);
      const rem = S.pts(issues.filter(i => !(i.status === 'done' && i.doneAt && i.doneAt <= day)));
      pts.push([x(d), y(rem)]);
    }
    const step = total > 40 ? 10 : 5;
    let grid = '';
    for (let v = 0; v <= total; v += step) grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}</text>`;
    const every = Math.ceil(days / Math.max(2, Math.floor((W - L - R) / 70)));
    let xl = '';
    for (let d = 0; d <= days; d += every) xl += `<text x="${x(d)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--mute)">${esc(fmtDate(S.addDays(sp.start, d)))}</text>`;
    const path = pts.map((p, n) => (n ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    const last = pts[pts.length - 1];
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = grid + xl +
      `<line x1="${x(0)}" y1="${y(total)}" x2="${x(days)}" y2="${y(0)}" stroke="var(--mute)" stroke-dasharray="5 5"/>` +
      `<line x1="${x(upto)}" x2="${x(upto)}" y1="${T}" y2="${H - B}" stroke="var(--red)" stroke-opacity=".25"/>` +
      `<path d="${path}" fill="none" stroke="var(--red)" stroke-width="3" stroke-linejoin="round"/>` +
      (last ? `<circle cx="${last[0]}" cy="${last[1]}" r="5" fill="var(--red)"/><text x="${Math.min(last[0] + 9, W - R - 70)}" y="${last[1] - 9}" font-size="13" font-weight="700" fill="var(--ink)">${S.pts(issues.filter(i => i.status !== 'done'))} pts left</text>` : '');
  }

  /* ---------- board ---------- */
  function whoFilter() {
    const ids = [...new Set(S.issues().map(i => i.assigneeId || 'none'))];
    const ms = S.state.members.filter(m => ids.includes(m.id));
    return `<div class="who" role="group" aria-label="Filter by assignee">${ms.map(m => `<button data-act="who" data-id="${esc(m.id)}" aria-pressed="${ui.who.has(m.id)}" title="${esc(m.name)}">${av(m.id)}</button>`).join('')}
      ${ids.includes('none') ? `<button data-act="who" data-id="none" aria-pressed="${ui.who.has('none')}" title="Unassigned">${av(null)}</button>` : ''}</div>`;
  }
  function typeFilter() { return `<select id="f-type" aria-label="Type">${opts(S.TYPES.filter(t => t[0] !== 'epic'), ui.type, 'All types')}</select>`; }
  function clearBtn() { return (ui.who.size || ui.type || ui.q) ? '<button class="btn ghost" data-act="clear">Clear filters</button>' : ''; }

  function card(i) {
    return `<article class="card" draggable="true" data-id="${esc(i.id)}" data-open="${esc(i.id)}" tabindex="0">
      <div class="${i.status === 'done' ? 'done-t' : ''}">${esc(i.title)}</div>
      ${i.labels.length || i.epicId ? `<div class="meta">${epicTag(i.epicId)}${i.labels.map(l => `<span class="lbl">${esc(l)}</span>`).join('')}</div>` : ''}
      <div class="meta">${typeIcon(i.type)}<span class="key">${esc(S.keyOf(i))}</span>${prioIcon(i.priority)}${ptsPill(i.points)}${av(i.assigneeId, 'sm')}</div>
    </article>`;
  }
  function board() {
    const sp = S.activeSprint();
    if (!sp) return `<div class="head"><div><h1>Board</h1></div></div>
      <div class="empty"><h2>No sprint is running</h2><p>Plan a sprint in the backlog and start it to fill the board.</p><a class="btn primary" href="#backlog">Go to backlog</a></div>`;
    const list = S.issues().filter(i => i.sprintId === sp.id && i.type !== 'epic' && matches(i));
    const left = Math.max(0, S.daysBetween(S.today(), sp.end));
    return `<div class="head"><div><h1>${esc(sp.name)} board</h1><p>${esc(sp.goal || '')}${sp.goal ? ' · ' : ''}${left} day${left === 1 ? '' : 's'} left · ends ${fmtDate(sp.end)}</p></div>
      <div class="row"><button class="btn dark" data-act="complete-sprint" data-id="${esc(sp.id)}">Complete sprint</button></div></div>
      <div class="toolbar">${whoFilter()}${typeFilter()}${clearBtn()}<span class="spacer"></span><span class="small mute">Drag cards between columns · <kbd>C</kbd> new issue</span></div>
      <div class="cols">${S.STATUSES.map(([k, l]) => {
        const c = list.filter(i => i.status === k);
        return `<section class="col"><h3>${esc(l)} <span class="mute">${c.length} · ${S.pts(c)} pts</span></h3>
          <div class="list" data-drop="status:${k}">${c.map(card).join('')}</div>
          ${k === 'todo' ? `<button class="btn ghost" style="justify-content:flex-start;margin-top:6px" data-act="create" data-sprint="${esc(sp.id)}">+ Add issue</button>` : ''}</section>`;
      }).join('')}</div>`;
  }

  /* ---------- backlog ---------- */
  function brow(i) {
    return `<div class="brow" draggable="true" data-id="${esc(i.id)}" data-open="${esc(i.id)}" tabindex="0">
      ${typeIcon(i.type)}<span class="key">${esc(S.keyOf(i))}</span>
      <span class="${i.status === 'done' ? 'done-t' : ''}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(i.title)}</span>
      ${epicTag(i.epicId) || '<span></span>'}${statusChip(i.status)}${ptsPill(i.points) || '<span class="pts mute">–</span>'}${av(i.assigneeId, 'sm')}</div>`;
  }
  function quickAdd(sid) { return `<form class="quick" data-form="quick" data-sprint="${esc(sid)}"><input name="t" placeholder="+ Add an issue, press Enter" aria-label="Quick add issue" autocomplete="off"></form>`; }
  function backlog() {
    const all = S.issues().filter(i => i.type !== 'epic' && matches(i));
    const sps = S.sprints();
    const live = sps.filter(s => s.state !== 'completed').sort((a, b) => (a.state === 'active' ? -1 : b.state === 'active' ? 1 : (a.start || '') < (b.start || '') ? -1 : 1));
    const done = sps.filter(s => s.state === 'completed').sort((a, b) => a.end < b.end ? 1 : -1);
    const hasActive = !!S.activeSprint();
    const bl = all.filter(i => !i.sprintId);
    const sec = s => {
      const items = all.filter(i => i.sprintId === s.id);
      const p = S.pts(items);
      return `<section class="sprint"><header>
        <h3>${esc(s.name)}</h3>${s.state === 'active' ? '<span class="chip st-progress">Active</span>' : ''}
        <span class="small mute">${fmtDate(s.start)} – ${fmtDate(s.end)} · ${items.length} issues · ${p} pts</span>
        <span class="spacer"></span>
        ${s.state === 'active' ? `<button class="btn dark" data-act="complete-sprint" data-id="${esc(s.id)}">Complete</button>`
          : `<button class="btn" data-act="start-sprint" data-id="${esc(s.id)}" ${hasActive ? 'disabled title="Complete the active sprint first"' : ''}>Start sprint</button>`}
        <button class="btn ghost" data-act="edit-sprint" data-id="${esc(s.id)}">Edit</button>
        ${s.goal ? `<p class="goal">${esc(s.goal)}</p>` : ''}
      </header><div class="list" data-drop="sprint:${esc(s.id)}">${items.map(brow).join('')}</div>${quickAdd(s.id)}</section>`;
    };
    return `<div class="head"><div><h1>Backlog</h1><p>Drag issues between sprints and the backlog to plan. Order within a list sets priority.</p></div>
      <div class="row"><button class="btn" data-act="new-sprint">New sprint</button></div></div>
      <div class="toolbar">${whoFilter()}${typeFilter()}${clearBtn()}</div>
      ${live.map(sec).join('')}
      <section class="sprint"><header><h3>Backlog</h3><span class="small mute">${bl.length} issues · ${S.pts(bl)} pts</span></header>
        <div class="list" data-drop="sprint:">${bl.map(brow).join('')}</div>${quickAdd('')}</section>
      ${done.length ? `<details class="past"><summary>Completed sprints (${done.length})</summary>
        ${done.map(s => `<div class="hbar"><span>${esc(s.name)}</span><span class="small mute">${fmtDate(s.start)} – ${fmtDate(s.end)} · ${esc(s.goal || '')}</span><b class="small">${s.completedPoints || 0}/${s.committedPoints || 0} pts</b></div>`).join('')}</details>` : ''}`;
  }

  /* ---------- issues table ---------- */
  function issuesView() {
    let list = S.issues().filter(i => matches(i)
      && (!ui.status || i.status === ui.status) && (!ui.prio || i.priority === ui.prio)
      && (!ui.assignee || (i.assigneeId || 'none') === ui.assignee));
    const pr = { urgent: 0, high: 1, medium: 2, low: 3 }, st = { todo: 0, progress: 1, review: 2, done: 3 };
    const get = {
      key: i => i.num, title: i => i.title.toLowerCase(), type: i => i.type, status: i => st[i.status], priority: i => pr[i.priority],
      assignee: i => S.member(i.assigneeId)?.name || '~', points: i => i.points ?? -1, sprint: i => S.sprint(i.sprintId)?.name || '~', updated: i => i.updatedAt
    }[ui.sort.k];
    list.sort((a, b) => { const x = get(a), y = get(b); return (x < y ? -1 : x > y ? 1 : 0) * ui.sort.dir; });
    const cols = [['key', 'Key'], ['title', 'Title'], ['type', 'Type'], ['status', 'Status'], ['priority', 'Priority'], ['assignee', 'Assignee'], ['points', 'Pts'], ['sprint', 'Sprint'], ['updated', 'Updated']];
    const th = ([k, l]) => `<th${ui.sort.k === k ? ` aria-sort="${ui.sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button data-act="sort" data-k="${k}">${l}${ui.sort.k === k ? (ui.sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`;
    return `<div class="head"><div><h1>Issues</h1><p>${list.length} of ${S.issues().length} issues in ${esc(S.project().name)}</p></div></div>
      <div class="filters">
        <select id="f-status" aria-label="Status">${opts(S.STATUSES, ui.status, 'Any status')}</select>
        <select id="f-type" aria-label="Type">${opts(S.TYPES, ui.type, 'All types')}</select>
        <select id="f-prio" aria-label="Priority">${opts(S.PRIORITIES, ui.prio, 'Any priority')}</select>
        <select id="f-assignee" aria-label="Assignee">${opts([...S.state.members.map(m => [m.id, m.name]), ['none', 'Unassigned']], ui.assignee, 'Anyone')}</select>
      </div>
      <table class="stack" id="itable"><thead><tr>${cols.map(th).join('')}</tr></thead><tbody>
      ${list.map(i => `<tr data-open="${esc(i.id)}"><td class="key">${esc(S.keyOf(i))}</td><td><b style="font-weight:600" class="${i.status === 'done' ? 'done-t' : ''}">${esc(i.title)}</b></td>
        <td>${typeIcon(i.type)} ${esc(S.label(S.TYPES, i.type))}</td><td>${statusChip(i.status)}</td><td>${prioIcon(i.priority)} ${esc(S.label(S.PRIORITIES, i.priority))}</td>
        <td>${esc(S.member(i.assigneeId)?.name || 'Unassigned')}</td><td>${esc(i.points ?? '')}</td><td>${esc(S.sprint(i.sprintId)?.name || 'Backlog')}</td><td class="mute">${rel(i.updatedAt)}</td></tr>`).join('')
        || `<tr><td colspan="9" class="mute">No issues match these filters.</td></tr>`}
      </tbody></table>`;
  }

  /* ---------- roadmap ---------- */
  function roadmap() {
    const epics = S.issues().filter(i => i.type === 'epic');
    const t = S.today();
    const head = `<div class="head"><div><h1>Roadmap</h1><p>Epics on a timeline. The filled part of each bar is the share of child points done.</p></div>
      <div class="row"><button class="btn primary" data-act="create" data-type="epic">+ New epic</button></div></div>`;
    if (!epics.length) return head + '<div class="empty"><h2>No epics yet</h2><p>Epics group related stories and bugs into a deliverable.</p></div>';
    const starts = epics.map(e => e.start || e.createdAt.slice(0, 10)), ends = epics.map(e => e.due || S.addDays(e.start || t, 30));
    let a = [...starts, t].sort()[0], b = [...ends, t].sort().pop();
    a = S.ymd(new Date(S.parse(a).getFullYear(), S.parse(a).getMonth(), 1));
    b = S.ymd(new Date(S.parse(b).getFullYear(), S.parse(b).getMonth() + 1, 1));
    const span = Math.max(1, S.daysBetween(a, b));
    const X = d => Math.max(0, Math.min(100, S.daysBetween(a, d) / span * 100));
    const months = [];
    for (let d = S.parse(a); d < S.parse(b); d.setMonth(d.getMonth() + 1)) months.push(S.ymd(d));
    const mW = 100 / months.length;
    const rows = epics.map((e, n) => {
      const kids = S.issues().filter(i => i.epicId === e.id);
      const tp = S.pts(kids), dp = S.pts(kids.filter(i => i.status === 'done'));
      const pc = e.status === 'done' ? 100 : tp ? Math.round(dp / tp * 100) : 0;
      const s = starts[n], en = ends[n];
      const late = e.status !== 'done' && e.due && e.due < t;
      return `<div class="rm-row"><div class="rm-label" data-open="${esc(e.id)}">
          <strong>${esc(e.title)}</strong>
          <span class="small mute">${esc(S.keyOf(e))} · ${kids.length} issues · ${pc}% done${late ? ' · <b style="color:var(--red)">overdue</b>' : ''}</span></div>
        <div class="rm-track" style="--m:${mW}%">
          <div class="rm-bar${e.status === 'done' ? ' done' : ''}" data-open="${esc(e.id)}" style="left:${X(s)}%;width:${Math.max(1.5, X(en) - X(s))}%" title="${esc(e.title)}: ${fmtDate(s)} – ${fmtDate(en)}"><i style="width:${pc}%"></i></div>
          <div class="rm-today" style="left:${X(t)}%"></div>
        </div></div>`;
    }).join('');
    const loose = S.issues().filter(i => i.type !== 'epic' && !i.epicId && i.status !== 'done').length;
    return head + `<div class="rm"><div class="rm-head"><span></span><div class="rm-months">${months.map((m, k) => `<span style="left:${k * mW}%">${esc(S.parse(m).toLocaleDateString(undefined, { month: 'short', year: k === 0 || S.parse(m).getMonth() === 0 ? 'numeric' : undefined }))}</span>`).join('')}<span class="now" style="left:${X(t)}%">Today</span></div></div>${rows}</div>
      <p class="small mute" style="margin-top:14px">${loose} open issue${loose === 1 ? '' : 's'} not linked to an epic.</p>`;
  }

  /* ---------- team ---------- */
  function team() {
    const iss = S.issues().filter(i => i.type !== 'epic');
    return `<div class="head"><div><h1>Team</h1><p>Who is working on what in ${esc(S.project().name)}. Members are shared across projects.</p></div>
      <div class="row"><button class="btn primary" data-act="member">+ Add member</button></div></div>
      <div class="team">${S.state.members.map(m => {
        const mine = iss.filter(i => i.assigneeId === m.id);
        const open = mine.filter(i => i.status !== 'done');
        const doing = open.filter(i => i.status === 'progress' || i.status === 'review');
        return `<div class="mcard"><div class="who-l">${av(m.id, 'lg')}<div><h3>${esc(m.name)}${m.id === S.state.currentUserId ? ' <span class="chip">You</span>' : ''}</h3><div class="small mute">${esc(m.role || 'No role')}</div></div>
          <span class="spacer"></span><button class="btn ghost" data-act="member" data-id="${esc(m.id)}">Edit</button></div>
          <div class="stats"><div><b>${open.length}</b><span>open</span></div><div><b>${S.pts(open)}</b><span>open pts</span></div><div><b>${mine.length - open.length}</b><span>done</span></div></div>
          <ul>${doing.map(i => `<li data-open="${esc(i.id)}">${typeIcon(i.type)}<span style="flex:1">${esc(i.title)}</span>${statusChip(i.status)}</li>`).join('') || '<li class="mute" style="cursor:default">Nothing in progress</li>'}</ul></div>`;
      }).join('')}</div>`;
  }

  /* ---------- render ---------- */
  function render() {
    if (!S.project()) { main.innerHTML = '<div class="empty"><h2>No projects</h2><button class="btn primary" data-act="settings">Create a project</button></div>'; return; }
    renderHeader();
    const v = view();
    main.innerHTML = { dashboard, board, backlog, issues: issuesView, roadmap, team }[v]();
    document.title = `${{ dashboard: 'Dashboard', board: 'Board', backlog: 'Backlog', issues: 'Issues', roadmap: 'Roadmap', team: 'Team' }[v]} · ${S.project().name} · Shipdeck`;
    drawBurndown();
  }
  const burnObs = new ResizeObserver(() => drawBurndown());
  burnObs.observe(main);

  /* ---------- modal framework ---------- */
  function openModal(html, cls = '') {
    modalRoot.innerHTML = `<div class="scrim" data-act="scrim"><div class="dlg ${cls}" role="dialog" aria-modal="true">${html}</div></div>`;
    const f = $('[autofocus]', modalRoot) || $('input,select,textarea,button', modalRoot);
    if (f) f.focus();
  }
  function closeModal() { modalRoot.innerHTML = ''; ui.modal = null; snapshot(); }
  const closeBtn = '<span class="spacer"></span><button class="btn icon ghost" data-act="close" aria-label="Close">✕</button>';
  function confirmBox(title, text, okLabel, onOk) {
    ui.modal = { kind: 'confirm' };
    openModal(`<header><h2>${esc(title)}</h2>${closeBtn}</header><div class="body"><p>${esc(text)}</p>
      <div class="row" style="justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" id="ok-btn">${esc(okLabel)}</button></div></div>`);
    $('#ok-btn').onclick = () => { closeModal(); onOk(); };
  }

  /* create issue */
  function openCreate(d = {}) {
    ui.modal = { kind: 'create' };
    const pid = S.state.currentProjectId;
    const sp = d.sprintId !== undefined ? d.sprintId : (view() === 'board' && S.activeSprint() ? S.activeSprint().id : '');
    openModal(`<header><h2>Create issue</h2>${closeBtn}</header><div class="body"><form data-form="create">
      <label>Title<input id="c-title" name="title" required autofocus value="${esc(d.title || '')}" placeholder="What needs to be done?" autocomplete="off"></label>
      <div class="two"><label>Type<select id="c-type" name="type">${opts(S.TYPES, d.type || 'story')}</select></label>
        <label>Priority<select id="c-prio" name="priority">${opts(S.PRIORITIES, d.priority || 'medium')}</select></label></div>
      <label>Description<textarea id="c-desc" name="description" placeholder="Context, acceptance criteria, steps to reproduce…">${esc(d.description || '')}</textarea></label>
      <div class="two"><label>Assignee<select id="c-who" name="assigneeId">${memberOpts(d.assigneeId || '')}</select></label>
        <label>Story points<select id="c-pts" name="points">${opts([1, 2, 3, 5, 8, 13, 21].map(n => [String(n), String(n)]), d.points != null ? String(d.points) : '', 'None')}</select></label></div>
      <div class="two"><label>Sprint<select id="c-sprint" name="sprintId">${sprintOpts(sp, pid)}</select></label>
        <label>Epic<select id="c-epic" name="epicId">${epicOpts(d.epicId || '', pid)}</select></label></div>
      <div class="two"><label>Labels<input id="c-labels" name="labels" value="${esc(d.labels || '')}" placeholder="ios, crash" autocomplete="off"></label>
        <label>Due date<input id="c-due" name="due" type="date" value="${esc(d.due || '')}"></label></div>
      <div class="row" style="justify-content:flex-end"><label class="row small" style="font-weight:500;display:flex"><input type="checkbox" id="c-more" style="width:20px;min-height:20px"> Create another</label>
        <button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Create</button></div>
    </form></div>`);
    const f = $('form[data-form=create]');
    f.addEventListener('input', snapshot);
  }
  function readForm(f) { return Object.fromEntries(new FormData(f).entries()); }
  function submitCreate(f) {
    const v = readForm(f);
    if (!v.title.trim()) return;
    const id = S.createIssue({
      title: v.title.trim(), type: v.type, priority: v.priority, description: v.description, assigneeId: v.assigneeId || null,
      points: v.points ? +v.points : null, sprintId: v.sprintId || null, epicId: v.epicId || null, due: v.due || null,
      labels: v.labels.split(',').map(s => s.trim()).filter(Boolean),
      start: v.type === 'epic' ? S.today() : null
    });
    const i = S.issue(id);
    toast(`Created ${S.keyOf(i)}`, true);
    if ($('#c-more')?.checked) { const keep = { type: v.type, sprintId: v.sprintId, epicId: v.epicId, assigneeId: v.assigneeId }; openCreate(keep); $('#c-more').checked = true; }
    else closeModal();
  }

  /* issue detail */
  function openIssue(id) {
    const i = S.issue(id);
    if (!i) return;
    ui.modal = { kind: 'issue', id };
    const pid = i.projectId;
    openModal(`<header><span class="row" style="gap:8px">${typeIcon(i.type)}<span class="key" id="i-key">${esc(S.keyOf(i))}</span></span>${closeBtn}</header>
      <div class="body idlg">
        <div>
          <textarea class="ttl" id="i-title" data-field="title" rows="1" aria-label="Title">${esc(i.title)}</textarea>
          <h3 style="margin:14px 0 4px;font:600 14px Inter,sans-serif" class="mute">Description</h3>
          <div id="desc-wrap">${descView(i)}</div>
          ${i.type === 'epic' ? epicChildren(i) : ''}
          <div class="tabs2" role="tablist"><button role="tab" data-act="tab" data-tab="comments" aria-selected="${ui.tab === 'comments'}">Comments</button><button role="tab" data-act="tab" data-tab="history" aria-selected="${ui.tab === 'history'}">History</button></div>
          <div id="act-list">${actList(i)}</div>
        </div>
        <aside class="side">
          <label>Status<select data-field="status" id="i-status">${opts(S.STATUSES, i.status)}</select></label>
          <label>Type<select data-field="type" id="i-type">${opts(S.TYPES, i.type)}</select></label>
          <label>Priority<select data-field="priority" id="i-prio">${opts(S.PRIORITIES, i.priority)}</select></label>
          <label>Assignee<select data-field="assigneeId" id="i-who">${memberOpts(i.assigneeId || '')}</select></label>
          <label>Reporter<select data-field="reporterId" id="i-rep">${memberOpts(i.reporterId || '', 'Nobody')}</select></label>
          <label>Points<input data-field="points" id="i-pts" type="number" min="0" step="1" inputmode="numeric" value="${esc(i.points ?? '')}"></label>
          ${i.type !== 'epic' ? `<label>Sprint<select data-field="sprintId" id="i-sprint">${sprintOpts(i.sprintId || '', pid)}</select></label>
          <label>Epic<select data-field="epicId" id="i-epic">${epicOpts(i.epicId || '', pid)}</select></label>` : ''}
          <label>Labels<input data-field="labels" id="i-labels" value="${esc(i.labels.join(', '))}" placeholder="comma separated"></label>
          ${i.type === 'epic' ? `<label>Start<input data-field="start" id="i-start" type="date" value="${esc(i.start || '')}"></label>` : ''}
          <label>Due<input data-field="due" id="i-due" type="date" value="${esc(i.due || '')}"></label>
          <p class="small mute" id="i-meta" style="margin:8px 0 0">${metaLine(i)}</p>
          <div class="row" style="margin-top:6px"><button class="btn" data-act="dup" data-id="${esc(i.id)}">Duplicate</button><button class="btn danger" data-act="delete" data-id="${esc(i.id)}">Delete</button></div>
        </aside>
      </div>`, 'wide');
    autoSize($('#i-title'));
  }
  const metaLine = i => `Created ${rel(i.createdAt)} by ${esc(S.member(i.reporterId)?.name || 'someone')} · updated ${rel(i.updatedAt)}`;
  const descView = i => `<div class="desc-view${i.description ? '' : ' ph-t'}" data-act="edit-desc" tabindex="0" role="button" aria-label="Edit description">${i.description ? esc(i.description) : 'Add a description…'}</div>`;
  function epicChildren(e) {
    const kids = S.issues().filter(i => i.epicId === e.id);
    const tp = S.pts(kids), dp = S.pts(kids.filter(i => i.status === 'done'));
    return `<h3 style="margin:18px 0 6px;font:600 14px Inter,sans-serif" class="mute">Child issues · ${dp}/${tp} pts done</h3>
      <div class="track" style="background:var(--panel);margin-bottom:6px"><i style="width:${tp ? dp / tp * 100 : 0}%;background:var(--slate)"></i></div>
      <ul class="feed">${kids.map(k => `<li>${typeIcon(k.type)}<a data-open="${esc(k.id)}" style="flex:1">${esc(S.keyOf(k))} ${esc(k.title)}</a>${statusChip(k.status)}</li>`).join('') || '<li class="mute">No issues linked yet.</li>'}</ul>
      <button class="btn ghost" data-act="create" data-epic="${esc(e.id)}">+ Add child issue</button>`;
  }
  function actList(i) {
    if (ui.tab === 'history') return [...i.history].reverse().map(h => `<div class="hist"><b>${esc(S.member(h.by)?.name || 'Someone')}</b> ${esc(h.text)} · ${rel(h.at)}</div>`).join('');
    return i.comments.map(c => `<div class="cmt">${av(c.authorId, 'sm')}<div class="bubble"><div class="small"><b>${esc(S.member(c.authorId)?.name || 'Someone')}</b> <span class="mute">${rel(c.at)}</span>
        ${c.authorId === S.state.currentUserId ? `<button class="btn ghost small" style="min-height:28px;padding:0 6px" data-act="del-comment" data-id="${esc(c.id)}">Delete</button>` : ''}</div><p>${esc(c.text)}</p></div></div>`).join('')
      + `<form data-form="comment" class="cmt">${av(S.state.currentUserId, 'sm')}<div class="bubble" style="display:grid;gap:8px"><textarea name="text" id="i-comment" placeholder="Add a comment…  (Ctrl+Enter to send)" style="min-height:70px" aria-label="Comment"></textarea><div><button class="btn dark">Comment</button></div></div></form>`;
  }
  function refreshIssue() {
    const m = ui.modal; if (!m || m.kind !== 'issue') return;
    const i = S.issue(m.id); if (!i) { closeModal(); return; }
    $('#i-key').textContent = S.keyOf(i);
    $('#i-meta').innerHTML = metaLine(i);
    const pending = $('#i-comment')?.value;
    $('#act-list').innerHTML = actList(i);
    if (pending && $('#i-comment')) $('#i-comment').value = pending;
    if (!$('#desc-edit')) $('#desc-wrap').innerHTML = descView(i);
    $$('[data-field]', modalRoot).forEach(el => {
      if (el === document.activeElement) return;
      const k = el.dataset.field; let v = i[k];
      if (k === 'labels') v = i.labels.join(', ');
      el.value = v ?? '';
    });
  }
  function autoSize(t) { if (!t) return; t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
  function saveField(el) {
    const m = ui.modal; if (!m || m.kind !== 'issue') return;
    const k = el.dataset.field; let v = el.value;
    if (k === 'title') { v = v.trim(); if (!v) { el.value = S.issue(m.id).title; return; } }
    if (k === 'points') v = v === '' ? null : Math.max(0, Math.round(+v));
    if (k === 'labels') v = v.split(',').map(s => s.trim()).filter(Boolean);
    if (['assigneeId', 'reporterId', 'sprintId', 'epicId', 'due', 'start'].includes(k)) v = v || null;
    const before = S.issue(m.id).type;
    S.updateIssue(m.id, { [k]: v });
    if (k === 'type' && (before === 'epic') !== (v === 'epic')) openIssue(m.id);
  }

  /* sprint modals */
  function openSprint(id) {
    const s = id ? S.sprint(id) : null;
    ui.modal = { kind: 'sprint' };
    const t = S.today();
    openModal(`<header><h2>${s ? 'Edit sprint' : 'New sprint'}</h2>${closeBtn}</header><div class="body"><form data-form="sprint" data-id="${esc(id || '')}">
      <label>Name<input id="sp-name" name="name" required autofocus value="${esc(s ? s.name : 'Sprint ' + (S.sprints().length + 1))}"></label>
      <label>Goal<input id="sp-goal" name="goal" value="${esc(s ? s.goal : '')}" placeholder="What should this sprint achieve?"></label>
      <div class="two"><label>Start<input id="sp-start" name="start" type="date" required value="${esc(s ? s.start : (S.sprints().map(x => x.end).sort().pop() ? S.addDays(S.sprints().map(x => x.end).sort().pop(), 1) : t))}"></label>
        <label>End<input id="sp-end" name="end" type="date" required value="${esc(s ? s.end : '')}"></label></div>
      <div class="row">${s && s.state !== 'active' ? `<button type="button" class="btn danger" data-act="del-sprint" data-id="${esc(id)}">Delete sprint</button>` : ''}<span class="spacer"></span>
        <button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form></div>`);
    if (!s) $('#sp-end').value = S.addDays($('#sp-start').value, 13);
  }
  function openComplete(id) {
    const sp = S.sprint(id);
    const items = S.issues().filter(i => i.sprintId === id && i.type !== 'epic');
    const open = items.filter(i => i.status !== 'done');
    const next = S.sprints().filter(s => s.state === 'planned');
    ui.modal = { kind: 'complete' };
    openModal(`<header><h2>Complete ${esc(sp.name)}</h2>${closeBtn}</header><div class="body"><form data-form="complete" data-id="${esc(id)}">
      <p style="margin:0">${items.length - open.length} of ${items.length} issues done (${S.pts(items.filter(i => i.status === 'done'))} of ${S.pts(items)} points).</p>
      ${open.length ? `<label>Move ${open.length} open issue${open.length === 1 ? '' : 's'} to<select id="cmp-to" name="to">${opts(next.map(s => [s.id, s.name]), next[0]?.id || '', 'Backlog')}</select></label>` : '<p class="mute" style="margin:0">Every issue is done.</p>'}
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Complete sprint</button></div></form></div>`);
  }

  /* member modal */
  function openMember(id) {
    const m = id ? S.member(id) : null;
    ui.modal = { kind: 'member' };
    openModal(`<header><h2>${m ? 'Edit member' : 'Add member'}</h2>${closeBtn}</header><div class="body"><form data-form="member" data-id="${esc(id || '')}">
      <label>Name<input id="m-name" name="name" required autofocus value="${esc(m?.name || '')}" autocomplete="off"></label>
      <label>Role<input id="m-role" name="role" value="${esc(m?.role || '')}" placeholder="Backend engineer" autocomplete="off"></label>
      ${m ? `<label class="row" style="display:flex;font-weight:500"><input type="checkbox" id="m-me" name="me" style="width:20px;min-height:20px" ${m.id === S.state.currentUserId ? 'checked' : ''}> This is me (comments and new issues use this person)</label>` : ''}
      <div class="row">${m ? `<button type="button" class="btn danger" data-act="del-member" data-id="${esc(id)}">Remove</button>` : ''}<span class="spacer"></span>
        <button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form></div>`);
  }

  /* settings */
  function openSettings() {
    ui.modal = { kind: 'settings' };
    const p = S.project();
    openModal(`<header><h2>Projects and data</h2>${closeBtn}</header><div class="body" style="display:grid;gap:26px">
      ${p ? `<form data-form="project-edit" data-id="${esc(p.id)}"><h3>Current project</h3>
        <div class="two"><label>Name<input id="pe-name" name="name" required value="${esc(p.name)}"></label><label>Key<input id="pe-key" name="key" required maxlength="6" pattern="[A-Za-z][A-Za-z0-9]{1,5}" value="${esc(p.key)}"></label></div>
        <label>Description<input id="pe-desc" name="description" value="${esc(p.description || '')}"></label>
        <div class="row"><button type="button" class="btn danger" data-act="del-project" data-id="${esc(p.id)}">Delete project</button><span class="spacer"></span><button class="btn dark">Save project</button></div></form>` : ''}
      <form data-form="project-new"><h3>New project</h3>
        <div class="two"><label>Name<input id="pn-name" name="name" required placeholder="Payments API"></label><label>Key<input id="pn-key" name="key" required maxlength="6" pattern="[A-Za-z][A-Za-z0-9]{1,5}" placeholder="PAY"></label></div>
        <div class="row" style="justify-content:flex-end"><button class="btn primary">Create project</button></div></form>
      <div style="display:grid;gap:10px"><h3>Back up and restore</h3>
        <p class="small mute" style="margin:0">Data is saved in this browser. Copy the JSON to keep a backup or move it to another browser, then paste or load it here to restore.</p>
        <textarea class="code" id="io" aria-label="Project data as JSON" placeholder="Paste a Shipdeck JSON export here"></textarea>
        <div class="row"><button class="btn" data-act="export">Show and copy JSON</button><button class="btn" data-act="import">Import pasted JSON</button>
          <label class="btn" style="font-weight:600">Load file<input type="file" id="io-file" accept=".json,application/json" hidden></label></div>
      </div>
      <div style="display:grid;gap:10px"><h3>Start over</h3>
        <div class="row"><button class="btn" data-act="reset">Restore sample data</button><button class="btn danger" data-act="clear-all">Start empty</button></div></div>
      <p class="small mute" style="margin:0">Shortcuts: <kbd>C</kbd> create issue · <kbd>/</kbd> search · <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>Esc</kbd> close</p>
    </div>`, 'wide');
  }

  /* ---------- claude.hot: keep an unsent "create issue" draft across reloads ---------- */
  function snapshot() {
    const h = window.claude?.hot; if (!h) return;
    h.snapshot(() => {
      const f = $('form[data-form=create]');
      return f ? { create: readForm(f) } : {};
    });
  }

  /* ---------- events ---------- */
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-act]');
    const act = a?.dataset.act;
    if (act === 'scrim') { if (e.target === a) closeModal(); return; }
    if (act) {
      const id = a.dataset.id;
      switch (act) {
        case 'close': closeModal(); return;
        case 'undo': undo(); return;
        case 'create': openCreate({ sprintId: a.dataset.sprint, epicId: a.dataset.epic, type: a.dataset.type }); return;
        case 'settings': openSettings(); return;
        case 'who': ui.who.has(id) ? ui.who.delete(id) : ui.who.add(id); render(); return;
        case 'clear': ui.who.clear(); ui.type = ''; ui.q = ''; $('#q').value = ''; render(); return;
        case 'sort': { const k = a.dataset.k; ui.sort = ui.sort.k === k ? { k, dir: -ui.sort.dir } : { k, dir: k === 'updated' ? -1 : 1 }; render(); return; }
        case 'new-sprint': openSprint(); return;
        case 'edit-sprint': openSprint(id); return;
        case 'start-sprint': S.startSprint(id); toast(`${S.sprint(id).name} started`, true); return;
        case 'complete-sprint': openComplete(id); return;
        case 'del-sprint': confirmBox('Delete sprint?', 'Its issues move to the backlog.', 'Delete', () => { S.deleteSprint(id); toast('Sprint deleted', true); }); return;
        case 'member': openMember(id); return;
        case 'del-member': confirmBox('Remove member?', 'Their issues become unassigned.', 'Remove', () => { S.removeMember(id); toast('Member removed', true); }); return;
        case 'tab': ui.tab = a.dataset.tab; $$('.tabs2 button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === ui.tab)); refreshIssue(); return;
        case 'edit-desc': editDesc(); return;
        case 'del-comment': S.deleteComment(ui.modal.id, id); return;
        case 'delete': { const i = S.issue(id); confirmBox(`Delete ${S.keyOf(i)}?`, `"${i.title}" and its comments will be removed.`, 'Delete', () => { S.deleteIssue(id); toast(`Deleted ${S.keyOf(i)}`, true); }); return; }
        case 'dup': {
          const i = S.issue(id);
          const nid = S.createIssue({ title: i.title + ' (copy)', type: i.type, priority: i.priority, description: i.description, assigneeId: i.assigneeId, points: i.points, sprintId: i.sprintId, epicId: i.epicId, labels: [...i.labels], due: i.due, start: i.start });
          openIssue(nid); toast('Duplicated', true); return;
        }
        case 'del-project': confirmBox('Delete project?', 'All of its issues and sprints will be removed. You can undo right after.', 'Delete project', () => { S.deleteProject(id); toast('Project deleted', true); }); return;
        case 'export': { const t = $('#io'); t.value = S.exportJSON(); t.select(); navigator.clipboard?.writeText(t.value).then(() => toast('Copied to clipboard'), () => toast('Select the text and copy it')); return; }
        case 'import': try { S.importJSON($('#io').value); closeModal(); toast('Data imported', true); } catch (err) { toast(err.message || 'Could not read that JSON'); } return;
        case 'reset': confirmBox('Restore sample data?', 'This replaces everything with the sample projects. You can undo right after.', 'Restore', () => { S.reset(); toast('Sample data restored', true); }); return;
        case 'clear-all': confirmBox('Start empty?', 'This removes all projects, issues and sprints. You can undo right after.', 'Start empty', () => { S.clearAll(); toast('Started fresh', true); }); return;
      }
    }
    const o = e.target.closest('[data-open]');
    if (o && !e.target.closest('select,input,textarea')) openIssue(o.dataset.open);
  });

  document.addEventListener('keydown', e => {
    const typing = e.target.closest('input,textarea,select,[contenteditable]');
    if (e.key === 'Escape') {
      if ($('#desc-edit')) { finishDesc(false); return; }
      if (modalRoot.innerHTML) { closeModal(); return; }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (e.target.id === 'i-comment') { e.target.form.requestSubmit(); return; }
      if (e.target.id === 'desc-edit') { finishDesc(true); return; }
    }
    if (e.key === 'Enter' && e.target.id === 'i-title') { e.preventDefault(); e.target.blur(); return; }
    if (e.key === 'Enter' && !typing && e.target.closest('[data-open]')) { openIssue(e.target.closest('[data-open]').dataset.open); return; }
    if (e.key === 'Enter' && e.target.dataset.act === 'edit-desc') { editDesc(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey || modalRoot.innerHTML) return;
    if (e.key === 'c') { e.preventDefault(); openCreate(); }
    else if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
  });

  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'project') { ui.who.clear(); S.setProject(t.value); return; }
    if (t.dataset.field) { saveField(t); return; }
    const map = { 'f-type': 'type', 'f-status': 'status', 'f-prio': 'prio', 'f-assignee': 'assignee' };
    if (map[t.id]) { ui[map[t.id]] = t.value; render(); return; }
    if (t.id === 'io-file' && t.files[0]) {
      t.files[0].text().then(txt => { try { S.importJSON(txt); closeModal(); toast('Data imported', true); } catch (err) { toast(err.message || 'Could not read that file'); } });
    }
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'q') { ui.q = e.target.value.trim(); render(); e.target.focus(); }
    if (e.target.id === 'i-title') autoSize(e.target);
  });

  document.addEventListener('submit', e => {
    const f = e.target; const kind = f.dataset.form; if (!kind) return;
    e.preventDefault();
    const v = readForm(f);
    if (kind === 'create') submitCreate(f);
    else if (kind === 'quick') {
      const t = (v.t || '').trim(); if (!t) return;
      const id = S.createIssue({ title: t, sprintId: f.dataset.sprint || null });
      toast(`Created ${S.keyOf(S.issue(id))}`, true);
      const sel = `form[data-form=quick][data-sprint="${CSS.escape(f.dataset.sprint)}"] input`;
      $(sel)?.focus();
    } else if (kind === 'comment') {
      const t = (v.text || '').trim(); if (!t) return;
      S.addComment(ui.modal.id, t);
      $('#i-comment').value = '';
    } else if (kind === 'sprint') {
      if (v.end < v.start) { toast('End date must be after the start date'); return; }
      S.saveSprint({ id: f.dataset.id || undefined, name: v.name.trim(), goal: v.goal.trim(), start: v.start, end: v.end });
      closeModal(); toast('Sprint saved', true);
    } else if (kind === 'complete') {
      const name = S.sprint(f.dataset.id).name;
      S.completeSprint(f.dataset.id, v.to || null);
      closeModal(); toast(`${name} completed`, true);
    } else if (kind === 'member') {
      S.saveMember({ id: f.dataset.id || undefined, name: v.name.trim(), role: v.role.trim() });
      if (f.dataset.id && v.me) S.setCurrentUser(f.dataset.id);
      closeModal(); toast('Member saved', true);
    } else if (kind === 'project-new') {
      const key = v.key.trim().toUpperCase();
      if (S.state.projects.some(p => p.key === key)) { toast('That key is already used'); return; }
      S.createProject({ name: v.name.trim(), key });
      closeModal(); location.hash = '#backlog'; toast('Project created', true);
    } else if (kind === 'project-edit') {
      const key = v.key.trim().toUpperCase();
      if (S.state.projects.some(p => p.key === key && p.id !== f.dataset.id)) { toast('That key is already used'); return; }
      S.updateProject(f.dataset.id, { name: v.name.trim(), key, description: v.description.trim() });
      toast('Project saved', true);
    }
  });

  /* description inline editor */
  function editDesc() {
    const i = S.issue(ui.modal.id);
    $('#desc-wrap').innerHTML = `<textarea id="desc-edit" aria-label="Description">${esc(i.description)}</textarea>
      <div class="row" style="margin-top:8px"><button class="btn dark" id="desc-save">Save</button><button class="btn ghost" id="desc-cancel">Cancel</button><span class="small mute">Ctrl+Enter to save</span></div>`;
    const t = $('#desc-edit'); t.focus(); t.setSelectionRange(t.value.length, t.value.length);
    $('#desc-save').onclick = () => finishDesc(true);
    $('#desc-cancel').onclick = () => finishDesc(false);
  }
  function finishDesc(save) {
    const t = $('#desc-edit'); if (!t) return;
    const v = t.value;
    $('#desc-wrap').innerHTML = descView(S.issue(ui.modal.id));
    if (save) S.updateIssue(ui.modal.id, { description: v });
  }

  /* ---------- drag and drop ---------- */
  let dragId = null, ph = null;
  document.addEventListener('dragstart', e => {
    const el = e.target.closest?.('[draggable][data-id]'); if (!el) return;
    dragId = el.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', dragId); } catch (_) { /* ignore */ }
    requestAnimationFrame(() => el.classList.add('dragging'));
  });
  document.addEventListener('dragend', () => { $$('.dragging').forEach(x => x.classList.remove('dragging')); ph?.remove(); ph = null; dragId = null; });
  function slot(zone, y) {
    const items = $$('[data-id]', zone).filter(x => x.dataset.id !== dragId);
    let idx = items.length;
    for (let k = 0; k < items.length; k++) { const r = items[k].getBoundingClientRect(); if (y < r.top + r.height / 2) { idx = k; break; } }
    return { items, idx };
  }
  document.addEventListener('dragover', e => {
    const zone = e.target.closest?.('[data-drop]'); if (!zone || !dragId) return;
    e.preventDefault();
    const { items, idx } = slot(zone, e.clientY);
    if (!ph) { ph = document.createElement('div'); ph.className = 'ph'; }
    if (items[idx]) zone.insertBefore(ph, items[idx]); else zone.appendChild(ph);
  });
  document.addEventListener('drop', e => {
    const zone = e.target.closest?.('[data-drop]'); if (!zone || !dragId) return;
    e.preventDefault();
    ph?.remove(); ph = null;
    const { items, idx } = slot(zone, e.clientY);
    const ids = items.map(x => x.dataset.id); ids.splice(idx, 0, dragId);
    const [kind, val] = zone.dataset.drop.split(':');
    const patch = kind === 'status' ? { status: val } : { sprintId: val || null };
    const id = dragId; dragId = null;
    S.moveIssue(id, patch, ids);
  });

  /* ---------- boot ---------- */
  S.on(what => { render(); refreshIssue(); if (what === 'undo' || what === 'import' || what === 'reset' || what === 'project') { if (ui.modal?.kind === 'issue' && !S.issue(ui.modal.id)) closeModal(); } });
  addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  addEventListener('claude:export', e => {
    e.detail?.setRows?.('#main', S.issues().map(i => ({
      Key: S.keyOf(i), Title: i.title, Type: S.label(S.TYPES, i.type), Status: S.label(S.STATUSES, i.status), Priority: S.label(S.PRIORITIES, i.priority),
      Assignee: S.member(i.assigneeId)?.name || 'Unassigned', Points: i.points ?? '', Sprint: S.sprint(i.sprintId)?.name || 'Backlog', Epic: S.issue(i.epicId)?.title || '', Labels: i.labels.join(', '), Description: i.description
    })));
  });
  function start(d) {
    render();
    if (d && d.create) {
      openCreate({});
      const f = $('form[data-form=create]');
      Object.entries(d.create).forEach(([k, v]) => { const el = f.elements[k]; if (el) el.value = v; });
      snapshot();
    }
  }
  const hot = window.claude?.hot;
  hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
}
