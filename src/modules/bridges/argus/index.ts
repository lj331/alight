import type { HighlightRange } from "../../../types/command";
import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
} from "../../../core/types";
import { createBridgeBinaryPathField } from "../../sharedSettings";

interface ArgusProcessItem {
  name: string;
  pid: string;
  description?: string;
  cpu?: string;
  memory?: string;
  cpuVal: number;
  memVal: number;
}

interface ProcCacheEntry {
  at: number;
  items: ArgusProcessItem[];
  truncated: boolean;
}

const PROC_CACHE_TTL_MS = 5000;
const PROC_CACHE_MAX_ENTRIES = 16;
const PROC_EMPTY_LIMIT = 30;
const PROC_SEARCH_LIMIT = 50;
const PROC_PID_LIMIT = 100;

const procCache = new Map<string, ProcCacheEntry>();

export function clearArgusProcCache(): void {
  procCache.clear();
}

function getWarmEntry(key: string): ProcCacheEntry | null {
  const entry = procCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= PROC_CACHE_TTL_MS) {
    procCache.delete(key);
    return null;
  }
  return entry;
}

function setProcCache(key: string, items: ArgusProcessItem[], truncated: boolean): void {
  if (procCache.has(key)) {
    procCache.delete(key);
  } else if (procCache.size >= PROC_CACHE_MAX_ENTRIES) {
    const oldestKey = procCache.keys().next().value;
    if (oldestKey !== undefined) {
      procCache.delete(oldestKey);
    }
  }
  procCache.set(key, { at: Date.now(), items, truncated });
}

function findWarmSupersetEntry(kw: string): ProcCacheEntry | null {
  const exact = getWarmEntry(kw);
  if (exact) return exact;
  if (!kw) return null;

  for (let i = kw.length - 1; i >= 0; i -= 1) {
    const prefix = kw.slice(0, i);
    const entry = getWarmEntry(prefix);
    if (entry && !entry.truncated) {
      return entry;
    }
  }
  return null;
}

function isPureDigits(text: string): boolean {
  return /^\d+$/.test(text);
}

function getMatchRank(proc: ArgusProcessItem, kwLower: string): number {
  const nameLower = proc.name.toLowerCase();
  const stemLower = nameLower.replace(/\.exe$/i, "");
  if (stemLower === kwLower || nameLower === kwLower) return 0;
  if (nameLower.startsWith(kwLower)) return 1;
  if (nameLower.includes(kwLower)) return 2;
  if (proc.pid === kwLower) return 3;
  if (proc.pid.includes(kwLower)) return 4;
  if (proc.description && proc.description.toLowerCase().includes(kwLower)) return 5;
  return 6;
}

function computeHighlightRanges(title: string, kwLower: string): HighlightRange[] | undefined {
  if (!kwLower) return undefined;
  const idx = title.toLowerCase().indexOf(kwLower);
  if (idx < 0) return undefined;
  return [{ start: idx, end: idx + kwLower.length }];
}

function buildOpenArgusHandler(ctx: ModuleContext): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      await ctx.invokeNative("open_argus_ui");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `唤起 Argus 失败：${msg}`);
      ctx.showToast(`唤起 Argus 失败：${msg}`, true);
    }
  };
}

