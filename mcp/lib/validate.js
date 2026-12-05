'use strict';

const fs = require('fs');
const path = require('path');

const MAX_JSONL_BYTES = 256 * 1024 * 1024;

const MANIFEST_KEYS = [
  'run_date', 'env', 'env_version', 'commit', 'seed', 'temperature',
  'models', 'prices', 'retry', 'max_steps',
];
const TASK_KEYS = [
  'task_id', 'instruction', 'domain', 'app', 'max_steps', 'checker',
  'risk', 'split', 'est_minutes',
];
const RESULT_KEYS = [
  'task_id', 'config', 'model', 'success', 'steps', 'retries', 'cost_usd',
  'latency_s', 'input_tokens', 'output_tokens', 'cached_tokens',
  'image_tokens', 'failure_reason', 'trace_path',
];

function readJsonl(file) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_JSONL_BYTES) {
    throw new Error(`${file}: 文件过大（${stat.size} 字节，上限 ${MAX_JSONL_BYTES}）`);
  }
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (err) {
      throw new Error(`${file}:${i + 1}: JSON 解析失败：${err.message}`);
    }
  }
  return rows;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function missingKeys(obj, keys) {
  return keys.filter((key) => !(key in obj));
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseMaxRetries(value) {
  if (Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string') {
    const match = value.match(/max_retries\s*=\s*(\d+)/i);
    if (match) return Number(match[1]);
  }
  return null;
}

function validateManifest(manifest, label, errors, warnings) {
  if (!isPlainObject(manifest)) {
    errors.push(`${label}: 顶层必须是 JSON 对象`);
    return;
  }
  const missing = missingKeys(manifest, MANIFEST_KEYS);
  if (missing.length) errors.push(`${label}: 缺字段 ${missing.join(', ')}`);
  for (const key of ['run_date', 'env', 'env_version', 'commit']) {
    if (key in manifest && !isNonEmptyString(manifest[key])) {
      errors.push(`${label}: ${key} 必须是非空字符串`);
    }
  }
  if ('seed' in manifest && (!Number.isInteger(manifest.seed) || manifest.seed < 0)) {
    errors.push(`${label}: seed 必须是非负整数`);
  }
  if ('temperature' in manifest
    && (!Number.isFinite(manifest.temperature) || manifest.temperature < 0 || manifest.temperature > 2)) {
    errors.push(`${label}: temperature 必须是 0–2 的数字`);
  }
  if ('max_steps' in manifest && (!Number.isInteger(manifest.max_steps) || manifest.max_steps <= 0)) {
    errors.push(`${label}: max_steps 必须是正整数`);
  }
  if ('retry' in manifest) {
    const maxRetries = parseMaxRetries(manifest.retry);
    if (maxRetries === null) {
      errors.push(`${label}: retry 必须是非负整数或 max_retries=N 字符串`);
    } else if (maxRetries > 1) {
      errors.push(`${label}: retry=${maxRetries} 超过协议上限 1`);
    }
  }
  if ('models' in manifest && !isPlainObject(manifest.models)) {
    errors.push(`${label}: models 必须是对象`);
  } else if ('models' in manifest) {
    for (const key of ['a0', 'planner', 'fast']) {
      if (!(key in manifest.models)) {
        warnings.push(`${label}: models.${key} 未提供`);
      } else if (!isNonEmptyString(manifest.models[key])) {
        errors.push(`${label}: models.${key} 必须是非空字符串`);
      }
    }
  }
  if ('prices' in manifest && !isPlainObject(manifest.prices)) {
    errors.push(`${label}: prices 必须是对象`);
  } else if ('prices' in manifest
    && (!('date' in manifest.prices) || !isNonEmptyString(manifest.prices.date))) {
    warnings.push(`${label}: prices.date 未提供，成本口径可能不可追溯`);
  }
}

function validateTasks(tasks, label, errors, warnings) {
  if (tasks.length === 0) {
    errors.push(`${label}: 没有任务行`);
    return new Set();
  }
  const ids = new Set();
  for (let i = 0; i < tasks.length; i += 1) {
    const row = tasks[i];
    const pos = `${label} 第 ${i + 1} 行`;
    if (!isPlainObject(row)) {
      errors.push(`${pos}: 必须是 JSON 对象`);
      continue;
    }
    const missing = missingKeys(row, TASK_KEYS);
    if (missing.length) errors.push(`${pos}: 缺字段 ${missing.join(', ')}`);
    if (typeof row.task_id !== 'string' || !row.task_id.trim()) {
      errors.push(`${pos}: task_id 必须是非空字符串`);
    } else if (ids.has(row.task_id)) {
      errors.push(`${pos}: task_id 重复：${row.task_id}`);
    } else {
      ids.add(row.task_id);
    }
    for (const key of ['instruction', 'domain', 'app', 'checker']) {
      if (key in row && !isNonEmptyString(row[key])) {
        errors.push(`${pos}: ${key} 必须是非空字符串`);
      }
    }
    if ('risk' in row) {
      if (typeof row.risk !== 'string' || !['low', 'medium', 'high'].includes(row.risk)) {
        errors.push(`${pos}: risk 必须是 low/medium/high`);
      }
    }
    if ('split' in row) {
      if (typeof row.split !== 'string' || !['public', 'private'].includes(row.split)) {
        errors.push(`${pos}: split 必须是 public/private`);
      }
    }
    if ('max_steps' in row && (!Number.isInteger(row.max_steps) || row.max_steps <= 0)) {
      errors.push(`${pos}: max_steps 必须是正整数`);
    }
    if ('est_minutes' in row && (!Number.isFinite(row.est_minutes) || row.est_minutes <= 0)) {
      errors.push(`${pos}: est_minutes 必须是正数`);
    }
  }
  return ids;
}

function validateTrace(pos, tracePath, runRoot, errors, warnings) {
  if (tracePath === null || tracePath === '') {
    warnings.push(`${pos}: trace_path 为空，M3 轨迹指标不可算`);
    return;
  }
  const trace = path.resolve(runRoot, tracePath);
  const relative = path.relative(runRoot, trace);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    errors.push(`${pos}: trace_path 必须位于 run 目录内：${tracePath}`);
    return;
  }
  let realTrace;
  try {
    realTrace = fs.realpathSync(trace);
  } catch {
    errors.push(`${pos}: trace_path 不存在：${tracePath}`);
    return;
  }
  const realRelative = path.relative(runRoot, realTrace);
  if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    errors.push(`${pos}: trace_path 解析后越出 run 目录（符号链接）：${tracePath}`);
    return;
  }
  if (!fs.statSync(realTrace).isFile()) {
    errors.push(`${pos}: trace_path 必须指向普通文件：${tracePath}`);
  }
}

