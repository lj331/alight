<div align="center">
  <img src="assets/hero-banner.png" alt="Alight — 轻量、克制、零延迟响应的 Windows 效率命令中枢" width="100%" />
  <br />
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

> **English Summary**: **Alight** is a lightweight, keyboard-first Windows command hub built with Tauri v2, React, and Rust, idling at ~4 MB in power-saving reclaim mode. It brings together refined glass presets with live desktop preview, an adaptive Quick Dashboard, 49 built-in Windows settings, Bluetooth quick toggle, recent files search, smart WeChat recall, instant math & Chinese unit conversion, embedded streaming CLI, Clash proxy toggling, a self-contained BitLocker vault, and 5 optional local tool bridges (disabled by default).

## 为什么选择 Alight（核心亮点）

| 亮点 | 核心体验 |
| :--- | :--- |
| **极致轻量低内存** | Tauri v2 + Rust 原生底座；省电自动回收模式常驻仅约 **4 MB**，设置窗与托盘菜单用完自动销毁零残留 |
| **四档玻璃与键盘优先** | 晶透玻璃 / 原生灵动 / 柔雾磨砂 / 极简纯色四档预设、桌面实时预览主窗、统一强调色滑动焦点条、修饰键预亮与图标视觉均衡 |
| **日常高频一键直达** | 内置 **49 项 Windows 系统设置**、**蓝牙耳机/音箱直接快切**、轻量**最近文件**速搜与**微信智能唤回** |
| **同步计算与全能面板** | 零延迟同步计算器 + 中文口语换算与实时汇率 + 自适应启动面板 + 内嵌流式命令行（`.`）+ Clash 与私密保险库 |
| **按需桥接与静默更新** | 5 款可选外部工具桥接默认全部关闭、零常驻开销；深浅双色自适应、无打扰静默自动更新与 `.alightpack` 备份迁移 |

## 宣传片与演示

https://github.com/user-attachments/assets/616fb490-cc1b-4c3c-a37a-a76de09944fa

<p align="center">
  <img src="assets/showcase-hero.gif" alt="Alight 核心特性演示：启动面板滑动焦点、49 项系统设置折叠抽屉、蓝牙耳机快切、最近文件、零防抖汇率换算与浅色反白双主题" width="760" />
  <br />
  <sub><em>呼出即用：启动面板与滑动焦点 → 49 项系统设置与折叠抽屉 → 蓝牙耳机快切 → 最近文件与口语汇率 → 浅色雾面与单色图标反白</em></sub>
</p>

> [!NOTE]
> Alight 是一款从个人自用出发的垂直效率工具，**不做大而全的第三方插件商店**；欢迎下载试用或通过 Issue 交流反馈。

---

## 核心特性与功能演示

### 1. 极速应用启动、启动面板与玻璃质感
- **后台缓存索引与微信智能唤回**：支持中文全拼、首字母与使用频次智能排序，按 `Alt+P` 一键置顶常用项；打开微信时优先将后台或托盘中的已有主窗口唤回前台（按 `Shift+Enter` 可强制新开）。
- **自适应启动面板**：空查询时按启用数量自动排版（1 项对齐单行控制条并展示状态与操作提示 / 2 项双列分栏卡 / 3–4 项横向玻璃卡片网格），严格区分状态底色与左侧焦点竖条，操作清晰直观。
- **四档玻璃预设与桌面实时预览**：提供「晶透玻璃 / 原生灵动 / 柔雾磨砂 / 极简纯色」四档预设及斜切高光、亮底护底开关；进入外观设置即在窗口旁捆绑浮现真实主搜索框（不抢焦点、跟随拖动、边缘自动让位，不可单独关闭），切换预设与强调色所见即所得。
- **光学图标均衡与键盘优先微反馈**：应用图标支持留白裁剪均衡，浅色模式下自动将纯白单色图标反白为深色墨迹；坚持键盘优先（统一强调色滑动焦点条、修饰键无框预亮、静止鼠标不抢焦点与滚动位置），多条子操作默认通过通用分组折叠抽屉收起（按 `→` / `Tab` 展开）。

