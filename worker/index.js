// BadCat Task Board: Cloudflare Worker
//
// Serves the board page (from ./public) and one data endpoint, /api/data,
// which returns the four datasets the page needs, shaped exactly like the
// rows the Claude artifact's loaders produce.
//
// Secrets and settings (never commit real values):
//   CLICKUP_TOKEN        secret. ClickUp API token. Set with
//                        `wrangler secret put CLICKUP_TOKEN` or in the dashboard.
//   CLICKUP_TEAM_ID      var. ClickUp workspace id.
//   TIMEZONE             var. Used for "today", week end and month buckets.
//   YEAR                 var. Year for the Opened vs Closed chart.
//   ACCESS_TEAM_DOMAIN   var. e.g. badcat.cloudflareaccess.com
//   ACCESS_AUD           var. The Access application's AUD tag.
//   ALLOW_UNAUTHENTICATED  var. "true" only for local testing.
//   CACHE                optional KV binding. Holds the last result so page
//                        loads are instant; the cron refreshes it.

const API = 'https://api.clickup.com/api/v2';
const DAY = 864e5;
const CACHE_KEY = 'dashboard:v1';
const MAX_AGE_MS = 20 * 60 * 1000; // serve cached data up to 20 minutes old
const MAX_PAGES = 60;              // about 6,000 tasks per sweep
const PAGE_BATCH = 4;              // pages fetched at once (ClickUp allows ~100 requests a minute)
const WAIT_MS = 20 * 1000;         // how long the Refresh button waits for ClickUp before showing the saved copy
const STUCK_MS = 90 * 1000;        // a rebuild running longer than this is abandoned
const CALL_TIMEOUT_MS = 20 * 1000; // one ClickUp request
const MIN_REFRESH_MS = 60 * 1000;  // the Refresh button reaches ClickUp at most once a minute

let memo = null;          // this isolate's own copy (the shared one is in KV)
let inflight = null;      // de-duplicates concurrent rebuilds
let inflightAt = 0;
let lastError = null;     // the last failed rebuild, shown on the board
let jwksCache = null;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') return health(env);
    if (url.pathname === '/api/data') {
      if (!(await authorized(request, env))) return json({ error: 'Sign-in required' }, 401);
      try {
        const fresh = url.searchParams.get('fresh') === '1';
        return json(await getData(env, ctx, fresh), 200);
      } catch (e) {
        return json({ error: String(e && e.message || e) }, e && e.status === 503 ? 503 : 502);
      }
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(rebuild(env));
  },
};

// ---------- responses ----------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
  });
}

function health(env) {
  return json({
    ok: true,
    clickup_token_set: !!env.CLICKUP_TOKEN,
    last_refresh_error: lastError,
    cache_bound: !!env.CACHE,
    sign_in_configured: !!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD),
  });
}

// ---------- data, with caching ----------

// The newest saved copy: the shared KV copy, or this isolate's own if newer
// (KV can take up to a minute to show a new write everywhere).
async function readCache(env) {
  let shared = null;
  if (env.CACHE) {
    try { shared = await env.CACHE.get(CACHE_KEY, 'json'); } catch (e) { console.error('Cache read failed:', e); }
  }
  const t = (d) => (d ? Date.parse(d.generated_at) || 0 : -1);
  return t(memo) > t(shared) ? memo : shared;
}

// Page loads never wait on ClickUp when a saved copy exists: the cron keeps
// that copy fresh. Only the very first load, with nothing saved, waits.
async function getData(env, ctx, fresh) {
  const cached = await readCache(env);
  if (!cached) return rebuild(env);
  const age = Date.now() - Date.parse(cached.generated_at);
  const withError = () => (lastError ? { ...cached, refresh_error: lastError } : cached);

  // Refresh button: fetch from ClickUp, but not more than once a minute, and
  // fall back to the saved copy if ClickUp is slow or failing.
  if (fresh && age >= MIN_REFRESH_MS) {
    const job = rebuild(env);
    if (ctx) ctx.waitUntil(job.catch(() => {}));
    try {
      return await Promise.race([job, new Promise((_, no) => setTimeout(() => no(new Error('ClickUp is taking too long to answer')), WAIT_MS))]);
    } catch (e) {
      return { ...cached, refresh_error: String(e && e.message || e) };
    }
  }

  // The copy is old (the cron has not refreshed it): show it now and refresh
  // in the background.
  if (age >= MAX_AGE_MS && ctx) ctx.waitUntil(rebuild(env).catch(() => {}));
  return age >= MAX_AGE_MS ? withError() : cached;
}

