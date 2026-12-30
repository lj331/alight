import type { LauncherModule, ModuleContext, ResultRowModel } from "../../core/types";

export interface BluetoothDeviceEntry {
  address: string;
  addressU64: number;
  name: string;
  connected: boolean;
  isAudio: boolean;
  category: "headset" | "audio" | "peripheral" | "phone" | "other" | string;
  battery?: number | null;
}

export interface BluetoothToggleResult {
  ok: boolean;
  connected: boolean;
  message: string;
  openedSettingsFallback?: boolean;
}

const BT_PREFIXES = ["蓝牙：", "蓝牙:", "bt:"];
const BT_EXACT_SHORT = new Set(["bt", "蓝牙", "耳机", "音箱", "音响"]);
const BT_LONG_KEYWORDS = [
  "bluetooth",
  "headset",
  "headphone",
  "earbuds",
  "lanya",
  "erji",
];
const BT_ALL_KEYWORDS = [...BT_EXACT_SHORT, ...BT_LONG_KEYWORDS];

export function normalizeMacCompact(address: string): string {
  return address.replace(/[^a-fA-F0-9]/g, "").toLowerCase();
}

export function btDeviceCommandId(address: string): string {
  return `mod-bluetooth.dev_${normalizeMacCompact(address)}`;
}

let cachedDevices: BluetoothDeviceEntry[] = [];

export function setBluetoothCacheForTest(devices: BluetoothDeviceEntry[]): void {
  cachedDevices = devices.slice();
}

function getEffectiveBtAlias(ctx?: ModuleContext): string {
  return ctx?.getCommandAlias("mod-bluetooth.list").trim().toLowerCase() || "";
}

function getDefaultDeviceMac(ctx?: ModuleContext): string {
  return normalizeMacCompact(ctx?.getConfig<string>("defaultDeviceAddress", "") ?? "");
}

function isDeviceAliasMatch(
  rawLower: string,
  devices: BluetoothDeviceEntry[],
  ctx?: ModuleContext
): boolean {
  if (!ctx || !rawLower) return false;
  return devices.some((d) => {
    const cmdId = btDeviceCommandId(d.address);
    if (!ctx.isCommandEnabled(cmdId)) return false;
    const alias = ctx.getCommandAlias(cmdId).trim().toLowerCase();
    return Boolean(alias) && alias === rawLower;
  });
}

function parseBluetoothQuery(
  raw: string,
  customAlias?: string
): { isPrefix: boolean; rest: string } {
  const trimmed = raw.trimStart();
  const lower = trimmed.toLowerCase();
  for (const prefix of BT_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return { isPrefix: true, rest: trimmed.slice(prefix.length).trim() };
    }
  }
  if (customAlias && customAlias !== "bt") {
    if (lower === customAlias) return { isPrefix: true, rest: "" };
    if (lower.startsWith(`${customAlias}:`) || lower.startsWith(`${customAlias}：`) || lower.startsWith(`${customAlias} `)) {
      return { isPrefix: true, rest: trimmed.slice(customAlias.length + 1).trim() };
    }
  }
  return { isPrefix: false, rest: trimmed.trim() };
}

function isBluetoothTrigger(
  raw: string,
  customAlias?: string,
  ctx?: ModuleContext
): boolean {
  const { isPrefix, rest } = parseBluetoothQuery(raw, customAlias);
  if (isPrefix) return true;
  const q = rest.toLowerCase();
  if (!q) return false;
  if (isDeviceAliasMatch(q, cachedDevices, ctx)) return true;
  if (BT_EXACT_SHORT.has(q)) return true;
  if (
    BT_LONG_KEYWORDS.some(
      (kw) => kw === q || (q.length >= 4 && kw.startsWith(q))
    )
  ) {
    return true;
  }
  if (q.length >= 2) {
    return cachedDevices.some((d) => d.name.toLowerCase().includes(q));
  }
  return false;
}

function formatDeviceSubtitle(
  device: BluetoothDeviceEntry,
  isDefault: boolean
): string {
  const status = device.connected ? "已连接" : "未连接";
  const base =
    typeof device.battery === "number" && device.battery >= 0 && device.battery <= 100
      ? `${status} · 电量 ${device.battery}%`
      : status;
  return isDefault ? `默认设备 · ${base}` : base;
}

function deviceTag(device: BluetoothDeviceEntry): string {
  if (device.connected) return "已连蓝牙";
  if (device.category === "headset" || device.category === "audio") return "蓝牙耳机";
  return "蓝牙设备";
}

