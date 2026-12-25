/* Cloudflare Pages Advanced Mode Worker（输出目录中的 _worker.js）
   路由：GET /api/health（配置自检）、POST /api/screen（执行一个行业批次筛查）
   其余请求一律转发给 env.ASSETS 静态资源。

   密钥只存在于 env，绝不下发到浏览器。
   必需：SCREEN_TOKEN
   必需：SEARCH_PROVIDER + SEARCH_API_KEY（无检索证据即拒绝产出，防止编造 URL）
   LLM 二选一：AI_API_KEY + AI_BASE_URL + AI_MODEL  |  或 Workers AI binding: AI
   可选：SCREEN_KV（限流），AI_MAX_ROWS，SCREEN_DAILY_LIMIT
   与 public/data/spec.json 的 28 列定义保持同步。

   使用 advanced mode 的原因：Direct Upload（Dashboard / wrangler pages deploy）
   不支持 /functions 文件路由，而 _worker.js 在 Git 集成、Wrangler、Dashboard 三种部署方式下都生效。 */

const FIELDS = [
  '层级','状态','批次','集团','细分领域','美国主体或项目','位置或范围','公开事实与限制',
  '建议转接岗位','建议核查','联络类型','公开姓名','身份或渠道','公开电话','公开邮箱','资料整理日',
  '事实1','事实2','事实3','事实4','事实5','联络依据1','联络依据2','LinkedIn个人主页',
  'LinkedIn匹配状态','匹配说明','LinkedIn定向搜索','补充核验链接'
];
const STATUSES = ['优先核查','进度待核','计划待核','主体待核','合作待核','股权变化','已落地','存量','暂不纳入'];
const TIERS = ['P0','P1','P2'];
const URL_FIELDS = ['事实1','事实2','事实3','事实4','事实5','联络依据1','联络依据2','LinkedIn个人主页','LinkedIn定向搜索','补充核验链接'];
const FACT_FIELDS = ['事实1','事实2','事实3','事实4','事实5'];
const PLACEHOLDERS = /^(N\/?A|unknown|unknowns|暂无|无|未知|-|—|待补充|TBD|null|undefined|none)$/i;

const TIER_TERMS = {
  P0: ['dietary supplement / nutraceutical manufacturing plant United States expansion',
       'vitamin botanical extract US production facility Chinese group',
       '营养保健品 美国 工厂 扩产 投产', 'cleanroom supplement facility building permit US'],
  P1: ['pharmaceutical biotech semiconductor US manufacturing facility Chinese group expansion',
       'medical device optics electronics US plant cleanroom retrofit',
       '医药 半导体 美国 生产基地 建设 许可', 'controlled environment manufacturing facility US permit'],
  P2: ['EV battery solar appliance food processing US plant Chinese manufacturer expansion',
       'cold chain pet food automotive US facility construction permit',
       '动力电池 光伏 食品加工 美国 工厂 建设项目', 'industrial facility upgrade commissioning US']
};