<p align="center">
  <img src="assets/showcase-kbd-glass.gif" alt="Alight 四档玻璃预设与键控反馈演示" width="740" />
  <br />
  <sub><em>四档玻璃预设实时切换、滑动玻璃焦点条与边缘微光、Ctrl/Shift 无框预亮提示与前缀图标着色</em></sub>
</p>

<p align="center">
  <img src="assets/screenshot-appearance-preview.png" alt="Alight 外观四档玻璃预设与桌面实时预览主窗" width="760" />
  <br />
  <sub><em>进入外观设置即在窗口旁捆绑浮现真实主搜索框（跟随拖动、边缘自动让位），切换预设、材质与强调色所见即所得</em></sub>
</p>

### 2. 系统与设置直达、蓝牙快切与最近文件
- **「系统与设置」合一管理（49 项）**：合并原独立系统设置，内置 49 个高频 Windows 设置页，支持中文、英文与拼音检索（命中优先置顶、保留应用匹配，多项自动折叠展开零位移）；输入 `设置：` 可完整平铺浏览，并在设置页提供关键词搜索、分类筛选及逐项启停、别名与全局快捷键配置。
- **蓝牙耳机与音箱一键直接快切**：搜索 `蓝牙`、`bt`、`耳机` 或已配对设备名即可查看连接状态与电量，按回车直接连接或断开设备（不弹系统蓝牙窗口，断开仅轻提示已断开）；支持指定默认操作设备排首位，并为每台设备单独配置别名与全局快捷键，平时零后台轮询。
- **轻量最近文件速搜**：快速检索最近打开记录及桌面、文档、下载顶层常用文档（自动跳过隐藏与云端离线占位项），支持 `最近：`、`文件：.pdf`、`应用：` 前缀筛选，按 `Ctrl+Enter` 直达文件所在目录。

<p align="center">
  <img src="assets/showcase-settings-bt.gif" alt="Alight 内置系统设置、蓝牙设备快切与最近文件速搜演示" width="740" />
  <br />
  <sub><em>输入「设置：显示」平铺浏览与折叠展开 → 搜索「蓝牙」一键断开/重连耳机 → 「文件：.pdf」直达文档与目录</em></sub>
</p>

### 3. 零延迟计算器与中文口语换算
- **字符级同步求值**：每敲一个字符即同步得出结果，支持一元负号、幂运算、隐式乘法、百分数、取模与 **14 个常用数学函数**（三角函数、对数、平方根、绝对值、取整等）及千分位复制；按 `↓` 展开本地计算历史抽屉。
- **自然中文口语换算与实时汇率**：支持 `100美元换人民币`、`32px转rem`、`25摄氏度等于多少华氏度` 等口语表达，覆盖 `px/rem`、长度、重量、容积、面积、速度、温度、存储容量、时间 9 大维度，并内置 **HEX / RGB / RGBA / HSL 色值互转**、**Unix 时间戳解析**与**二/八/十/十六进制双向换算**；实时汇率本地缓存 **12 小时**，离线自动回退至内置参考值。

### 4. 内嵌流式命令行与本地脚本
- **安全前缀与流式输出**：默认使用 `.` 触发命令行模式（自动避让 `.5` 等合法小数），支持 **PowerShell / CMD / Windows Terminal（WT）** 三种形态；主窗内嵌实时流式回显，按 `Ctrl+C` 或点击停止可中止运行，也支持 `Shift+Enter` 独立终端与管理员提权。
- **免编译脚本扩展**：扫描用户脚本目录下的 `.ps1` / `.bat` / `.cmd` / `.py` 文件，通过简单注释元数据即可注册为 Alight 命令并支持流式回显。

