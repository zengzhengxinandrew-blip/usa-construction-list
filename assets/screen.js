/* 执行筛查视图：调用 /api/screen 分批运行，结果汇入台账查看器。
   API Key 只在服务端；本文件只持有用户输入的访问口令，存于 sessionStorage。 */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var B = window.ScreenBridge;
  if (!B) return;

  var state = { running: false, stop: false, tiers: [], done: [], logs: [], warns: [], startedAt: '', cutoff: '', states: '', activeBatch: '' };
  var STORE = 'us-screen-session';

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function localToday() {
    var d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function save() {
    try {
      sessionStorage.setItem(STORE, JSON.stringify({
        done: state.done, logs: state.logs, warns: state.warns,
        startedAt: state.startedAt, cutoff: state.cutoff, states: state.states,
        rows: B.getRows()
      }));
    } catch (e) { /* 隐私模式 / file:// 下可能不可用 */ }
  }
  function restore() {
    try {
      var s = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (!s) return;
      var rows = Array.isArray(s.rows) ? s.rows : [];
      var done = s.done || [];
      /* 旧会话只存了 done 没存 rows：状态与数据不一致时放弃 done，让批次重新执行，避免「已完成但 0 行」 */
      if (done.length && !rows.length && s.rows === undefined) {
        done = []; s.logs = []; s.warns = [];
      }
      if (rows.length) B.setRows(rows);
      state.done = done; state.logs = s.logs || []; state.warns = s.warns || [];
      state.startedAt = s.startedAt || ''; state.cutoff = s.cutoff || ''; state.states = s.states || '';
    } catch (e) { /* ignore */ }
  }
  function setStatus(txt, kind) {
    var el = $('#run-status');
    el.textContent = txt;
    el.className = 'run-status' + (kind ? ' ' + kind : '');
  }

  /* ---------------- 健康检查 ---------------- */
  function health() {
    fetch('api/health', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (h) {
      var items = [
        ['访问令牌', h.tokenConfigured ? '已配置' : '未配置', h.tokenConfigured],
        ['模型后端', h.llm === 'none' ? '未配置' : h.llm, h.llm !== 'none'],
        ['模型', h.model || '—', !!h.model],
        ['搜索接口', h.search === 'none' ? '未启用' : h.search, h.search !== 'none'],
        ['每日限流', h.rateLimit ? '已启用' : '未启用', true],
        ['每批上限', String(h.maxRows), true]
      ];
      $('#health-items').innerHTML = items.map(function (x) {
        return '<div class="hc-item"><span>' + esc(x[0]) + '</span><b class="' + (x[2] ? 'ok' : 'bad') + '">' + esc(x[1]) + '</b></div>';
      }).join('');
      $('#health-card').classList.add(h.ready ? 'ready' : 'not-ready');
      if (!h.ready) {
        var missing = [];
        if (!h.tokenConfigured) missing.push('SCREEN_TOKEN');
        if (h.llm === 'none') missing.push('模型凭据（AI_API_KEY + AI_BASE_URL 或 AI binding）');
        if (h.search === 'none') missing.push('搜索接口（SEARCH_PROVIDER + SEARCH_API_KEY）');
        setStatus('后端未就绪：缺少 ' + (missing.join('、') || '必要配置') + '，请按 DEPLOY.md 配置并重新部署后刷新。', 'err');
      } else setStatus('后端就绪（检索证据已启用，事实 URL 只取本批检索结果）。填写访问口令后可开始筛查。');
    }).catch(function () {
      $('#health-items').innerHTML = '<div class="hc-item"><span>后端连接</span><b class="bad">未连接</b></div>';
      $('#health-card').className = 'health-card not-ready';
      setStatus('未检测到 /api/health。本地 file:// 打开时后端不可用，请在 Cloudflare Pages 或 wrangler pages dev 下访问。', 'err');
    });
  }

  /* ---------------- 渲染 ---------------- */
  function renderTrack() {
    $('#batch-track').innerHTML = state.tiers.map(function (t) {
      var d = state.done.filter(function (x) { return x.batch === t; })[0];
      var cls = d ? (d.error ? 'err' : 'done') : (state.running && state.activeBatch === t ? 'running' : 'pending');
      var label = d ? (d.error ? '失败' : d.rows + ' 行') : (cls === 'running' ? '执行中' : '待执行');
      return '<div class="batch ' + cls + '"><b>' + t + '</b><span>' + label + '</span></div>';
    }).join('') || '<span class="log-empty">未选择批次</span>';
  }
  function renderLogs() {
    $('#log-box').innerHTML = state.logs.length ? state.logs.map(function (l) {
      return '<div class="log-item"><b>' + esc(l.batch) + '</b> · ' + esc(l.time) +
        (l.queries && l.queries.length ? '<div class="log-sub">检索词 ' + l.queries.length + ' 组（已执行 ' + (l.queriesRun == null ? l.queries.length : l.queriesRun) + ' 组）：' + esc(l.queries.join(' / ')) + '</div>' : '') +
        (l.sources && l.sources.length ? '<div class="log-sub">来源 ' + l.sources.length + ' 条：' + esc(l.sources.slice(0, 3).join(' · ')) + '</div>' : '') +
        (l.limits ? '<div class="log-sub">限制：' + esc(l.limits) + '</div>' : '') +
        (l.notes ? '<div class="log-sub">备注：' + esc(l.notes) + '</div>' : '') + '</div>';
    }).join('') : '<div class="log-empty">尚无日志</div>';
    $('#warn-box').innerHTML = state.warns.length ? state.warns.map(function (w) {
      return '<div class="warn-item">' + esc(w) + '</div>';
    }).join('') : '<div class="log-empty">尚无告警</div>';
  }
  function renderResult() {
    var st = B.getStats();
    $('#result-total').textContent = st.total;
    $('#run-statline').textContent = st.total
      ? '累计 ' + st.total + ' 行 · 涉及集团 ' + st.groups + ' 个 · 状态 ' + Object.keys(st.statuses).length + ' 种'
      : '';
    var done = state.done.filter(function (d) { return !d.error; });
    if (done.length) setStatus('已完成 ' + done.length + ' / ' + state.tiers.length + ' 个批次。', 'ok');
  }

  /* ---------------- 执行 ---------------- */
  function readForm() {
    var date = $('#r-date').value || localToday();
    var time = $('#r-time').value || '00:00';
    var tz = $('#r-tz').value;
    var states = ($('#r-states').value || '').split(/[,，、\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var tiers = $$('#view-run .checks input:checked').map(function (x) { return x.value; });
    var terms = ($('#r-terms').value || '').split(/[,，;；]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 4);
    return {
      cutoff: date + ' ' + time,
      timezone: tz,
      states: states,
      tiers: tiers,
      extraTerms: terms,
      maxRows: Math.min(Math.max(parseInt($('#r-max').value, 10) || 40, 1), 100),
      token: $('#r-token').value
    };
  }
  async function run() {
    if (state.running) return;
    var f = readForm();
    if (!f.tiers.length) { setStatus('请至少选择一个行业批次。', 'err'); return; }
    if (!f.token) { setStatus('请填写访问口令（服务端 SCREEN_TOKEN）。', 'err'); return; }
    state.tiers = f.tiers; state.stop = false; state.running = true;
    state.startedAt = new Date().toISOString(); state.cutoff = f.cutoff + ' ' + f.timezone;
    state.states = f.states.length ? f.states.join('、') : '美国 50 州及 DC';
    $('#r-start').disabled = true; $('#r-stop').disabled = false;
    renderTrack();

    for (var i = 0; i < f.tiers.length; i++) {
      if (state.stop) break;
      var t = f.tiers[i];
      if (state.done.some(function (d) { return d.batch === t && !d.error; })) { renderTrack(); continue; } // 续查：跳过已完成批次
      state.activeBatch = t;
      setStatus('正在执行 ' + t + ' 批次（' + (i + 1) + '/' + f.tiers.length + '）…', 'warn');
      renderTrack();
      try {
        var res = await fetch('api/screen', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-screen-token': f.token },
          body: JSON.stringify({
            batch: t, cutoff: f.cutoff, timezone: f.timezone, states: f.states,
            tiers: f.tiers, extraTerms: f.extraTerms, maxRows: f.maxRows
          })
        });
        var data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || ('HTTP ' + res.status));
        B.pushRows(data.rows || []);
        state.done.push({ batch: t, rows: (data.rows || []).length });
        state.logs.push({
          batch: t, time: new Date().toLocaleString('zh-CN'),
          queries: (data.coverage && data.coverage.queries) || [],
          queriesRun: (data.coverage && data.coverage.queriesRun) != null
            ? data.coverage.queriesRun
            : ((data.config && data.config.queriesRun) || 0),
          sources: (data.coverage && data.coverage.sources) || [],
          limits: (data.coverage && data.coverage.limits) || '',
          notes: (data.coverage && data.coverage.notes) || ''
        });
        (data.warnings || []).forEach(function (w) { state.warns.push('[' + t + '] ' + w); });
        (data.meta || []).forEach(function (m, k) {
          if (m && !m.crossChecked) state.warns.push('[' + t + '] 第 ' + (k + 1) + ' 行仅单一来源，须交叉核对');
        });
      } catch (e) {
        state.done.push({ batch: t, rows: 0, error: true });
        state.warns.push('[' + t + '] 执行失败：' + (e.message || e));
        setStatus(t + ' 批次失败：' + (e.message || e), 'err');
        break;
      }
      save(); renderTrack(); renderLogs(); renderResult();
    }
    state.running = false; state.activeBatch = '';
    $('#r-start').disabled = false; $('#r-stop').disabled = true;
    if (!state.stop && !state.done.some(function (d) { return d.error; })) setStatus('全部批次完成，共 ' + B.getRowCount() + ' 行候选记录。', 'ok');
    renderTrack();
  }

  /* ---------------- 导出 ---------------- */
  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function buildSummary() {
    var st = B.getStats();
    var L = [];
    L.push('# 美国全量筛查 · 筛查摘要（自动生成）');
    L.push('');
    L.push('- 资料截点：' + (state.cutoff || '未记录') + '（含时区）');
    L.push('- 实际运行时间：' + (state.startedAt ? new Date(state.startedAt).toLocaleString('zh-CN') : '未记录'));
    L.push('- 覆盖范围：' + (state.states || '美国 50 州及 DC'));
    L.push('- 已完成批次：' + state.done.filter(function (d) { return !d.error; }).map(function (d) { return d.batch; }).join('、') || '无');
    L.push('');
    L.push('## 统计');
    L.push('- 筛查记录总数：' + st.total);
    L.push('- 涉及集团/组织数：' + st.groups);
    L.push('- 各状态数量：' + (Object.keys(st.statuses).length ? Object.keys(st.statuses).map(function (k) { return k + ' ' + st.statuses[k]; }).join('；') : '无'));
    L.push('- 各层级数量：' + (Object.keys(st.tiers).length ? Object.keys(st.tiers).map(function (k) { return k + ' ' + st.tiers[k]; }).join('；') : '无'));
    L.push('');
    L.push('## 覆盖日志与限制');
    if (!state.logs.length) L.push('- 无');
    state.logs.forEach(function (l) {
      L.push('- [' + l.batch + '] ' + l.time + '；检索词 ' + (l.queries || []).length + ' 组；来源 ' + (l.sources || []).length + ' 条');
      if (l.limits) L.push('  - 限制：' + l.limits);
      if (l.notes) L.push('  - 备注：' + l.notes);
    });
    L.push('');
    L.push('## 告警与合规提示');
    if (!state.warns.length) L.push('- 无');
    state.warns.slice(0, 60).forEach(function (w) { L.push('- ' + w); });
    L.push('');
    L.push('## 边界声明');
    L.push('本结果由模型基于当批可获得的公开检索证据生成，属于「在已定义公开来源范围内的候选线索」，不覆盖所有美国项目，也不代表已完成 SKILL.md 第 9 节全部质量检查。州级许可库未逐一覆盖、非上市公司披露不足、单一来源未交叉核对等缺口须人工复核后方可作为结论使用。');
    return L.join('\n');
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    $('#r-date').value = localToday();
    try { $('#r-token').value = sessionStorage.getItem('us-screen-token') || ''; } catch (e) { /* ignore */ }
    restore();
    state.tiers = $$('#view-run .checks input:checked').map(function (x) { return x.value; });
    renderTrack(); renderLogs(); renderResult(); health();

    $('#r-start').addEventListener('click', function () {
      try { sessionStorage.setItem('us-screen-token', $('#r-token').value); } catch (e) { /* ignore */ }
      run();
    });
    $('#r-stop').addEventListener('click', function () { state.stop = true; setStatus('已请求停止，当前批次结束后终止。', 'warn'); });
    $('#r-clear').addEventListener('click', function () {
      state.done = []; state.logs = []; state.warns = []; state.startedAt = ''; state.cutoff = ''; state.states = ''; state.activeBatch = '';
      B.clearRows(); save(); renderTrack(); renderLogs(); renderResult();
      setStatus('已清空结果，可重新筛查。');
    });
    $('#r-view').addEventListener('click', function () { B.go('viewer'); });
    $('#r-csv').addEventListener('click', function () {
      var text = B.exportCSV();
      if (!text) { setStatus('尚无结果可导出。', 'err'); return; }
      download('美国全量筛查_' + localToday().replace(/-/g, '') + '.csv', '\uFEFF' + text, 'text/csv;charset=utf-8');
      setStatus('已导出 28 列 UTF-8 BOM CSV。', 'ok');
    });
    $('#r-summary').addEventListener('click', function () {
      download('美国全量筛查_摘要_' + localToday().replace(/-/g, '') + '.md', buildSummary(), 'text/markdown;charset=utf-8');
      setStatus('已导出筛查摘要。', 'ok');
    });
  }
  init();
})();