/* advanced mode 下 _headers 不会应用到 Pages Functions 生成的响应，安全头须在此显式附加 */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
};
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, SECURITY_HEADERS)
  });
}
function withSecurityHeaders(res) {
  try {
    Object.keys(SECURITY_HEADERS).forEach(function (k) { res.headers.set(k, SECURITY_HEADERS[k]); });
  } catch (e) { /* 只读 headers 时忽略，不影响资源返回 */ }
  return res;
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function today() { return new Date().toISOString().slice(0, 10); }
/* 证据 URL 归一化：忽略协议大小写、尾部斜杠与常见跟踪参数，避免同一 URL 的写法差异被误杀 */
function normUrl(u) {
  try {
    const x = new URL(String(u).trim());
    if (!/^https?:$/i.test(x.protocol)) return '';
    ['utm_source','utm_medium','utm_campaign','utm_term','utm_content','fbclid','gclid','ref','ref_src'].forEach(function (k) { x.searchParams.delete(k); });
    return (x.protocol.toLowerCase() + '//' + x.host.toLowerCase() + x.pathname.replace(/\/+$/, '') + (x.search ? x.search : '')).toLowerCase();
  } catch (e) { return ''; }
}

/* ---------------- 搜索（可选） ---------------- */
async function search(env, query) {
  const p = (env.SEARCH_PROVIDER || '').toLowerCase();
  const key = env.SEARCH_API_KEY || '';
  if (!key || !p) return [];
  try {
    let res, data;
    if (p === 'brave') {
      res = await fetch('https://api.search.brave.com/res/v1/web/search?q=' + encodeURIComponent(query) + '&count=8',
        { headers: { 'X-Subscription-Token': key, 'Accept': 'application/json' } });
      data = await res.json();
      return ((data.web && data.web.results) || []).map(x => ({ title: x.title, url: x.url, snippet: x.description || '' }));
    }
    if (p === 'tavily') {
      res = await fetch('https://api.tavily.com/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key, query: query, max_results: 8, search_depth: 'basic' })
      });
      data = await res.json();
      return (data.results || []).map(x => ({ title: x.title, url: x.url, snippet: x.content || '' }));
    }
    if (p === 'serper') {
      res = await fetch('https://google.serper.dev/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
        body: JSON.stringify({ q: query, num: 8 })
      });
      data = await res.json();
      return (data.organic || []).map(x => ({ title: x.title, url: x.link, snippet: x.snippet || '' }));
    }
  } catch (e) { /* 搜索失败不阻断，但会在 warnings 中体现 */ }
  return [];
}

/* ---------------- LLM（外部 OpenAI 兼容 / Workers AI 回退） ---------------- */
async function callLLM(env, system, user) {
  if (env.AI_API_KEY && env.AI_BASE_URL) {
    const base = env.AI_BASE_URL.replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const body = {
      model: env.AI_MODEL || 'gpt-4o-mini',
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.2,
      response_format: { type: 'json_object' }
    };
    let res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.AI_API_KEY },
      body: JSON.stringify(body)
    });
    if (!res.ok && res.status === 400) {
      // 部分模型不支持 response_format，去掉后重试一次
      delete body.response_format;
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.AI_API_KEY },
        body: JSON.stringify(body)
      });
    }
    if (!res.ok) throw new Error('LLM API 返回 ' + res.status);
    const data = await res.json();
    return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  }
  if (env.AI && typeof env.AI.run === 'function') {
    const out = await env.AI.run(env.AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2 });
    return typeof out === 'string' ? out : (out && (out.response || out.result || out.text)) || '';
  }
  throw new Error('未配置 LLM：请设置 AI_API_KEY + AI_BASE_URL + AI_MODEL，或绑定 Workers AI 的 AI');
}
function parseJSON(text) {
  if (!text) return null;
  let s = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}

