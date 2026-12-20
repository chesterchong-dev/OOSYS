/* Shipdeck data store: state, persistence (localStorage), undo, and all mutations. */
var Store = (function () {
  'use strict';
  var KEY = 'shipdeck.v1';

  var STATUSES = [['todo', 'To do'], ['progress', 'In progress'], ['review', 'In review'], ['done', 'Done']];
  var TYPES = [['story', 'Story'], ['bug', 'Bug'], ['task', 'Task'], ['epic', 'Epic']];
  var PRIORITIES = [['urgent', 'Urgent'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']];
  var COLORS = ['#2e6f8e', '#b0413e', '#5a6b78', '#8a5a2b', '#3d5a80', '#6e5a7a', '#4f6d4a'];
  var label = function (list, v) { var f = list.find(function (x) { return x[0] === v; }); return f ? f[1] : v; };

  var state, undoStack = [], listeners = [];

  function uid() { return Math.random().toString(36).slice(2, 10); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymd(new Date()); }
  function parse(s) { var p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function addDays(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return ymd(d); }
  function daysBetween(a, b) { return Math.round((parse(b) - parse(a)) / 864e5); }
  function nowIso() { return new Date().toISOString(); }

  /* ---------- seed data (sample project) ---------- */
  function seed() {
    var t = today(), now = Date.now();
    var ago = function (days, h) { return new Date(now - days * 864e5 - (h || 0) * 36e5).toISOString(); };
    var members = [
      ['m1', 'Ana Reyes', 'Product lead'], ['m2', 'Kenji Mori', 'iOS engineer'], ['m3', 'Priya Nair', 'Backend engineer'],
      ['m4', 'Tom Becker', 'QA engineer'], ['m5', 'Lea Hoffmann', 'Product designer'], ['m6', 'Sam Okafor', 'Android engineer']
    ].map(function (m, i) { return { id: m[0], name: m[1], role: m[2], color: COLORS[i % COLORS.length] }; });

    var projects = [
      { id: 'p1', key: 'ORB', name: 'Orbit mobile app', description: 'Consumer app for iOS and Android.', nextNum: 1 },
      { id: 'p2', key: 'BIL', name: 'Billing service', description: 'Subscriptions, invoices and payment webhooks.', nextNum: 1 }
    ];
    var sprints = [
      { id: 's12', projectId: 'p1', name: 'Sprint 12', goal: 'Ship accessibility fixes', start: addDays(t, -34), end: addDays(t, -21), state: 'completed', completedAt: addDays(t, -21), committedPoints: 34, completedPoints: 31 },
      { id: 's13', projectId: 'p1', name: 'Sprint 13', goal: 'Onboarding flow behind a flag', start: addDays(t, -20), end: addDays(t, -7), state: 'completed', completedAt: addDays(t, -7), committedPoints: 36, completedPoints: 30 },
      { id: 's14', projectId: 'p1', name: 'Sprint 14', goal: 'Onboarding to 100% and offline reading beta', start: addDays(t, -6), end: addDays(t, 7), state: 'active' },
      { id: 's15', projectId: 'p1', name: 'Sprint 15', goal: 'Payments v2 groundwork', start: addDays(t, 8), end: addDays(t, 21), state: 'planned' },
      { id: 'b3', projectId: 'p2', name: 'Sprint 3', goal: 'Proration and dunning emails', start: addDays(t, -3), end: addDays(t, 11), state: 'active' }
    ];
    var issues = [];
    var rank = 0;
    function add(pid, o) {
      var p = projects.find(function (x) { return x.id === pid; });
      var created = ago(o.age || 12, 3);
      var iss = {
        id: uid(), projectId: pid, num: p.nextNum++, type: o.type || 'story', title: o.title, description: o.desc || '',
        status: o.status || 'todo', priority: o.prio || 'medium', assigneeId: o.who || null, reporterId: o.rep || 'm1',
        points: o.pts == null ? null : o.pts, labels: o.labels || [], sprintId: o.sprint || null, epicId: o.epic || null,
        start: o.start || null, due: o.due || null, createdAt: created, updatedAt: o.upd != null ? ago(o.upd, 1) : created,
        doneAt: o.status === 'done' ? addDays(t, -(o.doneAgo || 0)) : null, rank: rank++,
        comments: (o.comments || []).map(function (c) { return { id: uid(), authorId: c[0], text: c[1], at: ago(c[2], 2) }; }),
        history: [{ at: created, by: o.rep || 'm1', text: 'created this issue' }]
      };
      if (o.upd != null && o.status && o.status !== 'todo') iss.history.push({ at: ago(o.upd, 1), by: o.who || 'm1', text: 'changed status to ' + label(STATUSES, o.status) });
      issues.push(iss);
      return iss.id;
    }
    // Orbit epics
    var e1 = add('p1', { type: 'epic', title: 'Onboarding redesign', desc: 'New three-step onboarding with account linking and notification permission priming.', status: 'progress', start: addDays(t, -30), due: addDays(t, 14), who: 'm5', age: 40 });
    var e2 = add('p1', { type: 'epic', title: 'Offline reading', desc: 'Cache saved articles for offline reading with background sync.', status: 'progress', start: addDays(t, -12), due: addDays(t, 40), who: 'm2', age: 30 });
    var e3 = add('p1', { type: 'epic', title: 'Payments v2', desc: 'Move to the new billing service, support Apple Pay and Google Pay.', status: 'todo', start: addDays(t, 6), due: addDays(t, 70), who: 'm3', age: 20 });
    var e4 = add('p1', { type: 'epic', title: 'Accessibility audit fixes', desc: 'Resolve all findings from the external WCAG 2.2 audit.', status: 'done', start: addDays(t, -48), due: addDays(t, -20), who: 'm4', age: 55, doneAgo: 21 });

    // Sprint 14 (active)
    [
      { title: 'Account linking step with Google and Apple sign-in', status: 'done', who: 'm2', pts: 5, epic: e1, prio: 'high', doneAgo: 4, labels: ['ios'], upd: 4 },
      { title: 'Notification permission priming screen', status: 'done', who: 'm5', pts: 3, epic: e1, doneAgo: 3, labels: ['design'], upd: 3 },
      { type: 'bug', title: 'Onboarding skips step 2 on small screens', status: 'done', who: 'm6', pts: 2, epic: e1, prio: 'urgent', doneAgo: 2, labels: ['android'], upd: 2,
        desc: 'On devices narrower than 360dp the Continue button is placed under the keyboard and the tap lands on Skip.\n\nSteps:\n1. Fresh install on a 5" device\n2. Tap into the email field\n3. Tap Continue', comments: [['m4', 'Reproduced on Pixel 4a and Galaxy A12.', 3], ['m6', 'Fix is in review, inset handling was missing.', 2]] },
      { title: 'Roll onboarding flag to 100%', status: 'review', who: 'm1', pts: 1, epic: e1, prio: 'high', upd: 1, labels: ['release'] },
      { title: 'Download manager for saved articles', status: 'progress', who: 'm2', pts: 8, epic: e2, prio: 'high', upd: 0, labels: ['ios'],
        desc: 'Queue downloads, respect Wi-Fi-only setting, retry with backoff. Store HTML and images in the app cache directory.', comments: [['m3', 'The article endpoint now returns image URLs with sizes, use the 2x variant.', 1]] },
      { title: 'Offline badge and empty state', status: 'progress', who: 'm5', pts: 3, epic: e2, upd: 1, labels: ['design'] },
      { title: 'Background sync job (Android WorkManager)', status: 'todo', who: 'm6', pts: 5, epic: e2, labels: ['android'] },
      { type: 'bug', title: 'Crash when opening a deleted article from a push notification', status: 'review', who: 'm2', pts: 2, prio: 'urgent', upd: 0, labels: ['ios', 'crash'] },
      { type: 'task', title: 'Add onboarding funnel events to analytics', status: 'progress', who: 'm3', pts: 2, epic: e1, upd: 2 },
      { type: 'task', title: 'Regression test plan for offline reading', status: 'todo', who: 'm4', pts: 3, epic: e2, labels: ['qa'] },
      { type: 'bug', title: 'Dark mode: unreadable link color in article footer', status: 'todo', who: 'm5', pts: 1, prio: 'low', labels: ['design'] },
      { title: 'Storage usage screen in settings', status: 'todo', who: null, pts: 3, epic: e2, prio: 'low' }
    ].forEach(function (o) { o.sprint = 's14'; add('p1', o); });

    // Sprint 13 (completed) - done work
    [
      { title: 'Onboarding step 1: value proposition carousel', who: 'm5', pts: 5, epic: e1, doneAgo: 9 },
      { title: 'Feature flag service client', who: 'm3', pts: 3, doneAgo: 12, type: 'task' },
      { type: 'bug', title: 'VoiceOver reads tab bar items twice', who: 'm4', pts: 2, epic: e4, doneAgo: 15 }
    ].forEach(function (o) { o.sprint = 's13'; o.status = 'done'; o.age = 25; add('p1', o); });

    // Sprint 15 (planned)
    [
      { title: 'Payment sheet UI with Apple Pay', who: 'm2', pts: 8, epic: e3, prio: 'high', labels: ['ios'] },
      { title: 'Google Pay integration', who: 'm6', pts: 8, epic: e3, labels: ['android'] },
      { type: 'task', title: 'Migrate receipts to billing service API', who: 'm3', pts: 5, epic: e3 },
      { title: 'Offline reading: delete downloads after 30 days', who: 'm2', pts: 3, epic: e2, prio: 'low' }
    ].forEach(function (o) { o.sprint = 's15'; add('p1', o); });

    // Backlog
    [
      { title: 'Share sheet extension for saving links', pts: 8, prio: 'medium', labels: ['ios'] },
      { type: 'bug', title: 'Pull to refresh spinner never stops on flaky networks', who: 'm6', pts: 3, prio: 'high', labels: ['android'] },
      { title: 'Reading streaks and weekly summary', pts: 5, prio: 'low' },
      { type: 'task', title: 'Upgrade to React Native 0.80', who: 'm2', pts: 5, prio: 'medium' },
      { title: 'Restore purchases button', pts: 2, epic: e3, prio: 'high' },
      { type: 'bug', title: 'Typo in German onboarding copy', pts: 1, prio: 'low', labels: ['i18n'] },
      { title: 'Widget showing the latest saved article', pts: 5, prio: 'low' }
    ].forEach(function (o) { add('p1', o); });

    // Billing service
    var be = add('p2', { type: 'epic', title: 'Dunning and retries', status: 'progress', start: addDays(t, -10), due: addDays(t, 30), who: 'm3', age: 15 });
    [
      { title: 'Proration for mid-cycle plan changes', status: 'progress', who: 'm3', pts: 8, sprint: 'b3', prio: 'high', upd: 1 },
      { title: 'Dunning email templates', status: 'todo', who: 'm5', pts: 3, sprint: 'b3', epic: be },
      { type: 'task', title: 'Retry schedule config per plan', status: 'review', who: 'm3', pts: 3, sprint: 'b3', epic: be, upd: 0 },
      { type: 'bug', title: 'Webhook signature check fails for retried events', status: 'done', who: 'm3', pts: 2, sprint: 'b3', prio: 'urgent', doneAgo: 1, upd: 1 },
      { title: 'Invoice PDF localisation', pts: 5 },
      { type: 'task', title: 'Load test the webhook endpoint', who: 'm4', pts: 3 }
    ].forEach(function (o) { add('p2', o); });

    return { version: 1, projects: projects, members: members, sprints: sprints, issues: issues, currentProjectId: 'p1', currentUserId: 'm1' };
  }

  /* ---------- persistence and change events ---------- */
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) { var s = JSON.parse(raw); if (valid(s)) return s; }
    } catch (e) { /* storage unavailable */ }
    return seed();
  }
  function valid(s) { return s && s.version === 1 && Array.isArray(s.projects) && Array.isArray(s.issues) && Array.isArray(s.sprints) && Array.isArray(s.members); }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ } }
  function emit(what) { listeners.forEach(function (f) { f(what); }); }
  function commit(what, fn) {
    undoStack.push(JSON.stringify(state));
    if (undoStack.length > 60) undoStack.shift();
    var r = fn(state);
    save(); emit(what);
    return r;
  }

  /* ---------- queries ---------- */
  var find = function (arr, id) { return arr.find(function (x) { return x.id === id; }) || null; };
  function issue(id) { return find(state.issues, id); }
  function member(id) { return find(state.members, id); }
  function project(id) { return find(state.projects, id || state.currentProjectId); }
  function sprint(id) { return find(state.sprints, id); }
  function issues(pid) { pid = pid || state.currentProjectId; return state.issues.filter(function (i) { return i.projectId === pid; }).sort(function (a, b) { return a.rank - b.rank; }); }
  function sprints(pid) { pid = pid || state.currentProjectId; return state.sprints.filter(function (s) { return s.projectId === pid; }); }
  function activeSprint(pid) { return sprints(pid).find(function (s) { return s.state === 'active'; }) || null; }
  function keyOf(i) { var p = project(i.projectId); return (p ? p.key : '?') + '-' + i.num; }
  function pts(list) { return list.reduce(function (a, i) { return a + (+i.points || 0); }, 0); }

  /* ---------- mutations ---------- */
  function applyPatch(s, i, patch) {
    var by = s.currentUserId, at = nowIso(), changed = false;
    Object.keys(patch).forEach(function (k) {
      var v = patch[k];
      if (JSON.stringify(i[k]) === JSON.stringify(v)) return;
      changed = true;
      var text;
      if (k === 'status') { text = 'changed status to ' + label(STATUSES, v); i.doneAt = v === 'done' ? today() : null; }
      else if (k === 'assigneeId') { var m = find(s.members, v); text = m ? 'assigned to ' + m.name : 'unassigned'; }
      else if (k === 'sprintId') { var sp = find(s.sprints, v); text = sp ? 'moved to ' + sp.name : 'moved to backlog'; }
      else if (k === 'priority') text = 'set priority to ' + label(PRIORITIES, v);
      else if (k === 'type') text = 'changed type to ' + label(TYPES, v);
      else if (k === 'points') text = v == null ? 'cleared the estimate' : 'estimated ' + v + ' points';
      else if (k === 'epicId') { var e = find(s.issues, v); text = e ? 'linked to epic ' + e.title : 'removed the epic link'; }
      else if (k === 'title') text = 'renamed the issue';
      else if (k === 'description') text = 'edited the description';
      else if (k === 'labels') text = 'updated labels';
      else if (k === 'due') text = v ? 'set due date ' + v : 'cleared the due date';
      else if (k === 'start') text = v ? 'set start date ' + v : 'cleared the start date';
      i[k] = v;
      if (text) i.history.push({ at: at, by: by, text: text });
    });
    if (changed) i.updatedAt = at;
    return changed;
  }

  var api = {
    STATUSES: STATUSES, TYPES: TYPES, PRIORITIES: PRIORITIES, COLORS: COLORS, label: label,
    today: today, addDays: addDays, daysBetween: daysBetween, parse: parse, ymd: ymd,
    get state() { return state; },
    on: function (f) { listeners.push(f); },
    canUndo: function () { return undoStack.length > 0; },
    undo: function () { var s = undoStack.pop(); if (!s) return false; state = JSON.parse(s); save(); emit('undo'); return true; },
    issue: issue, member: member, project: project, sprint: sprint, issues: issues, sprints: sprints,
    activeSprint: activeSprint, keyOf: keyOf, pts: pts,

    setProject: function (pid) { state.currentProjectId = pid; save(); emit('project'); },

    createIssue: function (d) {
      return commit('create', function (s) {
        var p = find(s.projects, d.projectId || s.currentProjectId);
        var maxRank = s.issues.reduce(function (a, i) { return Math.max(a, i.rank); }, 0);
        var at = nowIso();
        var i = {
          id: uid(), projectId: p.id, num: p.nextNum++, type: 'story', title: 'Untitled', description: '', status: 'todo',
          priority: 'medium', assigneeId: null, reporterId: s.currentUserId, points: null, labels: [], sprintId: null,
          epicId: null, start: null, due: null, createdAt: at, updatedAt: at, doneAt: null, rank: maxRank + 1,
          comments: [], history: [{ at: at, by: s.currentUserId, text: 'created this issue' }]
        };
        Object.keys(d).forEach(function (k) { if (k !== 'projectId') i[k] = d[k]; });
        if (i.status === 'done') i.doneAt = today();
        s.issues.push(i);
        return i.id;
      });
    },
    updateIssue: function (id, patch) {
      var i = issue(id); if (!i) return;
      var probe = JSON.parse(JSON.stringify(i));
      if (!applyPatch({ currentUserId: state.currentUserId, members: state.members, sprints: state.sprints, issues: state.issues }, probe, patch)) return;
      commit('update', function (s) { applyPatch(s, find(s.issues, id), patch); });
    },
    moveIssue: function (id, patch, orderedIds) {
      commit('move', function (s) {
        var i = find(s.issues, id);
        applyPatch(s, i, patch);
        orderedIds.forEach(function (x, n) { var it = find(s.issues, x); if (it) it.rank = n; });
      });
    },
    deleteIssue: function (id) {
      commit('delete', function (s) {
        s.issues = s.issues.filter(function (i) { return i.id !== id; });
        s.issues.forEach(function (i) { if (i.epicId === id) i.epicId = null; });
      });
    },
    addComment: function (id, text) {
      commit('comment', function (s) {
        var i = find(s.issues, id), at = nowIso();
        i.comments.push({ id: uid(), authorId: s.currentUserId, text: text, at: at });
        i.updatedAt = at;
      });
    },
    deleteComment: function (id, cid) {
      commit('comment', function (s) { var i = find(s.issues, id); i.comments = i.comments.filter(function (c) { return c.id !== cid; }); });
    },

    saveSprint: function (d) {
      return commit('sprint', function (s) {
        if (d.id) { var sp = find(s.sprints, d.id); Object.assign(sp, d); return sp.id; }
        var n = s.sprints.filter(function (x) { return x.projectId === s.currentProjectId; }).length;
        var last = s.sprints.filter(function (x) { return x.projectId === s.currentProjectId; }).map(function (x) { return x.end; }).sort().pop();
        var start = d.start || (last ? addDays(last, 1) : today());
        var nsp = Object.assign({ id: uid(), projectId: s.currentProjectId, name: 'Sprint ' + (n + 1), goal: '', start: start, end: addDays(start, 13), state: 'planned' }, d);
        nsp.id = nsp.id || uid();
        s.sprints.push(nsp);
        return nsp.id;
      });
    },
    startSprint: function (id) {
      commit('sprint', function (s) {
        var sp = find(s.sprints, id);
        var dur = sp.start && sp.end ? Math.max(1, daysBetween(sp.start, sp.end)) : 13;
        sp.state = 'active'; sp.start = today(); sp.end = addDays(sp.start, dur);
      });
    },
    completeSprint: function (id, moveTo) {
      commit('sprint', function (s) {
        var sp = find(s.sprints, id);
        var list = s.issues.filter(function (i) { return i.sprintId === id && i.type !== 'epic'; });
        sp.committedPoints = pts(list);
        sp.completedPoints = pts(list.filter(function (i) { return i.status === 'done'; }));
        list.forEach(function (i) { if (i.status !== 'done') applyPatch(s, i, { sprintId: moveTo || null }); });
        sp.state = 'completed'; sp.completedAt = today();
      });
    },
    deleteSprint: function (id) {
      commit('sprint', function (s) {
        s.issues.forEach(function (i) { if (i.sprintId === id) i.sprintId = null; });
        s.sprints = s.sprints.filter(function (x) { return x.id !== id; });
      });
    },

    createProject: function (d) {
      return commit('project', function (s) {
        var p = { id: uid(), key: d.key, name: d.name, description: d.description || '', nextNum: 1 };
        s.projects.push(p); s.currentProjectId = p.id;
        return p.id;
      });
    },
    updateProject: function (id, d) { commit('project', function (s) { Object.assign(find(s.projects, id), d); }); },
    deleteProject: function (id) {
      commit('project', function (s) {
        s.projects = s.projects.filter(function (p) { return p.id !== id; });
        s.issues = s.issues.filter(function (i) { return i.projectId !== id; });
        s.sprints = s.sprints.filter(function (x) { return x.projectId !== id; });
        if (s.currentProjectId === id) s.currentProjectId = s.projects[0] ? s.projects[0].id : null;
      });
    },

    saveMember: function (d) {
      commit('member', function (s) {
        if (d.id) { Object.assign(find(s.members, d.id), d); return; }
        s.members.push({ id: uid(), name: d.name, role: d.role || '', color: COLORS[s.members.length % COLORS.length] });
      });
    },
    removeMember: function (id) {
      commit('member', function (s) {
        s.members = s.members.filter(function (m) { return m.id !== id; });
        s.issues.forEach(function (i) { if (i.assigneeId === id) i.assigneeId = null; });
        if (s.currentUserId === id && s.members[0]) s.currentUserId = s.members[0].id;
      });
    },
    setCurrentUser: function (id) { state.currentUserId = id; save(); emit('user'); },

    exportJSON: function () { return JSON.stringify(state, null, 2); },
    importJSON: function (text) {
      var s = JSON.parse(text);
      if (!valid(s)) throw new Error('This file is not a Shipdeck export.');
      commit('import', function () { state = s; });
    },
    reset: function () { commit('reset', function () { state = seed(); }); },
    clearAll: function () {
      commit('reset', function () {
        state = { version: 1, projects: [{ id: uid(), key: 'APP', name: 'My project', description: '', nextNum: 1 }], members: [{ id: 'me', name: 'You', role: '', color: COLORS[0] }], sprints: [], issues: [], currentUserId: 'me' };
        state.currentProjectId = state.projects[0].id;
      });
    }
  };

  state = load();
  return api;
})();
