'use strict';

const fs = require('fs');
const { wilson, mcnemarExact } = require('../lib/stats');
const { DEFAULTS, defaultCost } = require('../lib/cost');
const { readJsonl } = require('../lib/validate');
const {
  expectObject,
  num,
  requireString,
  baseDirFrom,
  resolveInputPath,
  assertKnownArgs,
} = require('./util');

const MAX_GRID_ROWS = 1000;
const MIN_SUPPORTED_N = 30;
const ALPHA = 0.05;
const KNOWN_CONFIGS = ['A', 'A0', 'B', 'C'];

function cst(cost, rate) {
  return rate > 0 && Number.isFinite(cost) ? cost / rate : null;
}

function costFallback(row) {
  return row.cost_usd === undefined || row.cost_usd === null || row.cost_usd === '';
}

function loadResults(file) {
  if (!fs.existsSync(file)) throw new Error(`文件不存在：${file}`);
  if (!fs.statSync(file).isFile()) throw new Error(`不是文件：${file}`);
  const rows = readJsonl(file);
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row.task_id !== 'string' || !row.task_id.trim()) {
      throw new Error(`${file}: 每行必须有非空字符串 task_id`);
    }
    if (typeof row.success !== 'boolean') {
      throw new Error(`${file}: task ${row.task_id} 的 success 必须是布尔值`);
    }
    if (!costFallback(row)) {
      if (typeof row.cost_usd !== 'number' || !Number.isFinite(row.cost_usd) || row.cost_usd < 0) {
        throw new Error(`${file}: task ${row.task_id} 的 cost_usd 必须是非负数字（不接受字符串）`);
      }
    }
    if (map.has(row.task_id)) {
      throw new Error(`${file}: task_id 重复：${row.task_id}（默认拒绝；请先去重再配对）`);
    }
    map.set(row.task_id, row);
  }
  return { map, file };
}

function averageCost(rows, fallback) {
  if (rows.length === 0) return NaN;
  let sum = 0;
  for (const row of rows) {
    const value = costFallback(row) ? NaN : Number(row.cost_usd);
    sum += Number.isFinite(value) ? value : fallback;
  }
  return sum / rows.length;
}

function countFallbacks(rows) {
  return rows.filter(costFallback).length;
}

function grid(rawArgs) {
  const args = expectObject(rawArgs);
  assertKnownArgs(args, [
    'cost_a0', 'cost_b', 'cost_c', 'cost_a',
    'success_b', 'success_c', 'success_a',
    'min', 'max', 'step',
  ]);
  const costA0 = num(args, 'cost_a0', defaultCost('A0'), { exclusiveMin: 0 });
  const costB = num(args, 'cost_b', defaultCost('B'), { exclusiveMin: 0 });
  const costC = num(args, 'cost_c', defaultCost('C'), { exclusiveMin: 0 });
  const costA = num(args, 'cost_a', defaultCost('A'), { exclusiveMin: 0 });
  const successB = num(args, 'success_b', DEFAULTS.B.success, { exclusiveMin: 0, max: 1 });
  const successC = num(args, 'success_c', DEFAULTS.C.success, { exclusiveMin: 0, max: 1 });
  const successA = num(args, 'success_a', DEFAULTS.A.success, { exclusiveMin: 0, max: 1 });
  const min = num(args, 'min', 0.20, { exclusiveMin: 0, max: 1 });
  const max = num(args, 'max', 0.90, { exclusiveMin: 0, max: 1 });
  const step = num(args, 'step', 0.05, { exclusiveMin: 0, max: 1 });
  if (min > max) throw new Error('min 不能大于 max');

  const rowCount = Math.floor((max - min) / step + 1e-9) + 1;
  if (!Number.isFinite(rowCount) || rowCount > MAX_GRID_ROWS) {
    throw new Error(`网格行数超过上限 ${MAX_GRID_ROWS}（step=${step}），请增大步长或缩小范围`);
  }

  const rB = costB / costA0;
  const rC = costC / costA0;
  const rA = costA / costA0;
  const thresholdB = successB / rB;
  const thresholdC = successC / rC;
  const thresholdA = successA / rA;

  const rows = [];
  for (let i = 0; i < rowCount; i += 1) {
    const r = min + i * step;
    if (r > max + 1e-12) break;
    rows.push({
      rA0: r,
      cstA0: cst(costA0, r),
      cstB: cst(costB, successB),
      cstC: cst(costC, successC),
      spaceB: r < thresholdB,
      spaceC: r < thresholdC,
      qStarB: r * rB,
      qStarC: r * rC,
    });
  }

  const scenarios = [
    { config: 'B', r: rB },
    { config: 'C', r: rC },
    { config: 'A', r: rA },
  ].map(({ config, r }) => ({
    config,
    r,
    requirements: [0.20, 0.30, 0.40, 0.60].map((rA0) => ({
      rA0,
      qStar: rA0 * r,
      reachable: rA0 * r <= 1,
    })),
  }));

  return {
    costs: { a0: costA0, b: costB, c: costC, a: costA },
    successRates: { b: successB, c: successC, a: successA },
    ratios: { b: rB, c: rC, a: rA },
    thresholds: { b: thresholdB, c: thresholdC, a: thresholdA },
    rows,
    scenarios,
    note: 'q* = R_A0 × r 是级联在 CST 上打平 A0 单独所需的最小升级成功率；q* > 1 表示级联不可能更便宜。scenarios 的倍率由本次成本比推导。',
  };
}

