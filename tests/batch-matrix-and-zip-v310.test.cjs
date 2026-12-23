'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

require('../renderer/canvas/policyUtils.js');
require('../renderer/canvas/batchCreatePolicy.js');
require('../renderer/canvas/zipExportPolicy.js');
const batchPolicy = globalThis.__jsbBatchCreatePolicy;
const zipPolicy = globalThis.__jsbZipExportPolicy;

// ---------- 1. 批量建任务：变量矩阵裂变引擎 ----------

test('extractTemplateVariables extracts Chinese and brace tokens in order without duplicates', () => {
  const vars = batchPolicy.extractTemplateVariables('【产品】海报，{{口味}}版本，再次强调【产品】与{{光影}}');
  assert.deepEqual(vars, ['产品', '口味', '光影']);
});

test('parseVariableValues splits mixed Chinese/ASCII separators, trims, and deduplicates', () => {
  const values = batchPolicy.parseVariableValues('原味, 抹茶味，草莓味、黑巧味; 原味\n  海盐焦糖  ；');
  assert.deepEqual(values, ['原味', '抹茶味', '草莓味', '黑巧味', '海盐焦糖']);
});

test('expandVariableMatrix supports cartesian product across variables and multiple ratios', () => {
  const result = batchPolicy.expandVariableMatrix({
    template: '【产品】商业棚拍，【口味】版本',
    variables: {
      '产品': '蛋黄酥',
      '口味': '原味, 抹茶味, 草莓味'
    },
    ratios: ['1:1', '3:4'],
    mode: 'cartesian'
  });

  assert.equal(result.totalCombinations, 6);
  assert.equal(result.entries.length, 6);
  assert.equal(result.truncated, false);
  assert.equal(result.missingVariables.length, 0);

  const parsed = batchPolicy.parseBatchLines(result.text);
  assert.equal(parsed.length, 6);
  assert.equal(parsed[0].prompt, '蛋黄酥商业棚拍，原味版本');
  assert.equal(parsed[0].ratio, '1:1');
  assert.equal(parsed[0].note, '原味 · 1:1');
  assert.equal(parsed[1].ratio, '3:4');
  assert.equal(parsed[5].prompt, '蛋黄酥商业棚拍，草莓味版本');
  assert.equal(parsed[5].ratio, '3:4');
});

test('expandVariableMatrix supports zip (row-aligned) mode and warns on uneven multi-item lists', () => {
  const result = batchPolicy.expandVariableMatrix({
    template: '【口味】配【背景】',
    variables: {
      '口味': '草莓味, 抹茶味, 黑巧味',
      '背景': '粉白奶油台面, 竹纹木台面'
    },
    ratios: ['3:4'],
    mode: 'zip'
  });

  assert.equal(result.entries.length, 3);
  assert.equal(result.entries[0].prompt, '草莓味配粉白奶油台面');
  assert.equal(result.entries[1].prompt, '抹茶味配竹纹木台面');
  assert.equal(result.entries[2].prompt, '黑巧味配竹纹木台面');
  assert.ok(result.warnings.some((w) => w.includes('按行配对')));
});

test('expandVariableMatrix sanitizes pipe characters and enforces MAX_BATCH_SIZE truncation', () => {
  const result = batchPolicy.expandVariableMatrix({
    template: '【风格】| 高清大片',
    variables: {
      '风格': Array.from({ length: 12 }, (_, i) => `风格${i + 1}`).join(',')
    },
    ratios: ['1:1', '3:4'],
    mode: 'cartesian'
  });

  assert.equal(result.totalCombinations, 24);
  assert.equal(result.entries.length, batchPolicy.MAX_BATCH_SIZE);
  assert.equal(result.truncated, true);
  assert.equal(result.truncatedCount, 4);
  assert.ok(!result.entries[0].prompt.includes('|'));
  const parsed = batchPolicy.parseBatchLines(result.text);
  assert.equal(parsed.length, batchPolicy.MAX_BATCH_SIZE);
});

