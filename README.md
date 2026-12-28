<div align="center">
  <img src="assets/alight-icon.png" alt="Alight Logo" width="96" height="96" />
  <h1>Alight</h1>
  <p><strong>轻量、克制、零延迟响应的 Windows 效率命令中枢</strong></p>
  <p>
    <a href="https://github.com/lj331/alight/releases">
      <img src="https://img.shields.io/github/v/release/lj331/alight?style=flat-square&color=f59e0b" alt="GitHub Release" />
    </a>
    <a href="https://github.com/lj331/alight/blob/main/LICENSE">
      <img src="https://img.shields.io/github/license/lj331/alight?style=flat-square&color=3b82f6" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0ea5e9?style=flat-square" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square" alt="Tauri v2" />
  </p>
</div>

> **English Summary**: **Alight** is a lightweight, focused Windows command hub built with Tauri v2, React, TypeScript, and Rust. Started as a personal daily-driver launcher, it prioritizes instant response, low idle memory (~4 MB in power-saving reclaim mode), a customizable Quick Dashboard, zero-debounce math & Chinese unit conversion, embedded streaming CLI execution, Clash proxy/TUN toggling, a self-contained BitLocker VHDX vault, 5 optional on-demand local tool bridges (disabled by default), and signed silent auto-updates—without an all-in-one plugin store. Code was co-authored and iterated with AI assistance.

## 为什么选择 Alight（核心亮点）

| 亮点 | 核心体验 |
| :--- | :--- |
| **极致轻量低内存** | Tauri v2 + Rust 原生底座；省电自动回收模式常驻仅约 **4 MB**，设置窗与托盘菜单用完自动销毁零残留 |
| **零延迟核心交互** | 零依赖同步计算器（每字符实时求值）+ 自然中文口语换算与 12 小时缓存汇率 + 中文拼音/首字母应用秒开 + 通用分组折叠抽屉不占行 |
| **可定制「启动面板」** | 空搜索框即可一键切换 Clash 代理、操控私密保险库、TailRemote 或小米互联，并内置流式命令行（`.`）与免编译脚本 |
| **5 款按需桥接，零打扰扩展** | Arke / Tools3000 / Argus / TailRemote / 小米互联默认全部关闭、零常驻开销，自动从运行进程识别路径 |
| **原生质感与静默更新** | 深 / 浅 / 跟随系统 + Acrylic / Mica 双材质同步、三态输入法记忆、Ed25519 签名静默自动更新 |

<p align="center">
  <img src="assets/showcase-hero.gif" alt="Alight 核心特性演示：可定制启动面板、拼音首字母启动、零防抖计算与中文汇率换算、流式命令行、BitLocker 私密保险库、折叠抽屉与双主题切换" width="760" />
  <br />
  <sub><em>呼出即用：可定制启动面板与拼音秒开 → 零防抖计算与自然中文换算 → 流式命令行与私密保险库 → 折叠抽屉、5 款按需桥接与双主题切换</em></sub>
</p>

> [!NOTE]
> **项目定位与开源说明**：Alight 是一款从个人自用起家的垂直效率工具，功能针对性强、**不做大而全的第三方插件商店**；代码全程由 AI 辅助协同编写与迭代，欢迎同好下载试用、Fork 二次定制或通过 Issue 交流反馈。

---

## 核心特性与功能演示

### 1. 极速应用启动与高频速览
- **后台缓存索引**：后台索引开始菜单与自定义目录中的快捷方式及可执行项，呼出时零实时全盘遍历。
- **中文拼音与首字母检索**：内置拼音全拼、首字母缩写与模糊匹配，搭配 `MRU` 最近使用频次智能排序。
- **常用项一键置顶（Pin）**：按 `Alt+P` 将高频应用或命令固定置顶，避免在长列表中被短期频次波动挤下去。
- **可定制「启动面板」**：设置中心提供独立的「启动面板」顶级分页，呼出主框且尚未输入任何字符时，按你的勾选与排序直接呈现 **Clash 代理**、**私密保险库**、**TailRemote 远控**与**小米互联**快捷卡片，并可配置下方常用应用的显隐与显示上限。
- **通用分组折叠抽屉**：模块返回多条操作时默认折叠为 1 行，避免淹没常规应用搜索结果；按 `→` / `Tab` 或点击右侧箭头即可展开一体式卡片抽屉查看全部子操作。

