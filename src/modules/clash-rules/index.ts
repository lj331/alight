import type {
  ClashMutationResult,
  ClashRuntimeStatus,
  ClashToggleResult,
  LauncherModule,
  ModuleContext,
  ResultRowModel,
} from "../../core/types";

export interface ParsedQuickRule {
  ruleType: "DOMAIN-SUFFIX" | "DOMAIN" | "DOMAIN-KEYWORD" | "IP-CIDR" | "PROCESS-NAME" | "PROCESS-PATH";
  target: string;
  explicitProxy?: string;
}

const DEFAULT_OUTBOUND_CHOICES = ["DIRECT", "REJECT"];

function isIpv4(s: string): boolean {
  const parts = s.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

export function parseQuickRuleInput(raw: string): ParsedQuickRule | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tokens = trimmed.split(/\s+/);
  let targetRaw = tokens[0].replace(/^["']|["']$/g, "");
  const explicitProxy = tokens.slice(1).join(" ").trim() || undefined;

  if (!targetRaw) return null;

  if (/\.exe$/i.test(targetRaw)) {
    const isPath = targetRaw.includes("\\") || targetRaw.includes("/");
    return {
      ruleType: isPath ? "PROCESS-PATH" : "PROCESS-NAME",
      target: targetRaw,
      explicitProxy,
    };
  }

  targetRaw = targetRaw.replace(/^[a-zA-Z]+:\/\//, "");
  targetRaw = targetRaw.split(/[/?#]/)[0] || "";
  if (targetRaw.includes("@")) {
    targetRaw = targetRaw.slice(targetRaw.lastIndexOf("@") + 1);
  }
  if (!targetRaw.startsWith("[")) {
    const colonIdx = targetRaw.lastIndexOf(":");
    if (colonIdx > 0 && /^\d+$/.test(targetRaw.slice(colonIdx + 1))) {
      targetRaw = targetRaw.slice(0, colonIdx);
    }
  }
  targetRaw = targetRaw.replace(/\.+$/, "").trim();
  if (!targetRaw) return null;

  const slashIdx = targetRaw.indexOf("/");
  if (slashIdx > 0) {
    const ipPart = targetRaw.slice(0, slashIdx);
    const maskPart = targetRaw.slice(slashIdx + 1);
    if (isIpv4(ipPart) && /^\d{1,2}$/.test(maskPart) && Number(maskPart) <= 32) {
      return { ruleType: "IP-CIDR", target: targetRaw, explicitProxy };
    }
  }
  if (isIpv4(targetRaw)) {
    return { ruleType: "IP-CIDR", target: `${targetRaw}/32`, explicitProxy };
  }

  return {
    ruleType: "DOMAIN-SUFFIX",
    target: targetRaw.toLowerCase(),
    explicitProxy,
  };
}

async function runQuickAddRule(
  ctx: ModuleContext,
  parsed: ParsedQuickRule,
  proxy: string
): Promise<void> {
  const autoReload = ctx.getConfig<boolean>("autoReloadCore", true) !== false;
  await ctx.hideLauncher();
  try {
    const res = await ctx.invokeNative<ClashMutationResult>("clash_add_rule", {
      ruleType: parsed.ruleType,
      target: parsed.target,
      proxy,
      autoReload,
    });
    ctx.showToast(res.message, res.needsManualRestart || !res.ok, res.needsManualRestart ? 5200 : 3000);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.showToast(`写入 Clash 规则失败：${msg}`, true, 4800);
  }
}

async function runToggleProxy(ctx: ModuleContext): Promise<void> {
  await ctx.hideLauncher();
  try {
    const res = await ctx.invokeNative<ClashToggleResult>("clash_toggle_proxy");
    ctx.showToast(res.message, !res.ok, res.ok ? 2800 : 4200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.showToast(`切换 Clash 代理失败：${msg}`, true, 4200);
  }
}

async function runToggleSysProxy(ctx: ModuleContext): Promise<void> {
  await ctx.hideLauncher();
  try {
    const status = await ctx.invokeNative<ClashRuntimeStatus>(
      "clash_get_runtime_status"
    );
    const res = await ctx.invokeNative<ClashToggleResult>("clash_set_sysproxy", {
      enable: !status.sysProxyEnabled,
    });
    ctx.showToast(res.message, !res.ok, res.ok ? 2800 : 4200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.showToast(`切换系统代理失败：${msg}`, true, 4200);
  }
}

async function runToggleTun(ctx: ModuleContext): Promise<void> {
  await ctx.hideLauncher();
  try {
    const status = await ctx.invokeNative<ClashRuntimeStatus>(
      "clash_get_runtime_status"
    );
    const res = await ctx.invokeNative<ClashToggleResult>("clash_set_tun", {
      enable: !status.tunEnabled,
    });
    ctx.showToast(res.message, !res.ok, res.ok ? 2800 : 4200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.showToast(`切换 TUN 模式失败：${msg}`, true, 4200);
  }
}

function openClashPanel(ctx: ModuleContext, initialTarget?: string): void {
  ctx.openSubView({
    view: "clash-rules",
    title: "Clash 代理与规则",
    payload: initialTarget ? { initialTarget } : undefined,
  });
}

export const clashRulesModule: LauncherModule = {
  manifest: {
    id: "mod-clash-rules",
    name: "Clash 代理与规则",
    description:
      "一键开关代理（联动系统代理与 TUN）、多客户端适配（Clash Party / Verge Rev / Nyanpasu / FlClash）与分流规则",
    group: "builtin",
    icon: "mod-clash-rules",
    accent: "#60a5fa",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-clash-rules.toggle",
        title: "Clash 代理 · 一键总开关",
        subtitle: "按策略一键开启或关闭代理（联动系统代理与 TUN 模式）",
        icon: "mod-clash-rules",
        defaultEnabled: true,
        defaultAlias: "proxy",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "mod-clash-rules.sysproxy",
        title: "Clash 代理 · 切换系统代理",
        subtitle: "单独开启或关闭 Windows 系统代理",
        icon: "mod-clash-rules",
        defaultEnabled: true,
        defaultAlias: "sysproxy",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "mod-clash-rules.tun",
        title: "Clash 代理 · 切换 TUN 模式",
        subtitle: "单独开启或关闭虚拟网卡（TUN）模式",
        icon: "mod-clash-rules",
        defaultEnabled: true,
        defaultAlias: "tun",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "mod-clash-rules.add",
        title: "Clash 规则 · 快速写入",
        subtitle: "输入 rule <域名/网址/程序名> [策略组] 一键添加并立即生效",
        icon: "mod-clash-rules",
        defaultEnabled: true,
        defaultAlias: "rule",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "mod-clash-rules.manage",
        title: "Clash 规则 · 管理面板",
        subtitle: "控制代理总开关、切换系统代理/TUN，并管理分流规则",
        icon: "mod-clash-rules",
        defaultEnabled: true,
        defaultAlias: "clash",
        hotkeyScope: "global",
        defaultHotkey: "",
        opensSubView: true,
      },
    ],
    settingsSchema: [
      {
        key: "clientType",
        label: "Clash 客户端类型",
        description: "自动探测运行中或已安装的 Clash 客户端，也可手动指定",
        type: "select",
        defaultValue: "auto",
        options: [
          { label: "自动探测", value: "auto" },
          { label: "Clash Party", value: "clash-party" },
          { label: "Clash Verge Rev", value: "clash-verge-rev" },
          { label: "Clash Nyanpasu", value: "clash-nyanpasu" },
          { label: "FlClash", value: "flclash" },
          { label: "通用 Mihomo 控制器", value: "generic" },
        ],
      },
      {
        key: "toggleStrategy",
        label: "总开关控制策略",
        description: "触发一键总开关时联动切换系统代理或 TUN 模式",
        type: "select",
        defaultValue: "remember",
        options: [
          { label: "智能记忆关闭前模式", value: "remember" },
          { label: "仅系统代理", value: "sysproxy" },
          { label: "仅 TUN 模式", value: "tun" },
          { label: "系统代理 + TUN 双开", value: "both" },
        ],
      },
      {
        key: "controllerUrl",
        label: "控制器地址",
        description: "外部控制器 HTTP 地址（如 http://127.0.0.1:9090），留空自动探测",
        type: "text",
        defaultValue: "",
        placeholder: "留空自动探测",
      },
      {
        key: "controllerSecret",
        label: "控制器密钥",
        description: "外部控制器鉴权密钥，可选",
        type: "text",
        defaultValue: "",
        placeholder: "可选，无密钥留空即可",
      },
      {
        key: "clientExePath",
        label: "客户端程序路径",
        description: "用于启动 Clash 客户端的程序路径，留空自动探测",
        type: "text",
        defaultValue: "",
        placeholder: "留空自动探测，或填入完整路径",
      },
      {
        key: "overridePath",
        label: "规则文件路径",
        description: "留空将自动查找 Clash 客户端默认配置中的规则文件",
        type: "text",
        defaultValue: "",
        placeholder: "留空自动查找，或填入完整路径",
      },
      {
        key: "defaultProxy",
        label: "默认出口策略组",
        description: "输入 rule <目标> 时置顶显示的默认出口名称",
        type: "text",
        defaultValue: "DIRECT",
        placeholder: "例如 Proxy 或 DIRECT",
      },
      {
        key: "autoReloadCore",
        label: "添加规则后自动刷新生效",
        description: "添加或修改规则后自动通知 Clash 客户端重新加载配置",
        type: "toggle",
        defaultValue: true,
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();

    const addAlias = (
      ctx.getCommandAlias("mod-clash-rules.add", "rule") || "rule"
    ).toLowerCase();
    const manageAlias = (
      ctx.getCommandAlias("mod-clash-rules.manage", "clash") || "clash"
    ).toLowerCase();
    const toggleAlias = (
      ctx.getCommandAlias("mod-clash-rules.toggle", "proxy") || "proxy"
    ).toLowerCase();
    const sysproxyAlias = (
      ctx.getCommandAlias("mod-clash-rules.sysproxy", "sysproxy") || "sysproxy"
    ).toLowerCase();
    const tunAlias = (
      ctx.getCommandAlias("mod-clash-rules.tun", "tun") || "tun"
    ).toLowerCase();
    const defaultProxy =
      String(ctx.getConfig("defaultProxy", "DIRECT") || "DIRECT").trim() ||
      "DIRECT";

    if (lower !== addAlias && !lower.startsWith(`${addAlias} `)) {
      const quickRows: ResultRowModel[] = [];

      if (
        ctx.isCommandEnabled("mod-clash-rules.toggle") &&
        (lower === toggleAlias ||
          lower === "开关代理" ||
          lower === "代理开关" ||
          lower === "代理总开关")
      ) {
        quickRows.push({
          id: "mod-clash-rules.toggle.run",
          moduleId: "mod-clash-rules",
          commandId: "mod-clash-rules.toggle",
          title: "Clash 代理 · 一键总开关",
          subtitle: "按策略一键开启或关闭代理（联动系统代理与 TUN 模式）",
          score: 960,
          icon: "mod-clash-rules",
          tagText: "代理控制",
          badgeText: toggleAlias,
          badgeColor: "#60a5fa",
          hotkey: ctx.getHotkey("mod-clash-rules.toggle"),
          primaryActionLabel: "切换代理",
          onPrimaryAction: () => runToggleProxy(ctx),
        });
      }

      if (
        ctx.isCommandEnabled("mod-clash-rules.sysproxy") &&
        (lower === sysproxyAlias || lower === "系统代理")
      ) {
        quickRows.push({
          id: "mod-clash-rules.sysproxy.run",
          moduleId: "mod-clash-rules",
          commandId: "mod-clash-rules.sysproxy",
          title: "Clash 代理 · 切换系统代理",
          subtitle: "开启或关闭 Windows 系统代理",
          score: 955,
          icon: "mod-clash-rules",
          tagText: "代理控制",
          badgeText: sysproxyAlias,
          badgeColor: "#38bdf8",
          hotkey: ctx.getHotkey("mod-clash-rules.sysproxy"),
          primaryActionLabel: "切换开关",
          onPrimaryAction: () => runToggleSysProxy(ctx),
        });
      }

      if (
        ctx.isCommandEnabled("mod-clash-rules.tun") &&
        (lower === tunAlias || lower === "tun" || lower === "tun模式")
      ) {
        quickRows.push({
          id: "mod-clash-rules.tun.run",
          moduleId: "mod-clash-rules",
          commandId: "mod-clash-rules.tun",
          title: "Clash 代理 · 切换 TUN 模式",
          subtitle: "开启或关闭虚拟网卡（TUN）模式",
          score: 950,
          icon: "mod-clash-rules",
          tagText: "代理控制",
          badgeText: tunAlias,
          badgeColor: "#34d399",
          hotkey: ctx.getHotkey("mod-clash-rules.tun"),
          primaryActionLabel: "切换开关",
          onPrimaryAction: () => runToggleTun(ctx),
        });
      }

      if (
        ctx.isCommandEnabled("mod-clash-rules.manage") &&
        (lower === manageAlias ||
          lower === "代理规则" ||
          lower === "分流规则" ||
          lower === "clash规则")
      ) {
        quickRows.push({
          id: "mod-clash-rules.manage.open",
          moduleId: "mod-clash-rules",
          commandId: "mod-clash-rules.manage",
          title: "Clash 规则 · 管理面板",
          subtitle: "控制代理总开关、切换系统代理/TUN，并管理分流规则",
          score: 940,
          icon: "mod-clash-rules",
          tagText: "代理与规则",
          badgeText: manageAlias,
          badgeColor: "#60a5fa",
          hotkey: ctx.getHotkey("mod-clash-rules.manage"),
          primaryActionLabel: "打开面板",
          onPrimaryAction: () => openClashPanel(ctx),
        });
      }

      if (quickRows.length > 0) {
        return quickRows;
      }
    }

    if (!ctx.isCommandEnabled("mod-clash-rules.add")) return [];

    if (lower === addAlias) {
      return [
        {
          id: "mod-clash-rules.add.hint",
          moduleId: "mod-clash-rules",
          commandId: "mod-clash-rules.add",
          title: "Clash 规则 · 快速写入",
          subtitle: `输入 ${addAlias} <网址/域名/IP/程序.exe> [策略组]，回车添加并立即生效`,
          score: 930,
          icon: "mod-clash-rules",
          tagText: "分流规则",
          badgeText: addAlias,
          badgeColor: "#60a5fa",
          primaryActionLabel: "打开面板",
          onPrimaryAction: () => openClashPanel(ctx),
          onTabComplete: () => ctx.prefillQuery(`${addAlias} `),
        },
      ];
    }

    if (!lower.startsWith(`${addAlias} `)) return [];

    const rawRest = query.trimStart().slice(addAlias.length);
    if (/['",\r\n]/.test(rawRest)) {
      return [
        {
          id: "mod-clash-rules.add.invalid",
          moduleId: "mod-clash-rules",
          commandId: "mod-clash-rules.add",
          title: "规则包含非法字符，已禁用写入",
          subtitle: "域名、目标或出口名不能包含逗号（,）、引号（' / \"）或换行符",
          score: 980,
          icon: "cmd-warning",
          tagText: "分流规则",
          badgeText: "非法输入",
          badgeColor: "#f87171",
          primaryActionLabel: "无法写入",
          onPrimaryAction: () => {
            ctx.showToast(
              "规则输入包含非法字符（引号、逗号或换行），请修正后再试",
              true
            );
          },
        },
      ];
    }

    const rest = rawRest.trim();
    const parsed = parseQuickRuleInput(rest);
    if (!parsed) return [];

    const rows: ResultRowModel[] = [];

    if (parsed.explicitProxy) {
      rows.push({
        id: `mod-clash-rules.direct.${parsed.target}.${parsed.explicitProxy}`,
        moduleId: "mod-clash-rules",
        commandId: "mod-clash-rules.add",
        title: `写入规则：${parsed.target} → ${parsed.explicitProxy}`,
        subtitle: `${parsed.ruleType},${parsed.target},${parsed.explicitProxy}（保存并自动刷新生效）`,
        score: 980,
        icon: "mod-clash-rules",
        tagText: "分流规则",
        badgeText: parsed.ruleType,
        badgeColor: "#60a5fa",
        primaryActionLabel: "写入并生效",
        onPrimaryAction: () => runQuickAddRule(ctx, parsed, parsed.explicitProxy!),
      });
      return rows;
    }

    const targets = [defaultProxy, ...DEFAULT_OUTBOUND_CHOICES].filter(
      (v, i, arr) => Boolean(v) && arr.indexOf(v) === i
    );
    targets.slice(0, 7).forEach((proxy, idx) => {
      rows.push({
        id: `mod-clash-rules.opt.${parsed.target}.${proxy}`,
        moduleId: "mod-clash-rules",
        commandId: "mod-clash-rules.add",
        title: `${parsed.target} → ${proxy}`,
        subtitle: `添加规则 ${parsed.ruleType},${parsed.target},${proxy} 并立即刷新生效`,
        score: 960 - idx * 5,
        icon: "mod-clash-rules",
        tagText: "分流规则",
        badgeText: parsed.ruleType,
        badgeColor: proxy === "DIRECT" ? "#34d399" : proxy === "REJECT" ? "#f87171" : "#60a5fa",
        primaryActionLabel: "写入",
        onPrimaryAction: () => runQuickAddRule(ctx, parsed, proxy),
      });
    });

    rows.push({
      id: "mod-clash-rules.opt.panel",
      moduleId: "mod-clash-rules",
      commandId: "mod-clash-rules.manage",
      title: "在规则管理面板中精细编辑",
      subtitle: "自定义匹配方式，或从当前运行的程序中选择",
      score: 880,
      icon: "mod-clash-rules",
      tagText: "分流规则",
      badgeText: manageAlias,
      badgeColor: "#60a5fa",
      primaryActionLabel: "打开面板",
      onPrimaryAction: () => openClashPanel(ctx, parsed.target),
    });

    return rows;
  },

  executeCommand(commandId, arg, ctx) {
    if (commandId === "mod-clash-rules.toggle") {
      return runToggleProxy(ctx);
    }
    if (commandId === "mod-clash-rules.sysproxy") {
      return runToggleSysProxy(ctx);
    }
    if (commandId === "mod-clash-rules.tun") {
      return runToggleTun(ctx);
    }
    if (commandId === "mod-clash-rules.manage") {
      openClashPanel(ctx);
      return;
    }
    if (/['",\r\n]/.test(arg)) {
      ctx.showToast("规则输入包含非法字符（引号、逗号或换行）", true);
      return;
    }
    const parsed = parseQuickRuleInput(arg);
    if (parsed && parsed.explicitProxy) {
      return runQuickAddRule(ctx, parsed, parsed.explicitProxy);
    }
    openClashPanel(ctx, arg.trim() || undefined);
  },
};