test('expandVariableMatrix keeps placeholders and reports missingVariables when values are empty', () => {
  const result = batchPolicy.expandVariableMatrix({
    template: '【产品】在【场景】中展示',
    variables: { '产品': '保温杯' },
    ratios: ['auto']
  });

  assert.deepEqual(result.missingVariables, ['场景']);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].prompt, '保温杯在【场景】中展示');
  assert.ok(result.warnings.some((w) => w.includes('场景')));
});

test('built-in MATRIX_PRESETS expand cleanly into valid parseBatchLines entries', () => {
  assert.ok(Array.isArray(batchPolicy.MATRIX_PRESETS) && batchPolicy.MATRIX_PRESETS.length >= 3);
  for (const preset of batchPolicy.MATRIX_PRESETS) {
    const result = batchPolicy.expandVariableMatrix({
      template: preset.template,
      variables: preset.variables,
      ratios: preset.ratios,
      mode: preset.mode
    });
    assert.ok(result.entries.length >= 3, `preset ${preset.id} should produce multiple entries`);
    assert.equal(result.missingVariables.length, 0, `preset ${preset.id} should have all variables filled`);
    const parsed = batchPolicy.parseBatchLines(result.text);
    assert.equal(parsed.length, result.entries.length);
  }
});

// ---------- 2. 画布一键打包下载 ZIP 增强 ----------

test('zipExportPolicy.buildEntryNames remains backward-compatible and supports project/serial templates', () => {
  const nodes = [
    { index: 0, prompt: '法式奶油风客厅', width: 1024, height: 1536 },
    { index: 1, prompt: '法式奶油风客厅', width: 1024, height: 1536 }
  ];

  // Default 3.9.0 behavior
  assert.deepEqual(zipPolicy.buildEntryNames(nodes), [
    '01-法式奶油风客厅-1024x1536',
    '02-法式奶油风客厅-1024x1536'
  ]);

  // Project naming template
  assert.deepEqual(zipPolicy.buildEntryNames(nodes, { namingTemplate: 'project', projectName: '双十一/礼盒:主图' }), [
    '双十一_礼盒_主图-01',
    '双十一_礼盒_主图-02'
  ]);

  // Serial naming template with custom startIndex and 3-digit padding when >= 100
  assert.deepEqual(zipPolicy.buildEntryNames(nodes, { namingTemplate: 'serial', startIndex: 99 }), [
    '099',
    '100'
  ]);
});

test('zipExportPolicy.filterResultEntries filters by orientation, minShortSide, and deduplicates src', () => {
  const entries = [
    { src: 'blob:1', width: 1080, height: 1440 }, // portrait, short 1080
    { src: 'blob:1', width: 1080, height: 1440 }, // duplicate src
    { src: 'blob:2', width: 1920, height: 1080 }, // landscape, short 1080
    { src: 'blob:3', width: 1024, height: 1024 }, // square, short 1024
    { src: 'blob:4', width: 320, height: 480 }    // portrait, short 320
  ];

  const allStats = zipPolicy.filterResultEntries(entries);
  assert.equal(allStats.matched.length, 4);
  assert.deepEqual(allStats.stats, { total: 4, portrait: 2, landscape: 1, square: 1, unknown: 0 });

  const hiResPortrait = zipPolicy.filterResultEntries(entries, { orientation: 'portrait', minShortSide: 1024 });
  assert.equal(hiResPortrait.matched.length, 1);
  assert.equal(hiResPortrait.matched[0].src, 'blob:1');
  assert.equal(hiResPortrait.excludedCount, 3);
});