function resolveCostXDefault(name, costXArg) {
  if (costXArg !== undefined) return costXArg;
  const key = String(name).toUpperCase();
  if (KNOWN_CONFIGS.includes(key)) return defaultCost(key);
  throw new Error(`缺少 cost_x：x[].name=${name} 无法匹配 A/A0/B/C 默认成本，请显式提供 cost_x`);
}

function compare(rawArgs) {
  const args = expectObject(rawArgs);
  assertKnownArgs(args, ['a0', 'x', 'cost_a0', 'cost_x', 'base_dir']);
  const baseDir = baseDirFrom(args);
  const a0Path = resolveInputPath(baseDir, requireString(args, 'a0'), 'a0');
  const costA0Default = num(args, 'cost_a0', defaultCost('A0'), { exclusiveMin: 0 });
  const costXArg = num(args, 'cost_x', undefined, { exclusiveMin: 0 });
  if (!Array.isArray(args.x) || args.x.length === 0) {
    throw new Error('x 必须是至少含一项的数组');
  }
  const xs = args.x.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`x[${index}] 必须是对象 { name, path }`);
    }
    assertKnownArgs(item, ['name', 'path']);
    const name = requireString(item, 'name');
    const file = requireString(item, 'path');
    return {
      name,
      path: resolveInputPath(baseDir, file, `x[${index}].path`),
      costDefault: resolveCostXDefault(name, costXArg),
    };
  });

  const a0 = loadResults(a0Path);
  const a0Total = a0.map.size;
  if (a0Total === 0) throw new Error('A0 文件没有数据行');
  const prepared = xs.map((x) => ({ ...x, loaded: loadResults(x.path) }));

  const common = [...a0.map.keys()]
    .filter((id) => prepared.every((x) => x.loaded.map.has(id)))
    .sort();
  if (common.length === 0) {
    throw new Error('A0 与全部对照没有共同的 task_id，无法形成统一配对样本');
  }

  const a0Rows = common.map((id) => a0.map.get(id));
  const k = a0Rows.filter((row) => row.success === true).length;
  const rate = k / common.length;
  const meanA0 = averageCost(a0Rows, costA0Default);
  const fallbacksA0 = countFallbacks(a0Rows);
  const unpairedA0 = a0Total - common.length;

  const warnings = [];
  if (unpairedA0 > 0) {
    warnings.push(`A0 有 ${unpairedA0} 个 task_id 不在全部对照的交集中，已从统计中排除`);
  }

  const result = {
    a0: {
      n: a0Total,
      pairedN: common.length,
      successes: k,
      rate,
      ci: wilson(k, common.length),
      meanCost: meanA0,
      cst: cst(meanA0, rate),
      costFallbacks: fallbacksA0,
      unpaired: unpairedA0,
    },
    comparisons: [],
    warnings,
  };

  for (const x of prepared) {
    const rowsX = common.map((id) => x.loaded.map.get(id));
    const kx = rowsX.filter((row) => row.success === true).length;
    const rx = kx / common.length;
    const meanX = averageCost(rowsX, x.costDefault);
    const cstX = cst(meanX, rx);
    const b = common.filter((id) => a0.map.get(id).success !== true
      && x.loaded.map.get(id).success === true).length;
    const c = common.filter((id) => a0.map.get(id).success === true
      && x.loaded.map.get(id).success !== true).length;
    const failA0 = common.filter((id) => a0.map.get(id).success !== true).length;
    const mcnemarP = mcnemarExact(b, c);
    const q = failA0 > 0 ? b / failA0 : null;
    const qCi = failA0 > 0 ? wilson(b, failA0) : null;
    const r = meanA0 > 0 ? meanX / meanA0 : null;
    const qStar = r === null ? null : rate * r;
    const arithmeticHasSpace = r === null
      ? null
      : rate < rx / r;
    const marginal = r === null || rx === rate ? null : (meanX - meanA0) / (rx - rate);
    const costFallbacks = countFallbacks(rowsX);
    const unpairedX = x.loaded.map.size - common.length;

    if (unpairedX > 0) {
      warnings.push(`[${x.name}] 有 ${unpairedX} 个独有 task_id 未参与比较`);
    }

    const supportNotes = [];
    if (arithmeticHasSpace !== true) supportNotes.push('算术上未显示可寻址空间');
    if (!(mcnemarP < ALPHA)) supportNotes.push(`McNemar 不显著（p=${mcnemarP.toFixed(4)} ≥ ${ALPHA}）`);
    if (costFallbacks > 0 || fallbacksA0 > 0) supportNotes.push('存在缺失 cost_usd 的默认成本回退');
    if (common.length < MIN_SUPPORTED_N) supportNotes.push(`配对样本 ${common.length} < ${MIN_SUPPORTED_N}`);
    if (r === null) supportNotes.push('A0 平均成本为 0，成本比无定义');

    result.comparisons.push({
      name: x.name,
      n: common.length,
      successes: kx,
      rate: rx,
      ci: wilson(kx, common.length),
      meanCost: meanX,
      cst: cstX,
      b,
      c,
      mcnemarP,
      failA0,
      q,
      qCi,
      qReason: failA0 > 0 ? null : 'A0 在配对样本中没有失败任务',
      r,
      qStar,
      arithmeticHasSpace,
      statisticallySupported: supportNotes.length === 0,
      supportNotes,
      marginalCostPerExtraSuccess: marginal,
      costFallbacks,
      unpaired: unpairedX,
      pairedWarning: unpairedX > 0 || unpairedA0 > 0
        ? `统一配对样本 ${common.length} 个 task_id；A0 未配对 ${unpairedA0}，${x.name} 未配对 ${unpairedX}`
        : null,
    });
  }

  return result;
}

module.exports = { grid, compare };