function rebuild(env) {
  // A rebuild cut off mid-way (Cloudflare stops background work after about
  // 30 seconds) never settles; don't let it block every later refresh.
  if (inflight && Date.now() - inflightAt > STUCK_MS) inflight = null;
  if (!inflight) {
    inflightAt = Date.now();
    const job = buildData(env)
      .then(async (data) => {
        memo = data;
        lastError = null;
        if (env.CACHE) {
          try { await env.CACHE.put(CACHE_KEY, JSON.stringify(data)); } catch (e) { console.error('Cache write failed:', e); }
        }
        return data;
      })
      .catch((e) => {
        lastError = String(e && e.message || e);
        console.error('Board refresh failed:', lastError);
        throw e;
      })
      .finally(() => { if (inflight === job) inflight = null; });
    inflight = job;
  }
  return inflight;
}

// ---------- ClickUp ----------

async function clickup(env, path, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((x) => qs.append(k + '[]', x));
    else if (v != null) qs.append(k, String(v));
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(API + path + '?' + qs, { headers: { Authorization: env.CLICKUP_TOKEN }, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    if (res.status === 429) {
      const reset = Number(res.headers.get('X-RateLimit-Reset')) * 1000;
      const wait = reset ? Math.min(Math.max(reset - Date.now(), 1000), 30000) : 5000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error('ClickUp ' + res.status + ' on ' + path + (text ? ': ' + text.slice(0, 200) : ''));
    }
    return res.json();
  }
  throw new Error('ClickUp rate limit: try again in a minute');
}

// Every page of /team/{id}/task for the given filters, a few pages at a time.
async function allTasks(env, params) {
  const out = [];
  let page = 0;
  let done = false;
  let truncated = false;
  while (!done) {
    if (page >= MAX_PAGES) { truncated = true; break; }
    const batch = [];
    for (let i = 0; i < PAGE_BATCH && page + i < MAX_PAGES; i++) batch.push(page + i);
    const got = await Promise.all(batch.map((p) => clickup(env, '/team/' + env.CLICKUP_TEAM_ID + '/task', { ...params, page: p })));
    for (const r of got) {
      const tasks = r.tasks || [];
      out.push(...tasks);
      if (r.last_page === true || tasks.length === 0) done = true;
    }
    page += batch.length;
  }
  const seen = new Set();
  return { tasks: out.filter((t) => (seen.has(t.id) ? false : seen.add(t.id))), truncated };
}

// ---------- dates in the board's timezone ----------

function zoned(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(new Date(ms));
  const g = (t) => parts.find((p) => p.type === t).value;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday'));
  return { y: +g('year'), m: +g('month'), d: +g('day'), h: +g('hour'), mi: +g('minute'), s: +g('second'), wd };
}

// UTC milliseconds of 00:00 on the given calendar day in tz.
function midnight(y, m, d, tz) {
  const guess = Date.UTC(y, m - 1, d);
  const z = zoned(guess, tz);
  const offset = Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - guess;
  const first = guess - offset;
  // Re-check once in case the offset changes across that midnight (DST).
  const z2 = zoned(first, tz);
  const offset2 = Date.UTC(z2.y, z2.m - 1, z2.d, z2.h, z2.mi, z2.s) - first;
  return guess - offset2;
}

function addDays(y, m, d, n) {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

const p2 = (n) => String(n).padStart(2, '0');
const isoDay = (o) => o.y + '-' + p2(o.m) + '-' + p2(o.d);

// ---------- row shapes (match the artifact's loaders) ----------

const num = (v) => (v == null || v === '' ? null : Number(v));
const tagsOf = (t) => (t.tags || []).map((x) => String(x && typeof x === 'object' ? x.name : x)).join(', ');
const who = (t) => (t.assignees || []).map((a) => a.username || a.email || '').filter(Boolean).join(', ');
const statusOf = (t) => (t.status && typeof t.status === 'object' ? t.status.status : t.status) || '';
const prioOf = (t) => (t.priority && typeof t.priority === 'object' ? t.priority.priority : t.priority) || '';
const listOf = (t) => (t.list ? t.list.name : '') || '';
// "Contact Name" is a workspace-level text custom field in ClickUp.
const contactOf = (t) => {
  const f = (t.custom_fields || []).find((x) => String(x.name || '').trim().toLowerCase() === 'contact name');
  return f && typeof f.value === 'string' ? f.value.trim() : '';
};
const base = (t) => ({ id: t.id, custom_id: t.custom_id || '', name: t.name || '', url: t.url || '', status: statusOf(t), list: listOf(t), assignees: who(t), contact: contactOf(t) });

export async function buildData(env) {
  if (!env.CLICKUP_TOKEN) {
    const e = new Error('CLICKUP_TOKEN is not set. Add it as a secret in Cloudflare.');
    e.status = 503;
    throw e;
  }
  if (!env.CLICKUP_TEAM_ID) throw new Error('CLICKUP_TEAM_ID is not set.');
  const tz = env.TIMEZONE || 'America/Chicago';
  const now = Date.now();
  const today = zoned(now, tz);
  const year = Number(env.YEAR) || today.y;

  const weekEnd = addDays(today.y, today.m, today.d, (7 - today.wd) % 7);
  const weekAgo = addDays(today.y, today.m, today.d, -7);
  const weekAgoMs = midnight(weekAgo.y, weekAgo.m, weekAgo.d, tz);
  const yearStartMs = midnight(year, 1, 1, tz);
  const yearEndMs = midnight(year + 1, 1, 1, tz);

  // 1) Every open task, whatever its due date (the page drops unassigned
  //    tasks due after this week).
  // 2) Every task touched since Jan 1, open or closed: covers tasks created
  //    this year, closed this year and closed in the last 7 days.
  const [open, year_] = await Promise.all([
    allTasks(env, {
      include_closed: false, subtasks: true, order_by: 'due_date', reverse: true,
    }),
    allTasks(env, {
      include_closed: true, subtasks: true, order_by: 'updated',
      date_updated_gt: Math.min(yearStartMs, weekAgoMs) - 1,
    }),
  ]);

  const monthOf = (ms) => { const z = zoned(ms, tz); return z.y + '-' + p2(z.m); };

  const tasks = open.tasks.map((t) => ({ ...base(t), due_ms: num(t.due_date), priority: prioOf(t), tags: tagsOf(t) }));

  const closed = [];
  const opened2026 = [];
  const closed2026 = [];
  for (const t of year_.tasks) {
    const closedMs = num(t.date_closed);
    const createdMs = num(t.date_created);
    if (closedMs != null && closedMs >= weekAgoMs) {
      closed.push({ ...base(t), due_ms: num(t.due_date), closed_ms: closedMs, tags: tagsOf(t) });
    }
    if (closedMs != null && closedMs >= yearStartMs && closedMs < yearEndMs) {
      closed2026.push({ month: monthOf(closedMs), ...base(t), closed_ms: closedMs, tags: tagsOf(t) });
    }
    if (createdMs != null && createdMs >= yearStartMs && createdMs < yearEndMs) {
      opened2026.push({ month: monthOf(createdMs), ...base(t), tags: tagsOf(t) });
    }
  }

  return {
    generated_at: new Date(now).toISOString(),
    params: { week_end: isoDay(weekEnd), week_ago: isoDay(weekAgo), year },
    datasets: {
      tasks: { rows: tasks, truncated: open.truncated },
      closed: { rows: closed, truncated: year_.truncated },
      opened_2026: { rows: opened2026, truncated: year_.truncated },
      closed_2026: { rows: closed2026, truncated: year_.truncated },
    },
  };
}

// ---------- Cloudflare Access sign-in check ----------
// Cloudflare Access puts a signed token on every request it lets through.
// Checking it here means the data stays private even if someone reaches the
// Worker by another URL that Access doesn't cover.

async function authorized(request, env) {
  if (env.ALLOW_UNAUTHENTICATED === 'true') return true;
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || cookie(request, 'CF_Authorization');
  if (!token) return false;
  try {
    const [h, p, s] = token.split('.');
    const header = JSON.parse(b64urlText(h));
    const payload = JSON.parse(b64urlText(p));
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(env.ACCESS_AUD)) return false;
    if (payload.iss !== 'https://' + env.ACCESS_TEAM_DOMAIN) return false;
    if (!payload.exp || payload.exp * 1000 < Date.now()) return false;
    const jwk = await accessKey(env, header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(s), new TextEncoder().encode(h + '.' + p));
  } catch {
    return false;
  }
}

async function accessKey(env, kid) {
  const fresh = jwksCache && Date.now() - jwksCache.at < 3600e3;
  if (!fresh || !jwksCache.keys.some((k) => k.kid === kid)) {
    const r = await fetch('https://' + env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs');
    if (!r.ok) return null;
    jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  return jwksCache.keys.find((k) => k.kid === kid) || null;
}

function cookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}

function b64urlBytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function b64urlText(s) { return new TextDecoder().decode(b64urlBytes(s)); }