test('zipExportPolicy.buildManifestCsv produces UTF-8 BOM RFC-4180 CSV with orientation labels', () => {
  const csv = zipPolicy.buildManifestCsv([
    {
      fileName: '主图-01.png',
      title: '任务 "A", 主图',
      width: 1080,
      height: 1440,
      prompt: '第一行提示词\n第二行,带逗号'
    }
  ]);

  assert.ok(csv.startsWith('\uFEFF序号,导出文件名,原节点标题,宽(px),高(px),画幅方向,提示词\r\n'));
  assert.ok(csv.includes('1,主图-01.png,"任务 ""A"", 主图",1080,1440,竖图,"第一行提示词\n第二行,带逗号"'));
});

test('zipExportPolicy.buildZipFilename formats project name, scope, count, and timestamp safely', () => {
  const name = zipPolicy.buildZipFilename({
    projectName: '2026*新品/主图',
    selectedOnly: true,
    count: 8,
    timestamp: '20261223-1800'
  });
  assert.equal(name, '画境结果-2026_新品_主图-已选-8张-20261223-1800.zip');
});

test('zipExport.js exportAll retries transient fetch failures, writes manifest.csv, and emits progress', async () => {
  const zipExportSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'zipExport.js'), 'utf8');

  const fakeImg1 = {
    currentSrc: 'https://local.test/a.png',
    src: 'https://local.test/a.png',
    alt: '竖版图',
    naturalWidth: 1080,
    naturalHeight: 1440,
    closest(sel) {
      if (sel === '.react-flow__node') return fakeNode1;
      if (sel === '.task-card') return null;
      return null;
    }
  };
  const fakeImg2 = {
    currentSrc: 'https://local.test/b.png',
    src: 'https://local.test/b.png',
    alt: '小图草稿',
    naturalWidth: 256,
    naturalHeight: 256,
    closest(sel) {
      if (sel === '.react-flow__node') return fakeNode2;
      return null;
    }
  };
  const fakeNode1 = {
    querySelector(sel) {
      if (sel === '.media-node__label > span') return { textContent: '新品竖版主图' };
      return null;
    }
  };
  const fakeNode2 = {
    querySelector() { return null; }
  };

  let fetchAttempts = 0;
  const downloads = [];
  const toasts = [];
  const createdBlobs = [];
  const progressEvents = [];

  const sandbox = {
    URL: {
      createObjectURL(blob) {
        createdBlobs.push(blob);
        return 'blob:zip-out';
      },
      revokeObjectURL() {}
    },
    Blob: class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type || '';
      }
    },
    TextEncoder,
    Uint8Array,
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    __jsbZipExportPolicy: zipPolicy,
    __jsbToast: (msg, opts) => toasts.push({ msg, opts }),
    fetch: async (url) => {
      if (url === 'https://local.test/a.png') {
        fetchAttempts += 1;
        if (fetchAttempts === 1) throw new Error('temporary network hiccup');
        const payload = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
        return {
          ok: true,
          blob: async () => ({
            size: payload.length,
            type: 'image/png',
            arrayBuffer: async () => payload.buffer
          })
        };
      }
      throw new Error('unexpected url: ' + url);
    },
    chrome: {
      downloads: {
        download(opts, cb) {
          downloads.push(opts);
          cb(42);
        }
      },
      runtime: {}
    },
    document: {
      readyState: 'complete',
      body: {},
      querySelector(sel) {
        if (sel === '.project-picker select') {
          return { selectedIndex: 0, options: [{ textContent: '蛋黄酥双十一' }] };
        }
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.react-flow__node.selected') return [];
        return [fakeImg1, fakeImg2];
      },
      createElement(tag) {
        return { tagName: tag.toUpperCase(), style: {}, dataset: {}, setAttribute() {}, addEventListener() {} };
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(zipExportSource, sandbox);

  await sandbox.__jsbZipExport.exportAll({
    orientation: 'portrait',
    minShortSide: 1024,
    namingTemplate: 'project',
    includeManifest: true,
    onProgress: (ev) => progressEvents.push(ev)
  });

  assert.equal(fetchAttempts, 2, 'should retry transient fetch failure once');
  assert.equal(downloads.length, 1);
  assert.match(downloads[0].filename, /^画境结果-蛋黄酥双十一-1张-\d{8}-\d{4}\.zip$/);
  assert.ok(progressEvents.some((e) => e.phase === 'fetching' && e.retried === 1));
  assert.ok(progressEvents.some((e) => e.phase === 'packing'));
  assert.ok(progressEvents.some((e) => e.phase === 'done'));

  // Inspect generated ZIP bytes to verify both image and manifest.csv entries exist
  const zipBytes = createdBlobs[0].parts[0];
  const zipText = Buffer.from(zipBytes).toString('utf8');
  assert.ok(zipText.includes('蛋黄酥双十一-01.png'));
  assert.ok(zipText.includes('manifest.csv'));
  assert.ok(zipText.includes('新品竖版主图'));
  assert.ok(toasts.some((t) => t.msg.includes('1 张打包完成') && t.msg.includes('含 manifest.csv') && t.msg.includes('重试成功 1 张')));
});

