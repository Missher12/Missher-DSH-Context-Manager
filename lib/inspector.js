var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __knownSymbol = (name, symbol) => (symbol = Symbol[name]) ? symbol : Symbol.for("Symbol." + name);
var __typeError = (msg) => {
  throw TypeError(msg);
};
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __decoratorStart = (base) => [, , , __create(base?.[__knownSymbol("metadata")] ?? null)];
var __decoratorStrings = ["class", "method", "getter", "setter", "accessor", "field", "value", "get", "set"];
var __expectFn = (fn) => fn !== void 0 && typeof fn !== "function" ? __typeError("Function expected") : fn;
var __decoratorContext = (kind, name, done, metadata, fns) => ({ kind: __decoratorStrings[kind], name, metadata, addInitializer: (fn) => done._ ? __typeError("Already initialized") : fns.push(__expectFn(fn || null)) });
var __decoratorMetadata = (array, target) => __defNormalProp(target, __knownSymbol("metadata"), array[3]);
var __runInitializers = (array, flags, self, value) => {
  for (var i = 0, fns = array[flags >> 1], n = fns && fns.length; i < n; i++) flags & 1 ? fns[i].call(self) : value = fns[i].call(self, value);
  return value;
};
var __decorateElement = (array, flags, name, decorators, target, extra) => {
  var fn, it, done, ctx, access, k = flags & 7, s = !!(flags & 8), p = !!(flags & 16);
  var j = k > 3 ? array.length + 1 : k ? s ? 1 : 2 : 0, key = __decoratorStrings[k + 5];
  var initializers = k > 3 && (array[j - 1] = []), extraInitializers = array[j] || (array[j] = []);
  var desc = k && (!p && !s && (target = target.prototype), k < 5 && (k > 3 || !p) && __getOwnPropDesc(k < 4 ? target : { get [name]() {
    return __privateGet(this, extra);
  }, set [name](x) {
    return __privateSet(this, extra, x);
  } }, name));
  k ? p && k < 4 && __name(extra, (k > 2 ? "set " : k > 1 ? "get " : "") + name) : __name(target, name);
  for (var i = decorators.length - 1; i >= 0; i--) {
    ctx = __decoratorContext(k, name, done = {}, array[3], extraInitializers);
    if (k) {
      ctx.static = s, ctx.private = p, access = ctx.access = { has: p ? (x) => __privateIn(target, x) : (x) => name in x };
      if (k ^ 3) access.get = p ? (x) => (k ^ 1 ? __privateGet : __privateMethod)(x, target, k ^ 4 ? extra : desc.get) : (x) => x[name];
      if (k > 2) access.set = p ? (x, y) => __privateSet(x, target, y, k ^ 4 ? extra : desc.set) : (x, y) => x[name] = y;
    }
    it = (0, decorators[i])(k ? k < 4 ? p ? extra : desc[key] : k > 4 ? void 0 : { get: desc.get, set: desc.set } : target, ctx), done._ = 1;
    if (k ^ 4 || it === void 0) __expectFn(it) && (k > 4 ? initializers.unshift(it) : k ? p ? extra = it : desc[key] = it : target = it);
    else if (typeof it !== "object" || it === null) __typeError("Object expected");
    else __expectFn(fn = it.get) && (desc.get = fn), __expectFn(fn = it.set) && (desc.set = fn), __expectFn(fn = it.init) && initializers.unshift(fn);
  }
  return k || __decoratorMetadata(array, target), desc && __defProp(target, name, desc), p ? k ^ 4 ? extra : desc : target;
};
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
var __accessCheck = (obj, member, msg) => member.has(obj) || __typeError("Cannot " + msg);
var __privateIn = (member, obj) => Object(obj) !== obj ? __typeError('Cannot use the "in" operator on this value') : member.has(obj);
var __privateGet = (obj, member, getter) => (__accessCheck(obj, member, "read from private field"), getter ? getter.call(obj) : member.get(obj));
var __privateSet = (obj, member, value, setter) => (__accessCheck(obj, member, "write to private field"), setter ? setter.call(obj, value) : member.set(obj, value), value);
var __privateMethod = (obj, member, method) => (__accessCheck(obj, member, "access private method"), method);

// src/inspector.ts
import { SessionId } from "@deepseek-ai/dsh-session";
import { isCompactCheckpointSource as isCompactCheckpointSource3 } from "@deepseek-ai/dsh-compaction/checkpoint";

// src/session-store.ts
import { createRequire } from "module";
import * as session from "@deepseek-ai/dsh-session";
var splitSessionStore = !("canonicalHeader" in session && "foldSurface" in session);
var helpers = !splitSessionStore ? session : createRequire(import.meta.url)("@deepseek-ai/dsh-session-store");
var { canonicalHeader, foldSurface } = helpers;

// src/pressure-replay.ts
import { createRequire as createRequire2 } from "module";
import { SessionLogOffset } from "@deepseek-ai/dsh-session";
function pressureReplay(registry, observation) {
  const host = registry;
  let log;
  let checkpoint = {};
  let start = 0;
  return (seq2) => {
    if (seq2 < start || seq2 >= observation.events.length) throw new RangeError("Invalid pressure replay cut");
    const events = observation.events.slice(start, seq2 + 1);
    let snapshot;
    if ("restore" in host) {
      const restored = host.restore(checkpoint, events, SessionLogOffset(start), observation.header, observation.inheritedEventCount);
      checkpoint = restored.checkpoint;
      snapshot = restored.snapshot;
    } else {
      if (!log) {
        const { ArraySessionData } = createRequire2(import.meta.url)("@deepseek-ai/dsh-session-data");
        const service = host.ctx.get("sessionData");
        if (!service) throw new Error("\u5F53\u524D\u5BBF\u4E3B\u672A\u63D0\u4F9B\u4F1A\u8BDD\u72B6\u6001\u670D\u52A1");
        log = new ArraySessionData({
          header: observation.header,
          inheritedEventCount: observation.inheritedEventCount,
          events: []
        }, service);
      }
      log.append(events);
      snapshot = host.getProjections(log, ["contextPressure"]);
    }
    start = seq2 + 1;
    return snapshot.meta?.contextPressure?.error ? void 0 : snapshot.values.contextPressure;
  };
}

// src/inspector.ts
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

// src/policy.ts
var SESSION_BUDGET_PRESETS = [1e3];
for (let n = 2e3; Number.isSafeInteger(n); n *= 2) {
  SESSION_BUDGET_PRESETS.push(n === 256e3 ? 262144 : n);
  if (Number.isSafeInteger(n * 1.5)) SESSION_BUDGET_PRESETS.push(n * 1.5);
}

// src/chart-data.ts
var contextGroups = [
  { id: "summary", categories: ["summary"] },
  { id: "tool", categories: ["tool"] },
  { id: "message", categories: ["user", "assistant"] },
  { id: "instruction", categories: ["system", "tools", "inject", "skill"] }
];

// src/pressure-history.ts
import { isSurfaceEvent } from "@deepseek-ai/dsh-session";
function pressureHistory(registry, observation, cut, signal) {
  const ends = [];
  for (const event of observation.events) {
    if (event.seq > cut) break;
    if (isSurfaceEvent(event) && typeof event.surfaceOp === "object") ends.push({ seq: event.seq, kind: "replace" });
    else if (event.type === "assistant/message" && event.surfaceOp === "append") ends.push({ seq: event.seq, kind: "reply" });
  }
  if (cut >= 0 && ends.at(-1)?.seq !== cut) ends.push({ seq: cut, kind: "current" });
  const pressureAt = pressureReplay(registry, observation);
  return ends.slice(-40).map(({ seq: seq2, kind }) => {
    signal.throwIfAborted();
    const pressure = pressureAt(seq2);
    const valid = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    return { seq: seq2, time: observation.events[seq2].time, kind, tokens: valid(pressure?.projectedTokens), window: valid(pressure?.contextWindow) };
  });
}

// src/inspector-fold.ts
import { deriveEventMessage, isSurfaceEvent as isSurfaceEvent2 } from "@deepseek-ai/dsh-session";
import { isCompactCheckpointSource as isCompactCheckpointSource2 } from "@deepseek-ai/dsh-compaction/checkpoint";
import { estimateMessage as estimateMessage2, estimateToolsTokens } from "@deepseek-ai/dsh-token-meter/estimate";

// src/diagnostics.ts
import { z } from "zod";
import { estimateMessage } from "@deepseek-ai/dsh-token-meter/estimate";
import { isCompactCheckpointSource } from "@deepseek-ai/dsh-compaction/checkpoint";

// src/diagnostics-types.ts
var HISTORY_LIMIT = 12;

// src/diagnostics.ts
var count = z.number().finite().nonnegative();
var entrySchema = z.object({
  id: z.string(),
  kind: z.enum(["compact", "prune"]),
  startSeq: count.optional(),
  endSeq: count.optional(),
  startedAt: count,
  endedAt: count.optional(),
  status: z.enum(["running", "completed", "failed", "interrupted", "unapplied"]),
  manual: z.boolean(),
  applied: z.boolean(),
  beforeTokens: count.optional(),
  afterTokens: count.optional(),
  messages: count.optional(),
  error: z.string().max(300).optional(),
  checkpointSeq: count.optional(),
  inputTokens: count.optional(),
  outputTokens: count.optional()
});
var viewSchema = z.object({
  request: z.object({ provider: z.string(), model: z.string(), effort: z.string().optional(), maxTokens: count.optional(), time: count }).nullable(),
  tools: z.object({ count, top: z.array(z.object({ name: z.string().max(120), tokens: count })).max(8) }),
  requests: z.array(z.object({ seq: count, time: count, provider: z.string(), model: z.string(), turn: count, step: count, input: count, output: count })).max(HISTORY_LIMIT),
  compactions: z.array(entrySchema).max(HISTORY_LIMIT)
});
var stateSchema = z.object({ view: viewSchema, pending: z.object({ id: z.string(), seq: count, start: count, end: count }).nullable() });
function update(state, id, patch) {
  const entries = state.view.compactions;
  if (!entries.some((entry) => entry.id === id)) return state;
  return { ...state, view: { ...state.view, compactions: entries.map((entry) => entry.id === id ? { ...entry, ...patch } : entry) } };
}
function append(state, entry) {
  return { ...state, view: { ...state.view, compactions: [...state.view.compactions, entry].slice(-HISTORY_LIMIT) } };
}
function foldDiagnostics(previous, event) {
  let state = previous;
  if (state.pending) {
    const pending = state.pending;
    state = { ...state, pending: null };
    if (event.seq === pending.seq + 1 && event.type === "user/message" && event.surfaceOp !== "append" && event.surfaceOp.startSeq === pending.start && event.surfaceOp.endSeq === pending.end) {
      const source = event.data.source;
      const checkpointSeq = isCompactCheckpointSource(source) && source.compactionId === pending.id ? event.seq : void 0;
      state = update(state, pending.id, {
        applied: true,
        afterTokens: estimateMessage(event.data),
        ...checkpointSeq === void 0 ? {} : { checkpointSeq }
      });
      if (state.view.compactions.find((entry) => entry.id === pending.id)?.kind === "prune") {
        state = update(state, pending.id, { status: "completed", endedAt: event.time, endSeq: event.seq });
      }
    } else if (state.view.compactions.find((entry) => entry.id === pending.id)?.kind === "prune") {
      state = update(state, pending.id, { status: "unapplied", endedAt: event.time, endSeq: event.seq });
    }
  }
  switch (event.type) {
    case "request/header": {
      const header = canonicalHeader(event.data.header);
      const { provider, model, reasoningEffort, maxTokens } = header.config;
      const cap = maxTokens;
      return { ...state, view: {
        ...state.view,
        request: {
          provider,
          model,
          time: event.time,
          ...reasoningEffort === void 0 ? {} : { effort: String(reasoningEffort) },
          ...typeof cap === "number" && Number.isFinite(cap) && cap >= 0 ? { maxTokens: cap } : {}
        },
        tools: { count: header.tools?.length ?? 0, top: (header.tools ?? []).map((tool) => ({
          name: tool.name.slice(0, 120),
          tokens: Math.ceil(JSON.stringify(tool).length / 4)
        })).sort((a, b) => b.tokens - a.tokens).slice(0, 8) }
      } };
    }
    case "assistant/message": {
      const { usage, turn, step } = event.data;
      const route = state.view.request;
      if (!usage || !route || event.surfaceOp !== "append") return state;
      return { ...state, view: { ...state.view, requests: [...state.view.requests, {
        seq: event.seq,
        time: event.time,
        provider: route.provider,
        model: route.model,
        turn,
        step,
        input: usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
        output: usage.outputTokens
      }].slice(-HISTORY_LIMIT) } };
    }
    case "compaction/start":
      return append(state, {
        id: event.data.compactionId,
        kind: "compact",
        startSeq: event.seq,
        startedAt: event.time,
        status: "running",
        manual: event.data.turn === null,
        applied: false
      });
    case "compaction/summary": {
      const { compactionId, shadowedRange, shadowedTokenCount, shadowedSeqs } = event.data;
      state = update(state, compactionId, { beforeTokens: shadowedTokenCount, messages: shadowedSeqs.length });
      const usage = event.data.usage;
      if (usage) state = update(state, compactionId, { inputTokens: usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0), outputTokens: usage.outputTokens });
      return { ...state, pending: { id: compactionId, seq: event.seq, start: shadowedRange.start, end: shadowedRange.end } };
    }
    case "compaction/prune": {
      const { shadowedRange, shadowedTokenCount, shadowedSeqs } = event.data;
      const id = `prune:${event.seq}`;
      state = append(state, {
        id,
        kind: "prune",
        startSeq: event.seq,
        startedAt: event.time,
        status: "running",
        manual: false,
        applied: false,
        beforeTokens: shadowedTokenCount,
        messages: shadowedSeqs.length
      });
      return { ...state, pending: { id, seq: event.seq, start: shadowedRange.start, end: shadowedRange.end } };
    }
    case "compaction/end": {
      const entry = state.view.compactions.find((item) => item.id === event.data.compactionId);
      return update(state, event.data.compactionId, {
        endedAt: event.time,
        endSeq: event.seq,
        status: event.data.error ? "failed" : entry?.applied ? "completed" : "unapplied",
        ...event.data.error ? { error: event.data.error.slice(0, 300) } : {}
      });
    }
    case "session/end-seed":
      return state.view.compactions.some((entry) => entry.status === "running") ? {
        ...state,
        view: { ...state.view, compactions: state.view.compactions.map((entry) => entry.status === "running" ? { ...entry, endSeq: event.seq, status: "interrupted" } : entry) }
      } : state;
    default:
      return state;
  }
}
var diagnosticsProjection = {
  key: "contextManagerDiagnostics",
  stateSchema,
  init: () => ({ view: { request: null, tools: { count: 0, top: [] }, requests: [], compactions: [] }, pending: null }),
  apply: foldDiagnostics,
  wire: { viewSchema, view: (state) => state.view },
  stateVersion: 2
};

