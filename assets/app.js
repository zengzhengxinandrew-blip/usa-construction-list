/* us-construction-list · Skill 交付文件浏览器
   纯前端、无依赖。SPEC 与 SKILL_MD 由 assets/bundle.js 内联注入，
   因此 file:// 直接打开与 Cloudflare Pages 静态托管均可运行。 */
(function () {
  'use strict';
  var SPEC = window.SPEC || {};
  var SKILL_MD = window.SKILL_MD || '';

  var VIEWS = {
    overview:     ['概览', '美国全量筛查 Skill', '从公开证据出发，构建可追溯的美国制造设施筛查台账'],
    deliverables: ['交付文件', 'Skill 产生的四类文件', 'CSV 主台账 · Excel 工作簿 · 筛查摘要 · 归档 ZIP'],
    viewer:       ['台账查看器', '28 列台账 · 网页浏览', '载入 Skill 生成的 CSV，以网页形式查看、筛选与核对证据链接'],
    fields:       ['28 列字段规范', 'CSV / Excel 固定列定义', '顺序不得改变 · 不支持的值留空 · 不猜测'],
    skill:        ['Skill 指令全文', 'SKILL.md 完整内容', '11 节指令 · 可下载原始 Markdown'],
    qa:           ['质量检查', '交付前检查与禁止事项', '12 项质量检查 · 9 条禁止事项 · 摘要必备项'],
    run:          ['执行筛查', '在线运行 Skill', '服务端持有 API Key · P0→P1→P2 分批执行 · 产出 28 列候选台账']
  };

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ================= 视图切换 ================= */
  function go(v, noHash) {
    if (!VIEWS[v]) v = 'overview';
    $$('.view').forEach(function (el) { el.classList.toggle('active', el.id === 'view-' + v); });
    $$('.nav-item').forEach(function (el) { el.classList.toggle('active', el.dataset.view === v); });
    $('#crumb-current').textContent = VIEWS[v][0];
    $('#view-title').textContent = VIEWS[v][1];
    $('#view-sub').textContent = VIEWS[v][2];
    document.title = VIEWS[v][0] + ' · 美国全量筛查 Skill';
    if (!noHash && location.hash.slice(1) !== v) location.hash = v;
    $('.main').scrollIntoView({ block: 'start', behavior: 'instant' });
    window.scrollTo(0, 0);
  }
  $('#nav').addEventListener('click', function (e) {
    var a = e.target.closest('.nav-item');
    if (a) { e.preventDefault(); go(a.dataset.view); }
  });
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-go]');
    if (a) { e.preventDefault(); go(a.dataset.go); }
  });
  window.addEventListener('hashchange', function () { go(location.hash.slice(1), true); });

  /* ================= 概览 ================= */
  function renderOverview() {
    var colors = ['', 'orange', 'green', 'purple'];
    $('#overview-deliverables').innerHTML = (SPEC.deliverables || []).map(function (d, i) {
      var act = d.href
        ? '<a class="dlink" href="' + d.href + '" download>下载文件 →</a>'
        : '<a class="dlink" href="#' + d.go + '" data-go="' + d.go + '">' + d.action + ' →</a>';
      return '<div class="dcard ' + (colors[i] || '') + '">' +
        '<span class="dtag">' + esc(d.tag) + '</span>' +
        '<h4>' + esc(d.name) + '</h4><div class="one">' + esc(d.one) + '</div>' +
        '<div class="desc">' + esc(d.desc) + '</div>' +
        '<div class="facts">' + d.facts.map(function (f) { return '<span>' + esc(f) + '</span>'; }).join('') + '</div>' + act + '</div>';
    }).join('');

    $('#launch-params').innerHTML = (SPEC.launchParams || []).map(function (p) {
      return '<li><b>' + esc(p[0]) + '</b><span>' + esc(p[1]) + '</span></li>';
    }).join('');
    $('#steps').innerHTML = (SPEC.steps || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');

    $('#tiers').innerHTML = (SPEC.tiers || []).map(function (t, i) {
      return '<div class="tier p' + i + '"><div class="th"><span class="tc">' + esc(t.code) + '</span>' +
        '<span class="tn">' + esc(t.name) + '</span></div><p>' + esc(t.desc) + '</p></div>';
    }).join('');

    $('#statuses').innerHTML = (SPEC.statuses || []).map(function (s) {
      return '<div class="status"><b>' + esc(s.name) + '</b><p>' + esc(s.desc) + '</p></div>';
    }).join('');
  }

  /* ================= 交付文件详情 ================= */
  function renderDeliverables() {
    $('#deliverables-detail').innerHTML = (SPEC.deliverables || []).map(function (d, i) {
      var colors = ['', 'orange', 'green', 'purple'];
      var act = d.href
        ? '<a class="btn ghost sm" href="' + d.href + '" download>下载文件 →</a>'
        : '<a class="btn primary sm" href="#' + d.go + '" data-go="' + d.go + '">' + d.action + ' →</a>';
      return '<div class="ddetail"><div class="dleft">' +
        '<span class="dtag">' + esc(d.tag) + '</span><h3>' + esc(d.name) + '</h3>' +
        '<div class="one">' + esc(d.one) + '</div></div>' +
        '<div class="dright"><p>' + esc(d.desc) + '</p>' +
        '<div class="facts">' + d.facts.map(function (f) { return '<span>' + esc(f) + '</span>'; }).join('') + '</div>' + act + '</div></div>';
    }).join('');
  }

  /* ================= 字段规范 ================= */
  var fieldGroup = '';
  function renderFields() {
    var groups = [];
    (SPEC.fields || []).forEach(function (f) { if (groups.indexOf(f.g) < 0) groups.push(f.g); });
    $('#field-chips').innerHTML = ['全部'].concat(groups).map(function (g) {
      return '<span class="chip' + ((g === '全部' && !fieldGroup) || g === fieldGroup ? ' on' : '') + '" data-g="' + (g === '全部' ? '' : esc(g)) + '">' + esc(g) + '</span>';
    }).join('');
    $('#csv-header').textContent = SPEC.csvHeader || '';
    paintFieldRows();
  }
  function paintFieldRows() {
    var q = ($('#field-search').value || '').trim().toLowerCase();
    var list = (SPEC.fields || []).map(function (f, i) { return { f: f, i: i + 1 }; })
      .filter(function (o) {
        if (fieldGroup && o.f.g !== fieldGroup) return false;
        if (!q) return true;
        return (o.f.n + o.f.g + o.f.r).toLowerCase().indexOf(q) >= 0;
      });
    $('#field-body').innerHTML = list.map(function (o) {
      return '<tr><td style="font-family:var(--mono);color:var(--muted)">' + o.i + '</td>' +
        '<td>' + esc(o.f.n) + '</td><td><span class="pill">' + esc(o.f.g) + '</span></td>' +
        '<td>' + esc(o.f.r) + '</td></tr>';
    }).join('') || '<tr><td colspan="4" style="text-align:center;color:var(--muted);padding:30px">没有匹配的字段</td></tr>';
    $('#field-count').textContent = '显示 ' + list.length + ' / ' + (SPEC.fields || []).length + ' 列';
  }

  /* ================= 质量检查 ================= */
  function renderQA() {
    $('#qa-list').innerHTML = (SPEC.qa || []).map(function (q, i) {
      return '<div class="qa"><div class="num">' + (i + 1 < 10 ? '0' : '') + (i + 1) + '</div>' +
        '<div><b>' + esc(q[0]) + '</b><p>' + esc(q[1]) + '</p></div></div>';
    }).join('');
    $('#ban-list').innerHTML = (SPEC.bans || []).map(function (b) { return '<div>' + esc(b) + '</div>'; }).join('');
    $('#summary-list').innerHTML = (SPEC.summaryItems || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
  }

  /* ================= Markdown 渲染 ================= */
  function inline(s) {
    var out='',at=0,re=/`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|(https?:\/\/[^\s<)"']+)/g,m;
    function text(v){return esc(v).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');}
    while((m=re.exec(s))){
      out+=text(s.slice(at,m.index));at=re.lastIndex;
      if(m[1]!==undefined){out+='<code>'+esc(m[1])+'</code>';continue;}
      var url=m[3]||m[4],valid=false;
      try{var u=new URL(url);valid=['http:','https:'].includes(u.protocol)&&!u.username&&!u.password;}catch(e){}
      out+=valid?'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+text(m[2]||url)+'</a>':text(m[2]||url);
    }
    return out+text(s.slice(at));
  }
  var HEADS = [];
  function renderMarkdown(md) {
    var text = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    var L = text.split(/\r?\n/), out = [], i = 0;
    HEADS = [];
    var hcount = 0;
    function isBlock(l) {
      return /^#{1,4}\s/.test(l) || /^```/.test(l) || /^\|/.test(l) || /^\s*([-*]|\d+\.)\s/.test(l) || /^>\s?/.test(l) || /^---+\s*$/.test(l) || l.trim() === '';
    }
    while (i < L.length) {
      var l = L[i];
      if (/^```/.test(l)) {
        var lang = l.slice(3).trim(), buf = []; i++;
        while (i < L.length && !/^```/.test(L[i])) { buf.push(L[i]); i++; }
        i++;
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>'); continue;
      }
      var hm = l.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        var lv = hm[1].length, id = 'h-' + (++hcount);
        HEADS.push({ lv: lv, text: hm[2].replace(/[*`\[\]]/g, ''), id: id });
        out.push('<h' + lv + ' id="' + id + '">' + inline(hm[2]) + '</h' + lv + '>'); i++; continue;
      }
      if (/^\|/.test(l) && i + 1 < L.length && /^\|[\s:|\-]+\|?\s*$/.test(L[i + 1])) {
        var cells = function (r) { return r.replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); }); };
        var head = cells(l); i += 2;
        var body = [];
        while (i < L.length && /^\|/.test(L[i])) { body.push(cells(L[i])); i++; }
        out.push('<table><thead><tr>' + head.map(function (c) { return '<th>' + inline(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
          body.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>');
        continue;
      }
      if (/^\s*([-*]|\d+\.)\s/.test(l)) {
        var ordered = /^\s*\d+\.\s/.test(l), items = [];
        while (i < L.length && /^\s*([-*]|\d+\.)\s/.test(L[i])) {
          items.push(L[i].replace(/^\s*([-*]|\d+\.)\s+/, '')); i++;
        }
        out.push('<' + (ordered ? 'ol' : 'ul') + '>' + items.map(function (x) { return '<li>' + inline(x) + '</li>'; }).join('') + '</' + (ordered ? 'ol' : 'ul') + '>');
        continue;
      }
      if (/^>\s?/.test(l)) {
        var qb = [];
        while (i < L.length && /^>\s?/.test(L[i])) { qb.push(L[i].replace(/^>\s?/, '')); i++; }
        out.push('<blockquote>' + inline(qb.join(' ')) + '</blockquote>'); continue;
      }
      if (/^---+\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      if (l.trim() === '') { i++; continue; }
      var para = [l]; i++;
      while (i < L.length && !isBlock(L[i])) { para.push(L[i]); i++; }
      out.push('<p>' + inline(para.join(' ')) + '</p>');
    }
    return out.join('\n');
  }
  function renderSkill() {
    $('#skill-doc').innerHTML = renderMarkdown(SKILL_MD);
    $('#toc-list').innerHTML = HEADS.map(function (h) {
      return '<a class="lv' + h.lv + (h.lv >= 3 ? ' lv3' : '') + '" href="#' + h.id + '" data-anchor="' + h.id + '">' + esc(h.text) + '</a>';
    }).join('');
    $('#toc-list').addEventListener('click', function (e) {
      var a = e.target.closest('[data-anchor]'); if (!a) return;
      e.preventDefault();
      var t = document.getElementById(a.dataset.anchor);
      if (t) { t.scrollIntoView({ behavior: 'smooth', block: 'start' }); $$('#toc-list a').forEach(function (x) { x.classList.remove('active'); }); a.classList.add('active'); }
    });
  }

  /* ================= 台账查看器 ================= */
  var ROWS = [];      // 不含表头的数据行
  var HEAD = [];      // 表头
  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var rows = [], row = [], f = '', q = false, i, c;
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
      else if (c !== '\r') f += c;
    }
    if(q)throw new Error('CSV 引号未闭合，请检查文件格式。');
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (c) { return c.trim() !== ''; }); });
  }
  function loadCSV(text, label) {
    var rows;try{rows=parseCSV(text);}catch(e){alert(e.message);return;}
    if (!rows.length) { alert('没有解析到任何内容'); return; }
    HEAD = rows[0].map(function (s) { return s.trim(); });
    ROWS = rows.slice(1);
    var expected = (SPEC.fields || []).map(function (f) { return f.n; });
    var mismatch = HEAD.length !== expected.length || expected.some(function (n, i) { return HEAD[i] !== n; });
    buildFilters();
    paintViewer();
    if (mismatch) {
      $('#viewer-stats').insertAdjacentHTML('beforeend',
        '<div class="vstat warn" style="min-width:220px"><b>字段不完全匹配</b><span>当前 ' + HEAD.length + ' 列，规范要求 ' + expected.length + ' 列</span></div>');
    }
    if (label) $('#filter-info').dataset.file = label;
  }
  function idxOf(name) { return HEAD.indexOf(name); }
  function cellVal(r, name) { var i = idxOf(name); return i >= 0 ? (r[i] || '') : ''; }

  function buildFilters() {
    var ss = [''], ts = [''];
    ROWS.forEach(function (r) {
      var s = cellVal(r, '状态'), t = cellVal(r, '层级');
      if (s && ss.indexOf(s) < 0) ss.push(s);
      if (t && ts.indexOf(t) < 0) ts.push(t);
    });
    $('#f-status').innerHTML = ss.map(function (s) { return '<option value="' + esc(s) + '">' + (s ? esc(s) : '全部') + '</option>'; }).join('');
    $('#f-tier').innerHTML = ts.map(function (t) { return '<option value="' + esc(t) + '">' + (t ? esc(t) : '全部') + '</option>'; }).join('');
  }
  function statusClass(s) {
    if (/优先核查/.test(s)) return 's-pri';
    if (/已落地|存量/.test(s)) return 's-landed';
    if (/暂不纳入/.test(s)) return 's-exclude';
    return '';
  }
  function fmtCell(v, col) {
    v = (v || '').trim();
    if (!v) return '<span style="color:var(--line-strong)">—</span>';
    if (col === '层级') return '<span class="pill ' + esc(v.toLowerCase()) + '">' + esc(v) + '</span>';
    if (col === '状态') return '<span class="pill ' + statusClass(v) + '">' + esc(v) + '</span>';
    if (/^https?:\/\//i.test(v)) return '<a href="' + esc(v) + '" target="_blank" rel="noopener" title="' + esc(v) + '">打开链接 ↗</a>';
    return esc(v);
  }
  function paintViewer() {
    var ss = $('#f-status').value, ts = $('#f-tier').value, kw = ($('#f-keyword').value || '').trim().toLowerCase();
    var shown = ROWS.filter(function (r) {
      if (ss && cellVal(r, '状态') !== ss) return false;
      if (ts && cellVal(r, '层级') !== ts) return false;
      if (kw && !r.join(' ').toLowerCase().includes(kw)) return false;
      return true;
    });

    // 统计
    var groups = Object.create(null), sc = Object.create(null), tc = Object.create(null), withEvidence = 0;
    ROWS.forEach(function (r) {
      var g = cellVal(r, '集团'), s = cellVal(r, '状态'), t = cellVal(r, '层级');
      if (g) groups[g] = 1;
      if (s) sc[s] = (sc[s] || 0) + 1;
      if (t) tc[t] = (tc[t] || 0) + 1;
      if (['事实1', '事实2', '事实3', '事实4', '事实5'].some(function (n) { return /^https?:/.test(cellVal(r, n)); })) withEvidence++;
    });
    var stats = [
      ['筛查记录', ROWS.length], ['涉及集团', Object.keys(groups).length],
      ['状态种类', Object.keys(sc).length], ['层级种类', Object.keys(tc).length],
      ['含证据链接', withEvidence]
    ];
    $('#viewer-stats').innerHTML = stats.map(function (s) { return '<div class="vstat"><b>' + s[1] + '</b><span>' + s[0] + '</span></div>'; }).join('') +
      (ROWS.length ? Object.keys(sc).sort(function (a, b) { return sc[b] - sc[a]; }).map(function (s) {
        return '<div class="vstat"><b>' + sc[s] + '</b><span>' + esc(s) + '</span></div>';
      }).join('') : '');

    $('#filter-info').textContent = '显示 ' + shown.length + ' / ' + ROWS.length + ' 行' + (ROWS.length === 0 ? ' · 仅表头结构' : '');
    var tbl = $('#ledger'), empty = $('#empty-state');
    if (!HEAD.length) { tbl.hidden = true; empty.hidden = false; return; }
    tbl.hidden = false; empty.hidden = true;

    $('#ledger-head').innerHTML = '<tr><th class="idx">#</th>' + HEAD.map(function (h) { return '<th title="' + esc(h) + '">' + esc(h) + '</th>'; }).join('') + '</tr>';
    var cap = 500;
    $('#ledger-body').innerHTML = shown.slice(0, cap).map(function (r, ri) {
      return '<tr><td class="idx">' + (ri + 1) + '</td>' + HEAD.map(function (h, ci) {
        var longText = /公开事实与限制|建议核查|匹配说明|美国主体或项目|位置或范围/.test(h);
        return '<td class="' + (longText ? 'wrap-long' : '') + '" title="' + esc(r[ci] || '') + '">' + fmtCell(r[ci], h) + '</td>';
      }).join('') + '</tr>';
    }).join('') + (shown.length > cap
      ? '<tr><td colspan="' + (HEAD.length + 1) + '" style="text-align:center;color:var(--muted);padding:16px">仅渲染前 ' + cap + ' 行，共 ' + shown.length + ' 行；请用上方筛选缩小范围</td></tr>' : '');
  }
  function initViewer() {
    ['f-status', 'f-tier'].forEach(function (id) { $('#' + id).addEventListener('change', paintViewer); });
    $('#f-keyword').addEventListener('input', paintViewer);
    $('#btn-clear').addEventListener('click', function () {
      ROWS = []; HEAD = []; $('#file-input').value = '';
      $('#f-status').innerHTML = '<option value="">全部</option>';
      $('#f-tier').innerHTML = '<option value="">全部</option>';
      $('#f-keyword').value = ''; paintViewer();
    });
    $('#btn-schema').addEventListener('click', function () {
      loadCSV((SPEC.csvHeader || '') + '\n', '28 列结构（空台账）');
    });
    $('#file-input').addEventListener('change', function (e) {
      var f = e.target.files[0]; if (f) readFile(f);
    });
    var dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); });
    });
    dz.addEventListener('drop', function (e) {
      var f = e.dataTransfer.files[0]; if (f) readFile(f);
    });
  }
  function readFile(f) {
    if(f.size>5*1024*1024){alert('CSV 文件超过 5 MB，请拆分后导入。');return;}
    var fr = new FileReader();
    fr.onload = function () { loadCSV(fr.result, f.name); };
    fr.onerror = function () { alert('无法读取 CSV 文件，请重试。'); };
    fr.readAsText(f, 'UTF-8');
  }

  /* ================= 启动 ================= */
  renderOverview();
  renderDeliverables();
  renderFields();
  $('#field-chips').addEventListener('click',function(e){var c=e.target.closest('.chip');if(c){fieldGroup=c.dataset.g;renderFields();}});
  $('#field-search').addEventListener('input',paintFieldRows);
  renderQA();
  renderSkill();
  initViewer();
  go(location.hash.slice(1) || 'overview', true);

  /* 供 assets/screen.js（执行筛查视图）使用的受控接口 */
  window.ScreenBridge = {
    go: go,
    spec: SPEC,
    loadCSV: loadCSV,
    pushRows: function (rows) {
      if (!HEAD.length) HEAD = (SPEC.fields || []).map(function (f) { return f.n; });
      ROWS = ROWS.concat(rows.map(function (r) { return HEAD.map(function (h) { return r[h] || ''; }); }));
      buildFilters(); paintViewer();
      return ROWS.length;
    },
    clearRows: function () {
      ROWS = []; HEAD = (SPEC.fields || []).map(function (f) { return f.n; });
      buildFilters(); paintViewer();
    },
    getRowCount: function () { return ROWS.length; },
    getRows: function () { return ROWS; },
    setRows: function (rows) {
      if (!Array.isArray(rows)) return 0;
      if (!HEAD.length) HEAD = (SPEC.fields || []).map(function (f) { return f.n; });
      ROWS = rows.filter(function (r) { return Array.isArray(r); }).map(function (r) {
        return HEAD.map(function (_, i) { return String(r[i] == null ? '' : r[i]); });
      });
      buildFilters(); paintViewer();
      return ROWS.length;
    },
    getStats: function () {
      var sc = Object.create(null), tc = Object.create(null), groups = Object.create(null);
      ROWS.forEach(function (r) {
        var s = cellVal(r, '状态'), t = cellVal(r, '层级'), g = cellVal(r, '集团');
        if (s) sc[s] = (sc[s] || 0) + 1;
        if (t) tc[t] = (tc[t] || 0) + 1;
        if (g) groups[g] = 1;
      });
      return { total: ROWS.length, groups: Object.keys(groups).length, statuses: sc, tiers: tc };
    },
    exportCSV: function () {
      if (!HEAD.length) return '';
      var q = function (v) {
        v = String(v);
        if (/^[\s\uFEFF]*[=+@-]/.test(v) || /^[\t\r]/.test(v)) v = "'" + v;
        return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      };
      return HEAD.map(q).join(',') + '\n' + ROWS.map(function (r) { return HEAD.map(function (_, i) { return q(r[i] || ''); }).join(','); }).join('\n') + '\n';
    },
    _test: { parseCSV: parseCSV, renderMarkdown: renderMarkdown }
  };
})();
