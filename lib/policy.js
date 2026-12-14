// src/policy.ts
var defaults = {
  capacityMode: "percent",
  recentPercent: 10,
  summaryPercent: 4,
  repairPercent: 1,
  enabled: true,
  historyMode: "automatic",
  recentTokens: 2e4,
  triggerPercent: 80,
  targetPercent: 55,
  earlyPercent: 1,
  safetyPercent: 2,
  summaryMaxTokens: 8192,
  maxPasses: 2,
  timeoutMs: 9e4,
  summaryTimeoutMode: "adaptive",
  summaryTotalMs: 6e5,
  summaryFirstOutputMs: 12e4,
  summaryStallMs: 18e4,
  idleEnabled: true,
  idleMinutes: 15,
  idleMinPercent: 65,
  summaryInstructions: "",
  checkpointFormat: "json",
  formatRepairEnabled: true,
  formatRepairMaxTokens: 2048,
  absoluteEnabled: false,
  absoluteTriggerTokens: 2e5,
  absoluteTargetTokens: 1e5,
  toolResultsMode: "observe",
  toolResultsMaxChars: 2e5,
  toolResultsMinSavings: 400,
  archiveReadBudget: 6e3,
  archiveSearchLimit: 3,
  prefixDiagnosticsEnabled: true
};
function normalizePolicy(saved) {
  const { modelLimits: _retired, ...policy } = saved;
  return {
    ...defaults,
    ...policy,
    capacityMode: policy.capacityMode ?? "legacy",
    summaryTimeoutMode: policy.summaryTimeoutMode ?? "fixed"
  };
}
function validatePolicy(p) {
  if (p.capacityMode !== void 0 && p.capacityMode !== "legacy" && p.capacityMode !== "percent") throw new Error("\u5BB9\u91CF\u7B56\u7565\u5FC5\u987B\u4E3A legacy \u6216 percent");
  if (typeof p.enabled !== "boolean") throw new Error("\u81EA\u52A8\u538B\u7F29\u5F00\u5173\u5FC5\u987B\u662F\u5E03\u5C14\u503C");
  if (p.historyMode !== "automatic" && p.historyMode !== "custom") throw new Error("\u5386\u53F2\u4FDD\u7559\u7B56\u7565\u5FC5\u987B\u4E3A automatic \u6216 custom");
  if (typeof p.idleEnabled !== "boolean") throw new Error("\u95F2\u7F6E\u81EA\u52A8\u538B\u7F29\u5F00\u5173\u5FC5\u987B\u662F\u5E03\u5C14\u503C");
  if (typeof p.formatRepairEnabled !== "boolean") throw new Error("\u672C\u5730\u7ED3\u6784\u4FEE\u590D\u5F00\u5173\u5FC5\u987B\u662F\u5E03\u5C14\u503C");
  if (typeof p.absoluteEnabled !== "boolean") throw new Error("\u7EDD\u5BF9\u5DE5\u4F5C\u5386\u53F2\u8F6F\u9884\u7B97\u5F00\u5173\u5FC5\u987B\u662F\u5E03\u5C14\u503C");
  if (typeof p.prefixDiagnosticsEnabled !== "boolean") throw new Error("\u8BF7\u6C42\u524D\u7F00\u6307\u7EB9\u8BCA\u65AD\u5F00\u5173\u5FC5\u987B\u662F\u5E03\u5C14\u503C");
  if (p.toolResultsMode !== "off" && p.toolResultsMode !== "observe" && p.toolResultsMode !== "reduce") throw new Error("\u5DE5\u5177\u7ED3\u679C\u7CBE\u7B80\u6A21\u5F0F\u5FC5\u987B\u4E3A off\u3001observe \u6216 reduce");
  if (p.summaryTimeoutMode !== "fixed" && p.summaryTimeoutMode !== "adaptive") throw new Error("\u538B\u7F29\u8D85\u65F6\u6A21\u5F0F\u5FC5\u987B\u4E3A fixed \u6216 adaptive");
  if (p.checkpointFormat !== "json" && p.checkpointFormat !== "sections") throw new Error("\u6458\u8981 checkpoint \u534F\u8BAE\u5FC5\u987B\u4E3A json \u6216 sections");
  if (typeof p.summaryInstructions !== "string" || p.summaryInstructions.length > 2e3) throw new Error("\u6458\u8981\u4FDD\u7559\u91CD\u70B9\u4E0D\u80FD\u8D85\u8FC7 2000 \u5B57\u7B26");
  const ranges = {
    recentPercent: [0.1, 50],
    summaryPercent: [0.1, 10],
    repairPercent: [0.1, 10],
    recentTokens: [1e3, 128e3],
    triggerPercent: [50, 95],
    targetPercent: [10, 75],
    earlyPercent: [0, 5],
    safetyPercent: [1, 10],
    summaryMaxTokens: [256, 32768],
    maxPasses: [1, 2],
    timeoutMs: [1e3, 18e5],
    summaryTotalMs: [1e4, 36e5],
    summaryFirstOutputMs: [5e3, 9e5],
    summaryStallMs: [5e3, 18e5],
    idleMinutes: [1, 1440],
    idleMinPercent: [10, 95],
    formatRepairMaxTokens: [256, 8192],
    absoluteTriggerTokens: [1e4, 1e9],
    absoluteTargetTokens: [1e3, 1e9],
    toolResultsMaxChars: [2e3, 4e6],
    toolResultsMinSavings: [100, 1e6],
    archiveReadBudget: [500, 6e3],
    archiveSearchLimit: [1, 8]
  };
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = p[key];
    if (value === void 0 && ["recentPercent", "summaryPercent", "repairPercent"].includes(key) && p.capacityMode !== "percent") continue;
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${key} \u5FC5\u987B\u5728 ${min}\u2013${max} \u4E4B\u95F4`);
  }
  if (p.historyMode === "custom" && p.targetPercent > p.triggerPercent - p.earlyPercent - 10) throw new Error("\u81EA\u5B9A\u4E49\u5360\u7528\u4E0A\u9650\u987B\u6BD4\u5B9E\u9645\u68C0\u67E5\u9608\u503C\u81F3\u5C11\u4F4E 10 \u4E2A\u767E\u5206\u70B9");
  if (p.capacityMode !== "percent" && p.historyMode === "custom" && p.absoluteEnabled && p.absoluteTargetTokens > Math.floor(p.absoluteTriggerTokens * 0.8)) throw new Error("\u7EDD\u5BF9\u5360\u7528\u4E0A\u9650\u987B\u6BD4\u7EDD\u5BF9\u8F6F\u89E6\u53D1\u81F3\u5C11\u4F4E 20%");
  for (const key of ["recentTokens", "summaryMaxTokens", "maxPasses", "timeoutMs", "summaryTotalMs", "summaryFirstOutputMs", "summaryStallMs", "idleMinutes", "formatRepairMaxTokens", "absoluteTriggerTokens", "absoluteTargetTokens", "toolResultsMaxChars", "toolResultsMinSavings", "archiveReadBudget", "archiveSearchLimit"]) {
    if (!Number.isInteger(p[key])) throw new Error(`${key} \u5FC5\u987B\u662F\u6574\u6570`);
  }
}
var SESSION_BUDGET_PRESETS = [1e3];
for (let n = 2e3; Number.isSafeInteger(n); n *= 2) {
  SESSION_BUDGET_PRESETS.push(n === 256e3 ? 262144 : n);
  if (Number.isSafeInteger(n * 1.5)) SESSION_BUDGET_PRESETS.push(n * 1.5);
}
function sessionBudgetPresets(window, hard) {
  if (!(window > 0 && hard > 0)) return [];
  let start = 1e3;
  while (start < 128e3 && start * 6 <= window && start * 4 < hard) start *= 2;
  const steps = SESSION_BUDGET_PRESETS.filter((n) => n < hard && (n === start || n >= start * 2));
  return steps.length <= 9 ? steps : [...steps.slice(0, 5), ...steps.slice(-4)];
}
function budget(policy, window, outputReserve, sessionTokens) {
  policy = normalizePolicy(policy);
  validatePolicy(policy);
  if (!Number.isSafeInteger(window) || window <= 0) throw new Error("\u5F53\u524D\u6A21\u578B\u672A\u63D0\u4F9B\u6709\u6548\u4E0A\u4E0B\u6587\u7A97\u53E3");
  if (!Number.isFinite(outputReserve) || outputReserve < 0) throw new Error("\u5F53\u524D\u6A21\u578B\u8F93\u51FA\u9884\u7559\u65E0\u6548");
  const safety = Math.ceil(window * policy.safetyPercent / 100);
  const hard = Math.max(0, window - Math.ceil(outputReserve) - safety);
  const trigger = sessionTokens === "max" ? hard : Math.min(sessionTokens ?? Math.floor(window * policy.triggerPercent / 100), hard);
  const percentAdmission = Math.max(0, trigger - Math.ceil(window * policy.earlyPercent / 100));
  const requestedPercentTarget = Math.floor(window * policy.targetPercent / 100);
  const percentTarget = Math.min(requestedPercentTarget, Math.floor(percentAdmission * 0.8));
  const absoluteTrigger = sessionTokens === void 0 && policy.capacityMode !== "percent" && policy.absoluteEnabled ? policy.absoluteTriggerTokens : null;
  const absoluteTarget = absoluteTrigger !== null && policy.historyMode === "custom" ? policy.absoluteTargetTokens : null;
  const admission = sessionTokens === void 0 ? Math.min(percentAdmission, absoluteTrigger ?? Number.POSITIVE_INFINITY) : trigger;
  const target = policy.historyMode === "automatic" ? admission : Math.min(percentTarget, absoluteTarget ?? Number.POSITIVE_INFINITY);
  const admissionSource = absoluteTrigger !== null && admission === absoluteTrigger ? "absolute" : trigger === hard ? "hard" : sessionTokens === void 0 ? "percent" : "session";
  const targetSource = policy.historyMode === "automatic" ? "working-set" : absoluteTarget !== null && target === absoluteTarget ? "absolute" : percentTarget < requestedPercentTarget ? "admission" : "percent";
  const recentTokens = Math.min(capacityTokens(policy, window).recent, sessionTokens === void 0 ? Infinity : Math.floor(admission * 0.8));
  return {
    historyMode: policy.historyMode,
    recentTokens,
    ...sessionTokens === void 0 ? {} : { sessionBudget: sessionTokens },
    window,
    outputReserve,
    safety,
    hard,
    trigger,
    admission,
    target,
    admissionSource,
    targetSource,
    absoluteTrigger,
    absoluteTarget
  };
}
function deadlineLimits(policy) {
  if (policy.summaryTimeoutMode === "adaptive") {
    const totalMs = policy.summaryTotalMs;
    return {
      firstOutputMs: Math.min(policy.summaryFirstOutputMs, totalMs),
      stallMs: Math.min(policy.summaryStallMs, totalMs),
      totalMs
    };
  }
  return { firstOutputMs: policy.timeoutMs, stallMs: policy.timeoutMs, totalMs: policy.timeoutMs };
}
function transactionTotalMs(policy) {
  return deadlineLimits(policy).totalMs;
}
function capacityTokens(policy, window) {
  policy = normalizePolicy(policy);
  if (!Number.isSafeInteger(window) || window <= 0) throw new Error("\u5F53\u524D\u6A21\u578B\u672A\u63D0\u4F9B\u6709\u6548\u4E0A\u4E0B\u6587\u7A97\u53E3");
  if (policy.capacityMode !== "percent") return { recent: policy.recentTokens, summary: policy.summaryMaxTokens, repair: policy.formatRepairMaxTokens };
  return {
    recent: Math.min(128e3, Math.floor(window * policy.recentPercent / 100)),
    summary: Math.min(32768, Math.floor(window * policy.summaryPercent / 100)),
    repair: Math.min(8192, Math.floor(window * policy.repairPercent / 100))
  };
}
function capacityPercent(tokens, window) {
  return tokens != null && Number.isFinite(tokens) && window != null && Number.isSafeInteger(window) && window > 0 ? tokens / window * 100 : null;
}
function formatPercent(tokens, window) {
  const value = capacityPercent(tokens, window);
  return value === null ? "\u2014" : `${value.toFixed(2)}%`;
}
function migrateCapacity(policy, window, outputReserve) {
  const previous = budget({ ...policy, capacityMode: "legacy" }, window, outputReserve);
  const down = (tokens) => Math.floor(tokens / window * 100 * 1e6) / 1e6;
  const caps = capacityTokens({ ...policy, capacityMode: "legacy" }, window);
  const result = {
    ...policy,
    capacityMode: "percent",
    triggerPercent: Math.min(policy.triggerPercent, down(previous.admission) + policy.earlyPercent),
    targetPercent: policy.historyMode === "custom" ? down(previous.target) : policy.targetPercent,
    recentPercent: down(Math.min(caps.recent, Math.floor(previous.hard * 0.2))),
    summaryPercent: down(Math.min(caps.summary, Math.floor(window * 0.1))),
    repairPercent: down(Math.min(caps.repair, caps.summary, Math.floor(window * 0.1)))
  };
  validatePolicy(result);
  const next = budget(result, window, outputReserve), nextCaps = capacityTokens(result, window);
  if (next.admission > previous.admission || next.target > previous.target || nextCaps.recent > caps.recent || nextCaps.summary > caps.summary || nextCaps.repair > caps.repair) throw new Error("\u65E0\u6CD5\u4FDD\u5B88\u8F6C\u6362\u65E7\u989D\u5EA6\uFF0C\u8BF7\u660E\u786E\u9009\u62E9\u65B0\u767E\u5206\u6BD4");
  return result;
}
export {
  SESSION_BUDGET_PRESETS,
  budget,
  capacityPercent,
  capacityTokens,
  deadlineLimits,
  defaults,
  formatPercent,
  migrateCapacity,
  normalizePolicy,
  sessionBudgetPresets,
  transactionTotalMs,
  validatePolicy
};
