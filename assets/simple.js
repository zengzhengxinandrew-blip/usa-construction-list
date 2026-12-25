/* 简化版单页：运行 Skill → 生成台账 → 下载文件
   密钥只在服务端 env；本文件只持有用户输入的访问口令（sessionStorage）。 */
(function () {
  'use strict';
  var SPEC = window.SPEC || {};
  var FIELDS = (SPEC.fields || []).map(function (f) { return f.n; });
  var FACT = ['事实1', '事实2', '事实3', '事实4', '事实5'];
  var TIERS = ['P0', 'P1', 'P2'];
  var STORE = 'us-simple-session';
  var TOKEN_KEY = 'us-simple-token';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var state = {
    running: false, stop: false, active: '',
    rows: [], done: [], logs: [], warns: [],
    startedAt: '', cutoff: '', states: ''
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function localToday() {
    var d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function setStatus(txt, kind) {
    var el = $('#status');
    el.textContent = txt;
    el.className = 'status' + (kind ? ' ' + kind : '');
  }
  function save() {
    try {
      sessionStorage.setItem(STORE, JSON.stringify({
        rows: state.rows, done: state.done, logs: state.logs, warns: state.warns,
        startedAt: state.startedAt, cutoff: state.cutoff, states: state.states
      }));
    } catch (e) { /* 隐私模式下忽略 */ }
  }
  function restore() {
    try {
      var s = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (!s) return;
      state.rows = Array.isArray(s.rows) ? s.rows : [];
      state.done = Array.isArray(s.done) ? s.done : [];
      state.logs = Array.isArray(s.logs) ? s.logs : [];
      state.warns = Array.isArray(s.warns) ? s.warns : [];
      state.startedAt = s.startedAt || ''; state.cutoff = s.cutoff || ''; state.states = s.states || '';
    } catch (e) { /* ignore */ }
  }

  /* ---------------- 后端自检 ---------------- */
  function health() {
    fetch('api/health', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (h) {
      var card = $('#health');
      card.className = 'health ' + (h.ready ? 'ready' : 'bad');
      if (h.ready) {
        $('#health-text').textContent = '后端就绪 · 模型 ' + esc(h.llm || '') + ' · 搜索 ' + esc(h.search || '');
        if (!state.rows.length) setStatus('填好访问口令后点「开始运行」。');
      } else {
        var miss = [];
        if (!h.tokenConfigured) miss.push('SCREEN_TOKEN');
        if (h.llm === 'none') miss.push('模型凭据');
        if (h.search === 'none') miss.push('搜索接口');
        $('#health-text').textContent = '后端未就绪 · 缺 ' + (miss.join('、') || '必要配置') + '（见 DEPLOY.md）';
        setStatus('后端未就绪，运行会被拒绝。请在 Cloudflare 项目 Settings → Variables and Secrets 配置后重新部署。', 'err');
      }
    }).catch(function () {
      $('#health').className = 'health bad';
      $('#health-text').textContent = '后端连接 · 未连接';
      setStatus('未检测到 /api/health。本地 file:// 打开时后端不可用，请通过 Cloudflare Pages 域名访问。', 'err');
    });
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    var selected = $$('.checks input:checked').map(function (x) { return x.value; });
    $('#track').innerHTML = selected.length ? selected.map(function (t) {
      var d = state.done.filter(function (x) { return x.batch === t; })[0];
      var cls = d ? (d.error ? 'err' : 'done') : (state.running && state.active === t ? 'running' : '');
      var label = d ? (d.error ? '失败' : d.rows + ' 行') : (cls === 'running' ? '运行中' : '待执行');
      return '<div class="batch ' + cls + '"><b>' + t + '</b><span>' + label + '</span></div>';
    }).join('') : '<div class="batch"><b>—</b><span>未选择批次</span></div>';

    $('#count').textContent = state.rows.length;
    $('#result-note').textContent = state.rows.length ? '条候选记录，可下载文件' : '条记录 · 运行后生成文件';
    var can = state.rows.length > 0;
    $('#dl-csv').disabled = !can;
    $('#dl-summary').disabled = !can;

    $('#logbox').innerHTML = (state.logs.concat(state.warns.map(function (w) { return '[告警] ' + w; }))).length
      ? state.logs.concat(state.warns.map(function (w) { return '[告警] ' + w; })).map(function (l) { return '<div>' + esc(l) + '</div>'; }).join('')
      : '<div class="empty">尚无日志</div>';

    var box = $('#preview');
    if (!state.rows.length) { box.innerHTML = '<div class="empty">运行后这里会显示结果预览</div>'; return; }
    var cols = ['集团', '层级', '状态', '美国主体或项目', '位置或范围', '事实1'];
    var html = '<table><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
    state.rows.slice(0, 20).forEach(function (r) {
      html += '<tr>' + cols.map(function (c) {
        var v = String(r[c] || '');
        if (c === '事实1' && /^https?:\/\//i.test(v)) return '<td><a href="' + esc(v) + '" target="_blank" rel="noopener">打开链接 ↗</a></td>';
        return '<td title="' + esc(v) + '">' + (v ? esc(v) : '—') + '</td>';
      }).join('') + '</tr>';
    });
    html += '</tbody></table>' + (state.rows.length > 20
      ? '<div class="empty">仅预览前 20 行，完整数据请下载 CSV</div>' : '');
    box.innerHTML = html;
  }

  /* ---------------- 运行 ---------------- */
  function readForm() {
    var states = ($('#f-states').value || '').split(/[,，、\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    return {
      token: $('#f-token').value,
      tiers: $$('.checks input:checked').map(function (x) { return x.value; }),
      states: states,
      extraTerms: ($('#f-terms').value || '').split(/[,，;；]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 4),
      maxRows: Math.min(Math.max(parseInt($('#f-max').value, 10) || 40, 1), 100),
      cutoff: localToday() + ' 18:00',
      timezone: 'Asia/Shanghai'
    };
  }
  async function run() {
    if (state.running) return;
    var f = readForm();
    if (!f.tiers.length) { setStatus('请至少选择一个行业批次。', 'err'); return; }
    if (!f.token) { setStatus('请填写访问口令（服务端 SCREEN_TOKEN）。', 'err'); return; }
    state.running = true; state.stop = false;
    state.startedAt = new Date().toISOString();
    state.cutoff = f.cutoff + ' ' + f.timezone;
    state.states = f.states.length ? f.states.join('、') : '美国 50 州及 DC';
    $('#start').disabled = true; $('#stop').disabled = false;
    render();

    for (var i = 0; i < f.tiers.length; i++) {
      if (state.stop) break;
      var t = f.tiers[i];
      if (state.done.some(function (d) { return d.batch === t && !d.error; })) { render(); continue; }
      state.active = t;
      setStatus('正在运行 ' + t + ' 批次（' + (i + 1) + '/' + f.tiers.length + '）…', 'warn');
      render();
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
        var got = data.rows || [];
        state.rows = state.rows.concat(got);
        state.done.push({ batch: t, rows: got.length });
        state.logs.push('[' + t + '] ' + new Date().toLocaleString('zh-CN') + ' · 产出 ' + got.length + ' 行 · 检索 ' +
          ((data.coverage && data.coverage.queriesRun) || 0) + ' 组 · 来源 ' + ((data.coverage && data.coverage.sources) || []).length + ' 条');
        (data.warnings || []).forEach(function (w) { state.warns.push('[' + t + '] ' + w); });
        (data.meta || []).forEach(function (m, k) {
          if (m && !m.crossChecked) state.warns.push('[' + t + '] 第 ' + (k + 1) + ' 行仅单一来源，须交叉核对');
        });
      } catch (e) {
        state.done.push({ batch: t, rows: 0, error: true });
        state.warns.push('[' + t + '] 运行失败：' + (e.message || e));
        setStatus(t + ' 批次失败：' + (e.message || e), 'err');
        break;
      }
      save(); render();
    }
    state.running = false; state.active = '';
    $('#start').disabled = false; $('#stop').disabled = true;
    if (!state.stop && !state.done.some(function (d) { return d.error; }))
      setStatus('全部批次完成，共 ' + state.rows.length + ' 条记录。可以下载文件了。', 'ok');
    render();
  }

  /* ---------------- 生成并下载文件 ---------------- */
  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function toArrays() {
    return state.rows.map(function (r) { return FIELDS.map(function (h) { return String(r[h] == null ? '' : r[h]); }); });
  }
  function csvText() {
    var q = function (v) { return /[",\n\r]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v; };
    return FIELDS.map(q).join(',') + '\n' +
      toArrays().map(function (r) { return r.map(q).join(','); }).join('\n') + '\n';
  }
  function summaryText() {
    var sc = {}, tc = {}, groups = {}, evidence = 0;
    state.rows.forEach(function (r) {
      var s = r['状态'] || '', t = r['层级'] || '', g = r['集团'] || '';
      if (s) sc[s] = (sc[s] || 0) + 1;
      if (t) tc[t] = (tc[t] || 0) + 1;
      if (g) groups[g] = 1;
      if (FACT.some(function (n) { return /^https?:/.test(r[n] || ''); })) evidence++;
    });
    var L = [];
    L.push('# 美国全量筛查 · 筛查摘要（自动生成）', '');
    L.push('- 资料截点：' + (state.cutoff || '未记录'));
    L.push('- 实际运行时间：' + (state.startedAt ? new Date(state.startedAt).toLocaleString('zh-CN') : '未记录'));
    L.push('- 覆盖范围：' + (state.states || '美国 50 州及 DC'));
    L.push('- 已完成批次：' + (state.done.filter(function (d) { return !d.error; }).map(function (d) { return d.batch; }).join('、') || '无'));
    L.push('', '## 统计');
    L.push('- 记录总数：' + state.rows.length);
    L.push('- 涉及集团/组织数：' + Object.keys(groups).length);
    L.push('- 含证据链接的行：' + evidence);
    L.push('- 各状态：' + (Object.keys(sc).length ? Object.keys(sc).map(function (k) { return k + ' ' + sc[k]; }).join('；') : '无'));
    L.push('- 各层级：' + (Object.keys(tc).length ? Object.keys(tc).map(function (k) { return k + ' ' + tc[k]; }).join('；') : '无'));
    L.push('', '## 覆盖日志');
    if (!state.logs.length) L.push('- 无');
    state.logs.forEach(function (l) { L.push('- ' + l); });
    L.push('', '## 告警与合规提示');
    if (!state.warns.length) L.push('- 无');
    state.warns.slice(0, 60).forEach(function (w) { L.push('- ' + w); });
    L.push('', '## 边界声明');
    L.push('本结果由模型基于当批可获得的公开检索证据生成，属于「在已定义公开来源范围内的候选线索」，不覆盖所有美国项目，也不代表已完成 SKILL.md 第 9 节全部质量检查。州级许可库未逐一覆盖、非上市公司披露不足、单一来源未交叉核对等缺口须人工复核后方可作为结论使用。');
    return L.join('\n');
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    restore();
    try { $('#f-token').value = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { /* ignore */ }
    render(); health();
    $('#start').addEventListener('click', function () {
      try { sessionStorage.setItem(TOKEN_KEY, $('#f-token').value); } catch (e) { /* ignore */ }
      run();
    });
    $('#stop').addEventListener('click', function () {
      state.stop = true; setStatus('已请求停止，当前批次结束后终止。', 'warn');
    });
    $('#clear').addEventListener('click', function () {
      state.rows = []; state.done = []; state.logs = []; state.warns = [];
      state.startedAt = ''; state.cutoff = ''; state.states = '';
      save(); render(); setStatus('已清空结果，可重新运行。');
    });
    $('#dl-csv').addEventListener('click', function () {
      if (!state.rows.length) return;
      download('美国全量筛查_' + localToday().replace(/-/g, '') + '.csv', '\uFEFF' + csvText(), 'text/csv;charset=utf-8');
      setStatus('已下载 28 列 UTF-8 BOM CSV。', 'ok');
    });
    $('#dl-summary').addEventListener('click', function () {
      if (!state.rows.length) return;
      download('美国全量筛查_摘要_' + localToday().replace(/-/g, '') + '.md', summaryText(), 'text/markdown;charset=utf-8');
      setStatus('已下载筛查摘要。', 'ok');
    });
  }
  init();
  window.SimpleApp = { state: state, csvText: csvText, summaryText: summaryText, render: render, run: run, FIELDS: FIELDS };
})();