<p align="center">
  <img src="assets/showcase-run.gif" alt="Alight 内嵌流式命令行演示" width="740" />
  <br />
  <sub><em>输入 <code>. ping -n 4 github.com</code> 回车，直接在毛玻璃面板内逐行流式回显输出，支持随时中止或切到外部终端</em></sub>
</p>

### 5. Clash 代理总开关与分流规则
- **记忆型代理总开关**：联动切换系统代理与 TUN 模式，支持规则 / 全局 / 直连快速切换；完整支持 **Clash Party（Mihomo Party）**、**Clash Verge Rev**，并通用兼容 **Clash Nyanpasu**、**FlClash** 及其他兼容客户端。
- **脚本初始化与热重载**：内置分流规则覆写脚本初始化向导（自定义规则与优先应用必选置顶，地区分组、测速、常用服务分流、广告拦截与域名嗅探按需勾选），支持在 Alight 内快速增删域名或进程规则并即时热重载。

<p align="center">
  <img src="assets/showcase-clash.gif" alt="Alight Clash 代理总开关与分流规则管理演示" width="740" />
  <br />
  <sub><em>输入 <code>clash</code> 打开代理与规则面板：一键同步开关系统代理与 TUN、切换规则/全局/直连模式，并添加分流规则即时热重载</em></sub>
</p>

### 6. 自包含 BitLocker 私密保险库
- **开箱即用加密盘工作台**：内置独立驱动引擎（首次运行自动释放），提供状态总览、解锁、维护、恢复密钥、运行检查、创建/移除 6 个页签，支持 48 位恢复密钥保护、一键解锁/倒计时自动上锁、扩容、备份、目录移入/取出及安全断开占用卸载。

<p align="center">
  <img src="assets/screenshot-vault.png" alt="Alight 私密保险库 BitLocker VHDX 工作台截图" width="740" />
  <br />
  <sub><em>输入 <code>pv</code> 打开私密保险库工作台：直观查看加密盘挂载状态、容量占用、自动锁定倒计时与一键操作</em></sub>
</p>

### 7. 5 款可选外部工具桥接（默认全部关闭）
所有外部联动默认关闭、未启用时零常驻开销；启用后自动识别运行中进程或自启项路径（兼容绿色便携版），并在设置页内置**「使用说明」**弹窗：
- **Arke 文件**：全盘文件检索与工作区目录秒跳，文件结果按 `Shift+Enter` 可直发小米互联。
- **Tools3000**：待办清单、高速文件与文档全文检索，同样支持 `Shift+Enter` 联动小米互联发送。
- **Argus 监控**：系统概览与进程只读速查（`sys` / `proc`），支持模糊关键词与 PID 精确回查。
- **TailRemote 远控**：`tr` 折叠总览、`trc` 直连设备、`wake` 远程唤醒、`vdisp` 虚拟显示器及独立快捷键，带状态缓存即时响应。
- **小米互联**：`mi` 折叠总览、`misend` 剪贴板文件直发及独立快捷键，并与文件搜索模块联动 `Shift+Enter` 直发。

### 8. 原生双主题、轻量内存与静默更新
- **双主题与内存治理**：支持 **浅色 / 深色 / 跟随系统** 与 **Acrylic / Mica / 纯色** 材质、亮底护底高对比文字与纯白图标反白；开启 **省电自动回收** 模式后，闲置自动销毁主窗渲染进程，常驻宿主仅约 **4 MB**。
- **桌面细节与升级迁移**：按显示器记忆窗口拖拽位置、**「英文 / 中文 / 关闭」三态默认输入法策略**（兼容微软拼音及微信、搜狗、百度、QQ、讯飞、小狼毫等中文输入法）、4 步首次引导向导、`.alightpack` 配置备份迁移，以及无打扰后台静默自动更新（含新版更新内容预览与重启升级提示）。

<p align="center">
  <img src="assets/screenshot-themes.png" alt="Alight 深色 Acrylic 与浅色毛玻璃双主题对比" width="760" />
  <br />
  <sub><em>深色曜石 Acrylic（左）与浅色雾面毛玻璃（右）双主题同步对比，左下角实时显示独占物理内存口径</em></sub>
