export interface BridgeGuideCommand {
  trigger: string;
  title: string;
  detail: string;
}

export interface BridgeGuideIntegration {
  area: string;
  detail: string;
}

export interface BridgeUsageGuide {
  summary: string;
  commands: BridgeGuideCommand[];
  integrations: BridgeGuideIntegration[];
  tips: string[];
}

export const BRIDGE_USAGE_GUIDES: Record<string, BridgeUsageGuide> = {
  "bridge-arke": {
    summary:
      "按需调用本机 Arke 执行全盘文件检索、查看当前已打开的标签页目录，并与 Alight 的多个模块联动定位文件。",
    commands: [
      {
        trigger: "f 关键词",
        title: "全盘搜索文件",
        detail:
          "输入关键词检索本机文件；回车在 Arke 中打开并定位，Ctrl+Enter 打开所在目录。",
      },
      {
        trigger: "arke",
        title: "当前已打开目录",
        detail: "列出 Arke 当前已打开的所有窗口与标签页目录，回车快速切换或复制路径。",
      },
    ],
    integrations: [
      {
        area: "应用启动与全局打开目录",
        detail:
          "在应用启动结果中按 Ctrl+Enter 打开目录时，将优先使用 Arke 打开并定位目标文件（可在「应用启动」中开关）。",
      },
      {
        area: "与 Tools3000 联动",
        detail:
          "可在「偏好设置」切换共享搜索前缀 f 的默认引擎；在 Tools3000 搜索结果中按 Ctrl+Enter 也会优先使用 Arke 定位。",
      },
      {
        area: "与小米互联联动",
        detail:
          "同时启用小米互联后，在 f 文件搜索结果上按 Shift+Enter 即可将该文件直接发送到小米设备；打开小米接收目录也会优先使用 Arke。",
      },
    ],
    tips: [
      "程序运行中会自动识别安装或绿色版路径，无需手动填写；也可在「偏好设置」指定路径。",
      "未调用时保持零后台驻留，不增加 Alight 常驻内存。",
    ],
  },
  "bridge-tools3000": {
    summary:
      "按需调用 Tools3000 进行高速全盘文件检索、文档正文搜索与今日待办管理。",
    commands: [
      {
        trigger: "f 关键词",
        title: "全盘搜索文件",
        detail:
          "基于 Tools3000 索引快速检索文件名与路径；回车打开，Ctrl+Enter 定位所在目录。",
      },
      {
        trigger: "doc 关键词",
        title: "搜索文档正文内容",
        detail:
          "在本地文档与笔记中全文搜索匹配行并展示上下文片段，回车打开对应文件。",
      },
      {
        trigger: "todo [内容]",
        title: "查看或快速新增待办",
        detail:
          "仅输入 todo 查看今日待办；输入 todo 标题 并支持 !（重要）和 @tomorrow / @+2d / @日期 等快捷标记。",
      },
    ],
    integrations: [
      {
        area: "与 Arke 共用搜索前缀",
        detail:
          "与 Arke 共用默认前缀 f 时，可在偏好设置中指定默认引擎；修改为不同别名后可同时使用两套搜索。",
      },
      {
        area: "与 Arke 定位联动",
        detail:
          "在 Tools3000 的文件或文档搜索结果中按 Ctrl+Enter 时，如已启用 Arke 会优先使用 Arke 定位该文件。",
      },
      {
        area: "与小米互联联动",
        detail:
          "同时启用小米互联后，在文件搜索结果中按 Shift+Enter 可直接拉起选设备发送窗口。",
      },
    ],
    tips: [
      "程序运行中会自动识别安装或绿色版路径，也可在「偏好设置」手动指定命令行程序路径。",
      "未调用时零后台驻留；文档搜索输入停顿后自动查询并支持随时取消。",
    ],
  },
  "bridge-argus": {
    summary:
      "按需调用本机 Argus 监控工具查看系统实时资源占用与运行中进程列表。",
    commands: [
      {
        trigger: "sys",
        title: "系统资源总览",
        detail: "查看当前 CPU、内存、磁盘与网络等核心负载信息，回车可唤起 Argus 主界面。",
      },
      {
        trigger: "proc [关键词]",
        title: "查看与筛选进程",
        detail:
          "列出当前运行中的进程与资源占用，支持按进程名或 PID 筛选；Shift+Enter 复制 PID。",
      },
    ],
    integrations: [
      {
        area: "进程信息短时缓存",
        detail:
          "输入 proc 后连续输入关键词筛选会复用短时快照，避免反复拉起查询导致卡顿。",
      },
    ],
    tips: [
      "程序运行中会自动识别 Argus 路径（支持同时识别主程序与管理端进程）。",
      "仅在输入命令查询时按需拉起，日常待机不占用额外后台资源。",
    ],
  },
  "bridge-tailremote": {
    summary:
      "按需调用 TailRemote 查看本机远控状态、启停被控端、开关局域网直连、连入在线设备与管理虚拟显示器。每个动作都支持独立配置别名与全局快捷键。",
    commands: [
      {
        trigger: "tr [关键词]",
        title: "远控总览（默认折叠）",
        detail:
          "默认仅展示首条最常用操作（优先为在线设备，回车直连），不遮挡后续应用搜索结果；按 → 或 Tab 或点击右侧箭头展开其余状态与控制项。",
      },
      {
        trigger: "trc [关键词]",
        title: "仅连接在线设备",
        detail: "单独列出在线远控设备，回车连接，Ctrl+Enter 复制链接。",
      },
      {
        trigger: "独立快捷键动作",
        title: "启停被控端 / 开关直连 / 打开原生面板",
        detail:
          "可在设置页为「启停被控端」「开关局域网直连」「打开原生面板」各自绑定别名或全局快捷键，按下后无需呼出主界面直接后台执行。",
      },
      {
        trigger: "wake 设备名/MAC",
        title: "远程唤醒设备",
        detail: "向局域网或在线节点发送唤醒数据包，远程唤醒休眠电脑。",
      },
      {
        trigger: "vdisp",
        title: "虚拟显示器管理",
        detail: "默认显示「创建虚拟显示器」，按 → / Tab 展开「移除虚拟显示器」。",
      },
    ],
    integrations: [
      {
        area: "启动面板置顶快捷卡片",
        detail:
          "启用后可在「设置 → 启动面板」将其置顶到空搜索框顶部：一眼查看运行状态，回车一键启停被控端，Ctrl+Enter 打开原生扫码面板。",
      },
      {
        area: "Clash 中继线路联动提示",
        detail:
          "检测到远控会话走中继线路导致延迟偏高时，tr 结果首行会标记「中继」，展开后第一项可直接跳转到 Clash 代理与规则面板检查直连绕过设置。",
      },
      {
        area: "智能缓存加速",
        detail:
          "已内置状态缓存与后台刷新，呼出搜索框输入 tr 与设置页测试连接均可即时响应。",
      },
    ],
    tips: [
      "程序运行中会自动识别路径，无需手动填写；也不会读取任何远控密钥或账号凭据。",
      "未启用或未置顶时完全不会在后台发起探测。",
    ],
  },
  "bridge-mi-hyperconnect": {
    summary:
      "按需调用小米互联轻量版一键发送文件、管理后台服务与打开接收目录。每个动作都支持独立配置别名与全局快捷键。",
    commands: [
      {
        trigger: "mi [关键词]",
        title: "小米互联总览（默认折叠）",
        detail:
          "默认仅展示「发送文件到小米设备」1 条主入口，不遮挡后续应用搜索结果；按 → / Tab 或点击右侧箭头展开启停服务、打开接收目录与打开设置。",
      },
      {
        trigger: "misend [路径]",
        title: "一键发送文件",
        detail:
          "自动读取剪贴板中复制的文件（或手动填入路径），直接拉起选设备发送窗口。已配对与实时在线设备以小米互联发送窗口为准。",
      },
      {
        trigger: "独立快捷键动作",
        title: "启停服务 / 打开接收目录 / 打开设置",
        detail:
          "可在设置页分别为这三项绑定别名或全局快捷键，按下后直接后台执行。",
      },
    ],
    integrations: [
      {
        area: "文件搜索直发（f → Shift+Enter）",
        detail:
          "启用后，在 Tools3000 或 Arke 的 f 文件搜索结果上按 Shift+Enter，即可把对应文件直接发送到小米设备，无需先复制路径。",
      },
      {
        area: "启动面板置顶快捷卡片",
        detail:
          "启用后可在「设置 → 启动面板」将其置顶到空搜索框顶部：运行中回车直接打开发送窗口，未运行时回车启动服务，Ctrl+Enter 启停后台服务。",
      },
      {
        area: "与 Arke 目录联动",
        detail:
          "点击「打开文件接收目录」时，如已启用 Arke 将优先使用 Arke 打开。",
      },
    ],
    tips: [
      "支持绿色版与任意盘符安装：只要小米互联轻量版正在运行，Alight 会自动从进程识别并缓存路径。",
      "仅读取非敏感配置与进程状态，不扫描局域网陌生设备、不读取任何账号凭据。",
    ],
  },
};
