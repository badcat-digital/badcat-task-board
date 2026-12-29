// Local test harness: runs the real Worker (worker/index.js) inside the
// browser against made-up ClickUp data. No real ClickUp data or token is used.
// Build with `python3 scripts/build.py --test`, serve the repo root, open /test/.
import worker from '/worker/index.js';

const realFetch = window.fetch.bind(window);
const DAY = 864e5;
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rand() * a.length)];

const PEOPLE = ['Alex Rivera', 'Sam Patel', 'Jordan Lee', 'Casey Morgan', 'Riley Chen', 'Taylor Brooks'];
const CLIENTS = ['Acme Plumbing', 'Northwind Dental', 'Globex Law', 'Initech Clinic', 'Umbrella Rink', 'Hooli Pest'];
const ACTIONS = ['Build landing page', 'Refresh Meta ads', 'Monthly report', 'Fix contact form', 'Blog post', 'Logo ideations', 'Template monthly blog'];
const LISTS = ['Task List', 'Websites', 'Blogs & Emails', 'Content Calendars'];
const OPEN = ['not started', 'in progress', 'client proofing', 'emailed to client', 'researching', 'paused'];
const PRIO = [null, null, { priority: 'urgent' }, { priority: 'high' }, { priority: 'normal' }, { priority: 'low' }];

const now = Date.now();
const jan1 = new Date(new Date().getFullYear(), 0, 1).getTime();
const TASKS = [];
for (let i = 0; i < 420; i++) {
  const created = jan1 - 40 * DAY + Math.floor(rand() * (now - jan1 + 40 * DAY));
  const isClosed = rand() < 0.62 && created < now - DAY;
  const closedAt = isClosed ? Math.min(now - 3600e3, created + Math.floor(rand() * 60 * DAY)) : null;
  const due = rand() < 0.85 ? now + Math.floor((rand() * 40 - 30) * DAY) : null;
  const tags = rand() < 0.12 ? [{ name: 'via granola' }] : rand() < 0.08 ? [{ name: 'via email' }] : rand() < 0.06 ? [{ name: 'via site check' }] : [];
  const n = 1 + Math.floor(rand() * 2);
  const assignees = rand() < 0.08 ? [] : Array.from(new Set(Array.from({ length: n }, () => pick(PEOPLE)))).map((u) => ({ username: u }));
  const client = pick(CLIENTS);
  TASKS.push({
    id: 'mock' + i,
    custom_id: 'TSK-' + (3000 + i),
    name: client + ': ' + pick(ACTIONS),
    custom_fields: rand() < 0.75 ? [{ id: 'cf-contact', name: 'Contact Name', type: 'text', value: client }] : [{ id: 'cf-contact', name: 'Contact Name', type: 'text' }],
    url: 'https://app.clickup.com/t/mock' + i,
    status: isClosed ? { status: 'closed', type: 'closed' } : { status: pick(OPEN), type: 'custom' },
    priority: pick(PRIO),
    list: { id: 'l', name: pick(LISTS) },
    assignees,
    tags,
    due_date: due == null ? null : String(due),
    date_created: String(created),
    date_updated: String(Math.max(created, closedAt || 0, now - Math.floor(rand() * 90 * DAY))),
    date_closed: closedAt == null ? null : String(closedAt),
  });
}

const calls = [];
function clickupResponse(url) {
  const q = url.searchParams;
  calls.push(url.pathname + '?' + q);
  const page = Number(q.get('page') || 0);
  let rows = TASKS.filter((t) => {
    if (q.get('include_closed') !== 'true' && t.date_closed) return false;
    if (q.get('due_date_lt') && !(t.due_date && Number(t.due_date) < Number(q.get('due_date_lt')))) return false;
    if (q.get('date_updated_gt') && !(Number(t.date_updated) > Number(q.get('date_updated_gt')))) return false;
    return true;
  });
  const slice = rows.slice(page * 100, page * 100 + 100);
  return { tasks: slice, last_page: page * 100 + 100 >= rows.length };
}

const env = {
  CLICKUP_TOKEN: 'mock-token-not-real',
  CLICKUP_TEAM_ID: '1',
  TIMEZONE: 'America/Chicago',
  YEAR: String(new Date().getFullYear()),
  ALLOW_UNAUTHENTICATED: 'true',
  // A stand-in for the KV namespace. window.__mockKV lets a tester age or clear it.
  CACHE: (window.__mockKV = {
    store: new Map(),
    async get(k, type) { const v = this.store.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { this.store.set(k, v); },
  }),
};
const ctx = { waitUntil: (p) => p && p.catch && p.catch(() => {}) };

window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.hostname === 'api.clickup.com') {
    await new Promise((r) => setTimeout(r, 15));
    // Set window.__mockClickUpDown = true in the console to test a ClickUp outage.
    if (window.__mockClickUpDown) return new Response('{"err":"Service unavailable"}', { status: 503 });
    return new Response(JSON.stringify(clickupResponse(url)), { headers: { 'content-type': 'application/json' } });
  }
  if (url.pathname === '/api/data' || url.pathname === '/api/health') {
    return worker.fetch(new Request(url, init), env, ctx);
  }
  return realFetch(input, init);
};

// Checks a reviewer can read with: JSON.stringify(window.__tbTest)
window.__tbTest = (async () => {
  const out = { calls };
  const noAuth = await worker.fetch(new Request(location.origin + '/api/data'), { ...env, ALLOW_UNAUTHENTICATED: undefined }, ctx);
  out.unauthenticated_status = noAuth.status;
  const half = await worker.fetch(new Request(location.origin + '/api/data'), { ...env, ALLOW_UNAUTHENTICATED: undefined, ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', ACCESS_AUD: 'abc' }, ctx);
  out.no_token_header_status = half.status;
  const forged = await worker.fetch(new Request(location.origin + '/api/data', { headers: { 'Cf-Access-Jwt-Assertion': 'e30.eyJhdWQiOiJhYmMiLCJpc3MiOiJodHRwczovL3guY2xvdWRmbGFyZWFjY2Vzcy5jb20iLCJleHAiOjk5OTk5OTk5OTl9.c2ln' } }), { ...env, ALLOW_UNAUTHENTICATED: undefined, ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', ACCESS_AUD: 'abc' }, ctx);
  out.forged_token_status = forged.status;
  const noToken = await worker.fetch(new Request(location.origin + '/api/data?fresh=1'), { ...env, CLICKUP_TOKEN: '' }, ctx);
  out.missing_clickup_token_status = noToken.status;
  out.health = await (await worker.fetch(new Request(location.origin + '/api/health'), env, ctx)).json();
  return out;
})();