### 2. 零防抖同步计算器
- **零延迟字符级求值**：内置零依赖递归下降表达式解析器（不引入 `mathjs` 等重型前端计算库），每敲一个字符即同步得出结果。
- **完整运算支持**：支持一元负号、右结合幂运算、隐式乘法、前导小数、百分数与括号百分数、取模，以及 **14 个常用数学函数**（三角函数、对数、平方根、绝对值、取整等）与千分位复制。
- **历史计算抽屉**：按 `↓` 展开本地持久化的历史计算抽屉，随时回溯与复用过往表达式。

### 3. 自然中文口语换算与实时汇率
- **口语化输入即换算**：支持自然中文口语表达与自定义连接词（如 `100美元换人民币`、`32px转rem`、`25摄氏度等于多少华氏度`），零防抖实时给出结果。
- **9 维度单位与多类工具**：覆盖 `px/rem`、长度、重量、容积、面积、速度、温度、存储容量、时间 9 大单位维度，并内置 **HEX / RGB / RGBA / HSL 色值互转**、**Unix 时间戳解析**与**二/八/十/十六进制双向换算**。
- **12 小时缓存实时汇率**：自动通过公开汇率数据源拉取并本地缓存 12 小时，离线或网络异常时平滑回退至内置参考汇率。

### 4. 内嵌流式命令行（Run）与免编译脚本扩展
- **安全前缀触发**：默认使用 `.` 触发命令行模式（自动避让 `.5` 等合法小数输入），支持 **PowerShell / CMD / Windows Terminal（WT）** 三种终端形态。
- **0ms 实时流式输出**：命令执行后在主窗内嵌实时流式回显输出，按 `Ctrl+C` 或点击停止可安全清理完整子进程树，也支持独立终端打开（`Shift+Enter`）与管理员提权运行，并记录预设命令与运行历史。
- **免编译脚本扩展**：扫描用户脚本目录下的 `.ps1` / `.bat` / `.cmd` / `.py` 文件，通过 `# @title`、`# @alias`、`# @mode` 等注释元数据即可直接注册为 Alight 命令并支持 `output` 流式回显。

<p align="center">
  <img src="assets/showcase-run.gif" alt="Alight 内嵌流式命令行演示" width="740" />
  <br />
  <sub><em>输入 <code>. ping -n 4 github.com</code> 回车，直接在毛玻璃面板内逐行流式回显输出，支持随时中止或切到外部终端</em></sub>
</p>

### 5. Clash 代理总开关与分流规则
- **记忆型代理总开关**：智能联动切换 **系统代理（System Proxy）** 与 **TUN 模式**，记住上次偏好状态并支持运行模式（规则 / 全局 / 直连）快速切换。
- **分层客户端适配**：
  - **一级完整支持**：**Clash Party（Mihomo Party）**、**Clash Verge Rev**（完整读取配置、命名管道 / API 控制与规则覆写）。
  - **二级通用兼容**：**Clash Nyanpasu**、**FlClash** 及任意兼容 **Mihomo External Controller** 的客户端。
- **分流规则脚本一键初始化与功能自选**：内置 Clash 覆写脚本初始化向导——自定义规则与优先应用必选置顶，地区分组与测速、倍率过滤、常用服务分流、广告拦截、DNS 兼容保护及域名嗅探均可按需勾选。
- **分流规则 JS 覆写与热重载**：在 Alight 内快速添加/删除域名或进程分流规则，保留必要 DNS 护栏并触发内核热重载。

<p align="center">
  <img src="assets/showcase-clash.gif" alt="Alight Clash 代理总开关与分流规则管理演示" width="740" />
  <br />
  <sub><em>输入 <code>clash</code> 打开代理与规则面板：一键同步开关系统代理与 TUN、切换规则/全局/直连模式，并添加分流规则即时热重载</em></sub>
</p>

### 6. 自包含 BitLocker 私密保险库
- **独立 VHDX 加密盘工作台**：内置自包含 BitLocker VHDX 驱动脚本引擎（首次运行自动释放至用户应用数据目录），无需额外下载外部工具包。
- **完整生命周期管理**：提供 6 个管理页签（状态总览、解锁、维护、恢复密钥、运行检查、创建/移除），支持 48 位恢复密钥保护、一键解锁/锁定、倒计时自动上锁、扩容、整份备份及目录移入/取出。
- **安全无打扰锁定**：支持在落锁前安全释放占用并断开索引后再卸载虚拟盘，保护数据完整性。