test('batchCreate.js exposes matrix builder and keeps draft persistence intact', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'batchCreate.js'), 'utf8');
  assert.ok(source.includes('function buildMatrixSection('), 'batchCreate.js should define buildMatrixSection');
  assert.ok(source.includes('data-jsb-matrix-section') || source.includes('dataset.jsbMatrixSection'), 'batchCreate.js should mark matrix section');
  assert.ok(source.includes('globalThis.__jsbBatchCreate'), 'batchCreate.js should expose __jsbBatchCreate');
});

test('expandVariableMatrix early-stops huge cartesian products without leaking prototype keys', () => {
  const ten = (prefix) => Array.from({ length: 10 }, (_, i) => `${prefix}${i + 1}`).join(',');
  const result = batchPolicy.expandVariableMatrix({
    template: '【V1】-【V2】-【V3】-【V4】-【V5】-【V6】',
    variables: {
      V1: ten('A'),
      V2: ten('B'),
      V3: ten('C'),
      V4: ten('D'),
      V5: ten('E'),
      V6: ten('F')
    },
    ratios: ['3:4'],
    mode: 'cartesian'
  });

  assert.equal(result.totalCombinations, 1_000_000);
  assert.equal(result.entries.length, batchPolicy.MAX_BATCH_SIZE);
  assert.equal(result.truncated, true);
  assert.equal(result.truncatedCount, 1_000_000 - batchPolicy.MAX_BATCH_SIZE);
  assert.equal(result.entries[0].prompt, 'A1-B1-C1-D1-E1-F1');

  const protoResult = batchPolicy.expandVariableMatrix({
    template: '测试【toString】占位符',
    variables: {},
    ratios: ['auto']
  });
  assert.deepEqual(protoResult.missingVariables, ['toString']);
  assert.equal(protoResult.entries[0].prompt, '测试【toString】占位符');
});

test('huajing-panels-theme.css prevents matrix flex clipping and allows zip dialog scrolling', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'huajing-panels-theme.css'), 'utf8');
  const matrixRule = css.match(/\.jsb-batchcreate-matrix\s*\{[^}]*\}/)?.[0] || '';
  const zipCardRule = css.match(/\.jsb-zip-dialog__card\s*\{[^}]*\}/)?.[0] || '';
  assert.ok(/flex\s*:\s*0\s+0\s+auto/.test(matrixRule), '.jsb-batchcreate-matrix must set flex: 0 0 auto');
  assert.ok(/overflow\s*:\s*auto/.test(zipCardRule), '.jsb-zip-dialog__card must set overflow: auto');
});

test('zipExport.js watches .topbar-actions in domScheduler so the export button mounts on empty canvases', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'zipExport.js'), 'utf8');
  const regLine = source.match(/scheduler\.register\(\s*"zipExport"[\s\S]*?\);/)?.[0] || '';
  assert.ok(regLine.includes('".topbar-actions"'), 'zipExport domScheduler registration must include ".topbar-actions"');
});