function buildProcessRows(
  snapshot: ArgusProcessItem[],
  kw: string,
  ctx: ModuleContext
): ResultRowModel[] {
  const bridgeIcon = ctx.getBridgeIcon("bridge-argus");
  const openArgus = buildOpenArgusHandler(ctx);
  const kwLower = kw.trim().toLowerCase();

  let matched = kwLower
    ? snapshot.filter(
        (p) =>
          p.name.toLowerCase().includes(kwLower) ||
          p.pid.toLowerCase().includes(kwLower) ||
          (p.description ? p.description.toLowerCase().includes(kwLower) : false)
      )
    : snapshot;

  if (kwLower && matched.length > 0) {
    matched = [...matched].sort((a, b) => {
      const rankDiff = getMatchRank(a, kwLower) - getMatchRank(b, kwLower);
      if (rankDiff !== 0) return rankDiff;
      if (b.memVal !== a.memVal) return b.memVal - a.memVal;
      return b.cpuVal - a.cpuVal;
    });
  }

  if (kwLower && matched.length === 0) {
    return [
      {
        id: `argus:proc:empty:${kwLower}`,
        moduleId: "bridge-argus",
        commandId: "bridge-argus.process",
        title: `未找到匹配「${kw.trim()}」的运行中进程`,
        subtitle: "按 Enter 打开 Argus 查看全部进程",
        score: 900,
        icon: "cmd-proc",
        iconDataUrl: bridgeIcon,
        tagText: "进程",
        primaryActionLabel: "打开",
        onPrimaryAction: openArgus,
      },
    ];
  }

  return matched.map((proc, idx): ResultRowModel => {
    const title = `${proc.name} (PID ${proc.pid})`;
    const hasDistinctDesc =
      Boolean(proc.description) &&
      proc.description!.trim().toLowerCase() !==
        proc.name.replace(/\.exe$/i, "").trim().toLowerCase();
    const subtitleParts = [
      proc.cpu,
      proc.memory,
      hasDistinctDesc ? proc.description!.trim() : "",
    ].filter(Boolean);

    return {
      id: `argus:proc:${proc.pid}:${idx}`,
      moduleId: "bridge-argus",
      commandId: "bridge-argus.process",
      title,
      highlights: computeHighlightRanges(title, kwLower),
      subtitle: subtitleParts.join(" · ") || `进程 PID：${proc.pid}`,
      score: 1000 - idx,
      icon: "cmd-proc",
      iconDataUrl: bridgeIcon,
      tagText: "进程",
      primaryActionLabel: "打开",
      shiftActionLabel: "复制 PID",
      onPrimaryAction: openArgus,
      onShiftAction: async () => {
        await ctx.copyAndHide(proc.pid, `已复制 PID：${proc.pid}`);
      },
    };
  });
}

function buildArgusErrorRows(
  message: string,
  ctx: ModuleContext
): ResultRowModel[] {
  return [
    {
      id: "argus:error:generic",
      moduleId: "bridge-argus",
      title: "Argus 查询失败",
      subtitle: message,
      score: 1000,
      icon: "cmd-warning",
      iconDataUrl: ctx.getBridgeIcon("bridge-argus"),
      tagText: "系统",
      primaryActionLabel: "打开",
      onPrimaryAction: buildOpenArgusHandler(ctx),
    },
  ];
}

function getAliases(ctx: ModuleContext) {
  return {
    overviewEnabled: ctx.isCommandEnabled("bridge-argus.overview"),
    overviewAlias: ctx
      .getCommandAlias("bridge-argus.overview", "sys")
      .trim()
      .toLowerCase(),
    processEnabled: ctx.isCommandEnabled("bridge-argus.process"),
    processAlias: ctx
      .getCommandAlias("bridge-argus.process", "proc")
      .trim()
      .toLowerCase(),
  };
}

function unwrapMcpPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const rec = raw as Record<string, unknown>;
  if (rec.structuredContent !== undefined) return rec.structuredContent;
  if (Array.isArray(rec.content)) {
    const first = rec.content[0] as Record<string, unknown> | undefined;
    if (first && typeof first.text === "string") {
      try {
        return JSON.parse(first.text) as unknown;
      } catch {
        return first.text;
      }
    }
  }
  return raw;
}