function updateCachedConnection(addressU64: number, connected: boolean): void {
  cachedDevices = cachedDevices.map((d) =>
    d.addressU64 === addressU64 ? { ...d, connected } : d
  );
}

function orderWithDefaultFirst(
  devices: BluetoothDeviceEntry[],
  defaultMac: string
): BluetoothDeviceEntry[] {
  if (!defaultMac) return devices;
  const idx = devices.findIndex((d) => normalizeMacCompact(d.address) === defaultMac);
  if (idx <= 0) return devices;
  return [devices[idx], ...devices.slice(0, idx), ...devices.slice(idx + 1)];
}

async function performToggleDevice(
  device: BluetoothDeviceEntry,
  ctx: ModuleContext
): Promise<void> {
  const nextConnect = !device.connected;
  try {
    const res = await ctx.invokeNative<BluetoothToggleResult>(
      "toggle_bluetooth_device",
      {
        addressU64: device.addressU64,
        name: device.name,
        connect: nextConnect,
      }
    );
    if (res && typeof res.connected === "boolean" && !res.openedSettingsFallback) {
      updateCachedConnection(device.addressU64, res.connected);
    }
    const msg =
      res?.message ||
      (nextConnect ? `已连接 ${device.name}` : `已断开 ${device.name}`);
    ctx.showHud(msg, res?.ok === false ? "warn" : "success");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("error", `切换蓝牙设备失败（${device.name}）：${msg}`);
    ctx.showHud(`蓝牙操作失败：${msg}`, "warn");
  }
}

function deviceToRow(
  device: BluetoothDeviceEntry,
  score: number,
  ctx: ModuleContext,
  isDefault: boolean
): ResultRowModel {
  const cmdId = btDeviceCommandId(device.address);
  const hotkey = ctx.getHotkey(cmdId);
  const isAudioIcon = device.category === "headset" || device.category === "audio";

  return {
    id: `bt:${device.address}`,
    moduleId: "mod-bluetooth",
    commandId: cmdId,
    title: device.name,
    subtitle: formatDeviceSubtitle(device, isDefault),
    score,
    icon: isAudioIcon ? "cmd-headset" : "cmd-bluetooth",
    badgeColor: device.connected ? "#22c55e" : "#38bdf8",
    tagText: deviceTag(device),
    hotkey: hotkey || undefined,
    primaryActionLabel: device.connected ? "断开连接" : "连接设备",
    secondaryActionLabel: "蓝牙设置",
    onPrimaryAction: async () => {
      await ctx.hideLauncher();
      await performToggleDevice(device, ctx);
    },
    onSecondaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_ms_settings", { uri: "ms-settings:bluetooth" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开蓝牙设置失败：${msg}`, "warn");
      }
    },
  };
}

function buildRowsFromDevices(
  devices: BluetoothDeviceEntry[],
  query: string,
  ctx: ModuleContext,
  customAlias?: string
): ResultRowModel[] {
  const defaultMac = getDefaultDeviceMac(ctx);
  const enabledDevices = orderWithDefaultFirst(
    devices.filter((d) => ctx.isCommandEnabled(btDeviceCommandId(d.address))),
    defaultMac
  );
  const { isPrefix, rest } = parseBluetoothQuery(query, customAlias);
  const q = rest.toLowerCase();

  let matched = enabledDevices;
  let exactAliasHit = false;
  if (q && !BT_ALL_KEYWORDS.includes(q)) {
    const byAlias = enabledDevices.filter((d) => {
      const a = ctx.getCommandAlias(btDeviceCommandId(d.address)).trim().toLowerCase();
      return Boolean(a) && a === q;
    });
    if (byAlias.length > 0) {
      matched = byAlias;
      exactAliasHit = true;
    } else {
      const byNameOrAlias = enabledDevices.filter((d) => {
        const a = ctx.getCommandAlias(btDeviceCommandId(d.address)).trim().toLowerCase();
        return d.name.toLowerCase().includes(q) || (Boolean(a) && a.startsWith(q));
      });
      if (byNameOrAlias.length > 0) {
        matched = byNameOrAlias;
      } else {
        return [];
      }
    }
  }

  if (matched.length === 0) {
    if (!isPrefix && !BT_ALL_KEYWORDS.includes(q)) {
      return [];
    }
    return [
      {
        id: "bt:empty",
        moduleId: "mod-bluetooth",
        commandId: "mod-bluetooth.list",
        title: "打开系统蓝牙设置",
        subtitle: "当前未读取到已启用的配对蓝牙设备",
        score: 1080,
        icon: "cmd-bluetooth",
        badgeColor: "#38bdf8",
        tagText: "蓝牙设备",
        isPlaceholder: true,
        primaryActionLabel: "打开设置",
        onPrimaryAction: async () => {
          await ctx.hideLauncher();
          await ctx.invokeNative("open_ms_settings", { uri: "ms-settings:bluetooth" });
        },
      },
    ];
  }

  const baseScore = exactAliasHit ? 1260 : isPrefix ? 1240 : 1140;
  if (isPrefix || matched.length === 1) {
    return matched.map((device, idx) =>
      deviceToRow(
        device,
        baseScore - idx * 2,
        ctx,
        Boolean(defaultMac) && normalizeMacCompact(device.address) === defaultMac
      )
    );
  }

  const primary = deviceToRow(
    matched[0],
    baseScore,
    ctx,
    Boolean(defaultMac) && normalizeMacCompact(matched[0].address) === defaultMac
  );
  primary.children = matched
    .slice(1, 8)
    .map((device, idx) =>
      deviceToRow(
        device,
        baseScore - 10 - idx,
        ctx,
        Boolean(defaultMac) && normalizeMacCompact(device.address) === defaultMac
      )
    );
  return [primary];
}