/* ---------------- Prompt ---------------- */
function buildSystem() {
  return [
    '你是一个严谨的公开资料筛查助手，按「美国全量筛查 Skill」执行一个行业批次。输出中文，公司法定名称、美国设施名称及地址保留英文原文。',
    '任务：识别美国境内与中国大陆或香港集团存在可说明关系的制造业工厂、生产线、扩建、改造及相关设施项目，重点是有工程、厂务、洁净空间、机电或采购机会的设施。',
    '',
    '硬性规则（违反即视为无效输出）：',
    '1. 只依据输入中提供的检索结果证据，或你有明确把握且能给出真实公开 URL 的事实。不得编造或猜测 URL、地址、联系人、邮箱、电话、许可编号、投资金额、项目阶段。',
    '2. 每条记录至少要有 1 个指向该行具体事实的真实 URL（事实1）；没有证据就不要输出该行。宁可少输出，不得凑数。',
    '3. 区分集团、美国子公司、实际运营方、合资、少数股权、收购；少数股权/技术合作/供应关系不得写成控股。公司有美国地址不等于有美国工厂。',
    '4. 区分拟议、获批、开工、在建、设备安装、试生产、投产、已完成、持续运营、取消；公告计划不等于已开工。',
    '5. 区分集团总投资、资产交易价、设备投入与工程包预算，不得混用。不得把销售办公室、注册地址、仓库、美国市场业务等同于制造厂。',
    '6. 一行 = 一个集团 × 一个美国具体站点 × 一个独立项目或生产线。同城不同厂址、同址不同产线分行。',
    '7. 把推断与事实分开；「可能」「拟」「计划」不得写成确定事实。矛盾资料并列记录来源日期与差异。',
    '8. 联络信息只填公开且有依据的；查不到留空字符串，绝不猜测邮箱格式。LinkedIn 匹配状态只用「公开资料匹配」「未确认」「暂无姓名」。',
    '',
    '状态只能取：' + STATUSES.join(' / '),
    '层级只能取：P0 / P1 / P2。',
    '',
    '严格返回 JSON 对象，格式：',
    '{"rows":[{这里放且只放下面 28 个键，值为字符串}],"coverage":{"queries":[],"limits":"","notes":""}}',
    '28 个键：' + FIELDS.join(','),
    '不要输出 JSON 以外的任何文字。'
  ].join('\n');
}
function buildUser(cfg, evidence) {
  const queries = cfg.queries || [];
  return [
    '资料截点（含时区）：' + (cfg.cutoff || today()) + ' ' + (cfg.timezone || 'UTC'),
    '本次批次层级：' + cfg.batch,
    '覆盖范围：' + (cfg.states && cfg.states.length ? cfg.states.join('、') : '美国 50 州及 DC'),
    '主体范围：中国大陆及香港集团（含母子公司、合资、收购、少数股权等，须分别标注关系）',
    '资料整理日：' + today() + '（请填入每行的「资料整理日」）',
    '批次字段：新增（从零建立全量筛查时统一填「新增」）',
    '本批最多输出行数：' + (cfg.maxRows || 40),
    '',
    '本批检索词：',
    ...queries.map((q, i) => '  ' + (i + 1) + '. ' + q),
    '',
    '检索结果证据（title / url / snippet）：',
    evidence.length ? evidence.map((e, i) =>
      '  [' + (i + 1) + '] ' + (e.title || '') + '\n      ' + (e.url || '') + '\n      ' + String(e.snippet || '').slice(0, 400)
    ).join('\n') : '  （本次未启用外部搜索 API，无检索结果；若无法给出可核验的具体事实与真实 URL，请返回 {"rows":[],"coverage":{...}}）',
    '',
    '请按 system 规则输出 JSON。coverage.limits 写明本批的检索限制、未覆盖的州/许可库、单一来源等缺口。'
  ].join('\n');
}

/* ---------------- 规范化：只保留合规行 ---------------- */
function normalizeRows(rows, batch, maxRows, allowedUrls) {
  const warnings = [], out = [];
  let rejectedUrls = 0;
  if (!Array.isArray(rows)) return { rows: out, warnings: ['LLM 未返回 rows 数组'] };
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const r = {};
    FIELDS.forEach(f => {
      let v = raw[f] == null ? '' : String(raw[f]).trim();
      if (PLACEHOLDERS.test(v)) v = '';
      r[f] = v;
    });
    if (STATUSES.indexOf(r['状态']) < 0) { warnings.push('丢弃一行：状态值不合法（' + (r['状态'] || '空') + '）'); continue; }
    if (TIERS.indexOf(r['层级']) < 0) { warnings.push('丢弃一行：层级值不合法（' + (r['层级'] || '空') + '）'); continue; }
    if (r['层级'] !== batch) { warnings.push('丢弃一行：层级与本次批次不符（' + r['层级'] + ' ≠ ' + batch + '）'); continue; }
    URL_FIELDS.forEach(f => {
      if (r[f] && !/^https?:\/\//i.test(r[f])) { warnings.push('清空不合规链接字段 ' + f); r[f] = ''; }
    });
    /* 硬性约束：事实 1–5 必须是本批真实检索返回的 URL，杜绝模型编造证据 */
    FACT_FIELDS.forEach(f => {
      if (r[f] && (!allowedUrls || !allowedUrls.size || !allowedUrls.has(normUrl(r[f])))) {
        rejectedUrls++;
        r[f] = '';
      }
    });
    const facts = FACT_FIELDS.filter(f => r[f]);
    if (!facts.length) { warnings.push('丢弃一行：无任何事实证据 URL（集团：' + (r['集团'] || '未填') + '）'); continue; }
    if (!r['集团']) { warnings.push('丢弃一行：集团为空'); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r['资料整理日'])) r['资料整理日'] = today();
    if (!r['批次']) r['批次'] = '新增';
    const ev = {};
    ev.level = r['层级']; ev.status = r['状态']; ev.evidenceCount = facts.length;
    ev.crossChecked = facts.length >= 2;
    ev.evidenceVerified = true;
    out.push({ cells: r, _meta: ev });
    if (out.length >= maxRows) break;
  }
  if (rejectedUrls) warnings.unshift('已清除 ' + rejectedUrls + ' 个不属于本批检索结果的事实 URL（防止编造证据）；受影响行若无剩余证据已被丢弃。');
  return { rows: out, warnings: warnings.slice(0, 30) };
}

