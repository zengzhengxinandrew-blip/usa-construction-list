/* Local, dependency-free report exports. XLSX cells are explicit strings. */
(function (root) {
  'use strict';
  var enc = new TextEncoder();
  var FIELDS = (root.SPEC.fields || []).map(function (f) { return f.n; });
  function bytes(v) { return typeof v === 'string' ? enc.encode(v) : v; }
  function join(parts) {
    var size = parts.reduce(function (n, p) { return n + p.length; }, 0), out = new Uint8Array(size), at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; }); return out;
  }
  var table = new Uint32Array(256);
  for (var i = 0; i < 256; i++) {
    var c = i; for (var j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  function crc(data) {
    var n = 0xffffffff; data.forEach(function (b) { n = table[(n ^ b) & 255] ^ (n >>> 8); }); return (n ^ 0xffffffff) >>> 0;
  }
  // ZIP STORE, UTF-8 names, CRC32. No remote scripts or service required.
  function zip(files) {
    var local = [], central = [], offset = 0;
    files.forEach(function (f) {
      var name = bytes(f.name), data = bytes(f.data), sum = crc(data);
      var h = new Uint8Array(30), v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x800, true);
      v.setUint16(12, 33, true); v.setUint32(14, sum, true); v.setUint32(18, data.length, true);
      v.setUint32(22, data.length, true); v.setUint16(26, name.length, true);
      local.push(h, name, data);
      var ch = new Uint8Array(46), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x800, true); cv.setUint16(14, 33, true); cv.setUint32(16, sum, true);
      cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
      central.push(ch, name); offset += h.length + name.length + data.length;
    });
    var cd = join(central), end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cd.length, true); ev.setUint32(16, offset, true);
    return join(local.concat([cd, end]));
  }
  function arrays(rows) { return rows.map(function (r) { return FIELDS.map(function (h) { return String(r[h] == null ? '' : r[h]); }); }); }
  function csv(rows) {
    function q(value) {
      var s = String(value);
      // CSV has no string cell type; escape spreadsheet formula starters.
      if (/^[\s\uFEFF]*[=+@-]/.test(s) || /^[\t\r]/.test(s)) s = "'" + s;
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    return '\uFEFF' + [FIELDS].concat(arrays(rows)).map(function (r) { return r.map(q).join(','); }).join('\r\n') + '\r\n';
  }
  function xml(s) {
    // XML 1.0 cannot represent control characters or lone surrogates.
    var safe = Array.from(String(s)).filter(function (ch) {
      var n = ch.codePointAt(0); return n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff);
    }).join('');
    return safe.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
  }
  function col(n) { var s = ''; do { s = String.fromCharCode(65 + n % 26) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; }
  function xlsx(rows, meta) {
    var matrix = [FIELDS].concat(arrays(rows));
    var sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<dimension ref="A1:AB' + matrix.length + '"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="18"/><cols><col min="1" max="28" width="24" customWidth="1"/></cols><sheetData>' +
      matrix.map(function (r, ri) { return '<row r="' + (ri + 1) + '">' + r.map(function (s, ci) {
        if (s.length > 32767) throw new Error('单元格超过 Excel 的 32767 字符上限，请先下载 CSV。');
        return '<c r="' + col(ci) + (ri + 1) + '" t="inlineStr"><is><t xml:space="preserve">' + xml(s) + '</t></is></c>';
      }).join('') + '</row>'; }).join('') + '</sheetData><autoFilter ref="A1:AB' + matrix.length + '"/></worksheet>';
    var files = [
      {name:'[Content_Types].xml',data:'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'},
      {name:'_rels/.rels',data:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
      {name:'xl/workbook.xml',data:'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="美国全量筛查" sheetId="1" r:id="rId1"/></sheets></workbook>'},
      {name:'xl/_rels/workbook.xml.rels',data:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'},
      {name:'xl/worksheets/sheet1.xml',data:sheet}
    ];
    if (meta && (meta.reportTime || meta.skillInstructions)) {
      var metadataRows = [['项目','本次运行使用的设置'],['资料截止时间',meta.cutoff || ''],['报表日期',meta.reportDate || ''],['报表时间',meta.reportTime || ''],['实际运行开始',meta.startedAt || ''],['实际运行结束',meta.finishedAt || ''],['生成状态',meta.complete ? '所选批次完成' : '部分结果'],['Skill 说明',meta.skillInstructions || meta.config && meta.config.skillInstructions || root.SKILL_MD || '']];
      var metadataSheet = '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="2" width="100" customWidth="1"/></cols><sheetData>' + metadataRows.map(function(r,ri){return '<row r="'+(ri+1)+'">'+r.map(function(s,ci){return '<c r="'+col(ci)+(ri+1)+'" t="inlineStr"><is><t xml:space="preserve">'+xml(s)+'</t></is></c>';}).join('')+'</row>';}).join('')+'</sheetData></worksheet>';
      files[0].data = files[0].data.replace('</Types>','<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
      files[2].data = files[2].data.replace('</sheets>','<sheet name="运行说明" sheetId="2" r:id="rId2"/></sheets>');
      files[3].data = files[3].data.replace('</Relationships>','<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>');
      files.push({name:'xl/worksheets/sheet2.xml',data:metadataSheet});
    }
    return zip(files);
  }
  function stats(rows) {
    var statuses = Object.create(null), tiers = Object.create(null), groups = new Set(), sources = new Set(), contacts = 0;
    rows.forEach(function (r) {
      ['状态','层级'].forEach(function (h) { var dest = h === '状态' ? statuses : tiers, v = r[h]; if (v) dest[v] = (dest[v] || 0) + 1; });
      if (r['集团']) groups.add(r['集团']);
      for (var k = 1; k <= 5; k++) if (r['事实' + k]) sources.add(r['事实' + k]);
      if (r['联络依据1'] || r['联络依据2']) contacts++;
    });
    return {total:rows.length,groups:groups.size,statuses:statuses,tiers:tiers,sources:sources.size,contacts:contacts};
  }
  function summary(rows, meta) {
    meta = meta || {}; var s = stats(rows);
    function counts(o) { return Object.keys(o).map(function (k) { return k + ' ' + o[k]; }).join('；') || '无'; }
    var done = (meta.done || []).filter(function (d) { return !d.error; }).map(function (d) { return d.batch; });
    var L = ['# 美国全量筛查｜' + (meta.reportDate || '').replace(/-/g, '') + ' 版', '',
      '**' + s.total + ' 条筛查记录，涉及 ' + s.groups + ' 个集团或组织。**',
      '各状态：' + counts(s.statuses) + '。', '各层级：' + counts(s.tiers) + '。', '',
      '- 资料截点：' + (meta.cutoff || '未记录'), '- 运行开始：' + (meta.startedAt || '未记录'),
      '- 运行结束：' + (meta.finishedAt || '未完成'), '- 生成状态：' + (meta.complete ? '所选批次已完成' : '部分结果，尚未完成全部所选批次'),
      '- 请求覆盖范围：' + (meta.states || '美国 50 州及 DC'), '- 已完成批次：' + (done.join('、') || '无'),
      '- 项目来源链接：' + s.sources + '；有联络依据的记录：' + s.contacts, '', '## 优先核查线索'];
    var priority = rows.filter(function (r) { return r['状态'] === '优先核查'; });
    if (!priority.length) L.push('本次未产出优先核查线索。');
    priority.forEach(function (r) {
      L.push('', '- **' + r['集团'] + ' · ' + r['美国主体或项目'] + ' · ' + r['位置或范围'] + '**',
        '  - 公开事实与限制：' + r['公开事实与限制'], '  - 建议核查：' + r['建议核查']);
      for (var k = 1; k <= 5; k++) if (r['事实' + k]) L.push('  - 来源：' + r['事实' + k]);
    });
    L.push('', '## 项目状态记录', '以下为记录中的状态与事实，具体事件日期须回原文核验。');
    rows.filter(function (r) { return ['已落地','股权变化','暂不纳入'].indexOf(r['状态']) >= 0; }).forEach(function (r) {
      L.push('- ' + r['集团'] + ' · ' + r['美国主体或项目'] + '（' + r['状态'] + '）：' + r['公开事实与限制']);
    });
    L.push('', '## 检索范围与日志');
    (meta.logs || []).forEach(function (l) { L.push('- ' + l); });
    (meta.coverage || []).forEach(function (c) {
      L.push('', '### ' + (c.batch || '') + ' 批次', '- 实际检索词：' + (c.queries || []).join(' / '),
        '- 检索完成时间：' + (c.checkedAt || ''), '- 限制：' + (c.limits || '未提供'), '- 备注：' + (c.notes || '无'));
      (c.sources || []).forEach(function (u) { L.push('- 来源：' + u); });
    });
    L.push('', '## 告警'); (meta.warns || []).forEach(function (w) { L.push('- ' + w); });
    L.push('', '## 核查边界',
      '本次按所选行业检索公开资料，尚未逐一穷尽公司名单、州和地方许可库；结果是候选线索。来源链接来自网页工具，不等于每条事实、来源发布日期和独立交叉核验均已通过。历史截点、主体关系、联系方式与优先核查项目仍须回原文复核。结果数量由证据决定，不保证与历史版相同。',
      'CSV 对可能被电子表格识别为公式的文本加前导单引号；Excel 按文本存储原值。');
    return L.join('\n') + '\n';
  }
  function baseName(meta) { return '美国全量筛查_' + (meta.reportDate || new Date().toISOString().slice(0,10)).replace(/-/g,'') + (meta.reportTime ? '_'+meta.reportTime.replace(/:/g,'') : '') + (meta.complete ? '' : '_部分结果'); }
  function file(kind, rows, meta) {
    var name = baseName(meta), text = summary(rows, meta);
    if (kind === 'csv') return {name:name+'.csv',data:csv(rows),mime:'text/csv;charset=utf-8'};
    if (kind === 'xlsx') return {name:name+'.xlsx',data:xlsx(rows,meta),mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
    if (kind === 'summary') return {name:name+'_摘要.md',data:text,mime:'text/markdown;charset=utf-8'};
    if (kind !== 'zip') throw new Error('未知导出格式');
    return {name:name+'.zip',mime:'application/zip',data:zip([
      {name:name+'.csv',data:csv(rows)}, {name:name+'.xlsx',data:xlsx(rows,meta)}, {name:name+'_摘要.md',data:text},
      {name:'SKILL.md',data:meta.skillInstructions || meta.config && meta.config.skillInstructions || root.SKILL_MD || ''}, {name:'覆盖日志.json',data:JSON.stringify(meta,null,2)},
      {name:'说明.txt',data:'CSV 与 Excel 为同一批 28 列数据。Excel 工作表：美国全量筛查。请阅读摘要中的完成状态、检索范围与核查边界。CSV 公式样式文本带安全前缀，Excel 按文本保存原值。\n'}
    ])};
  }
  function download(f) {
    var a = document.createElement('a'), url = URL.createObjectURL(new Blob([f.data],{type:f.mime}));
    a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  root.ReportFiles = {FIELDS:FIELDS,csv:csv,xlsx:xlsx,zip:zip,stats:stats,summary:summary,file:file,download:download};
})(window);