function formatOverviewRows(
  raw: unknown,
  ctx: ModuleContext
): ResultRowModel[] {
  const data = unwrapMcpPayload(raw);
  const openArgus = buildOpenArgusHandler(ctx);
  const bridgeIcon = ctx.getBridgeIcon("bridge-argus");

  if (typeof data === "string") {
    return [
      {
        id: "argus:overview:text",
        moduleId: "bridge-argus",
        commandId: "bridge-argus.overview",
        title: "系统资源概览",
        subtitle: data,
        score: 1100,
        icon: "cmd-sys",
        iconDataUrl: bridgeIcon,
        tagText: "系统",
        primaryActionLabel: "打开 Argus",
        onPrimaryAction: openArgus,
      },
    ];
  }

  const obj =
    typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : {};

  const cpuObj =
    typeof obj.cpu === "object" && obj.cpu !== null
      ? (obj.cpu as Record<string, unknown>)
      : null;
  const memObj =
    typeof obj.memory === "object" && obj.memory !== null
      ? (obj.memory as Record<string, unknown>)
      : null;
  const procObj =
    typeof obj.processes === "object" && obj.processes !== null
      ? (obj.processes as Record<string, unknown>)
      : null;
  const gpuFirst =
    Array.isArray(obj.gpus) && typeof obj.gpus[0] === "object" && obj.gpus[0] !== null
      ? (obj.gpus[0] as Record<string, unknown>)
      : null;

  const cpuVal =
    cpuObj?.usagePercent ??
    obj.cpuPercent ??
    obj.cpu_percent ??
    obj.cpuUsage ??
    (typeof obj.cpu === "number" || typeof obj.cpu === "string" ? obj.cpu : undefined);

  const memPercentVal =
    memObj?.usedPercent ??
    obj.memoryPercent ??
    obj.memory_percent ??
    obj.memPercent ??
    obj.memoryUsage ??
    (typeof obj.ram === "number" || typeof obj.ram === "string" ? obj.ram : undefined);

  const memUsedGb =
    typeof memObj?.usedMiB === "number"
      ? memObj.usedMiB / 1024
      : typeof obj.memoryUsedGb === "number"
      ? obj.memoryUsedGb
      : typeof obj.memory_used_gb === "number"
      ? obj.memory_used_gb
      : typeof obj.usedMemory === "number"
      ? obj.usedMemory
      : undefined;

  const memTotalGb =
    typeof memObj?.totalMiB === "number"
      ? memObj.totalMiB / 1024
      : typeof obj.memoryTotalGb === "number"
      ? obj.memoryTotalGb
      : typeof obj.memory_total_gb === "number"
      ? obj.memory_total_gb
      : typeof obj.totalMemory === "number"
      ? obj.totalMemory
      : undefined;

  const procCount =
    procObj?.count ??
    obj.processCount ??
    obj.process_count ??
    (typeof obj.processes === "number" || typeof obj.processes === "string"
      ? obj.processes
      : undefined);

  const gpuVal = gpuFirst?.usagePercent;

  const cpuStr =
    typeof cpuVal === "number"
      ? `CPU ${cpuVal.toFixed(1)}%`
      : typeof cpuVal === "string"
      ? `CPU ${cpuVal}`
      : "CPU 运行中";

  const memStr =
    typeof memUsedGb === "number" && typeof memTotalGb === "number"
      ? `内存 ${memUsedGb.toFixed(1)} / ${memTotalGb.toFixed(1)} GB`
      : typeof memPercentVal === "number"
      ? `内存 ${memPercentVal.toFixed(1)}%`
      : typeof memPercentVal === "string"
      ? `内存 ${memPercentVal}`
      : "";

  const gpuStr = typeof gpuVal === "number" ? `GPU ${gpuVal.toFixed(0)}%` : "";

  const procStr =
    typeof procCount === "number" || typeof procCount === "string"
      ? `进程数 ${procCount}`
      : "";

  const summaryParts = [cpuStr, memStr, gpuStr, procStr].filter(Boolean);
  const title =
    summaryParts.length > 0
      ? summaryParts.join(" · ")
      : "Argus 系统概览已就绪";

  return [
    {
      id: "argus:overview:summary",
      moduleId: "bridge-argus",
      commandId: "bridge-argus.overview",
      title,
      subtitle: "按 Enter 打开 Argus 任务管理器查看实时曲线与硬件详情",
      score: 1100,
      icon: "cmd-sys",
      iconDataUrl: bridgeIcon,
      tagText: "系统",
      primaryActionLabel: "打开",
      shiftActionLabel: "复制摘要",
      onPrimaryAction: openArgus,
      onShiftAction: async () => {
        await ctx.copyAndHide(title, "已复制系统概览");
      },
    },
  ];
}