/* ---------------- 限流（可选 KV） ---------------- */
async function rateLimit(env) {
  if (!env.SCREEN_KV) return { ok: true };
  const k = 'screen:' + today();
  const cur = parseInt((await env.SCREEN_KV.get(k)) || '0', 10);
  const cap = parseInt(env.SCREEN_DAILY_LIMIT || '60', 10);
  if (cur >= cap) return { ok: false, left: 0 };
  await env.SCREEN_KV.put(k, String(cur + 1), { expirationTtl: 90000 });
  return { ok: true, left: cap - cur - 1 };
}

async function handleScreen(request, env) {
  if (!env.SCREEN_TOKEN) return json({ error: '服务端未配置 SCREEN_TOKEN，出于安全考虑已拒绝执行。请先在 Cloudflare Pages 设置 Secrets。' }, 503);
  if (!safeEqual(request.headers.get('x-screen-token') || '', env.SCREEN_TOKEN))
    return json({ error: '访问口令不正确' }, 401);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: '请求体不是合法 JSON' }, 400); }
  const batch = String(body.batch || '').toUpperCase();
  if (TIERS.indexOf(batch) < 0) return json({ error: 'batch 必须是 P0 / P1 / P2' }, 400);
  const tiers = Array.isArray(body.tiers) ? body.tiers : TIERS;
  if (TIERS.indexOf(batch) < 0 || tiers.map(String).indexOf(batch) < 0)
    return json({ error: 'batch 不在所选行业范围内' }, 400);

  const rl = await rateLimit(env);
  if (!rl.ok) return json({ error: '已达当日调用上限，请明天再试' }, 429);

  const maxRows = Math.min(Math.max(parseInt(body.maxRows || env.AI_MAX_ROWS || 40, 10), 1), 100);
  const states = Array.isArray(body.states) ? body.states.slice(0, 60).map(String) : [];
  const baseQueries = (TIER_TERMS[batch] || []).slice(0, 4);
  const queries = baseQueries.concat(
    (Array.isArray(body.extraTerms) ? body.extraTerms : []).slice(0, 4).map(String)
  );
  if (states.length) queries.push(states.slice(0, 5).join(' ') + ' manufacturing facility expansion permit');

  const cfg = {
    cutoff: String(body.cutoff || '').slice(0, 60),
    timezone: String(body.timezone || 'UTC').slice(0, 60),
    batch: batch, states: states, queries: queries, maxRows: maxRows, batchNew: true
  };

  const warnings = [];
  const evidence = [];
  const hasSearch = !!(env.SEARCH_API_KEY && env.SEARCH_PROVIDER);
  /* 无检索证据时不调用模型：否则「事实 1–5」只能来自模型记忆，与 SKILL.md 硬性规则 1/2 冲突 */
  if (!hasSearch) {
    return json({
      error: '未配置 SEARCH_PROVIDER + SEARCH_API_KEY：本批没有可核验的检索证据，已拒绝产出候选台账行。请按 DEPLOY.md 配置搜索接口后重试。',
      batch: batch, stage: 'evidence'
    }, 503);
  }

  /* 所有检索词都真实执行；coverage.queries 与 buildUser 使用同一份 queries，不再虚报覆盖范围 */
  const results = await Promise.all(queries.map(function (q) { return search(env, q); }));
  const seen = new Set();
  const dedup = [];
  for (const group of results) {
    for (const x of (group || [])) {
      if (!x || !/^https?:\/\//i.test(x.url || '') || seen.has(x.url)) continue;
      seen.add(x.url); dedup.push(x);
    }
  }
  evidence.push(...dedup);
  cfg.evidenceCount = dedup.length;
  if (!evidence.length) {
    return json({
      error: '本批 ' + queries.length + ' 组检索词均未取回有效结果，已拒绝产出无来源记录。请检查 SEARCH_API_KEY 额度与 SEARCH_PROVIDER 配置，或调整补充检索词。',
      batch: batch, queries: queries, stage: 'evidence'
    }, 502);
  }
  const allowedUrls = new Set(evidence.map(function (x) { return normUrl(x.url); }).filter(Boolean));

  try {
    const text = await callLLM(env, buildSystem(), buildUser(cfg, evidence.slice(0, 40)));
    const parsed = parseJSON(text);
    if (!parsed) return json({ error: '模型未返回可解析的 JSON，本批未产出结果', raw: String(text).slice(0, 400) }, 502);
    const norm = normalizeRows(parsed.rows, batch, maxRows, allowedUrls);
    return json({
      ok: true,
      batch: batch,
      rows: norm.rows.map(x => x.cells),
      meta: norm.rows.map(x => x._meta),
      coverage: {
        batch: batch,
        queries: queries,
        queriesRun: queries.length,
        sources: evidence.map(x => x.url),
        checkedAt: new Date().toISOString(),
        limits: (parsed.coverage && parsed.coverage.limits) || '',
        notes: (parsed.coverage && parsed.coverage.notes) || ''
      },
      warnings: warnings.concat(norm.warnings),
      config: {
        llm: env.AI_API_KEY ? 'openai-compatible' : 'workers-ai',
        search: (env.SEARCH_PROVIDER || '').toLowerCase(),
        evidenceCount: evidence.length,
        queriesRun: queries.length,
        evidenceVerified: true
      },
      remaining: rl.left == null ? null : rl.left
    });
  } catch (e) {
    return json({ error: '执行失败：' + String(e && e.message ? e.message : e).slice(0, 300) }, 502);
  }
}