// src/inspector-types.ts
var categories = [
  { id: "summary", label: "\u538B\u7F29\u6458\u8981" },
  { id: "system", label: "\u7CFB\u7EDF\u6307\u4EE4" },
  { id: "tools", label: "\u5DE5\u5177\u5B9A\u4E49" },
  { id: "user", label: "\u7528\u6237\u6D88\u606F" },
  { id: "inject", label: "\u6CE8\u5165\u5185\u5BB9" },
  { id: "skill", label: "\u6280\u80FD\u5185\u5BB9" },
  { id: "assistant", label: "\u52A9\u624B\u56DE\u590D" },
  { id: "tool", label: "\u5DE5\u5177\u7ED3\u679C" }
];
var TEAM_REQUEST_LIMIT = 8;

// src/inspector-fold.ts
var MAX_EVENTS = 5e4;
var finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
function sourceName(message) {
  const source = message.source;
  const name = typeof source.name === "string" ? source.name : typeof source.path === "string" ? source.path : "";
  return `${source.kind}${name ? ` \xB7 ${name}` : ""}`.slice(0, 200);
}
function textOf(message) {
  return message.content.map((block) => {
    if (block.type === "text" || block.type === "reasoning") return `${block.type === "reasoning" ? "[\u63A8\u7406\u5185\u5BB9]\n" : ""}${block.text}`;
    if (block.type === "tool-call") return `[\u5DE5\u5177\u8C03\u7528 \xB7 ${block.name}]
${block.arguments}`;
    return `[${block.type === "image" ? "\u56FE\u7247\u5F15\u7528\uFF1B\u56FE\u50CF\u5B9E\u9645\u8BA1\u4EF7\u7531\u6A21\u578B\u8DEF\u7531\u51B3\u5B9A" : block.type}]
${JSON.stringify(block, null, 2)}`;
  }).join("\n\n");
}
function indexContext(events, projections = []) {
  if (events.length > MAX_EVENTS) throw new Error(`\u5F53\u524D\u65E5\u5FD7\u8D85\u8FC7 ${MAX_EVENTS.toLocaleString()} \u6761\u8BB0\u5F55\u7684\u5206\u6790\u4E0A\u9650\uFF1B\u672A\u8FD4\u56DE\u4E0D\u5B8C\u6574\u7684\u4E0A\u4E0B\u6587\u3002`);
  const surface = foldSurface(events, projections);
  const active = new Set(surface.nodes);
  const lastSystem = [...surface.nodes].reverse().find((seq2) => {
    const event = events[seq2];
    return event.type === "system/message" && deriveEventMessage(event, surface.projectedMessages) !== null;
  });
  const calls = /* @__PURE__ */ new Map();
  let header;
  let headerSeq = -1;
  let diagnostics = diagnosticsProjection.init();
  const requests = [];
  let requestCount = 0;
  for (const event of events) {
    diagnostics = diagnosticsProjection.apply(diagnostics, event);
    if (event.type === "request/header") {
      header = canonicalHeader(event.data.header);
      headerSeq = event.seq;
    }
    if (event.type !== "assistant/message") continue;
    for (const block of event.data.message.content) if (block.type === "tool-call") calls.set(block.id, block.name);
    if (event.surfaceOp !== "append") continue;
    const usage = event.data.usage;
    const input = usage && finite(usage.inputTokens) ? usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) : null;
    requests.push({
      seq: event.seq,
      time: event.time,
      turn: event.data.turn,
      step: event.data.step,
      provider: event.data.message.source.provider,
      model: event.data.message.source.model,
      input,
      output: usage && finite(usage.outputTokens) ? usage.outputTokens : null,
      cacheRead: usage && finite(usage.cacheReadTokens) ? usage.cacheReadTokens : null
    });
    requestCount++;
    if (requests.length > 200) requests.shift();
  }
  const indexed = [];
  for (const event of events) {
    if (!isSurfaceEvent2(event)) continue;
    const current = active.has(event.seq);
    const message = deriveEventMessage(event, current ? surface.projectedMessages : void 0);
    if (message === null) continue;
    const source = message.source;
    const toolName = message.role === "tool" ? calls.get(message.toolCallId) : void 0;
    const category2 = isCompactCheckpointSource2(message.source) ? "summary" : message.role === "system" && event.seq === lastSystem ? "system" : message.role === "assistant" ? "assistant" : source.kind === "skill-invocation" || source.kind === "skill-catalog" || message.role === "tool" && toolName === "skill" ? "skill" : message.role === "tool" ? "tool" : source.kind === "user" ? "user" : "inject";
    const firstText = message.content.find((block) => block.type === "text");
    const title = category2 === "summary" ? `\u538B\u7F29\u6458\u8981 \xB7 \u8BB0\u5F55 ${event.seq}` : message.role === "tool" ? `${toolName ?? "\u672A\u8BB0\u5F55\u5DE5\u5177\u540D\u79F0"} \xB7 \u5DE5\u5177\u7ED3\u679C` : message.role === "system" ? event.seq === lastSystem ? "\u5F53\u524D\u7CFB\u7EDF\u6307\u4EE4" : "\u5148\u524D\u7CFB\u7EDF\u7247\u6BB5" : firstText?.type === "text" && firstText.text.trim() ? firstText.text.trim().replace(/\s+/gu, " ").slice(0, 110) : `${categories.find((item) => item.id === category2).label} \xB7 \u8BB0\u5F55 ${event.seq}`;
    const sourceSeqs = /* @__PURE__ */ new Set();
    if (isCompactCheckpointSource2(message.source)) {
      for (const seq2 of event.sourceEventSeqs ?? []) {
        if (seq2 < 0 || seq2 >= event.seq) continue;
        const origin = events[seq2];
        if (!origin) continue;
        if (isSurfaceEvent2(origin)) sourceSeqs.add(seq2);
        if (origin.type === "compaction/summary" && origin.data.compactionId === message.source.compactionId) {
          for (const sourceSeq of origin.data.shadowedSeqs) {
            if (sourceSeq >= 0 && sourceSeq < origin.seq && events[sourceSeq] && isSurfaceEvent2(events[sourceSeq])) sourceSeqs.add(sourceSeq);
          }
        }
      }
    }
    indexed.push({
      row: {
        id: `event:${event.seq}`,
        seq: event.seq,
        title: title.slice(0, 160),
        source: `${sourceName(message)}${!current ? " \xB7 \u5DF2\u66FF\u6362\uFF0C\u67E5\u770B\u8BB0\u5F55\u539F\u6587" : ""}`.slice(0, 200),
        category: category2,
        tokens: estimateMessage2(message),
        current,
        images: message.content.filter((block) => block.type === "image").length
      },
      body: () => textOf(message),
      ...category2 === "summary" ? { sourceSeqs: [...sourceSeqs] } : {}
    });
  }
  let toolItemTokens = 0;
  for (const [index, tool] of (header?.tools ?? []).entries()) {
    const tokens = Math.floor(JSON.stringify(tool).length / 4);
    toolItemTokens += tokens;
    indexed.push({ row: {
      id: `tool:${headerSeq}:${index}`,
      seq: headerSeq,
      title: tool.name.slice(0, 160),
      source: "\u8BF7\u6C42\u5DE5\u5177\u5B9A\u4E49 \xB7 \u6CE8\u518C\u63D2\u4EF6\u6765\u6E90\u672A\u8BB0\u5F55",
      category: "tools",
      tokens,
      current: true,
      images: 0
    }, body: () => JSON.stringify(tool, null, 2) });
  }
  const overhead = estimateToolsTokens(header) - toolItemTokens;
  if (overhead > 0) indexed.push({
    row: {
      id: `tool-frame:${headerSeq}`,
      seq: headerSeq,
      title: "\u5DE5\u5177\u5B9A\u4E49\u7ED3\u6784\u4E0E\u53D6\u6574",
      source: "DSH \u7EDF\u4E00\u4F30\u7B97\u5668",
      category: "tools",
      tokens: overhead,
      current: true,
      images: 0
    },
    body: () => "\u5DE5\u5177\u5B9A\u4E49\u5217\u8868\u7684\u62EC\u53F7\u3001\u5206\u9694\u7B26\u3001\u7ED3\u6784\u5F00\u9500\u53CA\u7EDF\u4E00\u53D6\u6574\u3002\u6B64\u9879\u4F7F\u5DE5\u5177\u5B9A\u4E49\u5408\u8BA1\u4E0E\u5BBF\u4E3B estimateToolsTokens \u4FDD\u6301\u4E00\u81F4\u3002"
  });
  const parts = categories.map(({ id }) => {
    const rows = indexed.filter((item) => item.row.current && item.row.category === id);
    return { category: id, tokens: rows.reduce((total, item) => total + item.row.tokens, 0), count: rows.length };
  });
  return { indexed, parts, header, diagnostics: diagnostics.view, requests, requestCount };
}

// src/efficiency.ts
import { createHash } from "crypto";
import { lastAssistantStreamChunk } from "@deepseek-ai/dsh-llm/assistant-stream";

