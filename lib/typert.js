// src/inspector-wire.ts
import { z as z2 } from "zod";

// src/price-schema.ts
import { z } from "zod";

// src/deepseek-period.ts
var HOUR = 36e5;
var DAY = 24 * HOUR;
var BEIJING_OFFSET = 8 * HOUR;
var STANDARD_RULE = { from: 1, to: 5, windows: [[540, 720], [840, 1080]] };
var BASE_TARIFF = {
  since: Date.parse("2026-09-10T12:00:00+08:00"),
  rule: STANDARD_RULE,
  flash: { peak: { cache: 0.04, input: 2, output: 8 }, offpeak: { cache: 0.02, input: 1, output: 4 } },
  pro: { peak: { cache: 0.3, input: 9, output: 27 }, offpeak: { cache: 0.15, input: 4.5, output: 13.5 } }
};

// src/price-schema.ts
var unit = z.number().positive().max(1e4);
var rates = z.object({ cache: unit, input: unit, output: unit }).strict();
var pair = z.object({ peak: rates, offpeak: rates }).strict().refine(({ peak, offpeak }) => offpeak.cache <= peak.cache && offpeak.input <= peak.input && offpeak.output <= peak.output);
var timestamp = z.number().int().min(BASE_TARIFF.since).max(864e13);
var pricePairSchema = z.object({ flash: pair, pro: pair }).strict();
var minute = z.number().int().min(0).max(1440);
var weekday = z.number().int().min(1).max(5);
var peakRuleSchema = z.object({
  from: weekday,
  to: weekday,
  windows: z.array(z.tuple([minute, minute])).min(1).max(8)
}).strict().refine(({ from, to, windows }) => from <= to && windows.every(([start, end], i) => start < end && (i === 0 || windows[i - 1][1] <= start)));
var holidayYearSchema = z.object({
  year: z.number().int().min(2024).max(9999),
  dates: z.array(z.string().regex(/^\d{2}-\d{2}$/u)).min(20).max(45)
}).strict().refine(({ year, dates }) => dates.every((d, i) => {
  const stamp = year + "-" + d;
  const date = /* @__PURE__ */ new Date(stamp + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(stamp) && (i === 0 || dates[i - 1] < d);
}));
var legacy = pricePairSchema.extend({ since: timestamp });
var tariff = legacy.extend({ rule: peakRuleSchema });
var calendars = z.array(holidayYearSchema).max(100).refine((rows) => new Set(rows.map((r) => r.year)).size === rows.length);
var pricingStatusSchema = z.object({ checkedAt: timestamp.nullable(), nextCheckAt: timestamp, tariff, calendars }).strict();
var ordered = ({ changes, checkedAt }) => changes.every((item, i) => item.since > (changes[i - 1]?.since ?? BASE_TARIFF.since) && item.since <= checkedAt);
var legacyPriceHistorySchema = z.object({ checkedAt: timestamp, changes: z.array(legacy).max(4096) }).strict().refine(ordered);
var priceHistorySchema = z.object({ checkedAt: timestamp, changes: z.array(tariff).max(4096), calendars }).strict().refine(ordered);

// src/policy.ts
var SESSION_BUDGET_PRESETS = [1e3];
for (let n = 2e3; Number.isSafeInteger(n); n *= 2) {
  SESSION_BUDGET_PRESETS.push(n === 256e3 ? 262144 : n);
  if (Number.isSafeInteger(n * 1.5)) SESSION_BUDGET_PRESETS.push(n * 1.5);
}

// src/inspector-types.ts
var TEAM_REQUEST_LIMIT = 8;

// src/inspector-wire.ts
var count = () => z2.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
var seq = () => z2.number().int().min(-1).max(Number.MAX_SAFE_INTEGER);
var signed = () => z2.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
var category = () => z2.enum(["summary", "system", "tools", "user", "inject", "skill", "assistant", "tool"]);
var sessionId = () => z2.string().min(1).max(500);
function recoveryGrantSchema() {
  return z2.object({ sessionId: sessionId(), authorizationToken: z2.string().regex(/^[a-f0-9]{64}$/) }).strict();
}
function emergencyConfirmSchema() {
  return z2.object({ sessionId: sessionId(), token: z2.string().uuid(), acceptUnknownCost: z2.literal(true) }).strict();
}
function emergencyPlanSchema() {
  return z2.object({ token: z2.string().uuid(), expiresAt: count(), cycle: count(), warning: z2.string().max(300), model: z2.string().max(240), deadline: z2.string().max(200), estimatedInput: count() }).strict();
}
function recoveryResultSchema() {
  return z2.object({ granted: z2.literal(true) }).strict();
}
function idleQuerySchema() {
  return z2.object({ sessionId: sessionId() }).strict();
}
var manualBudget = () => count().positive().refine((n) => SESSION_BUDGET_PRESETS.includes(n));
function sessionBudgetTokensSchema() {
  return z2.union([manualBudget(), z2.literal("max")]);
}
function sessionBudgetQuerySchema() {
  return z2.object({
    sessionId: sessionId(),
    provider: z2.string().min(1).max(256),
    model: z2.string().min(1).max(256),
    tokens: sessionBudgetTokensSchema().nullable().optional()
  }).strict();
}
function sessionBudgetViewSchema() {
  return z2.object({
    available: z2.boolean(),
    selected: sessionBudgetTokensSchema().nullable(),
    effective: count().nullable(),
    presets: z2.array(manualBudget()).max(10).optional(),
    supportsMax: z2.boolean().optional(),
    automatic: count().nullable().optional(),
    maximum: count().nullable().optional()
  }).strict();
}
function compatibilityQuerySchema() {
  return z2.object({}).strict();
}
function hostCapabilityReadoutSchema() {
  return z2.object({
    state: z2.enum(["supported", "unsupported", "unknown"]),
    reason: z2.string().max(300),
    reasonCode: z2.enum([
      "registry-unavailable",
      "registry-unreadable",
      "compaction-host-missing",
      "compaction-host-unreadable",
      "version-mismatch",
      "methods-missing",
      "supported"
    ]).optional(),
    missingInterfaces: z2.array(z2.string().max(300)).max(32).optional(),
    version: count().optional(),
    hostRuntime: z2.object({
      state: z2.enum(["available", "unavailable"]),
      version: z2.string().max(100).optional(),
      source: z2.enum(["@deepseek-ai/dsh-app-boot", "unavailable"])
    }).strict().optional(),
    requestPath: z2.object({
      path: z2.enum(["host-registration", "request-gate-sidecar", "host-provider-unchanged", "unknown"]),
      state: z2.enum(["ready", "pending", "blocked", "failed", "inactive", "unknown"]),
      reasonCode: z2.enum([
        "host-provider-ready",
        "host-provider-pending",
        "host-provider-failed",
        "host-provider-inactive",
        "host-provider-unknown",
        "sidecar-ready",
        "sidecar-pending",
        "sidecar-blocked",
        "sidecar-failed",
        "sidecar-inactive",
        "host-capability-unknown"
      ]),
      reason: z2.string().max(1500).optional()
    }).strict().optional(),
    integration: z2.object({
      state: z2.enum(["inactive", "pending", "registered", "failed", "unknown"]),
      reason: z2.string().max(300).optional()
    }).strict()
  }).strict();
}
function compactionReadoutSchema() {
  return z2.object({
    mode: z2.enum(["enhanced", "native", "other", "unconfigured", "unknown", "unavailable"]),
    hostCapability: z2.enum(["supported", "unsupported", "unknown"]),
    reason: z2.string().max(300),
    agentPreset: z2.string().max(160).optional(),
    generation: count().optional(),
    provider: z2.string().max(300).optional(),
    source: z2.enum(["declaration", "registration"]).optional(),
    selectable: z2.boolean().optional()
  }).strict();
}
function idleStatusSchema() {
  return z2.object({
    status: z2.enum(["off", "waiting", "scheduled", "checking", "compacting", "completed", "skipped", "cancelled", "failed"]),
    dueAt: count().nullable(),
    message: z2.string().max(300),
    beforeTokens: count().optional(),
    afterTokens: count().optional(),
    reasonCode: z2.string().max(100).optional(),
    restored: z2.boolean().optional(),
    windowTokens: count().optional(),
    minimumPercent: z2.number().min(0).max(100).optional(),
    updatedAt: count().optional(),
    owner: z2.enum(["context-manager", "other", "unknown"]).optional(),
    compression: compactionReadoutSchema().optional(),
    minimumTokens: count().optional(),
    deadline: z2.string().max(200).optional(),
    execution: z2.string().max(400).optional(),
    emergency: z2.object({ eligible: z2.boolean(), used: z2.boolean(), message: z2.string().max(300) }).strict().optional(),
    recovery: z2.object({
      available: z2.boolean(),
      message: z2.string().max(300),
      requestHash: z2.string().regex(/^[a-f0-9]{64}$/).optional(),
      authorizationToken: z2.string().regex(/^[a-f0-9]{64}$/).optional(),
      riskAcceptanceRequired: z2.boolean().optional()
    }).strict().optional(),
    compactionPhase: z2.enum(["summarizing", "repairing"]).optional(),
    compactionTrigger: z2.enum(["idle", "pressure", "overflow", "manual"]).optional(),
    capacity: z2.object({
      windowTokens: count(),
      admission: count(),
      upper: count(),
      resumeHeadroom: count(),
      requiredResumeHeadroom: count(),
      resumeHeadroomLimit: count(),
      recentGrowth: count(),
      protectedTokens: count(),
      totalTokens: count(),
      incomingTokens: count()
    }).strict().optional()
  });
}
function inspectQuerySchema() {
  return z2.object({ sessionId: sessionId(), atSeq: seq().nullable(), offset: count(), category: z2.union([category(), z2.literal("all")]), group: z2.enum(["summary", "tool", "message", "instruction"]).optional(), search: z2.string().max(200), sort: z2.enum(["size", "position"]), archived: z2.boolean() }).strict();
}
function sessionUsageQuerySchema() {
  return z2.object({ sessionId: sessionId() }).strict();
}
function teamUsageQuerySchema() {
  return z2.object({ sessionId: sessionId() }).strict();
}
function teamUsageReadoutSchema() {
  return z2.object({
    targetSessionId: sessionId(),
    teamId: sessionId().nullable(),
    sampledAt: count(),
    status: z2.enum(["ready", "not-team", "unavailable"]),
    members: z2.array(z2.object({
      sessionId: sessionId(),
      name: z2.string().min(1).max(128),
      role: z2.enum(["lead", "teammate"]),
      phase: z2.enum(["provisioning", "active", "failed"]),
      status: z2.enum(["ready", "analysis-limit", "unavailable"]),
      cutSeq: seq().nullable(),
      provider: z2.string().max(200).nullable(),
      model: z2.string().max(200).nullable(),
      requestTokens: count().nullable(),
      requestTokensPartial: z2.boolean(),
      settledAttempts: count().nullable(),
      retries: count().nullable(),
      uncachedInput: fieldTotalSchema().nullable(),
      cacheRead: fieldTotalSchema().nullable(),
      cacheWrite: fieldTotalSchema().nullable(),
      output: fieldTotalSchema().nullable(),
      recentRequests: z2.array(z2.object({
        seq: count(),
        time: count(),
        uncachedInput: count().nullable(),
        cacheRead: count().nullable(),
        cacheWrite: count().nullable(),
        output: count().nullable()
      }).strict()).max(TEAM_REQUEST_LIMIT).optional(),
      summaryInput: count().nullable(),
      summaryOutput: count().nullable(),
      summaryTokens: count().nullable(),
      summaryCacheRead: count().nullable(),
      summaryCacheWrite: count().nullable(),
      summaryAttempts: count().nullable(),
      summaryUnknownAttempts: count().nullable(),
      totalTokens: count().nullable(),
      summarySince: count().nullable(),
      summaryCoverage: z2.enum(["complete", "partial", "unknown"]),
      maintenanceSuspects: count(),
      tokensPartial: z2.boolean(),
      referenceCost: z2.number().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
      costPartial: z2.boolean()
    }).strict()).max(128),
    knownTokens: count(),
    unknownMembers: count(),
    tokensPartial: z2.boolean(),
    shareBasis: z2.enum(["complete", "known-subtotal"]),
    referenceCost: z2.number().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    costPartial: z2.boolean()
  }).strict();
}
function sessionUsageReadoutSchema() {
  return z2.object({
    pricing: pricingStatusSchema.optional(),
    sessionId: sessionId(),
    sampledAt: count(),
    status: z2.enum(["ready", "analysis-limit"]),
    hasRecords: z2.boolean(),
    settledAttempts: count(),
    retries: count(),
    requestTokens: count(),
    requestTokensPartial: z2.boolean(),
    summary: z2.object({ tokens: count(), attempts: count(), unknownAttempts: count(), cost: z2.number().finite().nonnegative().nullable().optional() }).strict().nullable(),
    crossedPeriod: z2.boolean().optional(),
    peak: z2.number().finite().nonnegative().nullable(),
    offpeak: z2.number().finite().nonnegative().nullable(),
    total: z2.number().finite().nonnegative().nullable(),
    partial: z2.boolean(),
    issues: z2.array(z2.enum(["missing-usage", "unknown-route", "unknown-period", "cache-write", "maintenance-overlap", "summary-unpriced", "host-difference", "unknown-price"])).max(8)
  }).strict();
}
function contentQuerySchema() {
  return z2.object({ sessionId: sessionId(), cutSeq: seq(), id: z2.string().min(1).max(100), offset: count(), sourceOffset: count().optional() }).strict();
}
var contentRowSchema = () => z2.object({ id: z2.string(), seq: seq(), title: z2.string().max(160), source: z2.string().max(200), category: category(), tokens: count(), current: z2.boolean(), images: count() }).strict();
var contextDeltaSchema = () => z2.object({ fromSeq: count(), toSeq: count(), beforeTokens: count(), afterTokens: count(), deltaTokens: z2.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) }).strict();
var goalReadoutSchema = () => z2.object({
  phase: z2.string().min(1).max(100),
  blockedReason: z2.object({ code: z2.string().min(1).max(100), message: z2.string().max(4e3) }).strict().nullable(),
  roundsStarted: count(),
  maxGoalRounds: count()
}).strict();
var fieldTotalSchema = () => z2.object({ sum: count(), reported: count(), missing: count() }).strict();
var efficiencySchema = () => z2.object({
  accounting: z2.enum(["host-projection", "event-log"]),
  host: z2.object({ uncachedInputTokens: count(), cacheReadTokens: count(), cacheWriteTokens: count(), outputTokens: count() }).strict().nullable(),
  mirrored: z2.object({
    settledAttempts: count(),
    retries: count(),
    withoutUsage: count(),
    uncachedInput: fieldTotalSchema(),
    cacheRead: fieldTotalSchema(),
    cacheWrite: fieldTotalSchema(),
    output: fieldTotalSchema(),
    cacheInclusiveInput: fieldTotalSchema(),
    complete: z2.boolean()
  }).strict(),
  differences: z2.array(z2.object({
    field: z2.enum(["uncachedInputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"]),
    host: count(),
    mirrored: count(),
    delta: signed()
  }).strict()).max(4),
  summaryAndRepair: z2.object({
    source: z2.string().min(1).max(200),
    input: count(),
    output: count(),
    cacheRead: count().nullable(),
    cacheWrite: count().nullable(),
    attempts: count(),
    unknownAttempts: count(),
    purposeSplit: z2.literal(false),
    note: z2.string().min(1).max(600)
  }).strict().nullable(),
  maintenanceSuspects: count(),
  cacheHitRatio: z2.number().min(0).max(1).nullable(),
  requests: z2.array(z2.object({
    seq: seq(),
    time: count(),
    priceTime: count().optional(),
    referenceCost: z2.object({ total: z2.number().finite().nonnegative().nullable(), partial: z2.boolean() }).strict().optional(),
    turn: count(),
    step: count(),
    settledBy: z2.enum(["message", "attempt"]),
    routeKnown: z2.boolean(),
    retry: count(),
    provider: z2.string().max(200),
    model: z2.string().max(200),
    uncachedInput: count().nullable(),
    cacheRead: count().nullable(),
    cacheWrite: count().nullable(),
    output: count().nullable(),
    maintenanceSuspect: z2.boolean()
  }).strict()).max(200),
  fingerprint: z2.object({
    prefix: z2.string().max(64),
    toolSchema: z2.string().max(64),
    toolOrder: z2.string().max(64),
    tools: count(),
    systemChars: count()
  }).strict().nullable(),
  changes: z2.array(z2.object({ seq: seq(), time: count(), changed: z2.array(z2.enum(["prefix", "toolSchema", "toolOrder"])).min(1).max(3), note: z2.string().max(400) }).strict()).max(16)
}).strict();
var reductionSchema = () => z2.object({
  mode: z2.enum(["off", "observe", "reduce"]),
  pipelineReported: z2.boolean(),
  published: z2.object({ references: count(), originalChars: count(), shortenedChars: count(), visibleCharsRemoved: count() }).strict(),
  pending: count(),
  reverted: count(),
  recent: z2.array(z2.object({
    contentId: z2.string().min(1).max(200),
    callId: z2.string().min(1).max(200).nullable(),
    tool: z2.string().max(200),
    shortenedChars: count(),
    complete: z2.boolean(),
    at: count()
  }).strict()).max(8),
  notes: z2.array(z2.string().max(400)).max(8),
  run: z2.object({
    considered: count(),
    unverified: count(),
    wouldReduce: count(),
    skipped: count(),
    failed: count(),
    lastSkip: z2.string().max(100).nullable(),
    lastReason: z2.string().max(300).nullable()
  }).strict(),
  archiveError: z2.string().max(400).optional()
}).strict();
var cooperationSchema = () => z2.object({
  toolResults: z2.object({ state: z2.enum(["off", "observe", "active", "waiting", "unsupported"]), finalResultSeen: z2.boolean() }).strict(),
  originals: z2.object({ state: z2.enum(["ready", "empty", "unavailable"]), count: count() }).strict(),
  idleMaintenance: z2.enum(["active", "off", "waiting", "unsupported"]),
  requestPressure: z2.enum(["context", "native", "off", "waiting", "unsupported", "unknown"])
}).strict();
function inspectionSchema() {
  return z2.object({
    sessionId: sessionId(),
    cursor: seq(),
    cutSeq: seq(),
    sampledAt: count(),
    historical: z2.boolean(),
    pressure: z2.object({ projected: count(), input: count(), window: count().nullable() }).nullable(),
    admission: z2.object({
      tokens: count(),
      logRevision: count(),
      baseline: z2.enum(["none", "estimated", "usage"]),
      window: count().positive().nullable(),
      outputReserve: count().nullable(),
      sessionBudget: sessionBudgetTokensSchema().optional()
    }).strict().optional(),
    model: z2.object({ provider: z2.string(), model: z2.string(), effort: z2.string().nullable(), maxTokens: count().nullable() }).nullable(),
    parts: z2.array(z2.object({ category: category(), tokens: count(), count: count() })).max(8),
    official: z2.object({ system: count(), tools: count(), messages: count() }).nullable(),
    usage: z2.object({ input: count(), output: count(), cacheRead: count(), uncached: count(), cacheWrite: count() }).nullable(),
    summaryUsage: z2.object({ input: count(), output: count(), attempts: count(), unknownAttempts: count(), since: count() }).strict().optional(),
    contextGrowth: z2.object({ sinceCompaction: contextDeltaSchema().nullable(), lastToolResult: contextDeltaSchema().nullable() }).strict().optional(),
    efficiency: efficiencySchema().optional(),
    reduction: reductionSchema().optional(),
    cooperation: cooperationSchema().optional(),
    goal: goalReadoutSchema().optional(),
    compression: compactionReadoutSchema().optional(),
    pressureHistory: z2.array(z2.object({ seq: seq(), time: count(), tokens: count().nullable(), window: count().nullable(), kind: z2.enum(["reply", "replace", "current"]) })).max(40),
    rows: z2.array(contentRowSchema()).max(50),
    total: count(),
    offset: count(),
    pageSize: count(),
    activeCount: count(),
    archivedCount: count(),
    requests: z2.array(z2.object({ seq: seq(), time: count(), turn: count(), step: count(), provider: z2.string(), model: z2.string(), input: count().nullable(), output: count().nullable(), cacheRead: count().nullable() })).max(200),
    requestCount: count(),
    compactions: z2.array(z2.object({ id: z2.string(), kind: z2.enum(["compact", "prune"]), startSeq: seq().optional(), endSeq: seq().optional(), startedAt: count(), endedAt: count().optional(), status: z2.enum(["running", "completed", "failed", "interrupted", "unapplied"]), manual: z2.boolean(), execution: z2.string().max(400).optional(), checkpointSeq: seq().optional(), checkpoint: contentRowSchema().optional(), modelCallStatus: z2.enum(["not_dispatched", "dispatched"]).optional(), applied: z2.boolean(), beforeTokens: count().optional(), afterTokens: count().optional(), messages: count().optional(), inputTokens: count().optional(), outputTokens: count().optional(), error: z2.string().max(300).optional(), trigger: z2.enum(["idle", "pressure", "overflow", "manual"]).optional(), summaryCalls: z2.array(z2.object({ purpose: z2.enum(["summary", "repair", "recovery", "unknown"]), status: z2.enum(["started", "generated", "failed", "cancelled", "not_dispatched"]), input: count().nullable(), output: count().nullable(), cacheRead: count().nullable(), cacheWrite: count().nullable() }).strict()).max(32).optional(), summaryCallCoverage: z2.enum(["complete", "partial", "unknown"]).optional() })).max(12)
  });
}
function contentPageSchema() {
  return z2.object({
    sessionId: sessionId(),
    cutSeq: seq(),
    id: z2.string(),
    text: z2.string().max(16e3),
    offset: count(),
    totalChars: count(),
    nextOffset: count().nullable(),
    sources: z2.object({ rows: z2.array(contentRowSchema()).max(4), offset: count(), total: count(), nextOffset: count().nullable() }).strict().optional()
  }).strict();
}
var TYPERT_REMOTE = {
  package: "@missher/dsh-context-manager",
  descriptors: [
    {
      id: "@missher/dsh-context-manager#contextBudget/configure",
      service: "contextBudget",
      namespace: "contextBudget",
      method: "configure",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#SessionBudgetQuery", create: sessionBudgetQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#SessionBudgetView", create: sessionBudgetViewSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextInspector/compatibility",
      service: "contextInspector",
      namespace: "contextInspector",
      method: "compatibility",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#CompatibilityQuery", create: compatibilityQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#HostCapabilityReadout", create: hostCapabilityReadoutSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextRecovery/prepareEmergency",
      service: "contextRecovery",
      namespace: "contextRecovery",
      method: "prepareEmergency",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#IdleQuery", create: idleQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#EmergencyPlan", create: emergencyPlanSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextRecovery/executeEmergency",
      service: "contextRecovery",
      namespace: "contextRecovery",
      method: "executeEmergency",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#EmergencyConfirm", create: emergencyConfirmSchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#RecoveryResult", create: recoveryResultSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextRecovery/authorizeOnce",
      service: "contextRecovery",
      namespace: "contextRecovery",
      method: "authorizeOnce",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#RecoveryGrant", create: recoveryGrantSchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#RecoveryResult", create: recoveryResultSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextInspector/idleStatus",
      service: "contextInspector",
      namespace: "contextInspector",
      method: "idleStatus",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#IdleQuery", create: idleQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#IdleStatus", create: idleStatusSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextInspector/inspect",
      service: "contextInspector",
      namespace: "contextInspector",
      method: "inspect",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#InspectQuery", create: inspectQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#Inspection", create: inspectionSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextInspector/sessionUsage",
      service: "contextInspector",
      namespace: "contextInspector",
      method: "sessionUsage",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#SessionUsageQuery", create: sessionUsageQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#SessionUsageReadout", create: sessionUsageReadoutSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextInspector/teamUsage",
      service: "contextInspector",
      namespace: "contextInspector",
      method: "teamUsage",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#TeamUsageQuery", create: teamUsageQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#TeamUsageReadout", create: teamUsageReadoutSchema }
    },
    {
      id: "@missher/dsh-context-manager#contextInspector/content",
      service: "contextInspector",
      namespace: "contextInspector",
      method: "content",
      invocation: { kind: "direct" },
      parameters: [{ name: "query", wire: "query", source: "json", codec: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#ContentQuery", create: contentQuerySchema } }],
      cancellation: { parameter: "signal" },
      result: { mode: "strict", typeSymbol: "@missher/dsh-context-manager#ContentPage", create: contentPageSchema }
    }
  ]
};

// src/typert.ts
var TYPERT = {
  package: TYPERT_REMOTE.package,
  face: "host",
  schemas: [],
  invocations: TYPERT_REMOTE.descriptors,
  model: { services: [{ key: "contextInspector", exportName: "ContextInspector", summary: "Read-only context inspection for one selected Session.", tags: [], members: [
    { kind: "method", name: "inspect", signature: "inspect(query: InspectQuery, signal: AbortSignal): Promise<Inspection>" },
    { kind: "method", name: "content", signature: "content(query: ContentQuery, signal: AbortSignal): Promise<ContentPage>" }
  ], types: [] }], events: [], objects: [] }
};
export {
  TYPERT
};