<p align="center">
  <img src="assets/screenshot-vault.png" alt="Alight 私密保险库 BitLocker VHDX 工作台截图" width="740" />
  <br />
  <sub><em>输入 <code>pv</code> 打开私密保险库工作台：直观查看加密盘挂载状态、容量占用、自动锁定倒计时与一键操作</em></sub>
</p>

### 7. 可选外部工具集成（默认全部关闭）
- **5 款按需桥接（零常驻开销）**：所有集成默认全部关闭，未安装或未启用时零常驻进程与内存开销；启用后支持自动从运行中进程与开机自启项动态识别安装或绿色版路径，并在设置页内置**「使用说明」**弹窗，完整列出可用命令与跨模块联动：
  - **Arke 文件**：高性能全盘文件检索与工作区目录秒跳；启用后与小米互联联动，在 `f` 文件结果按 `Shift+Enter` 可直接发送文件。
  - **Tools3000**：待办清单、高速文件与文档正文全文检索；同样支持在文件结果按 `Shift+Enter` 联动小米互联发送。
  - **Argus 监控**：系统概览与进程只读速查（`sys` / `proc`），支持不带后缀的模糊关键词检索、多匹配高亮排序与 PID 精确回查。
  - **TailRemote 远控**：支持 `tr` 默认折叠总览、`trc` 直连在线设备、`wake` 远程唤醒、`vdisp` 虚拟显示器及独立的启停/直连/原生面板全局快捷键动作，内置状态缓存即时响应。
  - **小米互联**：支持 `mi` 默认折叠总览、`misend` 自动带入剪贴板文件直发，以及独立的启停服务/打开接收目录/打开设置全局快捷键动作，并与文件搜索模块联动 `Shift+Enter` 直发。

### 8. 原生桌面质感与极致内存治理
- **双主题与原生材质同步**：支持 **浅色 / 深色 / 跟随系统** 与 **Acrylic / Mica / 纯色** 材质切换，主搜索框、独立设置中心、定制毛玻璃托盘菜单及 Win32 原生分层 HUD 轻通知统一视觉表现。
- **双待机内存策略与主动回收**：按任务管理器同口径的 `PrivateWorkingSetSize` 统计独占物理内存；开启 **省电自动回收** 模式后，闲置自动销毁 WebView2 主窗，常驻宿主进程仅约 **4 MB**；关闭设置窗口后亦会主动回收闲置渲染内存。
- **桌面细节打磨**：按显示器指纹独立记忆窗口拖拽位置、**「英文 / 中文 / 关闭」三态默认输入法策略**（深度兼容微软拼音以及微信、搜狗、百度、QQ、讯飞、小狼毫等常见中文输入法）、二级页面通用 `Backspace` 返回与 `Esc` 逐级收起。

<p align="center">
  <img src="assets/screenshot-themes.png" alt="Alight 深色 Acrylic 与浅色毛玻璃双主题对比" width="760" />
  <br />
  <sub><em>深色曜石 Acrylic（左）与浅色雾面毛玻璃（右）双主题同步对比，左下角实时显示独占物理内存口径</em></sub>
</p>

### 9. 备份迁移、引导向导与静默自动更新
- **4 步首次引导向导**：初次启动提供带过渡动效与实时外观预览的 4 步向导，顺次完成外观材质、全局呼出热键录制与预设、Clash 与私密保险库初始化/关联以及可选外部工具开关，老用户升级迁移自动跳过不打扰。
- **`.alightpack` 配置备份与迁移**：支持导出/还原完整配置、常用置顶与快捷命令快照，默认保护跨机本地路径与开机自启开关不被误覆盖。
- **GitHub Releases 静默自动更新**：支持启动与在线定期静默检查，通过主窗更新条、托盘角标与设置页轻提醒（可暂不更新），内置新版本更新内容预览弹窗；确认后后台静默下载覆盖并自动重启（免手动点击安装向导），重启后弹出新版本更新日志提示，并支持可选下载镜像加速前缀。

---

## 安装、Windows SmartScreen 提示与 SHA256 校验说明