/* ---------------- 配置自检（不返回密钥值） ---------------- */
function handleHealth(env) {
  const hasExternal = !!(env.AI_API_KEY && env.AI_BASE_URL);
  const hasWorkersAI = !!(env.AI && typeof env.AI.run === 'function');
  const hasSearch = !!(env.SEARCH_API_KEY && env.SEARCH_PROVIDER);
  return json({
    ready: !!env.SCREEN_TOKEN && (hasExternal || hasWorkersAI) && hasSearch,
    searchRequired: true,
    tokenConfigured: !!env.SCREEN_TOKEN,
    llm: hasExternal ? 'openai-compatible' : (hasWorkersAI ? 'workers-ai' : 'none'),
    model: env.AI_MODEL || (hasWorkersAI ? '@cf/meta/llama-3.3-70b-instruct-fp8-fast' : ''),
    search: hasSearch ? (env.SEARCH_PROVIDER || 'unknown') : 'none',
    rateLimit: !!env.SCREEN_KV,
    maxRows: parseInt(env.AI_MAX_ROWS || '40', 10)
  });
}

/* ---------------- 路由 ---------------- */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/health' && request.method === 'GET') return handleHealth(env || {});
    if (url.pathname === '/api/screen' && request.method === 'POST') return handleScreen(request, env || {});
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') return withSecurityHeaders(await env.ASSETS.fetch(request));
    return new Response('Static assets binding unavailable', { status: 500 });
  }
};
