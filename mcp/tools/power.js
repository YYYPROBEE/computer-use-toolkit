'use strict';

const {
  wilsonFullWidth, requiredN, requiredNPair, invNormal,
} = require('../lib/stats');
const { expectObject, num, assertKnownArgs } = require('./util');

const KNOWN_ARGS = [
  'p0', 'n', 'detect', 'design', 'direction', 'discordant_rate', 'alpha', 'power',
];

function analyze(rawArgs) {
  const args = expectObject(rawArgs);
  assertKnownArgs(args, KNOWN_ARGS);
  const p0 = num(args, 'p0', 0.89, { exclusiveMin: 0, exclusiveMax: 1 });
  const alpha = num(args, 'alpha', 0.05, { exclusiveMin: 0, exclusiveMax: 1 });
  const power = num(args, 'power', 0.8, { exclusiveMin: 0, exclusiveMax: 1 });
  const design = args.design === undefined ? 'independent' : String(args.design);
  if (!['independent', 'paired'].includes(design)) {
    throw new Error('design 必须是 independent 或 paired');
  }
  const direction = args.direction === undefined ? 'decrease' : String(args.direction);
  if (!['decrease', 'increase'].includes(direction)) {
    throw new Error('direction 必须是 decrease 或 increase');
  }
  const n = num(args, 'n', undefined, { integer: true, exclusiveMin: 0 });
  const detect = num(args, 'detect', undefined, { exclusiveMin: 0, exclusiveMax: 1 });

  const out = { p0, alpha, power };
  const z = invNormal(1 - alpha / 2);

  if (n !== undefined) {
    out.n = n;
    out.ciMethod = 'wilson';
    out.ciFullWidth = wilsonFullWidth(n, p0, z);
    out.ciHalfWidth = out.ciFullWidth / 2;
  }
  if (detect !== undefined) {
    const p1 = direction === 'increase' ? p0 + detect : p0 - detect;
    if (!(p1 > 0 && p1 < 1)) throw new Error('按 direction 推出的 p1 必须在 (0,1) 内');
    out.direction = direction;
    out.detect = detect;
    out.p1 = p1;
    out.design = design;
    if (design === 'independent') {
      out.requiredNPerGroup = requiredN(p0, p1, power, alpha);
      out.requiredNTotal = out.requiredNPerGroup * 2;
      out.note = '独立两组比例检验（每组样本量 ×2）；配对设计请用 design=paired 并给出 discordant_rate。';
    } else {
      const discordant = num(args, 'discordant_rate', undefined, {
        exclusiveMin: 0, exclusiveMax: 1,
      });
      if (discordant === undefined) {
        throw new Error('design=paired 需要 discordant_rate（预期不一致对占比）');
      }
      const diff = Math.abs(p1 - p0);
      const maxDiscordant = Math.min(p0 + p1, 2 - p0 - p1);
      if (discordant < diff - 1e-12 || discordant > maxDiscordant + 1e-12) {
        throw new Error(`discordant_rate 必须在 |p1-p0|=${diff.toFixed(4)} 与 ${maxDiscordant.toFixed(4)} 之间`);
      }
      out.discordantRate = discordant;
      out.p10 = (discordant + (p1 - p0)) / 2;
      out.p01 = (discordant - (p1 - p0)) / 2;
      out.requiredPairs = requiredNPair(p0, p1, discordant, power, alpha);
      out.requiredNTotal = out.requiredPairs;
      out.note = '配对 McNemar 的正态近似样本量（所需任务对数）；与独立两组公式不可混用。';
    }
  }
  if (n === undefined && detect === undefined) {
    out.table = [30, 50, 100, 400, 1700, 3800].map((size) => ({
      n: size,
      ciFullWidth: wilsonFullWidth(size, p0, z),
    }));
    out.note = `table 是 ${(100 - alpha * 100).toFixed(0)}% Wilson CI 全宽，不是 power 的最小可检测差异；后者用 detect。`;
  }
  return out;
}

module.exports = { analyze };
