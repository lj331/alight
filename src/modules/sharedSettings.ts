import type { DefaultInputMethod, SettingsFieldSchema } from "../core/types";

export const DEFAULT_INPUT_METHOD_OPTIONS: Array<{
  label: string;
  value: DefaultInputMethod;
}> = [
  { label: "英文", value: "en" },
  { label: "中文", value: "zh" },
  { label: "关闭", value: "off" },
];

export const DEFAULT_INPUT_METHOD_LABEL: Record<DefaultInputMethod, string> = {
  en: "英文",
  zh: "中文",
  off: "关闭",
};

export function normalizeDefaultInputMethod(value?: string): DefaultInputMethod {
  if (value === "zh" || value === "off") return value;
  return "en";
}

export const FILE_SEARCH_ENGINE_OPTIONS: Array<{
  label: string;
  value: "tools3000" | "arke";
}> = [
  { label: "Tools3000 全盘索引（默认）", value: "tools3000" },
  { label: "Arke 计算机索引", value: "arke" },
];

export const FILE_SEARCH_ENGINE_FIELD: SettingsFieldSchema = {
  key: "fileSearchEngine",
  label: "文件搜索默认引擎",
  description:
    "当 Tools3000 与 Arke 共用搜索别名（默认 f）时，优先使用的搜索引擎；改为不同别名后可同时使用",
  type: "select",
  defaultValue: "tools3000",
  options: FILE_SEARCH_ENGINE_OPTIONS,
};

export function createBridgeBinaryPathField(
  displayName: string
): SettingsFieldSchema {
  return {
    key: "binaryPath",
    label: `${displayName} 程序路径`,
    description: `留空将自动查找本机安装的 ${displayName}`,
    type: "text",
    defaultValue: "",
    placeholder: "留空自动查找，或填入完整路径",
  };
}

export const RUN_SHELL_LABEL: Record<string, string> = {
  powershell: "PowerShell",
  cmd: "CMD",
  wt: "Windows Terminal",
};

export const RUN_SHELL_OPTIONS: Array<{
  label: string;
  value: "powershell" | "cmd" | "wt";
}> = [
  { label: "PowerShell", value: "powershell" },
  { label: "CMD", value: "cmd" },
  { label: "Windows Terminal", value: "wt" },
];

export const RUN_MODE_LABEL: Record<string, string> = {
  output: "内嵌输出",
  terminal: "独立终端",
  admin: "管理员运行",
};

export const RUN_MODE_OPTIONS: Array<{
  label: string;
  value: "output" | "terminal" | "admin";
}> = [
  { label: "内嵌输出", value: "output" },
  { label: "独立终端", value: "terminal" },
  { label: "管理员运行", value: "admin" },
];

export const RUN_DEFAULT_MODE_OPTIONS: Array<{
  label: string;
  value: "output" | "terminal";
}> = [
  { label: "内嵌输出", value: "output" },
  { label: "独立终端", value: "terminal" },
];

export const SCRIPT_MODE_LABEL: Record<string, string> = {
  output: "内嵌输出",
  terminal: "独立终端",
  silent: "静默运行",
};