</p>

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

## 致谢

Alight 离不开以下优秀产品、开源生态工具与公开数据服务的启发与支持，在此致以诚挚感谢：

### 1. 同类产品与设计灵感

| 项目 | 启发点 |
| :--- | :--- |
| [Raycast](https://www.raycast.com/) | 命令面板视觉层次、纯键盘操作流与二级抽屉交互理念 |
| [Keypirinha](https://keypirinha.com/) | Windows 轻量低内存与快速启动哲学 |
| [Listary](https://www.listary.com/) | 轻量高效检索体验与空查询态快捷衔接 |
| [ueli](https://github.com/oliverschwendener/ueli) | 模块化桌面启动器架构参考 |
| [Kite](https://github.com/kite-official/kite) | 常用项置顶（Pin）交互参考（亦促使本项目更名为 Alight 以避免重名） |
| [Flow Launcher](https://github.com/Flow-Launcher/Flow.Launcher) | 命令前缀路由与 `.` 命令行交互理念参考 |
| [MacDock](https://github.com/Yuniuy/MacDock) | 玻璃斜切高光质感与光学图标视觉大小均衡启发 |

### 2. 可选外部工具生态

以下工具均通过外部接口按需联动（默认全部关闭），感谢各位作者的优秀作品：

| 项目 | 开源协议 | 联动说明 |
| :--- | :--- | :--- |
| [Arke](https://github.com/Koimsurai/Arke) | `AGPL-3.0` | 高性能现代文件管理器，可选桥接文件检索与目录秒跳 |
| [Tools3000](https://github.com/yuan278501381/Tools3000) | `GPL-3.0` | 桌面效率套件，可选桥接待办、文件与文档全文检索 |
| [Argus](https://github.com/Ray-lea/Argus) | `AGPL-3.0` | 现代 Windows 任务管理器，可选桥接系统概览与进程速查 |
| [TailRemote](https://github.com/LewisOrton/tailremote) | `AGPL-3.0` | 轻量远程桌面工具，可选桥接设备连接、唤醒与虚拟显示器控制 |
| [小米互联轻量版](https://github.com/Aurum807/mi-hyperconnect-lite) | `MIT` | 轻量小米互联工具，可选桥接文件发送、服务启停与接收目录联动 |

### 3. 代理客户端、内核与覆写脚本

| 项目 | 开源协议 | 说明 |
| :--- | :--- | :--- |
| [Mihomo (Clash.Meta)](https://github.com/MetaCubeX/mihomo) | `GPL-3.0` | 代理内核状态查询与本地控制接口 |
| [Clash Party (Mihomo Party)](https://github.com/mihomo-party-org/clash-party) | `GPL-3.0` | 一级适配代理客户端与覆写脚本 |
| [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) | `GPL-3.0` | 一级适配代理客户端与覆写脚本 |
| [Clash Nyanpasu](https://github.com/libnyanpasu/clash-nyanpasu) | `GPL-3.0` | 通用兼容代理客户端 |
| [FlClash](https://github.com/chen08209/FlClash) | `GPL-3.0` | 通用兼容代理客户端 |
| [Adsryen/clash-override](https://github.com/Adsryen/clash-override) | `MIT` | JS 覆写配置脚本参考与协作生态 |

### 4. 公开汇率数据源

实时汇率本地缓存 **12 小时**，离线自动回退至内置参考值：

| 项目 / 服务 | 协议 / 性质 | 说明 |
| :--- | :--- | :--- |
| [ExchangeRate-API](https://www.exchangerate-api.com/) | 免费公开接口 | 主汇率数据源 |
| [Frankfurter](https://github.com/lineofflight/frankfurter) | `MIT` | 基于欧洲央行数据的备用汇率源 |
| [fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api) | `CC0-1.0` | CDN 托管的多币种备用汇率源 |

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