function parseSingleProcess(item: unknown): ArgusProcessItem | null {
  if (typeof item !== "object" || item === null) return null;
  const rec = item as Record<string, unknown>;
  const name =
    typeof rec.name === "string"
      ? rec.name
      : typeof rec.processName === "string"
      ? rec.processName
      : "";
  const pidRaw = rec.pid ?? rec.id;
  const pid =
    typeof pidRaw === "number" || typeof pidRaw === "string"
      ? String(pidRaw)
      : "";
  if (!name && !pid) return null;

  const description =
    typeof rec.description === "string" && rec.description.trim()
      ? rec.description.trim()
      : undefined;

  const cpuRaw = rec.cpuPercent ?? rec.cpu_percent ?? rec.cpu;
  const cpuVal = typeof cpuRaw === "number" ? cpuRaw : -1;
  const cpu =
    typeof cpuRaw === "number"
      ? `CPU ${cpuRaw.toFixed(1)}%`
      : typeof cpuRaw === "string"
      ? `CPU ${cpuRaw}`
      : undefined;

  const memRaw =
    rec.memoryMiB ??
    rec.memory_mib ??
    rec.memoryMb ??
    rec.memory_mb ??
    rec.memMb ??
    rec.memory ??
    rec.ram;
  const memVal = typeof memRaw === "number" ? memRaw : -1;
  const memory =
    typeof memRaw === "number"
      ? `内存 ${memRaw.toFixed(1)} MB`
      : typeof memRaw === "string"
      ? `内存 ${memRaw}`
      : undefined;

  return {
    name: name || `PID ${pid}`,
    pid,
    description,
    cpu,
    memory,
    cpuVal,
    memVal,
  };
}

function extractProcessesPayload(raw: unknown): {
  items: ArgusProcessItem[];
  truncated: boolean;
} {
  const data = unwrapMcpPayload(raw);
  const obj =
    typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : null;

  const list = Array.isArray(data)
    ? data
    : Array.isArray(obj?.processes)
    ? obj.processes
    : Array.isArray(obj?.items)
    ? obj.items
    : Array.isArray(obj?.results)
    ? obj.results
    : [];

  const items: ArgusProcessItem[] = [];
  for (const item of list) {
    const parsed = parseSingleProcess(item);
    if (parsed) items.push(parsed);
  }

  const matchedCount =
    typeof obj?.matched === "number"
      ? obj.matched
      : typeof obj?.total === "number"
      ? obj.total
      : undefined;
  const shownCount =
    typeof obj?.shown === "number" ? obj.shown : items.length;
  const truncated =
    matchedCount !== undefined ? matchedCount > shownCount : false;

  return { items, truncated };
}