1. 前往 [Releases](https://github.com/lj331/alight/releases) 下载最新的 `Alight_<版本号>_x64-setup.exe`（当前用户级安装，无需管理员权限）。
2. **关于 Windows SmartScreen 与杀软误报的透明说明**：
   - 本项目目前尚未购买商业代码签名证书，运行未签名安装包时 **Windows SmartScreen** 会弹出「Windows 已保护你的电脑」提示，点击 **「更多信息」→「仍要运行」** 即可。
   - 由于 Alight 内嵌了用于管理 BitLocker VHDX 加密盘与计划任务的 PowerShell 脚本引擎，部分安全软件（如 Windows Defender、火绒等）在启发式扫描下可能会触发误报。
   - 所有官方 Release 均由本仓库 GitHub Actions 公开工作流自动编译产出，源码完全透明。后续计划向 **SignPath Foundation** 申请免费开源代码签名，从根源消除拦截提示。
3. **SHA256 校验步骤**：下载安装包后，对照同版本 Release 中的 `SHA256SUMS.txt` 在 PowerShell 中核验哈希值：

```powershell
Get-FileHash .\Alight_<版本号>_x64-setup.exe -Algorithm SHA256
```

---

## 致谢、功能借鉴与开源协议说明

Alight 得以成型，离不开以下优秀产品、开源项目、外部生态工具及公开数据服务的启发与支持，在此谨向各位作者与社区致以诚挚感谢：

### 1. 功能灵感与同类启动器致谢

| 项目 | 许可协议 | 借鉴与启发点 |
| :--- | :--- | :--- |
| [Raycast](https://www.raycast.com/) | 商业闭源 | 简洁的命令面板视觉层次、纯键盘操作流、浮层比例滑块与二级抽屉交互理念 |
| [Keypirinha](https://keypirinha.com/) | 闭源免费 | Windows 极致低内存与快速启动哲学、空查询态高频入口思路 |
| [Listary](https://www.listary.com/) | 商业闭源 | Windows 轻量高效检索体验与空查询态快捷衔接 |
| [ueli](https://github.com/oliverschwendener/ueli) | `MIT` | 模块化桌面启动器架构与可扩展模块组织参考 |
| [Kite](https://github.com/kite-official/kite) | `MIT` | 常用项置顶（Pin）交互思路参考（亦是促使本项目从 Kite 更名为 Alight 以避免重名的优秀 Rust 启动器） |
| [Flow Launcher](https://github.com/Flow-Launcher/Flow.Launcher) | `MIT` | 命令前缀路由与 `.` 命令行交互理念参考 |

### 2. 可选外部桌面工具桥接致谢

Alight 对以下五款优秀的 Windows 原生工具提供 **可选按需桥接（默认全部关闭）**，**仅通过外部 CLI / stdio / MCP 接口或非敏感配置联动，未复制、修改或静态链接其任何源代码**：

| 项目 | 开源协议 | 联动说明 |
| :--- | :--- | :--- |
| [Arke](https://github.com/Koimsurai/Arke) | `AGPL-3.0` | Rust + GPUI 高性能现代文件管理器，可选桥接文件检索与当前工作区目录秒跳 |
| [Tools3000](https://github.com/yuan278501381/Tools3000) | `GPL-3.0` | C++20 / Rust 纯原生全能桌面效率套件，可选桥接待办工作流、文件与文档全文检索 |
| [Argus](https://github.com/Ray-lea/Argus) | `AGPL-3.0` | Rust + GPUI Kit 现代 Windows 任务管理器，可选桥接系统概览与进程只读速查 |
| [TailRemote](https://github.com/LewisOrton/tailremote) | `AGPL-3.0` | 超低延迟轻量远程桌面工具，仅通过外部 CLI / 进程接口按需桥接在线设备连接、被控端启停、远程唤醒与虚拟显示器控制 |
| [小米互联轻量版 (mi-hyperconnect-lite)](https://github.com/Aurum807/mi-hyperconnect-lite) | `MIT` | 纯 Rust 轻量小米互联工具，仅通过外部命令行与非敏感配置按需桥接文件发送、服务启停与接收目录联动 |

### 3. 代理客户端、内核与覆写脚本致谢

Alight 对以下开源项目提供运行状态查询、系统代理 / TUN 总开关或分流规则联动：**仅通过本地命名管道（Named Pipe）、本地 HTTP External Controller API 与用户本地覆写脚本协作，未复制、修改或静态链接上述项目的任何源代码**：

| 项目 | 开源协议 | 交互方式 |
| :--- | :--- | :--- |
| [Mihomo (Clash.Meta)](https://github.com/MetaCubeX/mihomo) | `GPL-3.0` | 本地 RESTful Controller HTTP API / Named Pipe |
| [Clash Party (Mihomo Party)](https://github.com/mihomo-party-org/clash-party) | `GPL-3.0` | 本地配置目录探测、覆写脚本与命名管道接口 |
| [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) | `GPL-3.0` | 本地配置目录探测与外部控制接口 |
| [Clash Nyanpasu](https://github.com/libnyanpasu/clash-nyanpasu) | `GPL-3.0` | 兼容 Mihomo Controller 通用接口 |
| [FlClash](https://github.com/chen08209/FlClash) | `GPL-3.0` | 兼容 Mihomo Controller 通用接口 |
| [Adsryen/clash-override](https://github.com/Adsryen/clash-override) | `MIT` | Clash Verge / Clash Party 等系列软件的 JS 覆写配置脚本参考与协作生态（支持在线生成） |

### 4. 公开汇率数据源与开源数据项目致谢

Alight 的实时汇率功能按以下顺序回退请求，结果在本地缓存 **12 小时**，离线自动回退至内置参考值：

| 项目 / 服务 | 协议 / 性质 | 说明 |
| :--- | :--- | :--- |
| [ExchangeRate-API](https://www.exchangerate-api.com/) | 免费公开接口 | `open.er-api.com` 主汇率数据源 |
| [Frankfurter](https://github.com/lineofflight/frankfurter) | `MIT` | 基于欧洲央行数据的开源汇率 API 备用源 |
| [fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api) | `CC0-1.0` | jsDelivr CDN 托管的开源多币种汇率数据备用源 |

### 5. 核心开源框架与依赖

| 组件 / 库 | 开源协议 | 用途 |
| :--- | :--- | :--- |
| [Tauri v2](https://tauri.app/) | `Apache-2.0` / `MIT` | 桌面应用外壳、窗口管理、系统托盘与构建工具链 |
| [tauri-plugin-updater](https://github.com/tauri-apps/plugins-workspace) / `tauri-plugin-process` | `Apache-2.0` / `MIT` | Ed25519 签名校验自动更新与重启应用 |
| [tauri-action](https://github.com/tauri-apps/tauri-action) | `Apache-2.0` / `MIT` | GitHub Actions 自动编译与 Release 发布 |
| [React](https://react.dev/) | `MIT` | 前端界面组件渲染 |
| [Tailwind CSS](https://tailwindcss.com/) | `MIT` | 原子化样式与主题适配 |
| [pinyin-pro](https://github.com/zh-lx/pinyin-pro) | `MIT` | 中文应用名称拼音全拼与首字母检索 |
| [windows-rs](https://github.com/microsoft/windows-rs) / `webview2-com` | `Apache-2.0` / `MIT` | Win32 API 绑定（热键、DWM 材质、内存统计、IME、HUD、系统代理与 WebView2 控制） |
| [serde](https://serde.rs/) / `serde_json` | `Apache-2.0` / `MIT` | 配置与 IPC 数据序列化 |
| [base64](https://github.com/marshallpierce/rust-base64) / [png](https://github.com/image-rs/image-png) | `MIT` / `Apache-2.0` | 图标与快照数据处理 |

---

## 从源码构建

### 环境准备

- Windows 10 / 11（`x86_64`）
- Node.js `v20+`（推荐 `v22`）与 `pnpm` `v10+`
- Rust `stable-x86_64-pc-windows-msvc` 工具链（含 Visual Studio C++ Build Tools 与 Windows SDK）
- Microsoft Edge WebView2 Runtime

### 构建步骤

```powershell
git clone https://github.com/lj331/alight.git
cd alight

# 安装依赖
pnpm install --frozen-lockfile

# 运行类型检查与前后端单元测试
pnpm typecheck
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml

# 构建 Release 安装包（产物位于 src-tauri/target/release/bundle/nsis/）
pnpm tauri build
```

更多协作约定与提交规范请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## License

本项目基于 [MIT License](LICENSE) 开源。
