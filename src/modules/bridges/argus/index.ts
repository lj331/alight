import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
} from "../../../core/types";
import { createBridgeBinaryPathField } from "../../sharedSettings";

interface ArgusProcessItem {
  name: string;
  pid: string;
  cpu?: string;
  memory?: string;
}

const PROC_CACHE_TTL_MS = 5000;
let cachedProcSnapshot: ArgusProcessItem[] | null = null;
let cachedProcAt = 0;

export function clearArgusProcCache(): void {
  cachedProcSnapshot = null;
  cachedProcAt = 0;
}

function isProcCacheWarm(): boolean {
  return (
    cachedProcSnapshot !== null &&
    Date.now() - cachedProcAt < PROC_CACHE_TTL_MS
  );
}

function buildProcessRows(
  snapshot: ArgusProcessItem[],
  kw: string,
  ctx: ModuleContext
): ResultRowModel[] {
  const bridgeIcon = ctx.getBridgeIcon("bridge-argus");
  const filtered = kw
    ? snapshot.filter(
        (p) =>
          p.name.toLowerCase().includes(kw) || p.pid.toLowerCase().includes(kw)
      )
    : snapshot;

  return filtered.map(
    (proc, idx): ResultRowModel => ({
      id: `argus:proc:${proc.pid}:${idx}`,
      moduleId: "bridge-argus",
      commandId: "bridge-argus.process",
      title: `${proc.name} (PID ${proc.pid})`,
      subtitle:
        [proc.cpu, proc.memory].filter(Boolean).join(" · ") ||
        `进程 PID：${proc.pid}`,
      score: 1000 - idx,
      icon: "cmd-proc",
      iconDataUrl: bridgeIcon,
      tagText: "进程",
      primaryActionLabel: "打开",
      shiftActionLabel: "复制 PID",
      onPrimaryAction: async () => {
        await ctx.hideLauncher();
        try {
          await ctx.invokeNative("open_argus_ui");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.log("error", `唤起 Argus 失败：${msg}`);
          ctx.showToast(`唤起 Argus 失败：${msg}`, true);
        }
      },
      onShiftAction: async () => {
        await ctx.copyAndHide(proc.pid, `已复制 PID：${proc.pid}`);
      },
    })
  );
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
      onPrimaryAction: async () => {
        await ctx.hideLauncher();
        try {
          await ctx.invokeNative("open_argus_ui");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.log("error", `唤起 Argus 失败：${msg}`);
          ctx.showToast(`唤起 Argus 失败：${msg}`, true);
        }
      },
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
  const openArgus = async () => {
    await ctx.hideLauncher();
    try {
      await ctx.invokeNative("open_argus_ui");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `唤起 Argus 失败：${msg}`);
      ctx.showToast(`唤起 Argus 失败：${msg}`, true);
    }
  };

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

  const cpuVal =
    obj.cpuPercent ?? obj.cpu_percent ?? obj.cpuUsage ?? obj.cpu ?? undefined;
  const memVal =
    obj.memoryPercent ??
    obj.memory_percent ??
    obj.memPercent ??
    obj.memoryUsage ??
    obj.ram ??
    undefined;
  const memUsed =
    obj.memoryUsedGb ?? obj.memory_used_gb ?? obj.usedMemory ?? undefined;
  const memTotal =
    obj.memoryTotalGb ?? obj.memory_total_gb ?? obj.totalMemory ?? undefined;
  const procCount =
    obj.processCount ?? obj.process_count ?? obj.processes ?? undefined;

  const cpuStr =
    typeof cpuVal === "number"
      ? `CPU ${cpuVal.toFixed(1)}%`
      : typeof cpuVal === "string"
      ? `CPU ${cpuVal}`
      : "CPU 运行中";

  const memStr =
    typeof memUsed === "number" && typeof memTotal === "number"
      ? `内存 ${memUsed.toFixed(1)} / ${memTotal.toFixed(1)} GB`
      : typeof memVal === "number"
      ? `内存 ${memVal.toFixed(1)}%`
      : typeof memVal === "string"
      ? `内存 ${memVal}`
      : "";

  const procStr =
    typeof procCount === "number" || typeof procCount === "string"
      ? `进程数 ${procCount}`
      : "";

  const summaryParts = [cpuStr, memStr, procStr].filter(Boolean);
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

function extractProcesses(raw: unknown): ArgusProcessItem[] {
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

  const out: ArgusProcessItem[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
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
    if (!name && !pid) continue;

    const cpuRaw = rec.cpuPercent ?? rec.cpu_percent ?? rec.cpu;
    const cpu =
      typeof cpuRaw === "number"
        ? `CPU ${cpuRaw.toFixed(1)}%`
        : typeof cpuRaw === "string"
        ? `CPU ${cpuRaw}`
        : undefined;

    const memRaw =
      rec.memoryMb ?? rec.memory_mb ?? rec.memMb ?? rec.memory ?? rec.ram;
    const memory =
      typeof memRaw === "number"
        ? `内存 ${memRaw.toFixed(1)} MB`
        : typeof memRaw === "string"
        ? `内存 ${memRaw}`
        : undefined;

    out.push({ name: name || `PID ${pid}`, pid, cpu, memory });
  }
  return out;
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
        subtitle: "查询进程名与 PID，支持快速复制 PID 或打开 Argus",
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
      (lower === processAlias || lower.startsWith(`${processAlias} `)) &&
      isProcCacheWarm() &&
      cachedProcSnapshot
    ) {
      const kw = trimmed.slice(processAlias.length).trim().toLowerCase();
      return buildProcessRows(cachedProcSnapshot, kw, ctx);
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
      return !isProcCacheWarm();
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
      const kw = trimmed.slice(processAlias.length).trim().toLowerCase();
      if (isProcCacheWarm() && cachedProcSnapshot) {
        return buildProcessRows(cachedProcSnapshot, kw, ctx);
      }

      let raw: unknown;
      try {
        raw = await ctx.invokeNative<unknown>("argus_mcp_call", {
          toolName: "list_processes",
          arguments: { limit: 150 },
        });
      } catch (err) {
        if (signal.aborted) return [];
        const msg = err instanceof Error ? err.message : String(err);
        return buildArgusErrorRows(msg, ctx);
      }
      if (signal.aborted) return [];

      const procs = extractProcesses(raw);
      cachedProcSnapshot = procs;
      cachedProcAt = Date.now();
      return buildProcessRows(procs, kw, ctx);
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