function validateResults(rows, label, taskIds, runRoot, errors, warnings, maxRetries = 1) {
  if (rows.length === 0) {
    errors.push(`${label}: 没有结果行`);
    return { count: 0 };
  }
  const seen = new Set();
  const configs = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const pos = `${label} 第 ${i + 1} 行`;
    if (!isPlainObject(row)) {
      errors.push(`${pos}: 必须是 JSON 对象`);
      continue;
    }
    const missing = missingKeys(row, RESULT_KEYS);
    if (missing.length) errors.push(`${pos}: 缺字段 ${missing.join(', ')}`);

    if (typeof row.task_id !== 'string' || !row.task_id.trim()) {
      errors.push(`${pos}: task_id 必须是非空字符串`);
    } else {
      if (seen.has(row.task_id)) errors.push(`${pos}: task_id 重复：${row.task_id}`);
      seen.add(row.task_id);
      if (taskIds.size && !taskIds.has(row.task_id)) {
        errors.push(`${pos}: task_id 不在 tasks.jsonl 中：${row.task_id}`);
      }
    }

    if (isNonEmptyString(row.config)) configs.add(row.config);
    else errors.push(`${pos}: config 必须是非空字符串`);

    if ('model' in row && !isNonEmptyString(row.model)) {
      errors.push(`${pos}: model 必须是非空字符串`);
    }
    if (typeof row.success !== 'boolean') {
      errors.push(`${pos}: success 必须是布尔值（来自 checker，不是模型自述）`);
    }
    if (!Number.isInteger(row.steps) || row.steps <= 0) {
      errors.push(`${pos}: steps 必须是正整数`);
    }
    if (!Number.isInteger(row.retries) || row.retries < 0) {
      errors.push(`${pos}: retries 必须是非负整数`);
    } else if (row.retries > maxRetries) {
      errors.push(`${pos}: retries=${row.retries} 超过 manifest 允许的 ${maxRetries}`);
    }
    if (typeof row.cost_usd !== 'number' || !Number.isFinite(row.cost_usd) || row.cost_usd < 0) {
      errors.push(`${pos}: cost_usd 必须是非负数字（不接受字符串或 null）`);
    }
    if (!Number.isFinite(row.latency_s) || row.latency_s <= 0) {
      errors.push(`${pos}: latency_s 必须是正数`);
    }
    for (const key of ['input_tokens', 'output_tokens', 'cached_tokens', 'image_tokens']) {
      if (!Number.isInteger(row[key]) || row[key] < 0) {
        errors.push(`${pos}: ${key} 必须是非负整数`);
      }
    }
    if ('failure_reason' in row && row.failure_reason !== null && typeof row.failure_reason !== 'string') {
      errors.push(`${pos}: failure_reason 必须是字符串或 null`);
    }
    if ('trace_path' in row) {
      if (typeof row.trace_path === 'string') {
        validateTrace(pos, row.trace_path, runRoot, errors, warnings);
      } else if (row.trace_path === null) {
        validateTrace(pos, null, runRoot, errors, warnings);
      } else {
        errors.push(`${pos}: trace_path 必须是字符串或 null`);
      }
    }
  }

  if (configs.size > 1) {
    warnings.push(`${label}: 同一文件含多个 config（${[...configs].join(', ')}），配对时必须分开`);
  }

  if (taskIds.size) {
    const missing = [...taskIds].filter((id) => !seen.has(id));
    if (missing.length) {
      errors.push(`${label}: 任务覆盖不全，缺 ${missing.length}/${taskIds.size} 个，例如 ${missing.slice(0, 5).join(', ')}`);
    }
  }
  return { count: rows.length };
}

function collectResultsFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(dir, entry.name, 'results.jsonl');
    if (fs.existsSync(candidate)) files.push(candidate);
  }
  const root = path.join(dir, 'results.jsonl');
  if (fs.existsSync(root)) files.push(root);
  return files.sort();
}

function validateRun(dir) {
  const errors = [];
  const warnings = [];
  const stats = { tasks: 0, results: {} };
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    errors.push(`目录不存在：${dir}`);
    return { dir, errors, warnings, stats, ok: false };
  }
  const runRoot = fs.realpathSync(dir);

  let maxRetries = 1;
  const manifestPath = path.join(runRoot, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    errors.push('缺 manifest.json');
  } else {
    try {
      const text = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
      const manifest = JSON.parse(text);
      validateManifest(manifest, 'manifest.json', errors, warnings);
      const parsedRetries = parseMaxRetries(manifest.retry);
      if (parsedRetries !== null) maxRetries = parsedRetries;
    } catch (err) {
      errors.push(`manifest.json 解析失败：${err.message}`);
    }
  }

  let taskIds = new Set();
  const tasksPath = path.join(runRoot, 'tasks.jsonl');
  if (!fs.existsSync(tasksPath)) {
    errors.push('缺 tasks.jsonl');
  } else {
    try {
      const tasks = readJsonl(tasksPath);
      stats.tasks = tasks.length;
      taskIds = validateTasks(tasks, 'tasks.jsonl', errors, warnings);
    } catch (err) {
      errors.push(err.message);
    }
  }

  const resultsFiles = collectResultsFiles(runRoot);
  if (resultsFiles.length === 0) {
    errors.push('未找到任何 */results.jsonl');
  }
  for (const file of resultsFiles) {
    const label = path.relative(runRoot, file).replace(/\\/g, '/');
    try {
      const rows = readJsonl(file);
      const info = validateResults(rows, label, taskIds, runRoot, errors, warnings, maxRetries);
      stats.results[label] = info.count;
    } catch (err) {
      errors.push(err.message);
    }
  }

  return { dir, errors, warnings, stats, ok: errors.length === 0 };
}

module.exports = {
  MANIFEST_KEYS,
  TASK_KEYS,
  RESULT_KEYS,
  MAX_JSONL_BYTES,
  readJsonl,
  validateManifest,
  validateTasks,
  validateResults,
  validateRun,
};