export const argusBridgeModule: LauncherModule = {
  manifest: {
    id: "bridge-argus",
    name: "Argus 监控",
    description: "按需查询系统资源占用与运行中的进程，平时零内存占用",
    group: "bridge",
    icon: "bridge-argus",
    accent: "#f472b6",
    defaultEnabled: true,
    commands: [
      {
        id: "bridge-argus.overview",
        title: "Argus 系统资源概览",
        subtitle: "查看 CPU、内存占用与系统整体负载",
        icon: "cmd-sys",
        defaultEnabled: true,
        defaultAlias: "sys",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-argus.process",
        title: "Argus 进程速查",
        subtitle: "支持模糊关键词或 PID，同时列出全部匹配进程并可复制 PID",
        icon: "cmd-proc",
        defaultEnabled: true,
        defaultAlias: "proc",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [createBridgeBinaryPathField("Argus")],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trimStart();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    const { processEnabled, processAlias } = getAliases(ctx);

    if (
      processEnabled &&
      processAlias &&
      (lower === processAlias || lower.startsWith(`${processAlias} `))
    ) {
      const kw = trimmed.slice(processAlias.length).trim().toLowerCase();
      const warm = findWarmSupersetEntry(kw);
      if (warm) {
        return buildProcessRows(warm.items, kw, ctx);
      }
    }

    return [];
  },

  canRunAsync(query, ctx) {
    const trimmed = query.trimStart();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    const { overviewEnabled, overviewAlias, processEnabled, processAlias } =
      getAliases(ctx);

    if (
      overviewEnabled &&
      overviewAlias &&
      (lower === overviewAlias || lower.startsWith(`${overviewAlias} `))
    ) {
      return true;
    }

    if (
      processEnabled &&
      processAlias &&
      (lower === processAlias || lower.startsWith(`${processAlias} `))
    ) {
      const kw = trimmed.slice(processAlias.length).trim().toLowerCase();
      return findWarmSupersetEntry(kw) === null;
    }

    return false;
  },

  async queryItemsAsync(query, signal, ctx) {
    const trimmed = query.trimStart();
    const lower = trimmed.toLowerCase();
    const { overviewEnabled, overviewAlias, processEnabled, processAlias } =
      getAliases(ctx);

    if (
      overviewEnabled &&
      overviewAlias &&
      (lower === overviewAlias || lower.startsWith(`${overviewAlias} `))
    ) {
      let raw: unknown;
      try {
        raw = await ctx.invokeNative<unknown>("argus_mcp_call", {
          toolName: "get_overview",
          arguments: {},
        });
      } catch (err) {
        if (signal.aborted) return [];
        const msg = err instanceof Error ? err.message : String(err);
        return buildArgusErrorRows(msg, ctx);
      }
      if (signal.aborted) return [];
      return formatOverviewRows(raw, ctx);
    }

    if (
      processEnabled &&
      processAlias &&
      (lower === processAlias || lower.startsWith(`${processAlias} `))
    ) {
      const kwRaw = trimmed.slice(processAlias.length).trim();
      const kw = kwRaw.toLowerCase();
      const warm = findWarmSupersetEntry(kw);
      if (warm) {
        return buildProcessRows(warm.items, kw, ctx);
      }

      const isPidQuery = Boolean(kw) && isPureDigits(kw);
      const args: Record<string, unknown> = !kw
        ? { limit: PROC_EMPTY_LIMIT, sortBy: "cpu" }
        : isPidQuery
        ? { limit: PROC_PID_LIMIT, sortBy: "memory" }
        : { nameContains: kwRaw, limit: PROC_SEARCH_LIMIT, sortBy: "memory" };

      let raw: unknown;
      try {
        raw = await ctx.invokeNative<unknown>("argus_mcp_call", {
          toolName: "list_processes",
          arguments: args,
        });
      } catch (err) {
        if (signal.aborted) return [];
        const msg = err instanceof Error ? err.message : String(err);
        return buildArgusErrorRows(msg, ctx);
      }
      if (signal.aborted) return [];

      const { items, truncated } = extractProcessesPayload(raw);

      if (isPidQuery && !items.some((p) => p.pid === kw)) {
        try {
          const singleRaw = await ctx.invokeNative<unknown>("argus_mcp_call", {
            toolName: "get_process",
            arguments: { pid: Number(kw) },
          });
          if (signal.aborted) return [];
          const single = parseSingleProcess(unwrapMcpPayload(singleRaw));
          if (single) {
            items.unshift(single);
          }
        } catch {
          // Ignore get_process miss and fall back to list matches
        }
      }

      setProcCache(kw, items, truncated);
      return buildProcessRows(items, kw, ctx);
    }

    return [];
  },

  async executeCommand(commandId, arg, ctx) {
    const { overviewAlias, processAlias } = getAliases(ctx);
    await ctx.showLauncher();
    if (commandId === "bridge-argus.overview") {
      ctx.prefillQuery(overviewAlias);
      return;
    }
    if (commandId === "bridge-argus.process") {
      ctx.prefillQuery(
        arg.trim() ? `${processAlias} ${arg.trim()}` : `${processAlias} `
      );
    }
  },
};