// src/deepseek-period.ts
var HOUR = 36e5;
var DAY = 24 * HOUR;
var BEIJING_OFFSET = 8 * HOUR;
var HOLIDAYS = {
  2026: [
    ["01-01", "01-03"],
    ["02-15", "02-23"],
    ["04-04", "04-06"],
    ["05-01", "05-05"],
    ["06-19", "06-21"],
    ["09-25", "09-27"],
    ["10-01", "10-07"]
  ],
  2027: [
    ["01-01", "01-03"],
    ["02-05", "02-13"],
    ["04-03", "04-05"],
    ["05-01", "05-05"],
    ["06-09", "06-09"],
    ["09-15", "09-15"],
    ["10-01", "10-07"]
  ]
};
function isOfficialDeepSeek(selection) {
  return !!selection && ["deepseek-official", "deepseek-account"].includes(selection.provider);
}
var STANDARD_RULE = { from: 1, to: 5, windows: [[540, 720], [840, 1080]] };
var BASE_TARIFF = {
  since: Date.parse("2026-09-10T12:00:00+08:00"),
  rule: STANDARD_RULE,
  flash: { peak: { cache: 0.04, input: 2, output: 8 }, offpeak: { cache: 0.02, input: 1, output: 4 } },
  pro: { peak: { cache: 0.3, input: 9, output: 27 }, offpeak: { cache: 0.15, input: 4.5, output: 13.5 } }
};
function tariffAt(time, changes = []) {
  if (!Number.isFinite(time) || time < BASE_TARIFF.since) return;
  let lo = 0, hi = changes.length;
  while (lo < hi) {
    const mid = lo + hi >>> 1;
    if (changes[mid].since <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo ? changes[lo - 1] : BASE_TARIFF;
}
function modelPrice(model, time = Date.now(), changes = []) {
  const tariff2 = tariffAt(time, changes);
  if (!tariff2) return null;
  if (["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(model)) {
    return { name: "DeepSeek V4.1-Flash", ...tariff2.flash.peak, offpeak: tariff2.flash.offpeak };
  }
  return model === "deepseek-v4-pro" ? { name: "DeepSeek V4-Pro-0813", ...tariff2.pro.peak, offpeak: tariff2.pro.offpeak } : null;
}
function periodAt(now, rule = STANDARD_RULE, calendars2 = []) {
  if (!Number.isFinite(now)) return "unknown";
  const beijing = new Date(now + BEIJING_OFFSET);
  const year = beijing.getUTCFullYear();
  const holidays = HOLIDAYS[year];
  const extra = !holidays && calendars2.find((item) => item.year === year);
  if (!holidays && !extra) return "unknown";
  const day = beijing.getUTCDay();
  const date = beijing.toISOString().slice(5, 10);
  if (day < rule.from || day > rule.to || extra && extra.dates.includes(date) || holidays?.some(([start, end]) => date >= start && date <= end)) return "offpeak";
  const minute2 = beijing.getUTCHours() * 60 + beijing.getUTCMinutes();
  return rule.windows.some(([start, end]) => minute2 >= start && minute2 < end) ? "peak" : "offpeak";
}

// src/efficiency.ts
var FIELD_ORDER = ["uncachedInput", "cacheRead", "cacheWrite", "output"];
function emptyField() {
  return { sum: 0, reported: 0, missing: 0 };
}
function token(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function sampleOf(usage) {
  return {
    uncachedInput: token(usage?.inputTokens),
    cacheRead: token(usage?.cacheReadTokens),
    cacheWrite: token(usage?.cacheWriteTokens),
    output: token(usage?.outputTokens)
  };
}
function isEmptySample(sample) {
  return FIELD_ORDER.every((field) => sample[field] === null);
}
function sameSample(left, right) {
  return FIELD_ORDER.every((field) => left[field] === right[field]);
}
function usageOf(event) {
  const explicit = event.type === "assistant/message" ? event.data.usage : void 0;
  if (explicit !== void 0) return sampleOf(explicit);
  const last = lastAssistantStreamChunk(event.data.stream, "usage")?.usage;
  if (last === void 0) return void 0;
  return sampleOf(last);
}
function systemPromptText(event) {
  if (event.type !== "system/message") return void 0;
  return event.data.message.content.map((block) => block.type === "text" ? block.text : "").join("\n");
}
function digest(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
function totalsOf(slots, retries) {
  const fields = { uncachedInput: emptyField(), cacheRead: emptyField(), cacheWrite: emptyField(), output: emptyField() };
  let withoutUsage = 0;
  for (const slot of slots) {
    if (isEmptySample(slot.sample)) {
      withoutUsage++;
      continue;
    }
    for (const field of FIELD_ORDER) {
      const value = slot.sample[field];
      const held = fields[field];
      fields[field] = value === null ? { ...held, missing: held.missing + 1 } : { sum: held.sum + value, reported: held.reported + 1, missing: held.missing };
    }
  }
  const settled = slots.length;
  let inclusiveSum = 0, inclusiveReported = 0, inclusiveMissing = 0;
  for (const slot of slots) {
    const parts = [slot.sample.uncachedInput, slot.sample.cacheRead, slot.sample.cacheWrite];
    if (parts.every((value) => value !== null)) {
      inclusiveSum += parts.reduce((total, value) => total + (value ?? 0), 0);
      inclusiveReported++;
    } else if (isEmptySample(slot.sample)) continue;
    else inclusiveMissing++;
  }
  const complete = withoutUsage === 0 && FIELD_ORDER.every((field) => fields[field].missing === 0);
  return {
    settledAttempts: settled,
    retries,
    withoutUsage,
    uncachedInput: fields.uncachedInput,
    cacheRead: fields.cacheRead,
    cacheWrite: fields.cacheWrite,
    output: fields.output,
    cacheInclusiveInput: { sum: inclusiveSum, reported: inclusiveReported, missing: inclusiveMissing },
    complete
  };
}
function observedTime(first, settled) {
  return first !== void 0 && Number.isSafeInteger(first) && first > 0 && first <= settled ? first : settled;
}
function costUsageOf(slots, changes, calendars2) {
  const groups = /* @__PURE__ */ new Map();
  for (const slot of slots) {
    const tariff2 = tariffAt(slot.priceTime, changes);
    const period = periodAt(slot.priceTime, tariff2?.rule, calendars2);
    const tariffSince = tariff2?.since ?? null;
    const key = JSON.stringify([period, tariffSince, slot.provider, slot.model, slot.routeKnown, slot.suspect]);
    let group = groups.get(key);
    if (!group) {
      group = {
        period,
        tariffSince,
        price: modelPrice(slot.model, slot.priceTime, changes),
        crossedPeriod: false,
        provider: slot.provider,
        model: slot.model,
        routeKnown: slot.routeKnown,
        maintenanceSuspect: slot.suspect,
        settledAttempts: 0,
        withoutUsage: 0,
        uncachedInput: emptyField(),
        cacheRead: emptyField(),
        cacheWrite: emptyField(),
        output: emptyField()
      };
      groups.set(key, group);
    }
    if (slot.priceTime !== slot.time && ((tariffAt(slot.time, changes)?.since ?? null) !== tariffSince || periodAt(slot.time, tariff2?.rule, calendars2) !== period)) group.crossedPeriod = true;
    group.settledAttempts++;
    if (isEmptySample(slot.sample)) {
      group.withoutUsage++;
      continue;
    }
    for (const field of FIELD_ORDER) {
      const value = slot.sample[field];
      const held = group[field];
      group[field] = value === null ? { ...held, missing: held.missing + 1 } : { sum: held.sum + value, reported: held.reported + 1, missing: held.missing };
    }
  }
  return [...groups.values()].sort((a, b) => a.period.localeCompare(b.period) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model) || Number(a.maintenanceSuspect) - Number(b.maintenanceSuspect));
}
function attributeSession(events, options = {}) {
  const fingerprintEnabled = options.fingerprint !== false;
  const slots = [];
  const open = /* @__PURE__ */ new Map();
  const compactionTurns = /* @__PURE__ */ new Map();
  const openTurns = /* @__PURE__ */ new Map();
  const summaryStarts = /* @__PURE__ */ new Map();
  const summaries = /* @__PURE__ */ new Map();
  const retryIndex = /* @__PURE__ */ new Map();
  const changes = [];
  let fingerprint;
  let lastSystem;
  let route;
  let retries = 0;
  let maintenanceSuspects = 0;
  for (const event of events) {
    if (event.type === "compaction/start") {
      compactionTurns.set(event.data.compactionId, event.data.turn);
      summaryStarts.set(event.data.compactionId, event.time);
      if (event.data.turn !== null) openTurns.set(event.data.turn, (openTurns.get(event.data.turn) ?? 0) + 1);
      continue;
    }
    if (event.type === "compaction/summary") {
      const { compactionId, provider: provider2, model: model2, usage, llmStreamCall } = event.data;
      if (llmStreamCall === true && compactionId && (!summaries.has(compactionId) || usage !== void 0)) {
        summaries.set(compactionId, {
          provider: provider2,
          model: model2,
          routeKnown: true,
          time: event.time,
          suspect: false,
          priceTime: observedTime(summaryStarts.get(compactionId), event.time),
          sample: sampleOf(usage)
        });
      }
      continue;
    }
    if (event.type === "compaction/end") {
      summaryStarts.delete(event.data.compactionId);
      const turn2 = compactionTurns.get(event.data.compactionId);
      compactionTurns.delete(event.data.compactionId);
      if (turn2 !== null && turn2 !== void 0) {
        const held2 = (openTurns.get(turn2) ?? 0) - 1;
        if (held2 > 0) openTurns.set(turn2, held2);
        else openTurns.delete(turn2);
      }
      continue;
    }
    if (event.type === "llm/retry-started") {
      retries++;
      const key2 = `${event.data.turn}:${event.data.step}`;
      retryIndex.set(key2, (retryIndex.get(key2) ?? 0) + 1);
      const previous = open.get(key2);
      if (previous !== void 0) open.delete(key2);
      continue;
    }
    if (fingerprintEnabled && event.type === "system/message" && event.surfaceOp === "append") {
      const text = systemPromptText(event);
      if (text !== void 0 && text.length > 0) lastSystem = text;
      continue;
    }
    if (event.type === "request/header") {
      const header = canonicalHeader(event.data.header);
      const tools = header.tools ?? [];
      const config = header.config;
      route = { provider: config.provider, model: config.model };
      if (!fingerprintEnabled) {
        fingerprint = void 0;
        continue;
      }
      const described = {
        prefix: digest(JSON.stringify([
          config.provider,
          config.model,
          config.reasoningEffort ?? null,
          config.maxTokens ?? null,
          config.temperature ?? null,
          lastSystem ?? ""
        ])),
        toolSchema: digest(JSON.stringify(tools.map((tool) => [tool.name, tool.description, tool.parameters]))),
        toolOrder: digest(tools.map((tool) => tool.name).join("\0")),
        tools: tools.length,
        systemChars: lastSystem?.length ?? 0
      };
      const changed = [];
      if (fingerprint !== void 0) {
        if (fingerprint.prefix !== described.prefix) changed.push("prefix");
        if (fingerprint.toolSchema !== described.toolSchema) changed.push("toolSchema");
        if (fingerprint.toolOrder !== described.toolOrder) changed.push("toolOrder");
      }
      if (changed.length > 0) changes.push({
        seq: event.seq,
        time: event.time,
        changed,
        note: "\u8BF7\u6C42\u524D\u7F00\u7EC4\u6210\u90E8\u5206\u53D1\u751F\u53D8\u5316\uFF1B\u8FD9\u4E0E\u7F13\u5B58\u884C\u4E3A\u76F8\u5173\uFF0C\u4F46\u4E0D\u662F\u7F13\u5B58\u672A\u547D\u4E2D\u7684\u539F\u56E0\u8BC1\u660E"
      });
      fingerprint = described;
      continue;
    }
    if (event.type !== "assistant/message" && event.type !== "assistant/attempt") continue;
    const { turn, step } = event.data;
    const key = `${turn}:${step}`;
    const sample = usageOf(event);
    const first = event.data.stream?.[0];
    const priceTime = observedTime(first?.type === "chunk" ? first.time : first?.time0, event.time);
    const settledBy = event.type === "assistant/message" ? "message" : "attempt";
    const source = event.type === "assistant/message" ? event.data.message.source : void 0;
    const named = source?.provider !== void 0 && source.model !== void 0;
    const provider = named ? source.provider : route?.provider ?? "unknown";
    const model = named ? source.model : route?.model ?? "unknown";
    const routeKnown = named || route !== void 0;
    const suspect = openTurns.has(turn);
    const held = open.get(key);
    if (held === void 0) {
      const created = {
        turn,
        step,
        priceTime,
        seq: event.seq,
        time: event.time,
        retry: retryIndex.get(key) ?? 0,
        settledBy,
        provider,
        model,
        routeKnown,
        suspect,
        sample: sample ?? emptySample()
      };
      open.set(key, created);
      slots.push(created);
      continue;
    }
    held.settledBy = settledBy;
    if (named) {
      held.provider = provider;
      held.model = model;
    }
    held.routeKnown = held.routeKnown || routeKnown;
    held.suspect = held.suspect || suspect;
    held.seq = event.seq;
    held.time = event.time;
    if (sample !== void 0) held.priceTime = priceTime;
    if (sample !== void 0 && !sameSample(sample, held.sample)) held.sample = sample;
  }
  const mirrored = totalsOf(slots, retries);
  const rows = slots.slice(-200).map((slot) => ({
    ...slot.priceTime === slot.time ? {} : { priceTime: slot.priceTime },
    seq: slot.seq,
    time: slot.time,
    turn: slot.turn,
    step: slot.step,
    settledBy: slot.settledBy,
    retry: slot.retry,
    routeKnown: slot.routeKnown,
    provider: slot.provider,
    model: slot.model,
    uncachedInput: slot.sample.uncachedInput,
    cacheRead: slot.sample.cacheRead,
    cacheWrite: slot.sample.cacheWrite,
    output: slot.sample.output,
    maintenanceSuspect: slot.suspect
  }));
  maintenanceSuspects = slots.filter((slot) => slot.suspect).length;
  const host = options.host;
  const differences = host === void 0 ? [] : [
    ["uncachedInputTokens", host.uncachedInputTokens, mirrored.uncachedInput.sum],
    ["cacheReadTokens", host.cacheReadTokens, mirrored.cacheRead.sum],
    ["cacheWriteTokens", host.cacheWriteTokens, mirrored.cacheWrite.sum],
    ["outputTokens", host.outputTokens, mirrored.output.sum]
  ].flatMap(([field, hostValue, mirroredValue]) => hostValue === mirroredValue ? [] : [{ field, host: hostValue, mirrored: mirroredValue, delta: hostValue - mirroredValue }]);
  const measured = slots.filter((slot) => slot.sample.uncachedInput !== null && slot.sample.cacheRead !== null && slot.sample.cacheWrite !== null);
  const measuredInput = measured.reduce((total, slot) => total + (slot.sample.uncachedInput ?? 0) + (slot.sample.cacheRead ?? 0) + (slot.sample.cacheWrite ?? 0), 0);
  const measuredRead = measured.reduce((total, slot) => total + (slot.sample.cacheRead ?? 0), 0);
  const summary = options.summary;
  return {
    accounting: host === void 0 ? "event-log" : "host-projection",
    ...host === void 0 ? {} : { host },
    mirrored,
    differences,
    ...summary === void 0 ? {} : { summaryAndRepair: {
      ...summary,
      purposeSplit: false,
      note: "\u73B0\u6709\u6458\u8981\u603B\u8D26\u7684\u7D2F\u8BA1\u503C\uFF0C\u542B\u5931\u8D25\u4E0E\u53D6\u6D88\u5C1D\u8BD5\uFF1B\u8D26\u672C\u6CA1\u6709\u6301\u4E45\u7528\u9014\u5B57\u6BB5\uFF0C\u6458\u8981\u4E0E\u4FEE\u590D\u5408\u8BA1\u663E\u793A\u3001\u5386\u53F2\u7528\u9014\u672A\u7EC6\u5206\uFF0C\u4E5F\u4E0D\u4E0E\u5408\u5E76\u540E\u7684 compaction/summary \u91CD\u590D\u76F8\u52A0"
    } },
    maintenanceSuspects,
    costUsage: costUsageOf(slots, options.tariffs, options.calendars),
    summaryUsage: costUsageOf(summaries.values(), options.tariffs, options.calendars),
    cacheHitRatio: measuredInput > 0 ? measuredRead / measuredInput : null,
    requests: rows,
    fingerprint: fingerprint ?? null,
    changes: changes.slice(-16)
  };
}
function emptySample() {
  return { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null };
}

// src/inspector-wire.ts
import { z as z3 } from "zod";

// src/price-schema.ts
import { z as z2 } from "zod";
var unit = z2.number().positive().max(1e4);
var rates = z2.object({ cache: unit, input: unit, output: unit }).strict();
var pair = z2.object({ peak: rates, offpeak: rates }).strict().refine(({ peak, offpeak }) => offpeak.cache <= peak.cache && offpeak.input <= peak.input && offpeak.output <= peak.output);
var timestamp = z2.number().int().min(BASE_TARIFF.since).max(864e13);
var pricePairSchema = z2.object({ flash: pair, pro: pair }).strict();
var minute = z2.number().int().min(0).max(1440);
var weekday = z2.number().int().min(1).max(5);
var peakRuleSchema = z2.object({
  from: weekday,
  to: weekday,
  windows: z2.array(z2.tuple([minute, minute])).min(1).max(8)
}).strict().refine(({ from, to, windows }) => from <= to && windows.every(([start, end], i) => start < end && (i === 0 || windows[i - 1][1] <= start)));
var holidayYearSchema = z2.object({
  year: z2.number().int().min(2024).max(9999),
  dates: z2.array(z2.string().regex(/^\d{2}-\d{2}$/u)).min(20).max(45)
}).strict().refine(({ year, dates }) => dates.every((d, i) => {
  const stamp = year + "-" + d;
  const date = /* @__PURE__ */ new Date(stamp + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(stamp) && (i === 0 || dates[i - 1] < d);
}));
var legacy = pricePairSchema.extend({ since: timestamp });
var tariff = legacy.extend({ rule: peakRuleSchema });
var calendars = z2.array(holidayYearSchema).max(100).refine((rows) => new Set(rows.map((r) => r.year)).size === rows.length);
var pricingStatusSchema = z2.object({ checkedAt: timestamp.nullable(), nextCheckAt: timestamp, tariff, calendars }).strict();
var ordered = ({ changes, checkedAt }) => changes.every((item, i) => item.since > (changes[i - 1]?.since ?? BASE_TARIFF.since) && item.since <= checkedAt);
var legacyPriceHistorySchema = z2.object({ checkedAt: timestamp, changes: z2.array(legacy).max(4096) }).strict().refine(ordered);
var priceHistorySchema = z2.object({ checkedAt: timestamp, changes: z2.array(tariff).max(4096), calendars }).strict().refine(ordered);

// src/inspector-wire.ts
var count2 = () => z3.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
var seq = () => z3.number().int().min(-1).max(Number.MAX_SAFE_INTEGER);
var category = () => z3.enum(["summary", "system", "tools", "user", "inject", "skill", "assistant", "tool"]);
var sessionId = () => z3.string().min(1).max(500);
function recoveryGrantSchema() {
  return z3.object({ sessionId: sessionId(), authorizationToken: z3.string().regex(/^[a-f0-9]{64}$/) }).strict();
}
function emergencyConfirmSchema() {
  return z3.object({ sessionId: sessionId(), token: z3.string().uuid(), acceptUnknownCost: z3.literal(true) }).strict();
}
function idleQuerySchema() {
  return z3.object({ sessionId: sessionId() }).strict();
}
function compatibilityQuerySchema() {
  return z3.object({}).strict();
}
function inspectQuerySchema() {
  return z3.object({ sessionId: sessionId(), atSeq: seq().nullable(), offset: count2(), category: z3.union([category(), z3.literal("all")]), group: z3.enum(["summary", "tool", "message", "instruction"]).optional(), search: z3.string().max(200), sort: z3.enum(["size", "position"]), archived: z3.boolean() }).strict();
}
function sessionUsageQuerySchema() {
  return z3.object({ sessionId: sessionId() }).strict();
}
function teamUsageQuerySchema() {
  return z3.object({ sessionId: sessionId() }).strict();
}
function contentQuerySchema() {
  return z3.object({ sessionId: sessionId(), cutSeq: seq(), id: z3.string().min(1).max(100), offset: count2(), sourceOffset: count2().optional() }).strict();
}

// src/session-cost.ts
function estimateRequestReferenceCost(row, includeMaintenance = false, changes, calendars2) {
  if (row.maintenanceSuspect && !includeMaintenance) return { total: null, partial: true };
  if (!row.routeKnown || !isOfficialDeepSeek({ provider: row.provider, model: row.model })) return { total: null, partial: true };
  if (row.referenceCost) return row.referenceCost;
  const time = row.priceTime ?? row.time;
  const price = modelPrice(row.model, time, changes);
  const period = periodAt(time, tariffAt(time, changes)?.rule, calendars2);
  if (!price || period === "unknown") return { total: null, partial: true };
  const known = [row.uncachedInput, row.cacheRead, row.output].some((value) => value !== null);
  if (!known) return { total: null, partial: true };
  const rates2 = period === "offpeak" ? price.offpeak : price;
  const total = ((row.cacheRead ?? 0) * rates2.cache + (row.uncachedInput ?? 0) * rates2.input + (row.output ?? 0) * rates2.output) / 1e6;
  return { total, partial: row.uncachedInput === null || row.cacheRead === null || row.output === null || row.cacheWrite === null || row.cacheWrite > 0 };
}
var BUCKETS = ["uncachedInput", "cacheRead", "cacheWrite", "output"];
function groupTokens(group) {
  return BUCKETS.reduce((sum, key) => sum + group[key].sum, 0);
}
function priceGroups(groups, issues) {
  let peak = 0;
  let offpeak = 0;
  let pricedGroups = 0;
  let crossedPeriod = false;
  for (const group of groups) {
    if (group.withoutUsage > 0 || BUCKETS.some((key) => group[key].missing > 0)) {
      issues.add("missing-usage");
    }
    if (group.maintenanceSuspect) {
      if (group.settledAttempts > 0) issues.add("maintenance-overlap");
      continue;
    }
    const official = group.routeKnown && isOfficialDeepSeek(group);
    const price = official ? group.price : null;
    const tokens = groupTokens(group);
    const hasUnknownTokens = group.withoutUsage > 0 || BUCKETS.some((key) => group[key].missing > 0);
    if (group.cacheWrite.sum > 0 || group.cacheWrite.missing > 0) issues.add("cache-write");
    if (!price) {
      if (tokens > 0 || hasUnknownTokens) issues.add(!official ? "unknown-route" : group.period === "unknown" ? "unknown-period" : group.tariffSince === null ? "unknown-price" : "unknown-route");
      continue;
    }
    const pricedBucketsReported = group.cacheRead.reported + group.uncachedInput.reported + group.output.reported;
    if (group.withoutUsage === group.settledAttempts || pricedBucketsReported === 0) continue;
    if (group.period === "unknown") {
      if (tokens > 0 || hasUnknownTokens) issues.add("unknown-period");
      continue;
    }
    const rates2 = group.period === "offpeak" ? price.offpeak : price;
    const cost = (group.cacheRead.sum * rates2.cache + group.uncachedInput.sum * rates2.input + group.output.sum * rates2.output) / 1e6;
    if (group.period === "peak") peak += cost;
    else offpeak += cost;
    crossedPeriod ||= group.crossedPeriod;
    pricedGroups++;
  }
  return { peak, offpeak, pricedGroups, crossedPeriod };
}
function estimateSessionCost(attribution) {
  const issues = /* @__PURE__ */ new Set();
  const mirroredTokens = attribution.costUsage.reduce((sum, group) => sum + groupTokens(group), 0);
  const hostTokens = attribution.host === void 0 ? null : attribution.host.uncachedInputTokens + attribution.host.cacheReadTokens + attribution.host.cacheWriteTokens + attribution.host.outputTokens;
  const requestTokens = hostTokens ?? mirroredTokens;
  const ordinary = priceGroups(attribution.costUsage, issues);
  const requestTokensPartial = attribution.mirrored.withoutUsage > 0 || issues.has("missing-usage");
  const summary = attribution.summaryAndRepair;
  const calls = attribution.summaryUsage;
  const summaryIssues = /* @__PURE__ */ new Set();
  const pricedSummary = priceGroups(calls, summaryIssues);
  const recorded = calls.reduce((acc, group) => {
    acc.attempts += group.settledAttempts;
    acc.input += group.uncachedInput.sum + group.cacheRead.sum + group.cacheWrite.sum;
    acc.output += group.output.sum;
    acc.cacheRead += group.cacheRead.sum;
    acc.cacheWrite += group.cacheWrite.sum;
    acc.missing += group.withoutUsage;
    return acc;
  }, { attempts: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, missing: 0 });
  const mismatch = summary !== void 0 && (summary.attempts !== recorded.attempts || summary.unknownAttempts > 0 || summary.input !== recorded.input || summary.output !== recorded.output || summary.cacheRead !== void 0 && summary.cacheRead !== recorded.cacheRead || summary.cacheWrite !== void 0 && summary.cacheWrite !== recorded.cacheWrite);
  if (mismatch || summaryIssues.size || pricedSummary.pricedGroups !== calls.length) issues.add("summary-unpriced");
  if (summaryIssues.has("unknown-period")) issues.add("unknown-period");
  if (summaryIssues.has("unknown-price")) issues.add("unknown-price");
  const summaryReadout = !summary && !calls.length ? null : {
    tokens: summary ? summary.input + summary.output : recorded.input + recorded.output,
    attempts: summary?.attempts ?? recorded.attempts,
    unknownAttempts: summary?.unknownAttempts ?? recorded.missing,
    cost: pricedSummary.pricedGroups > 0 ? pricedSummary.peak + pricedSummary.offpeak : null
  };
  const peak = ordinary.peak + pricedSummary.peak;
  const offpeak = ordinary.offpeak + pricedSummary.offpeak;
  const pricedGroups = ordinary.pricedGroups + pricedSummary.pricedGroups;
  if (attribution.differences.length > 0) issues.add("host-difference");
  if (hostTokens !== null && hostTokens > 0 && attribution.costUsage.length === 0) issues.add("missing-usage");
  const hasRecords = attribution.mirrored.settledAttempts > 0 || recorded.attempts > 0 || (summary?.attempts ?? 0) > 0 || (hostTokens ?? 0) > 0;
  return {
    hasRecords,
    settledAttempts: attribution.mirrored.settledAttempts,
    retries: attribution.mirrored.retries,
    requestTokens,
    requestTokensPartial,
    summary: summaryReadout,
    ...ordinary.crossedPeriod || pricedSummary.crossedPeriod ? { crossedPeriod: true } : {},
    peak: pricedGroups > 0 ? peak : null,
    offpeak: pricedGroups > 0 ? offpeak : null,
    total: pricedGroups > 0 ? peak + offpeak : null,
    partial: issues.size > 0,
    issues: [...issues]
  };
}

// src/team-usage.ts
var unavailableRoster = { roster: null, available: false };
function recordOf(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
function memberPhase(value) {
  return value === "provisioning" || value === "active" || value === "failed";
}
function readTeamRoster(rootId, values, events, inheritedEventCount) {
  const view = recordOf(values?.agentTeam);
  if (!view || view.failure !== void 0) return unavailableRoster;
  if (view.members !== void 0) {
    if (!Array.isArray(view.members)) return unavailableRoster;
    const members2 = [];
    for (const item of view.members) {
      const member = recordOf(item);
      if (typeof member?.id !== "string" || typeof member.name !== "string" || member.role !== "lead" && member.role !== "teammate" || !memberPhase(member.phase)) return unavailableRoster;
      members2.push({ id: member.id, name: member.name, role: member.role, phase: member.phase });
    }
    return { roster: { rootId, members: members2 }, available: members2.some((member) => member.role === "lead" && member.id === rootId) };
  }
  if (typeof view.enabled !== "boolean" || !Number.isSafeInteger(inheritedEventCount) || inheritedEventCount < 0 || inheritedEventCount > events.length) return unavailableRoster;
  let teamModeRecorded = view.enabled;
  const members = /* @__PURE__ */ new Map();
  for (let index = inheritedEventCount; index < events.length; index++) {
    const event = events[index];
    const type = event.type;
    if (type !== "team/mode" && type !== "team/member") continue;
    const data = recordOf(event.data);
    if (type === "team/mode") {
      if (data?.enabled === true) teamModeRecorded = true;
      continue;
    }
    if (data?.teamId !== rootId) continue;
    const member = recordOf(data.member);
    if (data.version !== 2 || typeof member?.id !== "string" || typeof member.name !== "string" || !memberPhase(member.phase)) return unavailableRoster;
    members.set(member.id, { id: member.id, name: member.name, role: "teammate", phase: member.phase });
  }
  if (teamModeRecorded) {
    const catalog = values?.subagentCatalog;
    if (!Array.isArray(catalog)) return unavailableRoster;
    for (const item of catalog) {
      const entry = recordOf(item);
      if (typeof entry?.id !== "string" || !entry.id || typeof entry.mode !== "string" || !["continuable", "one-shot", "external", "unknown"].includes(entry.mode)) return unavailableRoster;
      const name2 = typeof entry.name === "string" && entry.name ? entry.name : typeof entry.label === "string" && entry.label ? entry.label : entry.id;
      members.set(entry.id, {
        id: entry.id,
        name: name2,
        role: "teammate",
        phase: "active",
        ...entry.mode === "external" ? { external: true } : {}
      });
    }
  }
  const name = typeof values?.title === "string" && values.title ? values.title : rootId;
  return { roster: { rootId, members: [{ id: rootId, name, role: "lead", phase: "active" }, ...members.values()] }, available: true };
}
function resolveSummaryCoverage(compactions, stats) {
  if (!stats) return compactions.length === 0 ? "complete" : "unknown";
  if (stats.unknownAttempts > 0 || stats.attempts !== stats.recent.length) return "partial";
  const starts = new Map(compactions.map((item) => [item.id, item.startedAt]));
  if (compactions.some((item) => item.startedAt < stats.since)) return "partial";
  if (stats.recent.some((item) => {
    const startedAt = starts.get(item.compactionId);
    return startedAt === void 0 || startedAt < stats.since || item.startedAt < stats.since;
  })) return "partial";
  if (compactions.some((item) => !stats.recent.some((attempt) => attempt.compactionId === item.id))) return "partial";
  return "complete";
}
function resolveVerifiedTeam(targetId, ancestorIds, rosters) {
  const ancestors = new Set(ancestorIds);
  for (const roster of rosters) {
    if (!roster.rootId || !roster.members.some((member) => member.role === "lead" && member.id === roster.rootId)) continue;
    const unique = /* @__PURE__ */ new Map();
    for (const member of roster.members) {
      if (!member.id || member.role !== "lead" && member.role !== "teammate" || unique.has(member.id)) continue;
      unique.set(member.id, member);
    }
    const lead = unique.get(roster.rootId);
    const teammates = [...unique.values()].filter((member) => member.role === "teammate" && member.id !== roster.rootId);
    if (!lead || teammates.length === 0) continue;
    const targetIsLead = targetId === roster.rootId;
    const targetIsMember = ancestors.has(roster.rootId) && teammates.some((member) => member.id === targetId);
    if (!targetIsLead && !targetIsMember) continue;
    return { teamId: roster.rootId, leadId: roster.rootId, members: [lead, ...teammates] };
  }
  return null;
}
function attributeOwnedSession(events, inheritedEventCount, summary, tariffs, calendars2) {
  if (!Number.isSafeInteger(inheritedEventCount) || inheritedEventCount < 0 || inheritedEventCount > events.length) {
    throw new RangeError("Invalid inherited event boundary");
  }
  const owned = events.slice(inheritedEventCount);
  const attribution = attributeSession(owned, { ...summary === void 0 ? {} : { summary }, fingerprint: false, tariffs, calendars: calendars2 });
  return { attribution, cost: estimateSessionCost(attribution) };
}
function aggregateTeamUsage(rows) {
  const known = rows.filter((row) => row.status === "ready");
  const unknownMembers = rows.filter((row) => row.status !== "ready" || row.totalTokens === null).length;
  const knownTokens = known.reduce((sum, row) => sum + (row.totalTokens ?? 0), 0);
  const costRows = known.filter((row) => row.referenceCost !== null);
  const referenceCost = costRows.length === 0 ? null : costRows.reduce((sum, row) => sum + row.referenceCost, 0);
  const tokensPartial = unknownMembers > 0 || known.some((row) => row.tokensPartial);
  return {
    knownTokens,
    unknownMembers,
    tokensPartial,
    shareBasis: tokensPartial ? "known-subtotal" : "complete",
    referenceCost,
    costPartial: unknownMembers > 0 || rows.some((row) => row.costPartial || row.referenceCost === null)
  };
}

// src/compatibility.ts
import { BasicCompactionEngine } from "@deepseek-ai/dsh-compaction-basic";
var COMPACTION_HOST_VERSION = 1;
var CONTEXT_MANAGER_ORIGIN = "@missher/dsh-context-manager";
var CONTEXT_ENGINE_MODULE = "@missher/dsh-context-manager/engine";
var BASIC_COMPACTION_MODULE = "@deepseek-ai/dsh-compaction-basic";
var CONTEXT_MANAGER_PRESETS = Object.freeze(["standard", "ptc", "cordis"]);
var CONTEXT_BASIC_IDLE_SIDECAR = Symbol.for("@missher/dsh-context-manager/basic-idle-sidecar/v1");
var COMPACTION_HOST_V1_INTERFACES = Object.freeze([
  "agentPresets.compactionHost.version = 1",
  "agentPresets.compactionHost.register(owner, registration)",
  "agentPresets.compactionHost.bindingFor(agentContext)",
  "agentPresets.compactionHost.retained()"
]);
var hostRuntimeReadout;
function readHostRuntimeVersion() {
  return hostRuntimeReadout ??= (async () => {
    try {
      const appBoot = await import("@deepseek-ai/dsh-app-boot");
      const version = appBoot.getDshRuntimeVersion?.();
      if (typeof version === "string" && version.trim()) {
        return { state: "available", version: version.trim(), source: "@deepseek-ai/dsh-app-boot" };
      }
    } catch {
    }
    return { state: "unavailable", source: "unavailable" };
  })();
}
function hostCapabilityReadout(probe, integration = { state: "inactive", reason: "Context Manager service is not active" }) {
  return {
    state: probe.state,
    reason: probe.state === "supported" ? "Host compaction API v1 is available" : probe.reason,
    reasonCode: probe.reasonCode,
    missingInterfaces: [...probe.missingInterfaces],
    ...probe.state === "unsupported" && probe.version !== void 0 ? { version: probe.version } : {},
    integration: { ...integration }
  };
}
function resolveCompactionHost(ctx) {
  let registry;
  try {
    registry = ctx.get("agentPresets");
  } catch {
    return { state: "unknown", reason: "Agent preset registry could not be read", reasonCode: "registry-unreadable", missingInterfaces: [] };
  }
  if (registry === void 0 || registry === null) {
    return { state: "unknown", reason: "Agent preset registry is not available yet", reasonCode: "registry-unavailable", missingInterfaces: [] };
  }
  let value;
  try {
    value = registry.compactionHost;
  } catch {
    return {
      state: "unsupported",
      reason: "Host compaction capability could not be read",
      reasonCode: "compaction-host-unreadable",
      missingInterfaces: ["agentPresets.compactionHost"]
    };
  }
  if (value === void 0 || value === null || typeof value !== "object") {
    return {
      state: "unsupported",
      reason: "Host cannot register or select an enhanced Context compaction provider; per-session Basic and sidecar status is reported separately",
      reasonCode: "compaction-host-missing",
      missingInterfaces: COMPACTION_HOST_V1_INTERFACES
    };
  }
  const candidate = value;
  let version;
  try {
    version = candidate.version;
  } catch {
    return {
      state: "unsupported",
      reason: "Host compaction API members could not be read",
      reasonCode: "compaction-host-unreadable",
      missingInterfaces: ["agentPresets.compactionHost.version"]
    };
  }
  if (version !== COMPACTION_HOST_VERSION) {
    return {
      state: "unsupported",
      version,
      reason: `Host compaction API v${String(version ?? "unknown")} is unsupported; expected v${COMPACTION_HOST_VERSION}`,
      reasonCode: "version-mismatch",
      missingInterfaces: ["agentPresets.compactionHost.version = 1"]
    };
  }
  let register;
  let bindingFor;
  let retained;
  try {
    register = candidate.register;
    bindingFor = candidate.bindingFor;
    retained = candidate.retained;
  } catch {
    return {
      state: "unsupported",
      version,
      reason: "Host compaction API methods could not be read",
      reasonCode: "compaction-host-unreadable",
      missingInterfaces: ["agentPresets.compactionHost methods"]
    };
  }
  const missingInterfaces = [
    ...typeof register !== "function" ? ["agentPresets.compactionHost.register(owner, registration)"] : [],
    ...typeof bindingFor !== "function" ? ["agentPresets.compactionHost.bindingFor(agentContext)"] : [],
    ...typeof retained !== "function" ? ["agentPresets.compactionHost.retained()"] : []
  ];
  if (missingInterfaces.length > 0) {
    return {
      state: "unsupported",
      version,
      reason: "Host compaction API v1 is incomplete; per-session Basic and sidecar status is reported separately",
      reasonCode: "methods-missing",
      missingInterfaces
    };
  }
  return { state: "supported", capability: candidate, reasonCode: "supported", missingInterfaces: [] };
}
function activeCompactionService(ctx, agentContext, agent) {
  if (agent !== void 0) {
    let registry;
    try {
      registry = ctx.get("agentPresets");
    } catch {
      registry = void 0;
    }
    try {
      const service = registry?.serviceFor?.(agent, "compaction");
      if (service !== void 0) return service;
    } catch {
    }
  }
  try {
    return agentContext?.get("compaction");
  } catch {
    return void 0;
  }
}
function isExactBasicService(service) {
  if (!(service instanceof BasicCompactionEngine)) return false;
  try {
    return Object.getPrototypeOf(service) === BasicCompactionEngine.prototype;
  } catch {
    return false;
  }
}
function readAgentCompaction(ctx, agentContext, agent) {
  const probe = resolveCompactionHost(ctx);
  if (!agentContext) {
    return { mode: "unknown", hostCapability: probe.state, reason: "No active Agent binding is available for this session" };
  }
  if (probe.state !== "supported") {
    const service = activeCompactionService(ctx, agentContext, agent);
    if (isExactBasicService(service)) {
      return {
        mode: "native",
        hostCapability: probe.state,
        provider: BASIC_COMPACTION_MODULE,
        reason: "Official Basic is active; Context sidecar capabilities are reported separately"
      };
    }
    if (service !== void 0) {
      return {
        mode: "other",
        hostCapability: probe.state,
        reason: "A compaction provider is active, but its Host binding is not exposed"
      };
    }
    return { mode: "unknown", hostCapability: probe.state, reason: probe.reason };
  }
  let binding;
  try {
    binding = probe.capability.bindingFor(agentContext);
  } catch {
    return { mode: "unknown", hostCapability: "supported", reason: "Host could not read this Agent binding" };
  }
  if (!binding) return { mode: "unknown", hostCapability: "supported", reason: "Host returned no binding for this Agent" };
  const detail = {
    hostCapability: "supported",
    agentPreset: binding.agentPreset,
    generation: binding.generation,
    ...binding.compactionProvider === void 0 ? {} : { provider: binding.compactionProvider },
    source: binding.compactionSource,
    selectable: binding.selectable
  };
  if (!binding.available) {
    return { ...detail, mode: "unavailable", reason: "This Agent binding is retained but its provider or owner is unavailable" };
  }
  if (binding.compactionProvider === void 0) {
    return { ...detail, mode: "unconfigured", reason: "This preset has no compaction provider in its actual binding" };
  }
  if (binding.compactionProvider === CONTEXT_ENGINE_MODULE && (binding.compactionSource === "declaration" || binding.registrationOrigin === CONTEXT_MANAGER_ORIGIN)) {
    return { ...detail, mode: "enhanced", reason: "Context enhancement is active for this Agent" };
  }
  if (binding.compactionProvider === BASIC_COMPACTION_MODULE) {
    return { ...detail, mode: "native", reason: "The Host compaction provider is active for this Agent" };
  }
  return { ...detail, mode: "other", reason: "A different compaction provider is active for this Agent" };
}

// src/inspector.ts
function contextGrowth(registry, observation, cut, signal) {
  let compact = -1;
  let tool = -1;
  let route;
  let comparable = false;
  for (const event of observation.events) {
    if (event.seq > cut) break;
    signal.throwIfAborted();
    if (event.type === "request/header") {
      const next = JSON.stringify([event.data.header.config.provider, event.data.header.config.model]);
      if (next !== route) comparable = false;
      route = next;
    }
    if (event.type === "user/message" && typeof event.surfaceOp === "object" && isCompactCheckpointSource3(event.data.source)) {
      compact = event.seq;
      const claim = observation.events[event.seq - 1];
      comparable = route !== void 0 && claim?.type === "compaction/summary" && claim.data.compactionId === event.data.source.compactionId && claim.data.shadowedRange.start === event.surfaceOp.startSeq && claim.data.shadowedRange.end === event.surfaceOp.endSeq;
    }
    if (event.type === "tool/result" && event.surfaceOp === "append") tool = event.seq;
  }
  const cuts = [.../* @__PURE__ */ new Set([...compact >= 0 && comparable ? [compact, cut] : [], ...tool > 0 ? [tool - 1, tool] : []])].sort((a, b) => a - b);
  const measured = /* @__PURE__ */ new Map();
  const pressureAt = pressureReplay(registry, observation);
  for (const seq2 of cuts) {
    signal.throwIfAborted();
    const tokens = pressureAt(seq2)?.projectedTokens;
    if (typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0) measured.set(seq2, tokens);
  }
  const delta = (fromSeq, toSeq) => {
    const beforeTokens = measured.get(fromSeq);
    const afterTokens = measured.get(toSeq);
    return beforeTokens === void 0 || afterTokens === void 0 ? null : { fromSeq, toSeq, beforeTokens, afterTokens, deltaTokens: afterTokens - beforeTokens };
  };
  return { sinceCompaction: comparable ? delta(compact, cut) : null, lastToolResult: delta(tool - 1, tool) };
}
var _content_dec, _teamUsage_dec, _sessionUsage_dec, _inspect_dec, _idleStatus_dec, _compatibility_dec, _a, _init;
var ContextInspector = class extends (_a = TypertRemoteService, _compatibility_dec = [Remote("compatibility")], _idleStatus_dec = [Remote("idleStatus")], _inspect_dec = [Remote("inspect")], _sessionUsage_dec = [Remote("sessionUsage")], _teamUsage_dec = [Remote("teamUsage")], _content_dec = [Remote("content")], _a) {
  constructor(ctx) {
    super(ctx, "contextInspector");
    __runInitializers(_init, 5, this);
    __publicField(this, "lifetime", new AbortController());
    __publicField(this, "managerRef");
    ctx.inject(["contextManager"], (child) => {
      const manager = child.contextManager;
      this.managerRef = manager;
      child.effect(() => () => {
        if (this.managerRef === manager) this.managerRef = void 0;
      });
      if (manager.enhancementCapable) void child.plugin(ContextRecovery);
    });
    ctx.effect(() => () => this.lifetime.abort());
  }
  getManager() {
    return this.managerRef ?? this.ctx.get("contextManager");
  }
  async compatibility(input, signal) {
    signal.throwIfAborted();
    compatibilityQuerySchema().parse(input);
    const manager = this.getManager();
    if (manager) {
      const readout2 = await manager.capabilityReadoutForSettings();
      signal.throwIfAborted();
      return readout2;
    }
    const [readout, hostRuntime] = await Promise.all([
      Promise.resolve(hostCapabilityReadout(resolveCompactionHost(this.ctx))),
      readHostRuntimeVersion()
    ]);
    signal.throwIfAborted();
    return { ...readout, hostRuntime };
  }
  async idleStatus(input, signal) {
    signal.throwIfAborted();
    const query = idleQuerySchema().parse(input);
    const manager = this.getManager();
    if (manager) return manager.idleStatus(query.sessionId);
    const agent = this.ctx.get("agents")?.get(SessionId(query.sessionId));
    const compression = readAgentCompaction(this.ctx, agent?.ctx, agent);
    return {
      status: compression.mode === "unavailable" ? "failed" : "off",
      dueAt: null,
      message: compression.mode === "native" ? "\u5B98\u65B9 Basic \u4ECD\u662F\u538B\u7F29 provider\uFF1BContext Manager \u5C1A\u672A\u5C31\u7EEA" : `Context \u4EC5\u67E5\u770B\u3002${compression.reason}`,
      owner: compression.mode === "native" || compression.mode === "other" ? "other" : "unknown",
      compression
    };
  }
  async admission(sessionId2, cut, signal) {
    const meter = this.ctx.get("tokenMeter");
    if (!meter) return;
    const session2 = this.ctx.sessions.get(SessionId(sessionId2));
    if (!session2) return;
    try {
      const measurement = meter.measure(session2);
      if (measurement.logRevision !== cut + 1 || !Number.isSafeInteger(measurement.totalTokens) || measurement.totalTokens < 0) return;
      const header = session2.requestHeader();
      const config = header?.config;
      const context = session2.requestContext();
      const sameRoute = config !== void 0 && context !== void 0 && context.provider === config.provider && context.model === config.model;
      const window = sameRoute ? context.contextWindow : void 0;
      const observed = this.getManager()?.requestBudgetReadout?.(session2);
      let outputReserve = config?.maxTokens ?? (sameRoute && observed && observed.window === window ? observed.outputReserve : void 0);
      if (outputReserve === void 0 && sameRoute && typeof window === "number" && window > 0) {
        try {
          const info = await this.ctx.get("llm")?.resolveModelInfo(config.provider, config.model, signal);
          if (info?.provider === config.provider && info.id === config.model && info.context?.contextWindow === window) {
            outputReserve = info.defaultMaxTokens ?? 0;
          }
        } catch {
        }
      }
      signal.throwIfAborted();
      if (this.ctx.sessions.get(SessionId(sessionId2)) !== session2 || session2.seq !== cut + 1 || session2.requestHeader() !== header || session2.requestContext() !== context) return;
      const budgets = this.ctx.get("contextBudget");
      const sessionBudget = config && budgets?.available(session2.id) ? budgets.tokensFor(session2.id, config) : void 0;
      return {
        tokens: measurement.totalTokens,
        logRevision: measurement.logRevision,
        baseline: measurement.baseline.kind,
        window: typeof window === "number" && Number.isSafeInteger(window) && window > 0 ? window : null,
        outputReserve: typeof outputReserve === "number" && Number.isSafeInteger(outputReserve) && outputReserve >= 0 ? outputReserve : null,
        ...sessionBudget === void 0 ? {} : { sessionBudget }
      };
    } catch {
      return void 0;
    }
  }
  async read(sessionId2, atSeq, signal, mode, use) {
    const cancel = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(12e3)]);
    const observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId2), { signal: cancel, projectionMode: mode });
    try {
      cancel.throwIfAborted();
      const cut = atSeq ?? observation.cursor;
      if (cut > observation.cursor) throw new Error("\u8BB0\u5F55\u7248\u672C\u5DF2\u5931\u6548\uFF0C\u8BF7\u5237\u65B0\u5F53\u524D\u4F1A\u8BDD\u3002");
      if (cut + 1 > MAX_EVENTS) throw new Error(`\u5F53\u524D\u65E5\u5FD7\u8D85\u8FC7 ${MAX_EVENTS.toLocaleString()} \u6761\u8BB0\u5F55\u7684\u5206\u6790\u4E0A\u9650\u3002`);
      const index = indexContext(observation.events.slice(0, cut + 1), this.ctx.sessions.messageProjections);
      cancel.throwIfAborted();
      return await use(observation, cut, index, cancel);
    } finally {
      observation[Symbol.dispose]();
    }
  }
  async inspect(input, signal) {
    const query = inspectQuerySchema().parse(input);
    return this.read(query.sessionId, query.atSeq, signal, query.atSeq === null ? "all" : "none", async (observation, cut, index, cancel) => {
      const manager = this.getManager();
      const values = observation.projections?.values;
      const pressure = values?.contextPressure;
      const official = values?.contextBreakdown;
      const usage = values?.tokenUsage;
      const goalState = values?.goal;
      const admission = query.atSeq === null ? await this.admission(query.sessionId, cut, cancel) : void 0;
      const summary = query.atSeq === null ? manager?.summaryLedger?.stats(query.sessionId) : void 0;
      const tariffs = manager?.prices?.changes;
      const calendars2 = manager?.prices?.calendars;
      const attribution = attributeSession(observation.events.slice(0, cut + 1), {
        tariffs,
        calendars: calendars2,
        ...query.atSeq !== null || usage === void 0 ? {} : { host: {
          source: "host-token-usage",
          uncachedInputTokens: usage.uncachedInputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          outputTokens: usage.outputTokens
        } },
        ...summary === void 0 ? {} : { summary: {
          source: "summary-ledger",
          input: summary.input,
          output: summary.output,
          cacheRead: summary.cacheRead,
          cacheWrite: summary.cacheWrite,
          attempts: summary.attempts,
          unknownAttempts: summary.unknownAttempts
        } },
        fingerprint: manager?.snapshot?.().prefixDiagnosticsEnabled ?? true
      });
      const reductions = query.atSeq === null ? manager?.reductionReadout?.(query.sessionId) : void 0;
      const efficiency = {
        accounting: attribution.accounting,
        host: attribution.host === void 0 ? null : {
          uncachedInputTokens: attribution.host.uncachedInputTokens,
          cacheReadTokens: attribution.host.cacheReadTokens,
          cacheWriteTokens: attribution.host.cacheWriteTokens,
          outputTokens: attribution.host.outputTokens
        },
        mirrored: {
          settledAttempts: attribution.mirrored.settledAttempts,
          retries: attribution.mirrored.retries,
          withoutUsage: attribution.mirrored.withoutUsage,
          uncachedInput: { ...attribution.mirrored.uncachedInput },
          cacheRead: { ...attribution.mirrored.cacheRead },
          cacheWrite: { ...attribution.mirrored.cacheWrite },
          output: { ...attribution.mirrored.output },
          cacheInclusiveInput: { ...attribution.mirrored.cacheInclusiveInput },
          complete: attribution.mirrored.complete
        },
        differences: attribution.differences.map((item) => ({ field: item.field, host: item.host, mirrored: item.mirrored, delta: item.delta })),
        summaryAndRepair: attribution.summaryAndRepair === void 0 ? null : {
          source: attribution.summaryAndRepair.source,
          input: attribution.summaryAndRepair.input,
          output: attribution.summaryAndRepair.output,
          cacheRead: attribution.summaryAndRepair.cacheRead ?? null,
          cacheWrite: attribution.summaryAndRepair.cacheWrite ?? null,
          attempts: attribution.summaryAndRepair.attempts,
          unknownAttempts: attribution.summaryAndRepair.unknownAttempts,
          purposeSplit: attribution.summaryAndRepair.purposeSplit,
          note: attribution.summaryAndRepair.note
        },
        maintenanceSuspects: attribution.maintenanceSuspects,
        cacheHitRatio: attribution.cacheHitRatio,
        requests: attribution.requests.map((item) => ({
          seq: item.seq,
          time: item.time,
          turn: item.turn,
          step: item.step,
          ...item.priceTime === void 0 ? {} : { priceTime: item.priceTime },
          ...tariffs?.length || calendars2?.length ? { referenceCost: estimateRequestReferenceCost(item, true, tariffs, calendars2) } : {},
          settledBy: item.settledBy,
          routeKnown: item.routeKnown,
          retry: item.retry,
          provider: item.provider,
          model: item.model,
          uncachedInput: item.uncachedInput,
          cacheRead: item.cacheRead,
          cacheWrite: item.cacheWrite,
          output: item.output,
          maintenanceSuspect: item.maintenanceSuspect
        })),
        fingerprint: attribution.fingerprint === null ? null : { ...attribution.fingerprint },
        changes: attribution.changes.map((item) => ({ seq: item.seq, time: item.time, changed: [...item.changed], note: item.note }))
      };
      cancel.throwIfAborted();
      const triggers = new Map((summary?.recent ?? []).map((attempt) => [attempt.compactionId, attempt.trigger]));
      const summaryOperations = query.atSeq === null ? manager?.summaryOperations?.records(query.sessionId) ?? [] : [];
      const summaryCoverage = query.atSeq === null && summary ? resolveSummaryCoverage(index.diagnostics.compactions.filter((entry) => entry.kind === "compact"), summary) : void 0;
      const compactions = index.diagnostics.compactions.map((entry) => {
        const checkpoint = entry.checkpointSeq === void 0 ? void 0 : index.indexed.find((item) => item.row.seq === entry.checkpointSeq && item.row.category === "summary")?.row;
        const trigger = entry.kind === "compact" ? triggers.get(entry.id) : void 0;
        const run = query.atSeq === null ? manager?.summaryOperations?.run(query.sessionId, entry.id) : void 0;
        const modelCallStatus = run?.endedAt !== void 0 ? (run.actualDispatched ?? run.dispatched) === 0 ? "not_dispatched" : "dispatched" : void 0;
        const attempts = entry.kind === "compact" ? (summary?.recent ?? []).filter((attempt) => attempt.compactionId === entry.id) : [];
        const summaryCalls = attempts.map((attempt) => {
          const operation = summaryOperations.find((row) => row.attemptId === attempt.id);
          return {
            purpose: operation?.purpose ?? "unknown",
            status: attempt.status,
            input: attempt.input,
            output: attempt.output,
            cacheRead: attempt.cacheRead,
            cacheWrite: attempt.cacheWrite
          };
        });
        const summaryCallCoverage = entry.kind !== "compact" || query.atSeq !== null ? void 0 : !summary ? "unknown" : summaryCoverage === "complete" ? "complete" : attempts.length > 0 ? "partial" : "unknown";
        return { ...entry, ...checkpoint ? { checkpoint } : {}, ...run ? { execution: `Context ${run.version} \xB7 \u603B\u9650${run.totalMs / 1e3}s/\u9996\u8F93\u51FA${run.firstOutputMs / 1e3}s/\u505C\u6EDE${run.stallMs / 1e3}s \xB7 \u8C03\u7528\u51C6\u5165${run.dispatched}/\u5B9E\u9645\u6D3E\u53D1${run.actualDispatched ?? "\u672A\u77E5"} \xB7 ${run.reasonCode ?? "\u6267\u884C\u4E2D"}` } : {}, ...run?.reasonCode === "prepared" ? { status: "unapplied", error: "\u4EBA\u5DE5\u6025\u6551\u9884\u68C0\u5B8C\u6210\uFF0C\u672A\u8C03\u7528\u6A21\u578B" } : {}, ...trigger === void 0 ? {} : { trigger }, ...modelCallStatus ? { modelCallStatus } : {}, ...summaryCalls.length ? { summaryCalls, summaryCallCoverage } : summaryCallCoverage === void 0 ? {} : { summaryCallCoverage } };
      });
      const needle = query.search.trim().toLocaleLowerCase();
      const matched = index.indexed.map((item) => item.row).filter((row) => (query.archived || row.current) && (query.category === "all" || row.category === query.category) && (query.group === void 0 || contextGroups.find((group) => group.id === query.group)?.categories.some((category2) => category2 === row.category)) && (!needle || `${row.title} ${row.source}`.toLocaleLowerCase().includes(needle)));
      matched.sort(query.sort === "size" ? (a, b) => b.tokens - a.tokens || b.seq - a.seq || a.id.localeCompare(b.id) : (a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
      const config = index.header?.config;
      const agent = query.atSeq === null ? this.ctx.get("agents")?.get(SessionId(query.sessionId)) : void 0;
      const compression = query.atSeq === null ? readAgentCompaction(this.ctx, agent?.ctx, agent) : void 0;
      const cooperation = query.atSeq === null ? manager?.cooperationReadout?.(agent) : void 0;
      return {
        sessionId: query.sessionId,
        cursor: observation.cursor,
        cutSeq: cut,
        sampledAt: Date.now(),
        historical: query.atSeq !== null,
        pressure: query.atSeq === null && typeof pressure?.projectedTokens === "number" && typeof pressure.pressureTokens === "number" ? { projected: pressure.projectedTokens, input: pressure.pressureTokens, window: pressure.contextWindow ?? null } : null,
        ...admission ? { admission } : {},
        official: query.atSeq === null && official ? { system: official.systemTokens, tools: official.toolsTokens, messages: official.messageTokens } : null,
        usage: query.atSeq === null && usage ? { input: usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens, uncached: usage.uncachedInputTokens, cacheWrite: usage.cacheWriteTokens } : null,
        ...summary ? { summaryUsage: { input: summary.input, output: summary.output, attempts: summary.attempts, unknownAttempts: summary.unknownAttempts, since: summary.since } } : {},
        efficiency,
        ...reductions === void 0 ? {} : { reduction: reductions },
        ...cooperation === void 0 ? {} : { cooperation },
        ...query.atSeq === null ? { contextGrowth: contextGrowth(this.ctx.sessionProjections, observation, cut, signal) } : {},
        model: config ? { provider: config.provider, model: config.model, effort: config.reasoningEffort === void 0 ? null : String(config.reasoningEffort), maxTokens: typeof config.maxTokens === "number" && Number.isFinite(config.maxTokens) && config.maxTokens >= 0 ? config.maxTokens : null } : null,
        ...query.atSeq === null && goalState ? { goal: {
          phase: goalState.goal.phase,
          blockedReason: goalState.goal.blockedReason === void 0 ? null : { code: goalState.goal.blockedReason.code, message: goalState.goal.blockedReason.message },
          roundsStarted: goalState.roundsStarted,
          maxGoalRounds: goalState.goal.maxGoalRounds
        } } : {},
        ...compression === void 0 ? {} : { compression },
        pressureHistory: pressureHistory(this.ctx.sessionProjections, observation, cut, signal),
        parts: index.parts,
        rows: matched.slice(query.offset, query.offset + 50),
        total: matched.length,
        offset: query.offset,
        pageSize: 50,
        activeCount: index.indexed.filter((item) => item.row.current).length,
        archivedCount: index.indexed.filter((item) => !item.row.current).length,
        requests: index.requests,
        requestCount: index.requestCount,
        compactions
      };
    });
  }
  async sessionUsage(input, signal) {
    const query = sessionUsageQuerySchema().parse(input);
    const cancel = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(12e3)]);
    const observation = await this.ctx.sessionQuery.observeSession(SessionId(query.sessionId), { signal: cancel, projectionMode: "all" });
    try {
      cancel.throwIfAborted();
      const usage = observation.projections?.values.tokenUsage;
      const manager = this.getManager();
      const summary = manager?.summaryLedger?.stats(query.sessionId);
      const pricing = manager?.prices?.status();
      const references = {
        tariffs: manager?.prices?.changes,
        calendars: manager?.prices?.calendars,
        ...usage === void 0 ? {} : { host: {
          source: "host-token-usage",
          uncachedInputTokens: usage.uncachedInputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          outputTokens: usage.outputTokens
        } },
        ...summary === void 0 ? {} : { summary: {
          source: "summary-ledger",
          input: summary.input,
          output: summary.output,
          cacheRead: summary.cacheRead,
          cacheWrite: summary.cacheWrite,
          attempts: summary.attempts,
          unknownAttempts: summary.unknownAttempts
        } },
        fingerprint: false
      };
      if (observation.events.length > MAX_EVENTS) {
        const limited = attributeSession([], references);
        return { ...estimateSessionCost(limited), ...pricing && { pricing }, sessionId: query.sessionId, sampledAt: Date.now(), status: "analysis-limit" };
      }
      const attribution = attributeSession(observation.events, references);
      cancel.throwIfAborted();
      return { ...estimateSessionCost(attribution), ...pricing && { pricing }, sessionId: query.sessionId, sampledAt: Date.now(), status: "ready" };
    } finally {
      observation[Symbol.dispose]();
    }
  }
  async teamUsage(input, signal) {
    const query = teamUsageQuerySchema().parse(input);
    const cancel = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(12e3)]);
    const observations = /* @__PURE__ */ new Map();
    let disposed = false;
    const read = async (sessionId2, projectionMode) => {
      cancel.throwIfAborted();
      const key = JSON.stringify([projectionMode, sessionId2]);
      const existing = observations.get(key);
      if (existing) return existing;
      const observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId2), { signal: cancel, projectionMode });
      if (disposed || cancel.aborted) {
        observation[Symbol.dispose]();
        cancel.throwIfAborted();
        throw new DOMException("Team usage read ended", "AbortError");
      }
      observations.set(key, observation);
      return observation;
    };
    const rosterOf = (rootId, observation) => readTeamRoster(
      rootId,
      observation.projections?.values,
      observation.events,
      observation.inheritedEventCount
    );
    const unavailable = (member) => ({
      sessionId: member.id,
      name: member.name,
      role: member.role,
      phase: member.phase,
      status: "unavailable",
      cutSeq: null,
      provider: null,
      model: null,
      requestTokens: null,
      requestTokensPartial: true,
      settledAttempts: null,
      retries: null,
      uncachedInput: null,
      cacheRead: null,
      cacheWrite: null,
      output: null,
      summaryInput: null,
      summaryOutput: null,
      summaryTokens: null,
      summaryCacheRead: null,
      summaryCacheWrite: null,
      summaryAttempts: null,
      summaryUnknownAttempts: null,
      summarySince: null,
      summaryCoverage: "unknown",
      maintenanceSuspects: 0,
      totalTokens: null,
      tokensPartial: true,
      referenceCost: null,
      costPartial: true
    });
    const empty = (status, targetSessionId) => ({
      targetSessionId,
      teamId: null,
      sampledAt: Date.now(),
      status,
      members: [],
      knownTokens: 0,
      unknownMembers: 0,
      tokensPartial: false,
      shareBasis: "complete",
      referenceCost: null,
      costPartial: false
    });
    try {
      cancel.throwIfAborted();
      const lineage = await this.ctx.sessionQuery.traceSession(SessionId(query.sessionId), cancel);
      const targetId = String(lineage.target.header.id);
      const parentId = lineage.target.header.parentSession === void 0 ? void 0 : String(lineage.target.header.parentSession);
      let targetRoster = { roster: null, available: false };
      let parentRoster;
      let targetProjectionReadable = false;
      let targetReadFailed = false;
      try {
        const target = await read(targetId, "all");
        targetProjectionReadable = target.projections !== void 0;
        targetRoster = rosterOf(targetId, target);
      } catch (error) {
        if (cancel.aborted) throw error;
        targetReadFailed = true;
      }
      const ancestors = lineage.ancestors.map((record) => String(record.header.id));
      let team = targetProjectionReadable ? resolveVerifiedTeam(targetId, ancestors, [targetRoster.roster].filter((value) => value !== null)) : null;
      if (!team && parentId && parentId !== targetId) {
        try {
          const parent = await read(parentId, "all");
          parentRoster = rosterOf(parentId, parent);
          const listedByParent = parentRoster.roster?.members.some((member) => member.role === "teammate" && member.id === targetId) === true;
          if (listedByParent) {
            ancestors.push(parentId);
            team = resolveVerifiedTeam(targetId, ancestors, [parentRoster.roster]);
          }
        } catch (error) {
          if (cancel.aborted) throw error;
        }
      }
      if (!team) {
        const readable = !targetReadFailed && (targetRoster.available || parentRoster?.available === true);
        return empty(readable ? "not-team" : "unavailable", targetId);
      }
      const pricing = this.getManager()?.prices;
      const tariffs = pricing?.changes, calendars2 = pricing?.calendars;
      const rows = await Promise.all(team.members.map(async (member) => {
        if (member.external) return unavailable(member);
        let observation;
        try {
          observation = await read(member.id, member.id === team.teamId ? "all" : "none");
        } catch (error) {
          if (cancel.aborted) throw error;
          return unavailable(member);
        }
        const isLead = member.role === "lead" && member.id === team.teamId;
        if (!isLead && (member.role !== "teammate" || observation.header.parentSession !== team.teamId)) return unavailable(member);
        if (observation.events.length > MAX_EVENTS) return { ...unavailable(member), status: "analysis-limit", cutSeq: observation.cursor };
        cancel.throwIfAborted();
        const owned = observation.events.slice(observation.inheritedEventCount);
        const stats = this.getManager()?.summaryLedger?.stats(member.id);
        const summary = stats === void 0 ? void 0 : {
          source: "summary-ledger",
          input: stats.input,
          output: stats.output,
          cacheRead: stats.cacheRead,
          cacheWrite: stats.cacheWrite,
          attempts: stats.attempts,
          unknownAttempts: stats.unknownAttempts
        };
        const attribution = attributeOwnedSession(observation.events, observation.inheritedEventCount, summary, tariffs, calendars2);
        const compactions = owned.flatMap((event) => event.type === "compaction/start" ? [{ id: event.data.compactionId, startedAt: event.time }] : []);
        const summaryCoverage = resolveSummaryCoverage(compactions, stats);
        const summaryTokens = stats ? stats.input + stats.output : summaryCoverage === "complete" ? 0 : null;
        const maintenanceSuspects = attribution.attribution.maintenanceSuspects;
        const totalTokens = maintenanceSuspects > 0 ? null : summaryTokens === null ? attribution.cost.requestTokens : attribution.cost.requestTokens + summaryTokens;
        const tokensPartial = attribution.cost.requestTokensPartial || summaryCoverage !== "complete" || maintenanceSuspects > 0;
        const request = attribution.attribution.requests.at(-1);
        const recentRequests = attribution.attribution.requests.filter((row) => !row.maintenanceSuspect).sort((a, b) => b.seq - a.seq).slice(0, TEAM_REQUEST_LIMIT).map(({ seq: seq2, time, uncachedInput, cacheRead, cacheWrite, output }) => ({ seq: seq2, time, uncachedInput, cacheRead, cacheWrite, output }));
        const lastHeader = owned.findLast((event) => event.type === "request/header");
        const config = lastHeader?.type === "request/header" ? lastHeader.data.header.config : void 0;
        const provider = config?.provider ?? request?.provider ?? null;
        const model = config?.model ?? request?.model ?? null;
        const noUsage = !attribution.cost.hasRecords && summaryTokens === 0 && summaryCoverage === "complete";
        return {
          sessionId: member.id,
          name: member.name,
          role: member.role,
          phase: member.phase,
          status: "ready",
          cutSeq: observation.cursor,
          provider,
          model,
          requestTokens: attribution.cost.requestTokens,
          requestTokensPartial: attribution.cost.requestTokensPartial,
          settledAttempts: attribution.attribution.mirrored.settledAttempts,
          retries: attribution.attribution.mirrored.retries,
          recentRequests,
          uncachedInput: { ...attribution.attribution.mirrored.uncachedInput },
          cacheRead: { ...attribution.attribution.mirrored.cacheRead },
          cacheWrite: { ...attribution.attribution.mirrored.cacheWrite },
          output: { ...attribution.attribution.mirrored.output },
          summaryInput: stats?.input ?? (summaryCoverage === "complete" ? 0 : null),
          summaryOutput: stats?.output ?? (summaryCoverage === "complete" ? 0 : null),
          summaryCacheRead: stats?.cacheRead ?? (summaryCoverage === "complete" ? 0 : null),
          summaryCacheWrite: stats?.cacheWrite ?? (summaryCoverage === "complete" ? 0 : null),
          summaryTokens,
          summaryAttempts: stats?.attempts ?? (summaryCoverage === "complete" ? 0 : null),
          summaryUnknownAttempts: stats?.unknownAttempts ?? (summaryCoverage === "complete" ? 0 : null),
          summarySince: stats?.since ?? null,
          summaryCoverage,
          maintenanceSuspects,
          totalTokens,
          tokensPartial,
          referenceCost: noUsage ? 0 : attribution.cost.total,
          costPartial: !noUsage && (attribution.cost.partial || attribution.cost.total === null || summaryCoverage !== "complete")
        };
      }));
      const aggregate = aggregateTeamUsage(rows.map((row) => ({
        status: row.status,
        totalTokens: row.totalTokens,
        tokensPartial: row.tokensPartial,
        referenceCost: row.referenceCost,
        costPartial: row.costPartial
      })));
      cancel.throwIfAborted();
      return { targetSessionId: targetId, teamId: team.teamId, sampledAt: Date.now(), status: "ready", members: rows, ...aggregate };
    } finally {
      disposed = true;
      for (const observation of observations.values()) observation[Symbol.dispose]();
    }
  }
  async content(input, signal) {
    const query = contentQuerySchema().parse(input);
    return this.read(query.sessionId, query.cutSeq, signal, "none", (_observation, cut, index) => {
      const item = index.indexed.find((item2) => item2.row.id === query.id);
      if (!item) throw new Error("\u8BE5\u6761\u76EE\u4E0D\u5C5E\u4E8E\u8FD9\u4E2A\u4F1A\u8BDD\u622A\u9762\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002");
      const sourceOffset = query.sourceOffset ?? 0;
      if (query.sourceOffset !== void 0 && item.row.category !== "summary") throw new Error("\u53EA\u6709\u538B\u7F29\u6458\u8981\u53EF\u4EE5\u8BFB\u53D6\u6765\u6E90\u7D22\u5F15\u3002");
      const bySeq = new Map(index.indexed.filter((entry) => entry.row.id.startsWith("event:")).map((entry) => [entry.row.seq, entry.row]));
      const sources = item.sourceSeqs?.flatMap((seq2) => {
        const row = bySeq.get(seq2);
        return row ? [row] : [];
      });
      if (sources && sourceOffset > sources.length) throw new Error("\u6765\u6E90\u4F4D\u7F6E\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u6458\u8981\u3002");
      const text = item.body();
      if (query.offset > text.length) throw new Error("\u5185\u5BB9\u4F4D\u7F6E\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u6761\u76EE\u3002");
      let end = Math.min(query.offset + 16e3, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
      return {
        sessionId: query.sessionId,
        cutSeq: cut,
        id: query.id,
        text: text.slice(query.offset, end),
        offset: query.offset,
        totalChars: text.length,
        nextOffset: end < text.length ? end : null,
        ...sources ? { sources: { rows: sources.slice(sourceOffset, sourceOffset + 4), offset: sourceOffset, total: sources.length, nextOffset: sourceOffset + 4 < sources.length ? sourceOffset + 4 : null } } : {}
      };
    });
  }
};
_init = __decoratorStart(_a);
__decorateElement(_init, 1, "compatibility", _compatibility_dec, ContextInspector);
__decorateElement(_init, 1, "idleStatus", _idleStatus_dec, ContextInspector);
__decorateElement(_init, 1, "inspect", _inspect_dec, ContextInspector);
__decorateElement(_init, 1, "sessionUsage", _sessionUsage_dec, ContextInspector);
__decorateElement(_init, 1, "teamUsage", _teamUsage_dec, ContextInspector);
__decorateElement(_init, 1, "content", _content_dec, ContextInspector);
__decoratorMetadata(_init, ContextInspector);
__publicField(ContextInspector, "inject", ["sessionQuery", "sessions", "sessionProjections", ...splitSessionStore ? ["sessionData"] : []]);
var inspector_default = ContextInspector;
var _authorizeOnce_dec, _executeEmergency_dec, _prepareEmergency_dec, _a2, _init2;
var ContextRecovery = class extends (_a2 = TypertRemoteService, _prepareEmergency_dec = [Remote("prepareEmergency")], _executeEmergency_dec = [Remote("executeEmergency")], _authorizeOnce_dec = [Remote("authorizeOnce")], _a2) {
  constructor(ctx) {
    super(ctx, "contextRecovery");
    __runInitializers(_init2, 5, this);
  }
  async emergencyEngine(sessionId2, signal) {
    signal.throwIfAborted();
    const manager = this.ctx.get("contextManager");
    if (!manager?.enhancementCapable) throw new Error("\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301 Context \u538B\u7F29\u63A5\u7BA1\uFF1B\u6062\u590D\u6216\u6025\u6551\u672A\u6267\u884C\u3002");
    const agent = this.ctx.get("agents")?.get(SessionId(sessionId2)) ?? await this.ctx.typert.lookups.get("agent")?.resolve(SessionId(sessionId2));
    signal.throwIfAborted();
    if (!agent) throw new Error("\u5F53\u524D\u5BBF\u4E3B\u4E0D\u80FD\u6062\u590D\u8BE5\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u6253\u5F00\u4F1A\u8BDD");
    if (!manager.isEnhancedAgent(agent)) throw new Error("\u5F53\u524D\u4F1A\u8BDD\u6CA1\u6709\u53EF\u7528\u7684 Context Agent \u7ED1\u5B9A\uFF1B\u6062\u590D\u6216\u6025\u6551\u672A\u6267\u884C\u3002");
    const engine = this.ctx.get("agentPresets")?.serviceFor?.(agent, "compaction") ?? agent.ctx.get("compaction");
    if (!engine || !("prepareEmergency" in engine) || !("executeEmergency" in engine)) throw new Error("\u5F53\u524D\u4F1A\u8BDD\u672A\u7531\u652F\u6301\u4EBA\u5DE5\u6025\u6551\u7684Context\u63A5\u7BA1");
    return { agent, engine };
  }
  async prepareEmergency(input, signal) {
    const query = idleQuerySchema().parse(input), { agent, engine } = await this.emergencyEngine(query.sessionId, signal);
    return engine.prepareEmergency(agent, signal);
  }
  async executeEmergency(input, signal) {
    const query = emergencyConfirmSchema().parse(input), { agent, engine } = await this.emergencyEngine(query.sessionId, signal);
    await engine.executeEmergency(agent, query.token, signal);
    return { granted: true };
  }
  async authorizeOnce(input, signal) {
    signal.throwIfAborted();
    const manager = this.ctx.get("contextManager");
    if (!manager?.enhancementCapable) throw new Error("\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301 Context \u538B\u7F29\u63A5\u7BA1\uFF1B\u6388\u6743\u672A\u6267\u884C\u3002");
    const query = recoveryGrantSchema().parse(input);
    await manager.authorizeRecovery(query.sessionId, query.authorizationToken, signal);
    return { granted: true };
  }
};
_init2 = __decoratorStart(_a2);
__decorateElement(_init2, 1, "prepareEmergency", _prepareEmergency_dec, ContextRecovery);
__decorateElement(_init2, 1, "executeEmergency", _executeEmergency_dec, ContextRecovery);
__decorateElement(_init2, 1, "authorizeOnce", _authorizeOnce_dec, ContextRecovery);
__decoratorMetadata(_init2, ContextRecovery);
__publicField(ContextRecovery, "inject", ["contextManager", "typert"]);
export {
  ContextInspector,
  ContextRecovery,
  contextGrowth,
  inspector_default as default,
  pressureHistory
};
