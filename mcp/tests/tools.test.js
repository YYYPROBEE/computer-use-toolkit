'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { grid, compare } = require('../tools/verdict');
const { estimate } = require('../tools/cost');
const { analyze } = require('../tools/power');
const { savings } = require('../tools/attention');
const { run } = require('../tools/validate-run');

const FIX = path.resolve(__dirname, 'fixtures');

function approx(actual, expected, eps = 1e-9) {
  assert.ok(Number.isFinite(actual), `实际值不是有限数字：${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `期望 ${expected}，实际 ${actual}，差 ${Math.abs(actual - expected)}`,
  );
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biocua-mcp-'));
}

test('verdict_grid 默认阈值与扫描行数', () => {
  const out = grid({});
  const costA0 = 0.021948;
  const costB = 0.07387272;
  const costC = 0.035212572;
  const costA = 0.65844;
  approx(out.costs.a0, costA0, 1e-12);
  approx(out.costs.b, costB, 1e-12);
  approx(out.costs.c, costC, 1e-12);
  approx(out.costs.a, costA, 1e-12);
  approx(out.ratios.b, costB / costA0, 1e-12);
  approx(out.ratios.c, costC / costA0, 1e-12);
  approx(out.thresholds.b, 0.88 / (costB / costA0), 1e-12);
  approx(out.thresholds.c, 0.85 / (costC / costA0), 1e-12);
  approx(out.thresholds.a, 0.90 / (costA / costA0), 1e-12);
  assert.equal(out.rows.length, 15);
  assert.equal(out.scenarios.length, 3);
  assert.deepEqual(out.scenarios.map((item) => item.config), ['B', 'C', 'A']);
  approx(out.scenarios[0].r, out.ratios.b, 1e-12);
  assert.equal(out.scenarios[0].requirements.length, 4);
  assert.equal(out.scenarios[0].requirements[0].reachable, true);

  const doubled = grid({ cost_b: 999 });
  assert.equal(doubled.scenarios[0].r, 999 / 0.021948);
  approx(doubled.rows[0].cstB, 999 / 0.88, 1e-9);
});

test('verdict_grid 拒绝超小步长与超大网格', () => {
  assert.throws(() => grid({ step: 0.0001 }), /网格行数超过上限/);
  assert.throws(() => grid({ step: Number.MIN_VALUE }), /网格行数超过上限/);
  assert.throws(() => grid({ min: 0.5, max: 0.4 }), /min 不能大于 max/);
});

test('verdict_compare 与源卷/报告数值一致', () => {
  const out = compare({
    a0: path.join(FIX, 'a0.jsonl'),
    x: [
      { name: 'B', path: path.join(FIX, 'b.jsonl') },
      { name: 'C', path: path.join(FIX, 'c.jsonl') },
    ],
  });

  assert.equal(out.a0.n, 40);
  assert.equal(out.a0.pairedN, 40);
  approx(out.a0.rate, 0.4, 1e-12);
  approx(out.a0.ci.lo, 0.26348326, 1e-8);
  approx(out.a0.ci.hi, 0.55404106, 1e-8);
  approx(out.a0.meanCost, 0.022, 1e-12);
  approx(out.a0.cst, 0.055, 1e-12);

  const b = out.comparisons.find((item) => item.name === 'B');
  assert.equal(b.b, 6);
  assert.equal(b.c, 2);
  assert.equal(b.failA0, 24);
  approx(b.rate, 0.5, 1e-12);
  approx(b.meanCost, 0.057, 1e-12);
  approx(b.cst, 0.114, 1e-12);
  approx(b.mcnemarP, 0.2890625, 1e-12);
  approx(b.q, 0.25, 1e-12);
  approx(b.qStar, 0.4 * (0.057 / 0.022), 1e-12);
  assert.equal(b.arithmeticHasSpace, false);
  assert.equal(b.statisticallySupported, false);

  const c = out.comparisons.find((item) => item.name === 'C');
  assert.equal(c.b, 16);
  assert.equal(c.c, 2);
  approx(c.rate, 0.75, 1e-12);
  approx(c.meanCost, 0.035, 1e-12);
  approx(c.cst, 0.035 / 0.75, 1e-12);
  approx(c.mcnemarP, 0.001312255859375, 1e-15);
  approx(c.q, 16 / 24, 1e-12);
  approx(c.qStar, 0.4 * (0.035 / 0.022), 1e-12);
  assert.equal(c.arithmeticHasSpace, true);
  assert.equal(c.statisticallySupported, true);
  approx(c.marginalCostPerExtraSuccess, (0.035 - 0.022) / (0.75 - 0.4), 1e-12);
  approx(c.marginalCostPerExtraSuccess, 0.0371429, 1e-6);
});

test('verdict_compare 支持 base_dir 相对路径', () => {
  const out = compare({
    a0: 'a0.jsonl',
    x: [{ name: 'C', path: 'c.jsonl' }],
    base_dir: FIX,
  });
  assert.equal(out.a0.n, 40);
  assert.equal(out.comparisons[0].name, 'C');
});

test('verdict_compare 拒绝脏数据并统计成本回退', () => {
  const dir = tempDir();
  try {
    const dirty = path.join(dir, 'dirty.jsonl');
    fs.writeFileSync(dirty, `${JSON.stringify({ task_id: 't1', success: 'true' })}\n`);
    assert.throws(
      () => compare({ a0: dirty, x: [{ name: 'B', path: path.join(FIX, 'b.jsonl') }] }),
      /success 必须是布尔值/,
    );

    fs.writeFileSync(dirty, `${JSON.stringify({ task_id: 't1', success: true, cost_usd: -1 })}\n`);
    assert.throws(
      () => compare({ a0: dirty, x: [{ name: 'B', path: path.join(FIX, 'b.jsonl') }] }),
      /cost_usd 必须是非负数字/,
    );

    fs.writeFileSync(dirty, `${JSON.stringify({ task_id: 't1', success: true, cost_usd: '0.05' })}\n`);
    assert.throws(
      () => compare({ a0: dirty, x: [{ name: 'B', path: path.join(FIX, 'b.jsonl') }] }),
      /cost_usd 必须是非负数字/,
    );

    fs.writeFileSync(dirty, [
      JSON.stringify({ task_id: 't1', success: true }),
      JSON.stringify({ task_id: 't1', success: false }),
    ].join('\n'));
    assert.throws(
      () => compare({ a0: dirty, x: [{ name: 'B', path: path.join(FIX, 'b.jsonl') }] }),
      /task_id 重复/,
    );

    const a0 = path.join(dir, 'a0.jsonl');
    const x = path.join(dir, 'x.jsonl');
    fs.writeFileSync(a0, [
      JSON.stringify({ task_id: 't1', success: true }),
      JSON.stringify({ task_id: 't2', success: false }),
    ].join('\n'));
    fs.writeFileSync(x, [
      JSON.stringify({ task_id: 't1', success: true }),
      JSON.stringify({ task_id: 't2', success: true }),
    ].join('\n'));
    assert.throws(
      () => compare({ a0, x: [{ name: 'X', path: x }] }),
      /缺少 cost_x/,
    );
    const out = compare({ a0, x: [{ name: 'X', path: x }], cost_x: 0.057 });
    assert.equal(out.a0.costFallbacks, 2);
    assert.equal(out.comparisons[0].costFallbacks, 2);
    approx(out.a0.meanCost, 0.021948, 1e-12);
    approx(out.comparisons[0].meanCost, 0.057, 1e-12);
    approx(out.comparisons[0].rate, 1, 1e-12);
    assert.equal(out.comparisons[0].statisticallySupported, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verdict_compare：A0 无失败样本时 q 为 null 而不是 NaN', () => {
  const dir = tempDir();
  try {
    const a0 = path.join(dir, 'a0.jsonl');
    const x = path.join(dir, 'x.jsonl');
    const row = (id, success) => JSON.stringify({ task_id: id, success, cost_usd: 0.02 });
    fs.writeFileSync(a0, [row('t1', true), row('t2', true)].join('\n'));
    fs.writeFileSync(x, [row('t1', true), row('t2', true)].join('\n'));
    const out = compare({ a0, x: [{ name: 'B', path: x }] });
    assert.equal(out.comparisons[0].failA0, 0);
    assert.equal(out.comparisons[0].q, null);
    assert.equal(out.comparisons[0].qCi, null);
    assert.match(out.comparisons[0].qReason, /没有失败任务/);
    const text = JSON.stringify(out);
    assert.ok(!text.includes('"NaN"'));
    assert.ok(!text.includes('"Infinity"'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verdict_compare：多对照使用统一 task_id 交集并报告未配对', () => {
  const dir = tempDir();
  try {
    const a0 = path.join(dir, 'a0.jsonl');
    const b = path.join(dir, 'b.jsonl');
    const c = path.join(dir, 'c.jsonl');
    const row = (id, success) => JSON.stringify({ task_id: id, success, cost_usd: 0.02 });
    fs.writeFileSync(a0, [row('t1', false), row('t2', true), row('t3', false)].join('\n'));
    fs.writeFileSync(b, [row('t1', true), row('t2', true), row('t3', true), row('t9', true)].join('\n'));
    fs.writeFileSync(c, [row('t1', true), row('t2', false)].join('\n'));
    const out = compare({
      a0,
      x: [{ name: 'B', path: b }, { name: 'C', path: c }],
      cost_x: 0.02,
    });
    assert.equal(out.a0.pairedN, 2);
    assert.equal(out.comparisons[0].n, 2);
    assert.equal(out.comparisons[1].n, 2);
    assert.equal(out.comparisons[0].unpaired, 2);
    assert.equal(out.comparisons[1].unpaired, 0);
    assert.ok(out.warnings.some((warning) => warning.includes('B') && warning.includes('未参与')));
    assert.ok(out.warnings.some((warning) => warning.includes('A0')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('未知参数被拒绝', () => {
  assert.throws(() => grid({ image_token: 100 }), /未知参数：image_token/);
  assert.throws(
    () => estimate({ config: 'A', plan_in: 100 }),
    /未知参数：plan_in/,
  );
  assert.throws(
    () => estimate({ config: 'B', image_tokens: 100 }),
    /未知参数：image_tokens/,
  );
  assert.throws(() => savings({ roi_token: 350 }), /未知参数：roi_token/);
  assert.throws(() => analyze({ detetc: 0.1 }), /未知参数：detetc/);
});

test('cost_estimate 四配置与源卷算例一致', () => {
  const a = estimate({ config: 'A' });
  approx(a.cost, 0.65844, 1e-9);
  approx(a.cst, 0.65844 / 0.9, 1e-9);
  approx(a.relativeToA, 1, 1e-12);

  const a0 = estimate({ config: 'A0' });
  approx(a0.cost, 0.021948, 1e-9);

  const b = estimate({ config: 'B', n: 30, L: 5, rho: 0.033, success: 0.88 });
  approx(b.cost, 0.07387272, 1e-8);
  approx(b.cst, 0.07387272 / 0.88, 1e-8);
  assert.equal(b.steps, 6);

  const bOne = estimate({ config: 'B', L: 1, rho: 1 });
  approx(bOne.cost, 0.58077, 1e-5);

  const c = estimate({ config: 'C' });
  approx(c.cost, 0.035212572, 1e-9);
  approx(c.cst, 0.035212572 / 0.85, 1e-9);

  approx(a0.relativeToA, 0.021948 / 0.65844, 1e-12);
});

test('cost_estimate 拒绝越界参数', () => {
  assert.throws(() => estimate({ config: 'B', success: 2 }), /success 必须 ≤ 1/);
  assert.throws(() => estimate({ config: 'B', success: 0 }), /success 必须 > 0/);
  assert.throws(() => estimate({ config: 'B', n: 0 }), /n 必须 > 0/);
  assert.throws(() => estimate({ config: 'B', n: 2.5 }), /n 必须是整数/);
  assert.throws(() => estimate({ config: 'B', L: 0 }), /L 必须 > 0/);
  assert.throws(() => estimate({ config: 'Z' }), /config 必须是 A \/ A0 \/ B \/ C/);
});

test('power_analysis 的 Wilson CI 全宽与样本量', () => {
  const p = analyze({ n: 50 });
  approx(p.ciFullWidth, 0.1761726, 1e-6);
  approx(p.ciHalfWidth, 0.0880863, 1e-6);
  assert.equal(p.ciMethod, 'wilson');

  const q = analyze({ detect: 0.175 });
  approx(q.p1, 0.715, 1e-12);
  assert.equal(q.design, 'independent');
  assert.equal(q.requiredNPerGroup, 81);
  assert.equal(q.requiredNTotal, 162);

  const up = analyze({ detect: 0.05, direction: 'increase' });
  approx(up.p1, 0.94, 1e-12);

  const paired = analyze({ detect: 0.03, direction: 'increase', design: 'paired', discordant_rate: 0.10 });
  assert.equal(paired.design, 'paired');
  approx(paired.p1, 0.92, 1e-12);
  approx(paired.p10, 0.065, 1e-12);
  approx(paired.p01, 0.035, 1e-12);
  assert.equal(paired.requiredNTotal, paired.requiredPairs);
  assert.ok(paired.requiredPairs > 0);

  assert.equal(analyze({}).table.length, 6);
  assert.throws(() => analyze({ n: -5 }), /n 必须 > 0/);
  assert.throws(() => analyze({ n: 10.5 }), /n 必须是整数/);
  assert.throws(() => analyze({ detect: 0.95 }), /p1 必须在/);
  assert.throws(() => analyze({ detect: 0.03, direction: 'increase', design: 'paired' }), /discordant_rate/);
  assert.throws(
    () => analyze({ detect: 0.03, design: 'paired', discordant_rate: 0.001 }),
    /discordant_rate 必须在/,
  );
});

test('attention_savings 统一按单张 ROI 语义计算', () => {
  const out = savings({ n: 30, k: 10 });
  approx(out.imagesPerStep, 4, 1e-12);
  approx(out.roiReplacementRatio, (4 * (1229 - 350)) / 5816, 1e-12);
  approx(out.roiReplacementRatio, 0.6045392, 1e-6);
  approx(out.saving, ((30 - 10) / 30) * ((4 * (1229 - 350)) / 5816), 1e-12);
  approx(out.saving, 0.4030261, 1e-6);
  approx(out.criticalNavigationRatio, 1 - 0.5 / ((4 * (1229 - 350)) / 5816), 1e-12);
  approx(out.criticalNavigationRatio, 0.1729244, 1e-6);
  approx(out.criticalK, 30 * (1 - 0.5 / ((4 * (1229 - 350)) / 5816)), 1e-12);
  approx(out.currentFrameOnlySaving, (1229 - 350) / 5816, 1e-12);
  approx(out.currentFrameOnlySaving, 0.1511348, 1e-6);
  assert.equal(out.targetReachable, true);

  const defaultOut = savings({});
  approx(defaultOut.saving, 0.6045392, 1e-6);

  const unreachable = savings({ full_image_tokens: 1229, roi_tokens: 1000, history_frames: 0 });
  assert.equal(unreachable.targetReachable, false);
  assert.equal(unreachable.criticalNavigationRatio, null);
  assert.equal(unreachable.criticalK, null);
  assert.match(unreachable.unreachableReason, /不可达/);

  assert.throws(() => savings({ n: 10, k: 11 }), /k 必须 ≤ 10/);
  assert.throws(() => savings({ n: 30, k: 10.5 }), /k 必须是整数/);
  assert.throws(() => savings({ roi_tokens: 1400 }), /roi_tokens 不能大于 full_image_tokens/);
  assert.throws(
    () => savings({ full_image_tokens: 6000, roi_tokens: 0, history_frames: 3, step_tokens: 1000 }),
    /超过 step_tokens 的 100%/,
  );
});

test('validate_run 正例与目录不存在', () => {
  const ok = run({ dir: path.join(FIX, 'run') });
  assert.equal(ok.ok, true);
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.warnings.length, 0);
  assert.equal(ok.stats.tasks, 40);
  assert.equal(Object.keys(ok.stats.results).length, 3);

  const missing = run({ dir: path.join(FIX, 'nope') });
  assert.equal(missing.ok, false);
  assert.match(missing.errors[0], /目录不存在/);
});

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function withRunCopy(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biocua-mcp-run-'));
  copyDir(path.join(FIX, 'run'), dir);
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function editJsonl(file, edit) {
  const rows = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
  edit(rows);
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
}

test('validate_run 拒绝类型与值域非法的字段', () => {
  withRunCopy((dir) => {
    const tasksFile = path.join(dir, 'tasks.jsonl');
    editJsonl(tasksFile, (rows) => {
      rows[0].instruction = 123;
      rows[1].max_steps = 2.5;
      rows[2].risk = '';
      rows[3].split = '';
    });
    const tasksResult = run({ dir });
    assert.equal(tasksResult.ok, false);
    const text = tasksResult.errors.join('\n');
    assert.match(text, /instruction 必须是非空字符串/);
    assert.match(text, /max_steps 必须是正整数/);
    assert.match(text, /risk 必须是 low\/medium\/high/);
    assert.match(text, /split 必须是 public\/private/);
  });

  withRunCopy((dir) => {
    const file = path.join(dir, 'r1_a0', 'results.jsonl');
    editJsonl(file, (rows) => {
      rows[0].model = {};
      rows[1].failure_reason = {};
      rows[2].config = '';
      rows[3].cost_usd = '0.022';
    });
    const out = run({ dir });
    assert.equal(out.ok, false);
    const text = out.errors.join('\n');
    assert.match(text, /model 必须是非空字符串/);
    assert.match(text, /failure_reason 必须是字符串或 null/);
    assert.match(text, /config 必须是非空字符串/);
    assert.match(text, /cost_usd 必须是非负数字/);
  });

  withRunCopy((dir) => {
    const file = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.seed = 1.5;
    manifest.temperature = -99;
    manifest.max_steps = 2.5;
    fs.writeFileSync(file, JSON.stringify(manifest), 'utf8');
    const out = run({ dir });
    assert.equal(out.ok, false);
    const text = out.errors.join('\n');
    assert.match(text, /seed 必须是非负整数/);
    assert.match(text, /temperature 必须是 0–2 的数字/);
    assert.match(text, /max_steps 必须是正整数/);
  });
});

test('validate_run 的 trace_path 检查：空值警告、目录与非字符串拒绝', () => {
  withRunCopy((dir) => {
    const file = path.join(dir, 'r1_a0', 'results.jsonl');
    editJsonl(file, (rows) => { rows[0].trace_path = ''; });
    const out = run({ dir });
    assert.equal(out.ok, true);
    assert.ok(out.warnings.some((warning) => warning.includes('M3')));
  });

  withRunCopy((dir) => {
    const file = path.join(dir, 'r1_a0', 'results.jsonl');
    editJsonl(file, (rows) => { rows[0].trace_path = 'traces'; });
    const out = run({ dir });
    assert.equal(out.ok, false);
    assert.match(out.errors.join('\n'), /必须指向普通文件/);
  });

  withRunCopy((dir) => {
    const file = path.join(dir, 'r1_a0', 'results.jsonl');
    editJsonl(file, (rows) => { rows[0].trace_path = 123; });
    const out = run({ dir });
    assert.equal(out.ok, false);
    assert.match(out.errors.join('\n'), /trace_path 必须是字符串或 null/);
  });
});

test('validate_run 接受带 BOM 的 manifest', () => {
  withRunCopy((dir) => {
    const file = path.join(dir, 'manifest.json');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `\uFEFF${text}`, 'utf8');
    const out = run({ dir });
    assert.equal(out.ok, true);
  });
});

test('validate_run 拒绝符号链接逃逸（无建链权限时跳过）', (t) => {
  const outsideDir = tempDir();
  const outside = path.join(outsideDir, 'outside.txt');
  fs.writeFileSync(outside, 'x');
  try {
    withRunCopy((dir) => {
      const link = path.join(dir, 'traces', 'escape.jsonl');
      try {
        fs.symlinkSync(outside, link, 'file');
      } catch {
        t.skip('当前系统不允许创建符号链接');
        return;
      }
      const file = path.join(dir, 'r1_a0', 'results.jsonl');
      editJsonl(file, (rows) => { rows[0].trace_path = 'traces/escape.jsonl'; });
      const out = run({ dir });
      assert.equal(out.ok, false);
      assert.match(out.errors.join('\n'), /符号链接/);
    });
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('A0 平均成本为 0 时成本比与边际成本均为 null', () => {
  const dir = tempDir();
  try {
    const row = (id, success) => JSON.stringify({ task_id: id, success, cost_usd: 0 });
    fs.writeFileSync(path.join(dir, 'a0.jsonl'), [row('t1', false), row('t2', true)].join('\n'));
    fs.writeFileSync(path.join(dir, 'x.jsonl'), [row('t1', true), row('t2', true)].join('\n'));
    const out = compare({
      a0: path.join(dir, 'a0.jsonl'),
      x: [{ name: 'B', path: path.join(dir, 'x.jsonl') }],
    });
    const item = out.comparisons[0];
    assert.equal(item.r, null);
    assert.equal(item.qStar, null);
    assert.equal(item.arithmeticHasSpace, null);
    assert.equal(item.marginalCostPerExtraSuccess, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
