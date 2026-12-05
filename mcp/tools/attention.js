'use strict';

const { expectObject, num, assertKnownArgs } = require('./util');

const KNOWN_ARGS = [
  'n', 'k', 'full_image_tokens', 'roi_tokens', 'history_frames', 'step_tokens',
];
const GATE1_THRESHOLD = 0.5;

function savings(rawArgs) {
  const args = expectObject(rawArgs);
  assertKnownArgs(args, KNOWN_ARGS);
  const n = num(args, 'n', 30, { integer: true, exclusiveMin: 0 });
  const k = num(args, 'k', 0, { integer: true, min: 0, max: n });
  const full = num(args, 'full_image_tokens', 1229, { integer: true, exclusiveMin: 0 });
  const roi = num(args, 'roi_tokens', 350, { integer: true, min: 0 });
  const history = num(args, 'history_frames', 3, { integer: true, min: 0 });
  const stepTokens = num(args, 'step_tokens', 5816, { exclusiveMin: 0 });
  if (roi > full) throw new Error('roi_tokens 不能大于 full_image_tokens');

  const imagesPerStep = history + 1;
  const ratio = (imagesPerStep * (full - roi)) / stepTokens;
  if (ratio > 1) {
    throw new Error(
      `输入不一致：${imagesPerStep} 张图的 ROI 节省 ${(ratio * 100).toFixed(1)}% 超过 step_tokens 的 100%，`
      + '请检查 full_image_tokens、roi_tokens、history_frames 与 step_tokens',
    );
  }

  const saving = ((n - k) / n) * ratio;
  const targetReachable = ratio >= GATE1_THRESHOLD;
  const criticalNavigationRatio = targetReachable
    ? 1 - GATE1_THRESHOLD / ratio
    : null;
  const criticalK = targetReachable
    ? n * (1 - GATE1_THRESHOLD / ratio)
    : null;
  const currentFrameOnly = (full - roi) / stepTokens;

  return {
    n,
    k,
    navigationRatio: k / n,
    fullImageTokens: full,
    roiTokens: roi,
    historyFrames: history,
    imagesPerStep,
    stepTokens,
    roiReplacementRatio: ratio,
    saving,
    gate1Threshold: GATE1_THRESHOLD,
    targetReachable,
    criticalNavigationRatio,
    criticalK,
    currentFrameOnlySaving: currentFrameOnly,
    unreachableReason: targetReachable
      ? null
      : `ROI 替换比 ${(ratio * 100).toFixed(2)}% < 50%，Gate 1 目标不可达`,
    assumption: 'ROI 替换每步的 history_frames + 1 张图；roi_tokens 是单张 ROI 的 tokens。',
  };
}

module.exports = { savings };