export const bluetoothModule: LauncherModule = {
  manifest: {
    id: "mod-bluetooth",
    name: "蓝牙快切",
    description: "一键连接或断开已配对蓝牙耳机与设备，支持设置默认设备、独立别名与全局快捷键",
    group: "builtin",
    icon: "mod-bluetooth",
    accent: "#38bdf8",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-bluetooth.list",
        title: "蓝牙设备快速切换",
        subtitle: "输入「蓝牙：」或 bt 快速查看并连接 / 断开蓝牙设备",
        icon: "cmd-bluetooth",
        defaultEnabled: true,
        defaultAlias: "bt",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [],
  },

  async onInit(ctx) {
    try {
      const list = await ctx.invokeNative<BluetoothDeviceEntry[]>(
        "list_bluetooth_devices",
        { refresh: false }
      );
      if (Array.isArray(list)) {
        cachedDevices = list;
      }
    } catch {
      // ignore initial cache read failure
    }
  },

  queryItemsSync(query, ctx) {
    if (!ctx.isCommandEnabled("mod-bluetooth.list")) return [];
    const customAlias = getEffectiveBtAlias(ctx);
    if (!isBluetoothTrigger(query, customAlias, ctx)) return [];
    return buildRowsFromDevices(cachedDevices, query, ctx, customAlias);
  },

  canRunAsync(query, ctx) {
    if (!ctx.isCommandEnabled("mod-bluetooth.list")) return false;
    return isBluetoothTrigger(query, getEffectiveBtAlias(ctx), ctx);
  },

  async queryItemsAsync(query, signal, ctx) {
    if (!ctx.isCommandEnabled("mod-bluetooth.list")) return [];
    const customAlias = getEffectiveBtAlias(ctx);
    if (!isBluetoothTrigger(query, customAlias, ctx) || signal.aborted) return [];
    try {
      const fresh = await ctx.invokeNative<BluetoothDeviceEntry[]>(
        "list_bluetooth_devices",
        { refresh: true }
      );
      if (signal.aborted || !Array.isArray(fresh)) return [];
      cachedDevices = fresh;
      return buildRowsFromDevices(cachedDevices, query, ctx, customAlias);
    } catch {
      return [];
    }
  },

  async executeCommand(commandId, _arg, ctx) {
    if (commandId === "mod-bluetooth.list") {
      await ctx.showLauncher();
      ctx.prefillQuery("蓝牙：");
      return;
    }
    if (commandId.startsWith("mod-bluetooth.dev_")) {
      const mac = normalizeMacCompact(commandId.slice("mod-bluetooth.dev_".length));
      if (!mac) return;
      try {
        const fresh = await ctx.invokeNative<BluetoothDeviceEntry[]>(
          "list_bluetooth_devices",
          { refresh: true }
        );
        if (Array.isArray(fresh)) {
          cachedDevices = fresh;
        }
      } catch {
        // fallback to existing cachedDevices
      }
      const target = cachedDevices.find(
        (d) => normalizeMacCompact(d.address) === mac
      );
      if (!target) {
        ctx.showHud("未找到对应的已配对蓝牙设备", "warn");
        return;
      }
      await performToggleDevice(target, ctx);
    }
  },
};
