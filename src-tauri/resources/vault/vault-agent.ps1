# ============================================================
#  vault-agent.ps1 — Alight 内置私密保险库提权引擎（L3，无界面）
#
#  运行时由 Alight 自动释放到 %APPDATA%\com.alight.app\vault\
#
#  两种运行方式:
#    协议模式（计划任务 AlightVaultAgent 拉起，无参数）:
#      认领 .job/pending.json -> 执行 -> 写 .job/result-<id>.json
#    直接模式（仅 lock/status，自动锁定延迟任务/调试用）:
#      powershell -File vault-agent.ps1 -Action lock
#
#  铁律: 本脚本任何路径不得交互（Read-Host/弹窗）——任务上下文
#  无窗口，等待输入 = 永久挂起（规约 D2）。成败只写结果文件。
# ============================================================
param(
    [string]$Action = ''       # 空=协议模式；lock/status=直接模式
)

$ErrorActionPreference = 'Stop'

# 部署根（Alight 内置目录 %APPDATA%\com.alight.app\vault\）
$VaultRoot = $PSScriptRoot
$JobDir = Join-Path $VaultRoot '.job'
$LogDir = Join-Path $VaultRoot 'logs'
$ConfigPath = Join-Path $VaultRoot 'vault.json'
$AgentTaskName = 'AlightVaultAgent'
$AutoLockTaskName = 'AlightVaultAutoLock'   # 解锁时注册的延迟锁定任务
$StaleJobHours = 1                    # .job 残留清理阈值（规约 E4）

$script:JobId = $null                 # 协议模式认领的任务 id
$script:StartedAt = (Get-Date).ToString('o')
$script:TranscriptOn = $false

# ---------- 基础工具（移植自快照 27-70 行） ----------

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Read-ConfigFile {
    # 协议 JSON/配置统一无 BOM UTF8；ReadAllText 自动剥离 BOM（规约 A1/A2）
    if (-not (Test-Path -LiteralPath $ConfigPath)) { return $null }
    return ([IO.File]::ReadAllText($ConfigPath, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

function Read-ConfigRequired {
    $cfg = Read-ConfigFile
    if (-not $cfg -or -not $cfg.containers -or @($cfg.containers).Count -eq 0) {
        throw 'vault.json 缺失或没有 containers 配置（未初始化）'
    }
    return $cfg
}

function Write-Utf8NoBom([string]$Path, [string]$Content) {
    [IO.File]::WriteAllText($Path, $Content, (New-Object System.Text.UTF8Encoding($false)))
}

function Invoke-Diskpart([string]$ScriptText) {
    # diskpart 只认 ANSI 脚本，内容保持纯 ASCII（规约 A2）
    $dpFile = Join-Path $env:TEMP ("vault-dp-{0}.txt" -f [guid]::NewGuid().ToString('N'))
    [IO.File]::WriteAllText($dpFile, $ScriptText, [Text.Encoding]::ASCII)
    try {
        $out = & diskpart.exe /s $dpFile 2>&1
        $txt = ($out | ForEach-Object { $_.ToString() }) -join "`n"
        if ($LASTEXITCODE -ne 0) { throw "diskpart 失败：`n$txt" }
        return $txt
    } finally {
        Remove-Item -LiteralPath $dpFile -ErrorAction SilentlyContinue
    }
}

function Test-Attached($vhd) {
    try { return [bool](Get-DiskImage -ImagePath $vhd -ErrorAction Stop).Attached } catch { return $false }
}

function Test-TaskExists([string]$name) {
    # PS5.1 坑：EAP=Stop 下 native 命令 stderr 经 2>&1 会变 terminating error——
    # 局部降级 Continue 执行，用退出码判断
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $null = & schtasks.exe /query /tn $name 2>&1 } catch { }
    $ErrorActionPreference = $prevEap
    return ($LASTEXITCODE -eq 0)
}

function Test-VolumeReadable([string]$letter) {
    # 试读卷根目录判定真实锁定状态（规约 B2：BitLocker 状态报表对 VHD 卷不可信）
    try {
        $null = Get-ChildItem -LiteralPath "$letter\" -Force -ErrorAction Stop
        return $true
    } catch { return $false }
}

function Get-ContainerLetter($vhd, $labelHint) {
    # PS5.1 坑：Get-DiskImage 的 DiskNumber 经常为 null（规约 B1）。
    # 用 Get-Disk 的虚拟磁盘总线类型 + 容量匹配定位磁盘，盘符从分区层读/显式分配，
    # 每轮重新查询，15 轮重试，卷标兜底。（移植自快照 76-115 行）
    $imgSize = $null
    try { $imgSize = (Get-DiskImage -ImagePath $vhd -ErrorAction Stop).Size } catch { }
    foreach ($try in 1..15) {
        $disk = $null
        try {
            $disk = Get-Disk -ErrorAction Stop |
                Where-Object { $_.BusType -eq 'File Backed Virtual' -or $_.FriendlyName -like '*Virtual Disk*' } |
                Where-Object { -not $imgSize -or $_.Size -eq $imgSize } |
                Select-Object -First 1
        } catch { }
        if ($disk) {
            try {
                $pL = $disk | Get-Partition -ErrorAction Stop | Where-Object { $_.DriveLetter } | Select-Object -First 1
                if ($pL -and $pL.DriveLetter) { return "$($pL.DriveLetter):" }
                $pN = $disk | Get-Partition -ErrorAction Stop | Where-Object { -not $_.DriveLetter } | Select-Object -First 1
                if ($pN) {
                    $pN | Add-PartitionAccessPath -AssignDriveLetter -ErrorAction Stop | Out-Null
                    $pL = $disk | Get-Partition -ErrorAction Stop | Where-Object { $_.DriveLetter } | Select-Object -First 1
                    if ($pL -and $pL.DriveLetter) { return "$($pL.DriveLetter):" }
                }
            } catch { }
            try {
                $vol = $disk | Get-Volume -ErrorAction SilentlyContinue
                if ($vol -and $vol.DriveLetter) { return "$($vol.DriveLetter):" }
            } catch { }
        }
        Start-Sleep -Seconds 1
    }
    if ($labelHint) {
        try {
            $vol2 = Get-Volume -FileSystemLabel $labelHint -ErrorAction Stop
            if ($vol2 -and $vol2.DriveLetter) { return "$($vol2.DriveLetter):" }
        } catch { }
    }
    return $null
}

function Get-ContainerLetterSafe($vhd, $labelHint) {
    try { return Get-ContainerLetter $vhd $labelHint } catch { return $null }
}

function Apply-NoIndex($rootItem) {
    # 卷根目录该属性系统拒绝直接设置，容错处理；子目录逐级标记（规约 B4）
    try { $rootItem.Attributes = $rootItem.Attributes -bor [IO.FileAttributes]::NotContentIndexed } catch { }
    Get-ChildItem -LiteralPath $rootItem.FullName -Recurse -Force -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { try { $_.Attributes = $_.Attributes -bor [IO.FileAttributes]::NotContentIndexed } catch { } }
}

function Get-RecoveryPasswordsViaManageBde([string]$letter) {
    # manage-bde -protectors -get 解析全部 48 位恢复密码（规约 B9 通道：
    # 本机 WMI 枚举 VHD 卷缺陷下，这是唯一可读途径；输出本地化但 48 位
    # 数字模式（6x8 段）唯一，直接匹配比按标题解析更稳）
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = (& manage-bde.exe -protectors -get $letter 2>&1 | ForEach-Object { $_.ToString() }) -join "`n"
    } catch { $out = '' }
    $ErrorActionPreference = $prevEap
    $list = @()
    foreach ($m in [regex]::Matches($out, '\d{6}-\d{6}-\d{6}-\d{6}-\d{6}-\d{6}-\d{6}-\d{6}')) {
        $list += $m.Value
    }
    return ,@($list)
}

function Get-RecoveryKeyDir([string]$vhd) {
    # 恢复密钥导出目录 = 容器文件所在目录（跟容器走，用户可预期，2026-11-19 用户决策）；
    # 容器目录不可得时回退引擎根
    try {
        $d = Split-Path -Parent $vhd
        if ($d -and (Test-Path -LiteralPath $d -PathType Container)) { return $d }
    } catch { }
    return $VaultRoot
}

function Get-RecoveryKeyFile([string]$vhd) {
    # 恢复密钥文件 = 固定单一文件名（覆盖写，永不累积；2026-11-19 用户反馈多文件混淆）
    return Join-Path (Get-RecoveryKeyDir $vhd) '恢复密钥.txt'
}

function Get-RecoveryKeyFileCandidates([string]$vhd) {
    # 展示/清理用：固定文件 + 历史时间戳文件（新位置 + 旧位置）
    return @(Get-LegacyRecoveryKeyDirs $vhd) | ForEach-Object {
        Get-ChildItem -LiteralPath $_ -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -eq '恢复密钥.txt' -or $_.Name -like '恢复密钥-*.txt' }
    }
}

function Get-LegacyRecoveryKeyDirs([string]$vhd) {
    # 扫描/清理用：新位置（容器目录）+ 旧位置（引擎根，历史文件兼容）
    return @((Get-RecoveryKeyDir $vhd), $VaultRoot) | Select-Object -Unique
}

function Ensure-RecoveryKey($letter, $vhd) {
    # 自愈守护（2026-11-19 用户反馈简化）：仅当双通道（manage-bde/WMI）都读不到恢复密码
    # 时才补建保护器——防止历史累积缺陷复发。**不再自动生成密钥文件**：
    # 文件只在用户显式点「导出 48 位恢复密码」时写入（否则每次解锁都会重新生成，
    # 用户读后删除变成每次都要删）。
    $mbList = Get-RecoveryPasswordsViaManageBde $letter
    $rpText = if ($mbList.Count -gt 0) { $mbList[0] } else { $null }
    if (-not $rpText) {
        try {
            $bl = Get-BitLockerVolume -MountPoint $letter -ErrorAction Stop
            $rp = $bl.KeyProtectors | Where-Object { $_.KeyProtectorType -eq 'RecoveryPassword' } | Select-Object -First 1
            if ($rp -and $rp.RecoveryPassword) { $rpText = $rp.RecoveryPassword }
        } catch { }
    }
    if ($rpText) { return }   # 保护器在位（或至少可读），无事可做
    try {
        Add-BitLockerKeyProtector -MountPoint $letter -RecoveryPasswordProtector -WarningAction SilentlyContinue | Out-Null
    } catch { }
}

function Dismount-Container([string]$vhd) {
    # 卸载，失败用 diskpart detach 兜底（规约 B5）
    try {
        Dismount-DiskImage -ImagePath $vhd -ErrorAction Stop | Out-Null
        return $true
    } catch {
        try {
            Invoke-Diskpart ("select vdisk file=`"{0}`"`ndetach vdisk" -f $vhd) | Out-Null
            return $true
        } catch { return $false }
    }
}

function Protect-ExplorerTabsFrom([string[]]$letters) {
    # D10（2026-11-19）：落锁/卸载前把停在容器盘符的 explorer 标签导航到中性位置。
    # 根因（用户实测多轮）：卷 FS 失效（落锁或卸载）时 Win11 explorer 的窗口级
    # 「标签恢复」会误杀同窗口相邻标签（关 1~2 个甚至全部相邻标签，V: 标签反而
    # 可能存活）。唯一可靠防线 = 让没有任何标签停在容器盘符上。
    # 相比 D9 前旧版（4345551/4c7e886）修复三个漏点：
    #   ① LocationURL 先 Unescape 解码再比较——桌面/文档的真实 file:// 形态、
    #      中文/空量子目录才匹配得上（旧字面比较对 Desktop/文档永远不中 →
    #      回退目标可能撞上已打开位置 → 标签合并净减）
    #   ② 忙碌标签（URL 空/导航未生效）重试导航，最多 3 轮
    #   ③ 确定性等待 8 秒 + 收尾稳定 600ms（旧 3 秒在 explorer 忙时等不完，
    #      导航未生效就落锁卸载 → 误杀回归；符合用户「有时关 1 个有时关全部」
    #      的随机性观察）
    # 返回：导航后仍停在容器盘符的标签数（0=全部安全离开；-1=COM 不可用）
    if (-not $letters -or @($letters).Count -eq 0) { return 0 }
    try { $shell = New-Object -ComObject Shell.Application } catch { return -1 }
    $roots = @(@($letters) | ForEach-Object { ('file:///{0}:/' -f ($_ -replace ':$', '')) })
    # 导航目标回退链（2026-11-19 实测定型，全部经过 Navigate2 真机验证）：
    #   旧版首选「此电脑」CLSID 字符串会让 Navigate2 抛 E_INVALIDARG 且被 catch 吞掉
    #   ——历史多轮修复无效的根因（导航从未生效过）。此电脑的 shell:MyComputerFolder
    #   形式虽能导航但落点 LocationURL 为空（无法占用检测），降为末位兜底；
    #   shell:MyDocuments 在本机稳定抛 0x800704C7（疑 OneDrive 重定向），弃用。
    # 链序：桌面 -> 用户主目录 -> C:\ -> 此电脑。前三级 file:// 精确匹配可检测占用
    # （避免与已打开位置合并净减标签）；全部被占时兜底此电脑（合并风险可接受）。
    $desk = ([Environment]::GetFolderPath('Desktop')) -replace '\\', '/'
    $homeDir = ([Environment]::GetFolderPath('UserProfile')) -replace '\\', '/'
    $targets = @(
        @{ nav = 'shell:Desktop';            eq = ($desk -replace '/$', '') },
        @{ nav = $homeDir;                    eq = ($homeDir -replace '/$', '') },
        @{ nav = 'C:\';                       eq = 'file:///C:' },
        @{ nav = 'shell:MyComputerFolder';    eq = '' }
    )
    function Test-TabOnVault($w) {
        try {
            $raw = [string]$w.LocationURL
            if (-not $raw) { return $false }
            $url = $raw
            try { $url = [uri]::UnescapeDataString($raw) } catch { }
            foreach ($r in $roots) {
                if ($raw.StartsWith($r, [StringComparison]::OrdinalIgnoreCase)) { return $true }
                if ($url.StartsWith($r, [StringComparison]::OrdinalIgnoreCase)) { return $true }
            }
        } catch { }
        return $false
    }

    # 挑第一个当前未打开的目标（解码后 URL 归一化精确比较，防与已有同位置标签合并净减）
    $chosen = $targets[$targets.Count - 1]
    foreach ($t in $targets) {
        if (-not $t.eq) { $chosen = $t; break }   # 无 URL 形态的目标（此电脑）视为未占用
        $eqUrl = $t.eq -replace '^file:///', ''    # 归一化：统一去 scheme、去尾斜杠
        $occupied = $false
        foreach ($w in @($shell.Windows())) {
            try {
                $url = ([string]$w.LocationURL)
                try { $url = [uri]::UnescapeDataString($url) } catch { }
                $url = ($url -replace '^file:///', '') -replace '/$', ''
                if ($url -ieq $eqUrl) { $occupied = $true; break }
            } catch { }
        }
        if (-not $occupied) { $chosen = $t; break }
    }

    $left = 0
    for ($pass = 1; $pass -le 3; $pass++) {
        $left = 0
        foreach ($w in @($shell.Windows())) { if (Test-TabOnVault $w) { $left++ } }
        if ($left -eq 0) { break }
        # 无 break 语义：全部匹配的标签都要导航（一个窗口可含多个容器标签）
        foreach ($w in @($shell.Windows())) {
            if (Test-TabOnVault $w) { try { $w.Navigate2($chosen.nav) } catch { } }
        }
        # 确定性等待：全部离开容器盘符（最多 8 秒）
        $deadline = (Get-Date).AddSeconds(8)
        while ((Get-Date) -lt $deadline) {
            $still = $false
            foreach ($w in @($shell.Windows())) { if (Test-TabOnVault $w) { $still = $true; break } }
            if (-not $still) { $left = 0; break }
            Start-Sleep -Milliseconds 300
        }
        if ($left -eq 0) { break }
    }
    # 收尾稳定：给 explorer 时间消化导航，让标签恢复逻辑彻底安定
    Start-Sleep -Milliseconds 600
    return $left
}

function Start-AgentTranscript([string]$logName) {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
    Start-Transcript -Path (Join-Path $LogDir $logName) | Out-Null
    $script:TranscriptOn = $true
}

# ---------- 动作实现 ----------
# 统一返回: @{ status = 'OK'|'BAD_PASSWORD'|... ; message = ''; data = @{} }
# throw = 致命错误，由顶层 catch 写 ERROR 结果

function Invoke-ActionSetup([hashtable]$p) {
    # 移植自快照 Action-Init（277-400 行），密码改由任务参数提供（交互全部移除）
    $letter = if ($p['letter']) { [string]$p['letter'] } else { 'V' }
    $label  = if ($p['label'])  { [string]$p['label'] }  else { '私密空间' }
    $sizeGB = if ($p['sizeGB']) { [double]$p['sizeGB'] } else { 100.0 }
    $name   = if ($p['containerName']) { [string]$p['containerName'] } else { 'Private.vhdx' }
    if (-not $p['password'] -or ([string]$p['password']).Length -lt 4) { throw '密码至少 4 位' }
    if ($sizeGB -lt 1) { throw '容量上限至少 1 GB' }

    # 容器路径：containerPath（绝对路径，可存任意盘）优先；否则 VaultRoot 下 containerName。
    # 硬约束（规约 A2）：diskpart 脚本纯 ASCII——容器路径必须是英文路径
    if ($p['containerPath'] -and ([string]$p['containerPath']).Trim()) {
        $vhd = ([string]$p['containerPath']).Trim().TrimEnd('\').Replace('/', '\')
        if (-not [IO.Path]::IsPathRooted($vhd)) { throw "容器路径必须是绝对路径（如 D:\Private.vhdx）：$vhd" }
        if (-not ($vhd -match '^[\x21-\x7E]+$')) { throw "容器路径只能包含英文与常规符号（系统限制，不支持中文路径）" }
        # 后缀固定 .vhdx（系统挂载工具按扩展名识别虚拟盘格式）：剥掉任何末尾后缀再统一补
        $vhd = (($vhd -replace '\.[A-Za-z0-9]+$', '') + '.vhdx')
    } else {
        $vhd = Join-Path $VaultRoot $name
    }
    if (Test-Path -LiteralPath $vhd) { throw "容器文件已存在：$vhd（重建请先在「卸载私密盘」里删除）" }
    if (Test-Path -LiteralPath $ConfigPath) { throw 'vault.json 已存在（已完成过初始化）' }
    if (Get-PSDrive -Name $letter -ErrorAction SilentlyContinue) { throw "盘符 $($letter): 已被占用，请换一个盘符" }

    $created = $false
    $warnings = @()
    try {
        # 建容器父目录；盘根（如 F:\LJ.vhdx 的父 F:\）已存在，跳过——
        # New-Item 对盘根路径抛「路径的形式不合法」（规约 B11，与 remove 修复同源）
        $vhdParent = Split-Path -Parent $vhd
        if ($vhdParent -and -not (Test-Path -LiteralPath $vhdParent -PathType Container)) {
            New-Item -ItemType Directory -Path $vhdParent -Force | Out-Null
        }

        # 1. 建容器（动态盘，上限 sizeGB；diskpart 脚本纯 ASCII，中文卷标后置）
        $maxMB = [int]($sizeGB * 1024)
        $dp = @"
create vdisk file="$vhd" maximum=$maxMB type=expandable
attach vdisk
convert gpt
create partition primary
format fs=ntfs unit=64k label=PRIVATE quick
assign letter=$letter
"@
        Invoke-Diskpart $dp | Out-Null
        $created = $true

        # 2. 卷标（Unicode 走 PowerShell）+ 关闭内容索引
        Apply-NoIndex (Get-Item "$($letter):\")
        Set-Volume -DriveLetter $letter -NewFileSystemLabel $label

        # 3. 启用 BitLocker（密码保护器，AES-XTS UsedSpaceOnly）
        $sec = ConvertTo-SecureString -String ([string]$p['password']) -AsPlainText -Force
        Enable-BitLocker -MountPoint "$($letter):" -PasswordProtector -Password $sec -UsedSpaceOnly -SkipHardwareTest -WarningAction SilentlyContinue | Out-Null
        try {
            Add-BitLockerKeyProtector -MountPoint "$($letter):" -RecoveryPasswordProtector -WarningAction SilentlyContinue | Out-Null
        } catch {
            $warnings += "恢复密钥保护器首次创建失败（$($_.Exception.Message)），稍后自动补试"
        }

        # 4. 等加密完成（读不到状态不阻断——B3 缺陷下 WMI 可能抛错；空盘 UsedSpaceOnly 本就秒级）
        foreach ($i in 1..60) {
            try {
                $bl = Get-BitLockerVolume -MountPoint "$($letter):" -ErrorAction Stop
                if ($bl.VolumeStatus -notmatch 'InProgress') { break }
            } catch { break }
            Start-Sleep -Seconds 2
        }

        # 5. 保护器清单轮询（尽力而为：读不到只警告——本机 B3 缺陷，WMI 枚举 VHD 卷保护器常为空，
        #    v0.3 语义即警告不阻断。第 5 轮补试恢复密钥保护器，移植自快照 341-353 行）
        $types = @()
        foreach ($try in 1..10) {
            try {
                $bl = Get-BitLockerVolume -MountPoint "$($letter):" -ErrorAction Stop
                $types = @($bl.KeyProtectors | ForEach-Object { $_.KeyProtectorType })
            } catch { $types = @() }
            if ($types -contains 'Password' -and $types -contains 'RecoveryPassword') { break }
            if ($try -eq 5 -and $types -notcontains 'RecoveryPassword') {
                # manage-bde 二次确认再补建（WMI 读不到 ≠ 没建成，防重复累积——规约 B9/B11）
                $mbRp = Get-RecoveryPasswordsViaManageBde "$($letter):"
                if ($mbRp.Count -eq 0) {
                    try { Add-BitLockerKeyProtector -MountPoint "$($letter):" -RecoveryPasswordProtector -WarningAction SilentlyContinue | Out-Null } catch { }
                } else {
                    break
                }
            }
            Start-Sleep -Milliseconds 800
        }
        if ($types -notcontains 'RecoveryPassword') { $warnings += '恢复密钥保护器清单暂不可读（WMI 枚举缺陷），不影响密码解锁' }

        # 5b. 功能性验证密码保护器（最强验证，绕开 WMI 报表——踩坑实录通用教训）。
        #     走 v0.3 已验证路径：不在同一次挂载会话内 Enable 后立即 Unlock（该路径未验证过），
        #     而是卸载 → 重新挂载 → 密码解锁 → 试读确认，与日常 unlock 完全同款。
        $sec2 = ConvertTo-SecureString -String ([string]$p['password']) -AsPlainText -Force
        try {
            if (-not (Dismount-Container $vhd)) { throw '卸载失败（验证前置）' }
            $null = Mount-DiskImage -ImagePath $vhd -PassThru
            $vletter = Get-ContainerLetter $vhd $label
            if (-not $vletter) { throw '重新挂载后拿不到盘符' }
            Unlock-BitLocker -MountPoint $vletter -Password $sec2 -ErrorAction Stop
            $okv = $false
            foreach ($i in 1..10) {
                if (Test-VolumeReadable $vletter) { $okv = $true; break }
                Start-Sleep -Seconds 1
            }
            if (-not $okv) { throw '重新挂载并解锁后卷仍不可读' }
        } catch {
            throw ("密码保护器功能性验证失败（密码可能未生效）：{0}" -f $_.Exception.Message)
        }
        # 验证通过，卷处于解锁态；恢复密钥导出/快照在此态尽力读取（规约 E1：卸载前取）

        # 6. 导出恢复密钥（双通道：WMI 备 → manage-bde 主，规约 B9——此时卷处于 5b 解锁后
        #    的可读态，manage-bde 实证可读出全部 48 位恢复密码；用 $vletter 重新挂载后的实际盘符）
        $data = @{ letter = $letter; sizeGB = $sizeGB; label = $label; vhdPath = $vhd }
        $keys = @()
        try {
            $bl2 = Get-BitLockerVolume -MountPoint $vletter -ErrorAction Stop
            $rp = $bl2.KeyProtectors | Where-Object { $_.KeyProtectorType -eq 'RecoveryPassword' } | Select-Object -First 1
            if ($rp -and $rp.RecoveryPassword) { $keys += [string]$rp.RecoveryPassword }
        } catch { }
        if ($keys.Count -eq 0) { $keys = Get-RecoveryPasswordsViaManageBde $vletter }
        $data.recoveryKeyExported = $false
        if ($keys.Count -gt 0) {
            $keyFile = Get-RecoveryKeyFile $vhd
            $lines = @("容器: $vhd", "恢复密钥（忘记密码时的唯一保险）——共 $($keys.Count) 个有效恢复密码，任意一个都能解锁：")
            foreach ($k in $keys) { $lines += $k }
            $lines += @('', '请立即把上面的 48 位数字复制到手机/别处保存，然后删除本文件。')
            $lines | Set-Content -LiteralPath $keyFile -Encoding UTF8
            $data.recoveryKeyExported = $true
            $data.recoveryKey = $keys[0]           # 仅结果文件可见（规约 §3.5），展示后由 L1 删除
            $data.recoveryKeys = $keys
            $data.exportedTo = $keyFile
            $warnings += ("恢复密钥已导出到：{0}（抄录后请删除）" -f $keyFile)
        } else {
            $warnings += '恢复密钥暂不可读（双通道都未读到）：解锁状态下可在「恢复密钥」中导出，或创建 U 盘恢复密钥'
        }

        # 7. 状态快照必须在卸载前取（规约 E1；使用重挂后的实际盘符 $vletter）
        $actualLetter = $vletter.TrimEnd(':')
        $actualMount = "$($actualLetter):"
        try {
            $final = Get-BitLockerVolume -MountPoint $actualMount -ErrorAction Stop
            $snap = $final | Select-Object MountPoint, VolumeStatus, ProtectionStatus, EncryptionPercentage,
                @{ n = 'KeyProtectorTypes'; e = { (@($_.KeyProtectors.KeyProtectorType | Sort-Object -Unique) -join ',') } }
            $snap | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $VaultRoot 'init-result.json') -Encoding UTF8
        } catch { $warnings += 'BitLocker 最终状态快照失败（不影响使用）' }

        # 8. 写配置（成功才落盘；失败路径不写，保证 setup 可干净重试）
        $cfgObj = [ordered]@{
            containers = @( [ordered]@{ vhd = $vhd; letter = $actualLetter; label = $label } )
            autoLock = $false
            autoLockMinutes = 30
            sizeGB = $sizeGB
        }
        Write-Utf8NoBom $ConfigPath (($cfgObj | ConvertTo-Json -Depth 5) + "`n")

        # 9. 先落后卸，回锁定态（规约 B5；当前卷处于验证解锁态）
        try { Lock-BitLocker -MountPoint $actualMount -ErrorAction Stop } catch { }
        if (-not (Dismount-Container $vhd)) { $warnings += '卸载失败（容器已落锁，内容不可读），可重启后清理挂载壳' }

        $msg = '初始化完成，容器已锁定'
        if ($warnings.Count -gt 0) { $msg += '；' + ($warnings -join '；') }
        return @{ status = 'OK'; message = $msg; data = $data }
    } catch {
        # 失败清理：卸载 + 删本次创建的残留容器（docs/00 §4.1 错误态）
        try { if ($created -and (Test-Attached $vhd)) { Dismount-Container $vhd | Out-Null } } catch { }
        try { if ($created) { Remove-Item -LiteralPath $vhd -Force -ErrorAction Stop } } catch { }
        throw
    }
}

function Invoke-ActionUnlock([hashtable]$p) {
    # 移植自快照 Action-UnlockStdin（429-497 行）核心流程，密码改由任务参数提供
    if (-not $p['password']) { throw '缺少密码参数' }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]     # 本期单容器（决策 D4）
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在（先初始化）：$vhd" }
    $openExplorer = $true
    if ($p.ContainsKey('openExplorer')) { $openExplorer = [bool]$p['openExplorer'] }

    # 挂载（已在挂载态则跳过）
    $di = Get-DiskImage -ImagePath $vhd -ErrorAction SilentlyContinue
    if (-not $di -or -not $di.Attached) {
        $null = Mount-DiskImage -ImagePath $vhd -PassThru
    }
    $letter = Get-ContainerLetter $vhd $c.label
    if (-not $letter) { throw '挂载成功但拿不到盘符（可运行诊断）' }

    # 试读判定真实状态（规约 B2）
    $readable = $false
    foreach ($i in 1..5) {
        if (Test-VolumeReadable $letter) { $readable = $true; break }
        Start-Sleep -Seconds 1
    }
    if ($readable) {
        # 已处于解锁态
        try { Ensure-RecoveryKey $letter $vhd } catch { }
        if ($openExplorer) { Start-Process explorer.exe "$letter\" }
        return @{ status = 'OK'; message = '私密盘本已解锁'; data = @{ letter = $letter; alreadyUnlocked = $true } }
    }

    # 解锁（密码错 → 卸载回锁定态 → BAD_PASSWORD）
    $sec = ConvertTo-SecureString -String ([string]$p['password']) -AsPlainText -Force
    try {
        Unlock-BitLocker -MountPoint $letter -Password $sec -ErrorAction Stop
    } catch {
        try { Dismount-Container $vhd | Out-Null } catch { }
        return @{ status = 'BAD_PASSWORD'; message = '密码不对，可重试'; data = @{} }
    }

    # 解锁生效验证（落到卷上可能要几秒，轮询试读）
    $okRead = $false
    foreach ($i in 1..8) {
        if (Test-VolumeReadable $letter) { $okRead = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $okRead) { throw "$letter 解锁后仍不可读（可运行诊断）" }

    # 恢复密钥自愈（WMI 读不到时静默跳过，规约 B3）
    try { Ensure-RecoveryKey $letter $vhd } catch { }

    if ($openExplorer) { Start-Process explorer.exe "$letter\" }

    $data = @{ letter = $letter }
    Register-AutoLockTask $p $data
    return @{ status = 'OK'; message = '解锁成功'; data = $data }
}

function Register-AutoLockTask([hashtable]$p, [hashtable]$data) {
    $autoLockMinutes = 0
    if ($p['autoLockMinutes']) { $autoLockMinutes = [int]$p['autoLockMinutes'] }
    if ($autoLockMinutes -le 0) { return }
    $vbsPath = Join-Path $VaultRoot 'run-agent.vbs'
    if (-not (Test-Path -LiteralPath $vbsPath)) {
        $data.autoLockWarning = '自动锁定未生效：run-agent.vbs 缺失（请重启 Alight 或重新运行环境引导）'
    }
    try {
        $at = (Get-Date).AddMinutes($autoLockMinutes)
        $registered = $false
        try {
            $tAction = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbsPath + '" lock')
            $tTrigger = New-ScheduledTaskTrigger -Once -At $at
            $tPrincipal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
            $tSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
            Register-ScheduledTask -TaskName $AutoLockTaskName -Action $tAction -Trigger $tTrigger -Principal $tPrincipal -Settings $tSettings -Force -ErrorAction Stop | Out-Null
            $registered = $true
        } catch { }
        if (-not $registered) {
            $tr = 'wscript.exe "' + $vbsPath + '" lock'
            $shortDateFmt = [System.Globalization.CultureInfo]::CurrentCulture.DateTimeFormat.ShortDatePattern
            $sdStr = $at.ToString($shortDateFmt)
            & schtasks.exe /create /tn $AutoLockTaskName /tr $tr /sc once /sd $sdStr /st ($at.ToString('HH:mm')) /rl highest /f 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) {
                & schtasks.exe /create /tn $AutoLockTaskName /tr $tr /sc once /st ($at.ToString('HH:mm')) /rl highest /f 2>&1 | Out-Null
            }
            $registered = ($LASTEXITCODE -eq 0)
        }
        if ($registered) {
            $data.autoLockAt = $at.ToString('o')
            $data.autoLockMinutes = $autoLockMinutes
            Write-Utf8NoBom (Join-Path $LogDir 'autolock-state.json') (('{{ "autoLockAt": "{0}", "minutes": {1} }}' -f $at.ToString('o'), $autoLockMinutes))
        }
    } catch { }
}

function Read-EngineSettings {
    $sp = Join-Path $VaultRoot 'settings.json'
    if (-not (Test-Path -LiteralPath $sp)) { return $null }
    try { return ([IO.File]::ReadAllText($sp, [Text.Encoding]::UTF8) | ConvertFrom-Json) } catch { return $null }
}

function Get-VaultOccupiers([string]$letter) {
    $drivePrefix = ($letter.TrimEnd(':', '\', '/') + ':\')
    $indexers = @()
    $indexerMap = @{
        'everything'              = 'Everything 索引服务'
        'tools3000_service'       = 'Tools3000 索引服务'
        'tools3000_searchservice' = 'Tools3000 索引服务'
        'searchindexer'           = 'Windows 搜索索引'
    }
    try {
        foreach ($proc in @(Get-Process -ErrorAction SilentlyContinue)) {
            $key = ([string]$proc.ProcessName).ToLowerInvariant()
            if ($indexerMap.ContainsKey($key)) {
                $indexers += $indexerMap[$key]
            }
        }
    } catch { }
    $indexers = @($indexers | Select-Object -Unique)

    $ignored = @(
        'explorer', 'explorer.exe',
        'powershell', 'powershell.exe',
        'wscript', 'wscript.exe',
        'conhost', 'conhost.exe',
        'svchost', 'svchost.exe',
        'searchindexer', 'searchindexer.exe',
        'everything', 'everything.exe',
        'tools3000_service', 'tools3000_service.exe',
        'tools3000_searchservice', 'tools3000_searchservice.exe'
    )
    $activeProcesses = @()
    try {
        $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
        foreach ($proc in $procs) {
            if ($proc.ProcessId -eq $PID) { continue }
            $nameLower = ([string]$proc.Name).ToLowerInvariant()
            if ($ignored -contains $nameLower) { continue }
            $exePath = [string]$proc.ExecutablePath
            $cmdLine = [string]$proc.CommandLine
            $matchExe = $exePath -and ($exePath.IndexOf($drivePrefix, [StringComparison]::OrdinalIgnoreCase) -ge 0)
            $matchCmd = $cmdLine -and ($cmdLine.IndexOf($drivePrefix, [StringComparison]::OrdinalIgnoreCase) -ge 0)
            if ($matchExe -or $matchCmd) {
                if ($proc.Name) { $activeProcesses += [string]$proc.Name }
            }
        }
    } catch { }
    $activeProcesses = @($activeProcesses | Select-Object -Unique)

    return @{
        indexers        = @($indexers)
        activeProcesses = @($activeProcesses)
    }
}

function Invoke-ActionLock([hashtable]$p = @{}) {
    # 决策 D10（2026-11-19 用户决策，取代 D9）：锁定 = 导航走标签 -> 落锁 -> 卸载，
    # 盘符消失（回到用户熟悉的观感）。D9（只落锁保留挂载壳）实测仍会误杀相邻
    # 标签——卷 FS 失效（落锁瞬间）是根因，与是否卸载无关；防误杀唯一可靠手段
    # = 落锁前导航清场（详见 Protect-ExplorerTabsFrom）。
    $lockFailed = @()     # 落锁失败 → 内容仍可读，红警（绝不硬拔）
    $dismountFailed = @() # 落锁成功但卸载失败 → 内容已不可读，黄警（挂载壳残留）
    $allIndexers = @()
    $allActiveProcs = @()
    $usedForceDismount = $false

    $force = [bool]($p -and $p.ContainsKey('force') -and $p['force'])
    $isAutoLock = ($p -and ([string]$p['source'] -eq 'autolock'))
    $engSet = Read-EngineSettings
    $autoLockForceOnIdle = $true
    if ($engSet -and $null -ne $engSet.autoLockForceOnIdle -and ($engSet.autoLockForceOnIdle -eq $false)) {
        $autoLockForceOnIdle = $false
    }

    $cfg = Read-ConfigFile
    if (-not $cfg) {
        return @{ status = 'OK'; message = '未初始化，无需锁定'; data = @{} }
    }

    # ① 落锁前导航清场（先于任何 FS 失效动作）
    $letters = @($cfg.containers | ForEach-Object { $_.letter } | Where-Object { $_ })
    $tabsLeft = 0
    try { $tabsLeft = Protect-ExplorerTabsFrom -letters $letters } catch { }

    # ② 逐容器：先落锁、后卸载（顺序即安全设计，规约 B5；解锁态绝不卸载）
    foreach ($c in $cfg.containers) {
        $vhd = $c.vhd
        if (-not (Test-Attached $vhd)) { continue }
        $letter = Get-ContainerLetterSafe $vhd $c.label
        if (-not $letter) { $lockFailed += $vhd; continue }
        $lockOk = $false
        try {
            Lock-BitLocker -MountPoint $letter -ErrorAction Stop
            $lockOk = $true
        } catch { }
        if (-not $lockOk) {
            Start-Sleep -Milliseconds 600
            try {
                Lock-BitLocker -MountPoint $letter -ErrorAction Stop
                $lockOk = $true
            } catch { }
        }
        if (-not $lockOk) {
            $occ = Get-VaultOccupiers $letter
            $allIndexers += @($occ.indexers)
            $allActiveProcs += @($occ.activeProcesses)
            $shouldForce = $force -or ($autoLockForceOnIdle -and @($occ.activeProcesses).Count -eq 0)
            if ($shouldForce) {
                try {
                    Lock-BitLocker -MountPoint $letter -ForceDismount -ErrorAction Stop
                    $becameUnreadable = $false
                    foreach ($i in 1..25) {
                        if (-not (Test-VolumeReadable $letter)) { $becameUnreadable = $true; break }
                        Start-Sleep -Milliseconds 200
                    }
                    if ($becameUnreadable) {
                        $lockOk = $true
                        $usedForceDismount = $true
                    }
                } catch { }
            }
        }
        if (-not $lockOk) { $lockFailed += $vhd; continue }
        try { Dismount-DiskImage -ImagePath $vhd -ErrorAction Stop | Out-Null } catch { }
        if (Test-Attached $vhd) {
            # 已落锁（内容不可读），detach 兜底清挂载壳
            if (-not (Dismount-Container $vhd)) { $dismountFailed += $vhd }
        }
    }

    $allIndexers = @($allIndexers | Select-Object -Unique)
    $allActiveProcs = @($allActiveProcs | Select-Object -Unique)
    $autoLockStatePath = Join-Path $LogDir 'autolock-state.json'

    if ($lockFailed.Count -gt 0) {
        if ($allActiveProcs.Count -gt 0) {
            $failMsg = "私密盘正被程序占用（$($allActiveProcs -join '、')），锁定失败，内容仍处于解锁状态。请关闭相关程序后重试，或在保险库面板点击「强制锁定」"
        } elseif ($allIndexers.Count -gt 0) {
            $failMsg = "后台索引服务（$($allIndexers -join '、')）正在读取私密盘，常规锁定被拦截，内容仍处于解锁状态。可在设置中开启「锁定时允许安全断开后台索引占用」，或在保险库面板点击「强制锁定」"
        } else {
            $failMsg = '有后台程序正在占用私密盘，常规锁定未成功，内容仍处于解锁状态。请关闭相关程序后重试，或在保险库面板点击「强制锁定」'
        }
        if ($isAutoLock) {
            try {
                $stateObj = [ordered]@{}
                if (Test-Path -LiteralPath $autoLockStatePath) {
                    try {
                        $existing = [IO.File]::ReadAllText($autoLockStatePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
                        if ($existing.autoLockAt) { $stateObj.autoLockAt = [string]$existing.autoLockAt }
                        if ($existing.minutes) { $stateObj.minutes = [int]$existing.minutes }
                    } catch { }
                }
                $stateObj.failedAt = (Get-Date).ToString('o')
                $stateObj.reason = $failMsg
                Write-Utf8NoBom $autoLockStatePath ($stateObj | ConvertTo-Json -Compress)
            } catch { }
        }
        return @{
            status  = 'OCCUPIED'
            message = $failMsg
            data    = @{
                canForce        = $true
                lockFailed      = $lockFailed
                dismountFailed  = $dismountFailed
                suspectIndexers = @($allIndexers)
                activeProcesses = @($allActiveProcs)
            }
        }
    }

    # 仅在全部容器真正落锁成功时取消自动锁定任务与状态文件（决策 D2）
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & schtasks.exe /delete /tn $AutoLockTaskName /f 2>&1 | Out-Null } catch { }
    $ErrorActionPreference = $prevEap
    try { Remove-Item -LiteralPath $autoLockStatePath -Force -ErrorAction SilentlyContinue } catch { }

    if ($dismountFailed.Count -gt 0) {
        return @{ status = 'OK'; message = '已落锁（内容不可读），但挂载壳卸载失败，可重启后清理'; data = @{ dismountFailed = $dismountFailed; tabsLeft = $tabsLeft } }
    }

    # ③ 自动备份：容器已卸载，整份密文文件复制（分离态最安全），
    # 时间戳命名 + 滚动保留 N 份。失败静默不影响锁定结果
    $ab = Invoke-AutoBackup
    $msg = if ($usedForceDismount) { '已安全断开占用并锁定，盘符已卸载' } else { '锁定成功，盘符已卸载' }
    if ($tabsLeft -gt 0) { $msg = "$msg（$tabsLeft 个标签未能移出容器盘符，若标签有异常请手动检查）" }
    if ($ab) { $msg = $msg + '；' + $ab }
    return @{ status = 'OK'; message = $msg; data = @{ tabsLeft = $tabsLeft; forced = $usedForceDismount } }
}

function Invoke-AutoBackup {
    # 读 Alight 同步的 settings.json，按间隔/保留份数自动备份
    $sp = Join-Path $VaultRoot 'settings.json'
    if (-not (Test-Path -LiteralPath $sp)) { return $null }
    $set = $null
    try { $set = [IO.File]::ReadAllText($sp, [Text.Encoding]::UTF8) | ConvertFrom-Json } catch { return $null }
    if (-not $set.backupEnabled) { return $null }
    $cfg = Read-ConfigFile
    if (-not $cfg -or -not @($cfg.containers)[0]) { return $null }
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { return $null }
    # 决策 D10：锁定=卸载，常态下容器已分离（直接拷密文文件最安全）；仅解锁态拒绝（数据不一致风险）。
    # 挂载但锁定（D9 时代残留壳）同样安全可拷；attached 判定只为识别解锁态。
    if (Test-Attached $vhd) {
        $l2 = Get-ContainerLetterSafe $vhd $c.label
        if ($l2 -and (Test-VolumeReadable $l2)) { return $null }   # 解锁中：拒绝
    }

    $dir = if ($set.backupDir) { [string]$set.backupDir } else { Split-Path -Parent $vhd }
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        try { New-Item -ItemType Directory -Path $dir -Force | Out-Null } catch { return $null }
    }
    $base = Split-Path -Leaf $vhd
    $base = $base -replace '\.vhdx$', ''
    $prefix = "$base-backup-"
    $interval = [double]([string]$set.backupIntervalHours)
    if ($interval -lt 0) { $interval = 0 }
    $keep = [int]([string]$set.backupKeep)
    if ($keep -lt 1) { $keep = 3 }

    $existing = @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like "$prefix*.vhdx" } | Sort-Object LastWriteTime -Descending)
    $latest = $existing | Select-Object -First 1
    if ($latest -and $interval -gt 0 -and ((Get-Date) - $latest.LastWriteTime).TotalHours -lt $interval) {
        return $null   # 未到间隔
    }

    $ts = Get-Date -Format 'yyyyMMdd-HHmmss'
    $target = Join-Path $dir ("{0}{1}.vhdx" -f $prefix, $ts)
    try {
        Copy-Item -LiteralPath $vhd -Destination $target -Force -ErrorAction Stop
    } catch { return $null }
    # 滚动清理：保留最近 keep 份
    $all = @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like "$prefix*.vhdx" } | Sort-Object LastWriteTime -Descending)
    $all | Select-Object -Skip $keep | Remove-Item -Force -ErrorAction SilentlyContinue
    return ("已自动备份容器（保留最近 $keep 份）：$target")
}

function Invoke-ActionStatus {
    # 移植自快照 Action-Status（508-531 行），输出结构化 data 供 L1/诊断使用
    $cfg = Read-ConfigFile
    $data = [ordered]@{
        engineElevated = Test-IsAdmin
        configExists = [bool]$cfg
        initialized = $false
        containerExists = $false
        attached = $false
        readable = $false
        unlocked = $false
        letter = $null
        mountedLetter = $null
        label = $null
        vhdPath = $null
        sizeLimitGB = $null
        fileUsedMB = $null
        volumeUsedGB = $null
        volumeFreeGB = $null
        bitlockerStatus = $null
    }
    if (-not $cfg) {
        return @{ status = 'OK'; message = '未初始化'; data = $data }
    }
    $c = @($cfg.containers)[0]
    if (-not $c) {
        return @{ status = 'OK'; message = 'vault.json 缺少容器配置（异常，请运行卸载清理后重新初始化）'; data = $data }
    }
    $data.vhdPath = $c.vhd
    $data.letter = $c.letter
    $data.label = $c.label
    if ($cfg.sizeGB) { $data.sizeLimitGB = [double]$cfg.sizeGB }

    if (-not (Test-Path -LiteralPath $c.vhd)) {
        return @{ status = 'OK'; message = '未初始化（容器文件不存在）'; data = $data }
    }
    $data.initialized = $true
    $data.containerExists = $true
    $data.fileUsedMB = [math]::Round((Get-Item -LiteralPath $c.vhd).Length / 1MB, 1)

    if (-not (Test-Attached $c.vhd)) {
        return @{ status = 'OK'; message = '已锁定'; data = $data }
    }
    $data.attached = $true
    $letter = Get-ContainerLetterSafe $c.vhd $c.label
    $data.mountedLetter = $letter
    if (-not $letter) {
        return @{ status = 'OK'; message = '已挂载但拿不到盘符（异常态，可运行诊断）'; data = $data }
    }
    if (Test-VolumeReadable $letter) {
        $data.readable = $true
        $data.unlocked = $true
        try {
            $vol = Get-Volume -DriveLetter $letter.TrimEnd(':') -ErrorAction Stop
            $data.volumeUsedGB = [math]::Round(($vol.Size - $vol.SizeRemaining) / 1GB, 2)
            $data.volumeFreeGB = [math]::Round($vol.SizeRemaining / 1GB, 2)
        } catch { }
    }
    # BitLocker 报表只作参考（规约 B2），读不到不视为错误（规约 B3）
    try {
        $bl = Get-BitLockerVolume -MountPoint $letter -ErrorAction Stop
        $data.bitlockerStatus = "$($bl.VolumeStatus)/$($bl.ProtectionStatus)"
    } catch { }
    if ($data.unlocked) {
        return @{ status = 'OK'; message = "已解锁（$letter）"; data = $data }
    }
    return @{ status = 'OK'; message = '已挂载但处于锁定状态'; data = $data }
}

# ---------- 维护动作（P5，docs/01 §4.1） ----------

function Invoke-ActionUnlockRecovery([hashtable]$p) {
    # 恢复密钥解锁：48 位恢复密码 或 .bek 外部密钥文件（决策 D8 忘密码兜底）
    $hasRp = $p['recoveryPassword'] -and ([string]$p['recoveryPassword']).Trim().Length -gt 0
    $hasBek = $p['bekPath'] -and (Test-Path -LiteralPath ([string]$p['bekPath']))
    if (-not $hasRp -and -not $hasBek) { throw '缺少恢复密码或 .bek 密钥文件（文件不存在）' }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $openExplorer = $true
    if ($p.ContainsKey('openExplorer')) { $openExplorer = [bool]$p['openExplorer'] }

    $di = Get-DiskImage -ImagePath $vhd -ErrorAction SilentlyContinue
    if (-not $di -or -not $di.Attached) { $null = Mount-DiskImage -ImagePath $vhd -PassThru }
    $letter = Get-ContainerLetter $vhd $c.label
    if (-not $letter) { throw '挂载成功但拿不到盘符' }

    $readable = $false
    foreach ($i in 1..5) { if (Test-VolumeReadable $letter) { $readable = $true; break }; Start-Sleep -Seconds 1 }
    if (-not $readable) {
        try {
            if ($hasBek) {
                Unlock-BitLocker -MountPoint $letter -RecoveryKeyPath ([string]$p['bekPath']) -ErrorAction Stop
            } else {
                Unlock-BitLocker -MountPoint $letter -RecoveryPassword ([string]$p['recoveryPassword']).Trim() -ErrorAction Stop
            }
        } catch {
            try { Dismount-Container $vhd | Out-Null } catch { }
            return @{ status = 'BAD_RECOVERY'; message = '恢复密钥无效，可重试'; data = @{} }
        }
        $okRead = $false
        foreach ($i in 1..10) { if (Test-VolumeReadable $letter) { $okRead = $true; break }; Start-Sleep -Seconds 1 }
        if (-not $okRead) { throw '恢复密钥解锁后卷仍不可读' }
    }
    if ($openExplorer) { Start-Process explorer.exe "$letter\" }
    $data = @{ letter = $letter }
    Register-AutoLockTask $p $data
    return @{ status = 'OK'; message = '恢复密钥解锁成功'; data = $data }
}

function Invoke-ActionChangePassword([hashtable]$p) {
    # BitLocker 硬限制：密码保护器每卷唯一（0x80310031）——改密码必须「先删旧 → 再加新」。
    # 决策 D6（v0.4 修正）：B3 枚举失败时无法安全改密码，如实报错（而非新旧并存）；
    # 删旧成功后加新失败 → 立即用旧密码恢复保护器，绝不让卷失去密码钥匙。
    if (-not $p['newPassword']) { throw '缺少新密码参数' }
    if (([string]$p['newPassword']).Length -lt 4) { throw '新密码至少 4 位' }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }

    $di = Get-DiskImage -ImagePath $vhd -ErrorAction SilentlyContinue
    if (-not $di -or -not $di.Attached) { $null = Mount-DiskImage -ImagePath $vhd -PassThru }
    $letter = Get-ContainerLetter $vhd $c.label
    if (-not $letter) { throw '挂载成功但拿不到盘符' }
    # D10：改密中途要卸载，先把停在容器盘符的标签导航走（防 Win11 标签恢复误杀相邻标签）
    try { Protect-ExplorerTabsFrom -letters @($letter) | Out-Null } catch { }

    $newSec = ConvertTo-SecureString -String ([string]$p['newPassword']) -AsPlainText -Force
    $oldSec = if ($p['oldPassword']) { ConvertTo-SecureString -String ([string]$p['oldPassword']) -AsPlainText -Force } else { $null }
    # 凭证门（2026-11-20 用户决策）：改密码必须验证旧密码——无论解锁与否，UI 为静态表单。
    # 解锁态也先落锁再以旧密码解锁（Unlock-BitLocker 是 B3 下唯一可靠的密码校验通道）；
    # 恢复密码通道保留为引擎 API 能力（UI 不再提供，忘旧密码用户走「恢复密钥解锁」）。

    $hasOld = $p['oldPassword'] -and ([string]$p['oldPassword']).Length -gt 0
    $hasRp = $p['recoveryPassword'] -and ([string]$p['recoveryPassword']).Trim().Length -gt 0
    if (-not $hasOld -and -not $hasRp) {
        try { Dismount-Container $vhd | Out-Null } catch { }
        return @{ status = 'ERROR'; message = '需要旧密码（忘记旧密码时，可先用「恢复密钥解锁」再修改）'; data = @{} }
    }

    if (-not (Test-VolumeReadable $letter)) {
        # 锁定态：旧密码 / 恢复密码二选一解锁（解锁即完成校验；BAD_* 时不做任何修改，卸载回锁定态）
        if ($hasRp) {
            try {
                # -RecoveryPassword 参数只收明文字符串（-Password 才是 SecureString，二者不可混）
                Unlock-BitLocker -MountPoint $letter -RecoveryPassword ([string]$p['recoveryPassword']).Trim() -ErrorAction Stop
            } catch {
                try { Dismount-Container $vhd | Out-Null } catch { }
                return @{ status = 'BAD_RECOVERY'; message = '恢复密钥无效，未做任何修改'; data = @{} }
            }
        } else {
            try {
                Unlock-BitLocker -MountPoint $letter -Password $oldSec -ErrorAction Stop
            } catch {
                try { Dismount-Container $vhd | Out-Null } catch { }
                return @{ status = 'BAD_OLD_PASSWORD'; message = '旧密码不对，未做任何修改'; data = @{} }
            }
        }
        $okRead = $false
        foreach ($i in 1..10) { if (Test-VolumeReadable $letter) { $okRead = $true; break }; Start-Sleep -Seconds 1 }
        if (-not $okRead) { throw '凭证解锁后卷仍不可读' }
    } else {
        # 解锁态：同样必须验证旧密码——先落锁再以旧密码解锁。
        # 落锁失败（文件被占用）如实报错、不动密码，保持解锁态原样，绝不硬拔
        try {
            Lock-BitLocker -MountPoint $letter -ErrorAction Stop
        } catch {
            return @{ status = 'ERROR'; message = '无法落锁以验证旧密码（私密盘可能正被程序占用）：请关闭正在使用私密盘的程序后重试；本次未做任何修改'; data = @{} }
        }
        try {
            Unlock-BitLocker -MountPoint $letter -Password $oldSec -ErrorAction Stop
        } catch {
            try { Dismount-Container $vhd | Out-Null } catch { }
            return @{ status = 'BAD_OLD_PASSWORD'; message = '旧密码不对，未做任何修改'; data = @{} }
        }
        $okRead = $false
        foreach ($i in 1..10) { if (Test-VolumeReadable $letter) { $okRead = $true; break }; Start-Sleep -Seconds 1 }
        if (-not $okRead) { throw '凭证解锁后卷仍不可读' }
    }

    # 删旧 + 加新走 manage-bde 通道（-delete -type Password 无需 WMI 枚举 ID；-pw 交互灌密码两遍），
    # 完全绕开规约 B3 的 WMI 枚举缺陷。管理运行时局部降级 EAP（native stderr 坑）+ 灌 Y 防 Y/N 确认挂起。
    $oldPw = [string]$p['oldPassword']
    $newPw = [string]$p['newPassword']
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $d1 = ('Y' + [Environment]::NewLine) | & manage-bde.exe -protectors -delete $letter -type Password 2>&1
    } catch { $d1 = @($_.Exception.Message) }
    $deleteOk = ($LASTEXITCODE -eq 0)
    if ($deleteOk) {
        # 添加用 PS cmdlet（密码参数化无交互；manage-bde -pw 需控制台交互，任务上下文句柄无效）
        try {
            Add-BitLockerKeyProtector -MountPoint $letter -PasswordProtector -Password $newSec -WarningAction SilentlyContinue -ErrorAction Stop | Out-Null
            $addOk = $true
        } catch { $d2 = @($_.Exception.Message); $addOk = $false }
    }
    $ErrorActionPreference = $prevEap

    if (-not $deleteOk) {
        # 删除都没成功 = 密码未动，安全退出（如实报告）
        try { Lock-BitLocker -MountPoint $letter -ErrorAction SilentlyContinue } catch { }
        try { Dismount-Container $vhd | Out-Null } catch { }
        return @{ status = 'ERROR'; message = '删除旧密码保护器失败（manage-bde 通道，密码未变）：' + (($d1 | ForEach-Object { $_.ToString() }) -join ' ').Trim(); data = @{} }
    }
    if (-not $addOk) {
        # 删除成功但添加失败 → 立即恢复密码保护器（cmdlet），绝不让卷失去密码钥匙。
        # 恢复密码路径（旧密码未知）无法恢复密码保护器——如实告知仅剩恢复密钥可解锁
        $fallbackMsg = ''
        if ($oldSec) {
            try {
                Add-BitLockerKeyProtector -MountPoint $letter -PasswordProtector -Password $oldSec -WarningAction SilentlyContinue -ErrorAction Stop | Out-Null
                $fallbackMsg = '已恢复旧密码，请立即用旧密码验证解锁'
            } catch { $fallbackMsg = '旧密码恢复也失败——当前仅恢复密钥（48 位密码/U 盘 .bek）可解锁，请运行诊断' }
        } else {
            $fallbackMsg = '旧密码未知无法恢复——当前仅恢复密钥（48 位密码/U 盘 .bek）可解锁，请重试修改密码'
        }
        try { Lock-BitLocker -MountPoint $letter -ErrorAction SilentlyContinue } catch { }
        try { Dismount-Container $vhd | Out-Null } catch { }
        return @{ status = 'ERROR'; message = '新密码添加失败（' + $fallbackMsg + '）：' + (($d2 | ForEach-Object { $_.ToString() }) -join ' ').Trim(); data = @{} }
    }

    # 端到端验证：落锁 → 新密码解锁 → 试读
    try { Lock-BitLocker -MountPoint $letter -ErrorAction Stop } catch { }
    Start-Sleep -Seconds 1
    $verified = $false
    try {
        Unlock-BitLocker -MountPoint $letter -Password $newSec -ErrorAction Stop
        foreach ($i in 1..8) { if (Test-VolumeReadable $letter) { $verified = $true; break }; Start-Sleep -Seconds 1 }
    } catch { }
    if (-not $verified) {
        try { Lock-BitLocker -MountPoint $letter -ErrorAction SilentlyContinue } catch { }
        try { Dismount-Container $vhd | Out-Null } catch { }
        throw '新密码验证失败（异常场景）——请立即用旧密码或恢复密钥尝试解锁并运行诊断'
    }

    # 收尾：落锁卸载（当前为验证解锁态）
    try { Lock-BitLocker -MountPoint $letter -ErrorAction Stop } catch { }
    $note = ''
    if (-not (Dismount-Container $vhd)) { $note = '卸载失败（已落锁，内容不可读）' }
    # 安全提示（2026-11-19）：48 位恢复密码不随改密码轮换——旧恢复码仍可解锁容器
    $msg = '密码已修改（已用新密码验证）。注意：48 位恢复密码未变仍可解锁容器；如怀疑泄露，可在「恢复密钥」页轮换'
    if ($note) { $msg += '；' + $note }
    return @{ status = 'OK'; message = $msg; data = @{ oldKept = $false; note = $note } }
}

function Invoke-ActionBackup([hashtable]$p) {
    # 数据安全兜底（2026-11-19 用户扩展）：锁定态下对容器文件做密文级整份复制。
    # 必须锁定态——复制解锁中的容器会得到数据不一致的废件
    if (-not $p['targetPath']) { throw '缺少 targetPath 参数' }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $srcSize = (Get-Item -LiteralPath $vhd).Length

    $target = ([string]$p['targetPath']).Trim().TrimEnd('\').Replace('/', '\')
    if (-not [IO.Path]::IsPathRooted($target)) { throw "备份路径必须是绝对路径（如 D:\Backup\LJ-backup.vhdx）：$target" }
    if (-not ($target -match '^[\x21-\x7E]+$')) { throw "备份路径只能包含英文与常规符号（系统限制）" }
    if ($target -notmatch '\.vhdx$') { $target += '.vhdx' }
    if ($target -ieq $vhd) { throw '备份路径不能与容器文件相同' }
    if (Test-Path -LiteralPath $target) { throw "备份目标已存在：$target" }
    $tParent = Split-Path -Parent $target
    if ($tParent -and -not (Test-Path -LiteralPath $tParent -PathType Container)) {
        # 盘根禁区（规约 B11）：父目录存在才建
        New-Item -ItemType Directory -Path $tParent -Force | Out-Null
    }
    # 目标盘剩余空间校验
    $tVol = Get-Volume -FilePath ($tParent + '\') -ErrorAction SilentlyContinue
    if (-not $tVol) {
        $qual = Split-Path -Qualifier $tParent
        if ($qual) { $tVol = Get-Volume -DriveLetter ($qual.TrimEnd(':')) -ErrorAction SilentlyContinue }
    }
    if ($tVol -and $srcSize -gt $tVol.SizeRemaining) {
        throw ("备份目标盘空间不足：需要 {0:N1} GB，剩余 {1:N1} GB" -f ($srcSize / 1GB), ($tVol.SizeRemaining / 1GB))
    }

    if (Test-Attached $vhd) { throw '容器处于挂载/解锁状态——备份必须在锁定态执行（解锁中复制会得到不一致数据），请先锁定' }

    Copy-Item -LiteralPath $vhd -Destination $target -Force -ErrorAction Stop
    $outSize = (Get-Item -LiteralPath $target).Length
    if ($outSize -ne $srcSize) {
        try { Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue } catch { }
        throw ("备份后大小不一致（源 {0:N0} / 备份 {1:N0}）——已删除损坏备份，请重试" -f $srcSize, $outSize)
    }
    return @{ status = 'OK'; message = ("备份完成（密文级，同样受密码保护）：{0}" -f $target); data = @{ backupPath = $target; sizeMB = [math]::Round($srcSize / 1MB, 1) } }
}

function Invoke-ActionResize([hashtable]$p) {
    # 决策 D7：只扩大不收缩。扩容器上限（diskpart）+ 扩分区 + 扩 NTFS 文件系统，
    # 需要短暂解锁（文件系统扩展要求卷可访问），完成后落锁回锁定态
    if (-not $p['sizeGB']) { throw '缺少 sizeGB 参数' }
    if (-not $p['password']) { throw '缺少密码参数（扩容需短暂解锁以扩展文件系统）' }
    $newGB = [double]$p['sizeGB']
    if ($newGB -lt 1) { throw '容量上限至少 1 GB' }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $curGB = if ($cfg.sizeGB) { [double]$cfg.sizeGB } else { 100.0 }
    if ($newGB -le $curGB) { throw ("只支持扩大：当前上限 {0} GB，新值必须更大（决策 D7 不支持收缩）" -f $curGB) }
    if (Test-Attached $vhd) { throw '容器处于挂载状态，请先锁定再扩容' }

    # 宿主物理盘剩余空间校验
    $hostVol = Get-Volume -FilePath $vhd -ErrorAction SilentlyContinue
    if (-not $hostVol) {
        $qual = Split-Path -Qualifier $vhd
        if ($qual) { $hostVol = Get-Volume -DriveLetter ($qual.TrimEnd(':')) -ErrorAction SilentlyContinue }
    }
    if ($hostVol) {
        $need = ($newGB - $curGB) * 1GB
        if ($need -gt $hostVol.SizeRemaining) {
            throw ("宿主盘空间不足：扩容需额外 {0:N1} GB，剩余 {1:N1} GB" -f ($need / 1GB), ($hostVol.SizeRemaining / 1GB))
        }
    }

    $sec = ConvertTo-SecureString -String ([string]$p['password']) -AsPlainText -Force
    $newMB = [int]($newGB * 1024)
    $letter = $null
    try {
        # 1. 扩容器上限（锁定态，数据不动）
        Invoke-Diskpart ("select vdisk file=`"{0}`"`nexpand vdisk maximum={1}" -f $vhd, $newMB) | Out-Null
        # 2. 挂载 → 解锁 → 扩分区 → 扩文件系统（规约 B6：挂载后轮询等就绪）
        $null = Mount-DiskImage -ImagePath $vhd -PassThru
        $letter = Get-ContainerLetter $vhd $c.label
        if (-not $letter) { throw '扩容挂载后拿不到盘符' }
        try {
            Unlock-BitLocker -MountPoint $letter -Password $sec -ErrorAction Stop
        } catch {
            return @{ status = 'BAD_PASSWORD'; message = '密码不对，扩容未执行'; data = @{} }
        }
        $okRead = $false
        foreach ($i in 1..10) { if (Test-VolumeReadable $letter) { $okRead = $true; break }; Start-Sleep -Seconds 1 }
        if (-not $okRead) { throw '解锁后卷不可读（扩容中断）' }
        $dl = $letter.TrimEnd(':')
        $max = (Get-PartitionSupportedSize -DriveLetter $dl -ErrorAction Stop).SizeMax
        Resize-Partition -DriveLetter $dl -Size $max -ErrorAction Stop
        try { Resize-Volume -DriveLetter $dl -Size $max -ErrorAction Stop } catch { }
        $vol = Get-Volume -DriveLetter $dl -ErrorAction Stop
        $volGB = [math]::Round($vol.Size / 1GB, 1)
    } finally {
        # 3. 无论成败：先落后卸，回锁定态（$letter 已含冒号如 "V:"，避免拼接双冒号 "V::"）
        if ($letter) {
            $mountPt = ($letter.TrimEnd(':') + ':')
            try { Lock-BitLocker -MountPoint $mountPt -ErrorAction SilentlyContinue } catch { }
        }
        try { Dismount-Container $vhd | Out-Null } catch { }
    }

    # 4. 更新配置上限
    try {
        $out = [ordered]@{ }
        $out.containers = @($cfg.containers)
        $out.autoLock = $cfg.autoLock
        $out.autoLockMinutes = $cfg.autoLockMinutes
        $out.sizeGB = $newGB
        Write-Utf8NoBom $ConfigPath (($out | ConvertTo-Json -Depth 5) + "`n")
    } catch { }

    return @{ status = 'OK'; message = ("扩容完成：上限 {0} GB → {1} GB（卷 {2} GB）" -f $curGB, $newGB, $volGB); data = @{ oldSizeGB = $curGB; newSizeGB = $newGB; volumeGB = $volGB } }
}

function Invoke-ActionAdd([hashtable]$p) {
    # 整目录搬入（robocopy /MOVE 直删原位置不经回收站；退出码 ≥8 才算失败，规约 E2）
    if (-not $p['sourcePath']) { throw '缺少 sourcePath 参数' }
    $src = [string]$p['sourcePath']
    if (-not (Test-Path -LiteralPath $src -PathType Container)) { throw "源目录不存在：$src" }
    $src = (Resolve-Path -LiteralPath $src).Path
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Attached $vhd)) { throw '容器未挂载（请先解锁私密盘）' }
    $letter = Get-ContainerLetterSafe $vhd $c.label
    if (-not $letter) { throw '挂载但拿不到盘符' }
    if (-not (Test-VolumeReadable $letter)) { throw '容器处于锁定状态（请先解锁）' }
    $name = Split-Path -Leaf $src
    if ($p['targetName'] -and ([string]$p['targetName']).Trim()) {
        $customName = ([string]$p['targetName']).Trim()
        if ($customName -eq '..' -or $customName -eq '.' -or $customName.Contains('\') -or $customName.Contains('/') -or $customName.Contains(':')) {
            throw "目标目录名非法（不能包含路径分隔符或 ..）：$customName"
        }
        $name = $customName
    }
    $dest = Join-Path "$letter\" $name
    if (Test-Path -LiteralPath $dest) { throw "容器里已有同名目录：$dest" }
    $srcBytes = (Get-ChildItem -LiteralPath $src -Recurse -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
    if ($srcBytes) {
        $vol = Get-Volume -DriveLetter $letter.TrimEnd(':') -ErrorAction Stop
        if ($srcBytes -gt $vol.SizeRemaining) {
            throw ("容器空间不足：需要 {0:N1} GB，剩余 {1:N1} GB" -f ($srcBytes / 1GB), ($vol.SizeRemaining / 1GB))
        }
    }
    & robocopy.exe $src $dest /E /MOVE /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { throw "robocopy 失败（代码 $rc）。源目录未受影响，请检查后重试。" }
    Apply-NoIndex (Get-Item -LiteralPath $dest)
    return @{ status = 'OK'; message = ("搬入完成（原目录已删除，不经回收站）"); data = @{ source = $src; dest = $dest } }
}

function Invoke-ActionRemove([hashtable]$p) {
    # 整目录搬出容器
    if (-not $p['innerPath'] -or -not $p['targetPath']) { throw '缺少 innerPath/targetPath 参数' }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Attached $vhd)) { throw '容器未挂载（请先解锁私密盘）' }
    $letter = Get-ContainerLetterSafe $vhd $c.label
    if (-not $letter) { throw '挂载但拿不到盘符' }
    $inside = ([string]$p['innerPath']).TrimEnd('\')
    $prefix = "$letter\"
    if (-not $inside.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "目录必须在容器内（以 $prefix 开头）" }
    if (-not (Test-Path -LiteralPath $inside -PathType Container)) { throw "容器内不存在该目录：$inside" }
    $to = [string]$p['targetPath']
    if (Test-Path -LiteralPath $to) { throw "目标已存在：$to" }
    # 建目标父目录（已存在则跳过——New-Item 对驱动器根路径（如 D:\）会抛"路径的形式不合法"）
    $toParent = Split-Path -Parent $to
    if ($toParent -and -not (Test-Path -LiteralPath $toParent -PathType Container)) {
        New-Item -ItemType Directory -Path $toParent -Force | Out-Null
    }
    & robocopy.exe $inside $to /E /MOVE /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { throw "robocopy 失败（代码 $rc）。容器内数据未受影响。" }
    return @{ status = 'OK'; message = "取出完成"; data = @{ source = $inside; dest = $to } }
}

function Invoke-ActionRecoveryExport {
    # 读取 48 位恢复密码并导出（规约 B3：读不到时如实说明，不视为失败）。
    # 仅在解锁态查询——锁定挂载态的 WMI 查询本就读不到密钥且可能长时间阻塞（本机实测）
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $attached = Test-Attached $vhd
    if (-not $attached) { $null = Mount-DiskImage -ImagePath $vhd -PassThru }
    $letter = Get-ContainerLetterSafe $vhd $c.label
    $readable = $letter -and (Test-VolumeReadable $letter)
    $keys = @()
    # 解锁态：WMI 优先（其他机器可能可用），manage-bde 回退
    if ($readable) {
        try {
            $bl = Get-BitLockerVolume -MountPoint $letter -ErrorAction Stop
            $rp = $bl.KeyProtectors | Where-Object { $_.KeyProtectorType -eq 'RecoveryPassword' } | Select-Object -First 1
            if ($rp -and $rp.RecoveryPassword) { $keys += [string]$rp.RecoveryPassword }
        } catch { }
        if ($keys.Count -eq 0) { $keys = Get-RecoveryPasswordsViaManageBde $letter }
    } else {
        # 挂载但锁定（D9 时代残留壳，D10 常态已分离）：manage-bde 实证可读（规约 B9 延伸——本机多次实测）
        if ($letter -and $keys.Count -eq 0) { $keys = Get-RecoveryPasswordsViaManageBde $letter }
    }
    if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }   # 自己挂的读完即卸
    if ($keys.Count -gt 0) {
        $keyFile = Get-RecoveryKeyFile $vhd
        $lines = @("容器: $vhd", "恢复密钥（忘记密码时的唯一保险）——共 $($keys.Count) 个有效恢复密码，任意一个都能解锁：")
        foreach ($k in $keys) { $lines += $k }
        $lines += @('', '请立即把上面的 48 位数字复制到手机/别处保存，然后删除本文件。')
        $lines | Set-Content -LiteralPath $keyFile -Encoding UTF8
        $msg = "恢复密钥已导出到 $keyFile（请立即转移保存后删除文件）"
        if ($keys.Count -gt 1) { $msg = "已导出 $($keys.Count) 个有效恢复密码（历史累积，任意一个都能解锁）→ $keyFile——请至少抄录一个保存后删除文件" }
        return @{ status = 'OK'; message = $msg; data = @{ recoveryKey = $keys[0]; recoveryKeys = $keys; exportedTo = $keyFile } }
    }
    return @{ status = 'OK'; message = '恢复密钥暂不可读（双通道都未读到）：请确认容器已解锁后重试，或用「创建 U 盘恢复密钥」作为忘密码保险'; data = @{ recoveryKeyExported = $false } }
}

function Invoke-ActionRecoveryUsb([hashtable]$p) {
    # 决策 D8：外部密钥文件保护器（.bek），完全绕开 WMI 枚举缺陷，忘密码可靠兜底
    if (-not $p['bekPath']) { throw '缺少 bekPath 参数' }
    $bek = [string]$p['bekPath']
    $bekDir = Split-Path -Parent $bek
    if (-not (Test-Path -LiteralPath $bekDir -PathType Container)) { throw "目标目录不存在：$bekDir" }
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $attached = Test-Attached $vhd
    if (-not $attached) { $null = Mount-DiskImage -ImagePath $vhd -PassThru }
    $letter = Get-ContainerLetter $vhd $c.label
    if (-not $letter) {
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        throw '挂载后拿不到盘符'
    }
    # 需要解锁态：manage-bde -recoverykey 对锁定卷拒绝执行（"由于卷已锁定"）。
    # 创建 U 盘密钥属于"有密码时的防患操作"；忘密码场景用已有恢复密钥解锁（unlock-recovery）
    if (-not (Test-VolumeReadable $letter)) {
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        return @{ status = 'ERROR'; message = '请先解锁私密盘后再创建 U 盘恢复密钥（防患操作需要解锁态）'; data = @{} }
    }
    try {
        # manage-bde -recoverykey <目录>：生成随机名 .bek 到该目录 + 添加保护器
        # （官方语义为目录路径；Add-BitLockerKeyProtector -RecoveryKeyPath 是「导入已有 .bek」，不适用）。
        # 灌 'Y' 进 stdin 防 Y/N 确认提示在无窗口任务上下文挂起（规约 D2）。
        # 先清旧 ExternalKey 保护器（防累积——与 RecoveryPassword 累积同款问题，规约 B9 延伸）
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $d0 = ('Y' + [Environment]::NewLine) | & manage-bde.exe -protectors -delete $letter -type ExternalKey 2>&1
        } catch { $d0 = @($_.Exception.Message) }
        $ErrorActionPreference = $prevEap
        $before = @(Get-ChildItem -LiteralPath $bekDir -Filter '*.bek' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        $ErrorActionPreference = 'Continue'
        try {
            $d = ('Y' + [Environment]::NewLine) | & manage-bde.exe -protectors -add $letter -recoverykey $bekDir 2>&1
        } catch {
            $d = @($_.Exception.Message)
        }
        $ErrorActionPreference = $prevEap
        if ($LASTEXITCODE -ne 0) { throw (($d | ForEach-Object { $_.ToString() }) -join ' ') }
        # 找新生成的 .bek 并重命名为用户期望路径（.bek 文件名不影响使用）。
        # 优先从 manage-bde stdout 解析文件名；目录枚举不用 -Filter（PS5.1 -LiteralPath+-Filter 组合不可靠）
        $outText = ($d | ForEach-Object { $_.ToString() }) -join "`n"
        $m = [regex]::Match($outText, '([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})\.BEK')
        $generatedPath = $null
        if ($m.Success) { $generatedPath = Join-Path $bekDir ($m.Groups[1].Value + '.bek') }
        if (-not ($generatedPath -and (Test-Path -LiteralPath $generatedPath))) {
            $after = @(Get-ChildItem -LiteralPath $bekDir -Force -ErrorAction SilentlyContinue | Where-Object { $_.Extension -ieq '.bek' })
            $generated = $after | Where-Object { $before -notcontains $_.FullName } | Select-Object -First 1
            if (-not $generated) { $generated = $after | Sort-Object LastWriteTime -Descending | Select-Object -First 1 }
            if ($generated) { $generatedPath = $generated.FullName }
        }
        if (-not ($generatedPath -and (Test-Path -LiteralPath $generatedPath))) {
            $netView = try { [IO.Directory]::GetFiles($bekDir) -join ', ' } catch { 'dir-read-failed' }
            throw ('密钥文件未生成。manage-bde 输出：' + ($outText -replace "`n", ' | ').Trim() + '；.NET 目录视角：' + $netView)
        }
        if ($generatedPath -ne $bek) {
            Move-Item -LiteralPath $generatedPath -Destination $bek -Force
        }
    } catch {
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        throw ("U 盘密钥创建失败：{0}" -f $_.Exception.Message)
    }
    if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
    # 记录 .bek 路径供「状态」页展示（U 盘拔出后仍显示记录路径与存在性）
    $bekJsonPath = Join-Path $LogDir 'usbbek-state.json'
    Write-Utf8NoBom $bekJsonPath (([ordered]@{ bekPath = $bek.Replace('/', '\') }) | ConvertTo-Json -Compress)

    return @{ status = 'OK'; message = ("U 盘恢复密钥已创建：{0}（请妥善保管，忘密码时用它解锁）" -f $bek); data = @{ bekPath = $bek } }
}

function Invoke-ActionRecoveryRotate {
    # 轮换恢复密码（2026-11-19 用户扩展）：怀疑 48 位恢复码泄露时使用。
    # 前置：解锁态（manage-bde 对锁定卷拒绝执行）。流程：manage-bde 删全部旧 RP →
    # cmdlet 加新 RP → manage-bde 读出新密码确认 → 导出展示。删除后加失败 = 暂时
    # 仅剩密码保护器可解锁（密码仍在），如实报错。
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $attached = Test-Attached $vhd
    if (-not $attached) { $null = Mount-DiskImage -ImagePath $vhd -PassThru }
    $letter = Get-ContainerLetter $vhd $c.label
    if (-not $letter) {
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        throw '挂载后拿不到盘符'
    }
    if (-not (Test-VolumeReadable $letter)) {
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        return @{ status = 'ERROR'; message = '请先解锁私密盘后再轮换恢复密码'; data = @{} }
    }

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $d1 = ('Y' + [Environment]::NewLine) | & manage-bde.exe -protectors -delete $letter -type RecoveryPassword 2>&1
    } catch { $d1 = @($_.Exception.Message) }
    $delOk = ($LASTEXITCODE -eq 0)
    $addOk = $false
    $addErr = ''
    if ($delOk) {
        try {
            Add-BitLockerKeyProtector -MountPoint $letter -RecoveryPasswordProtector -WarningAction SilentlyContinue -ErrorAction Stop | Out-Null
            $addOk = $true
        } catch {
            $d2 = @($_.Exception.Message)
            $addErr = (($d2 | ForEach-Object { $_.ToString() }) -join ' ').Trim()
        }
    }
    $ErrorActionPreference = $prevEap

    if (-not $delOk) {
        # 删除失败 = 旧恢复码未动，安全退出（如实报告）
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        return @{ status = 'ERROR'; message = '删除旧恢复密码失败（旧恢复码仍有效）：' + (($d1 | ForEach-Object { $_.ToString() }) -join ' ').Trim(); data = @{} }
    }
    if (-not $addOk) {
        # 旧恢复码已被删除，但新增恢复密码保护器失败——必须如实告警，不可误报旧恢复码仍有效
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        return @{ status = 'ERROR'; message = '旧恢复密钥已删除，但生成新恢复密钥失败（当前仅密码可解锁，请立即重新生成恢复密钥）：' + $addErr; data = @{} }
    }
    $keys = Get-RecoveryPasswordsViaManageBde $letter
    if ($keys.Count -eq 0) {
        # 删除成功但新恢复密码读不出（双通道）——密码解锁不受影响，如实报错
        if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
        return @{ status = 'ERROR'; message = '新恢复密码生成后读取失败（双通道）——密码解锁不受影响，请运行诊断查看保护器'; data = @{} }
    }

    $keyFile = Get-RecoveryKeyFile $vhd
    @(
        "容器: $vhd"
        "轮换后的恢复密钥（忘记密码时的唯一保险）:"
        $keys[0]
        ''
        '请立即把上面的 48 位数字复制到手机/别处保存，然后删除本文件。'
    ) | Set-Content -LiteralPath $keyFile -Encoding UTF8
    if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
    return @{ status = 'OK'; message = ('恢复密码已轮换（旧恢复码全部失效，新密码已导出）'); data = @{ recoveryKeys = $keys; exportedTo = $keyFile } }
}

function Invoke-ActionProtectors {
    # 保护器清单（规约 B3：读不到时如实说明；仅解锁态查询，避免锁定态 WMI 阻塞）
    $cfg = Read-ConfigRequired
    $c = @($cfg.containers)[0]
    $vhd = $c.vhd
    if (-not (Test-Path -LiteralPath $vhd)) { throw "容器文件不存在：$vhd" }
    $attached = Test-Attached $vhd
    if (-not $attached) { $null = Mount-DiskImage -ImagePath $vhd -PassThru }
    $letter = Get-ContainerLetterSafe $vhd $c.label
    $readable = $letter -and (Test-VolumeReadable $letter)
    $list = @()
    if ($readable) {
        try {
            $bl = Get-BitLockerVolume -MountPoint $letter -ErrorAction Stop
            $list = @($bl.KeyProtectors | ForEach-Object { @{ type = [string]$_.KeyProtectorType; id = [string]$_.KeyProtectorId } })
        } catch { }
    }
    if (-not $attached) { try { Dismount-Container $vhd | Out-Null } catch { } }
    if ($list.Count -gt 0) {
        return @{ status = 'OK'; message = ('保护器 {0} 个' -f $list.Count); data = @{ protectors = $list } }
    }
    if (-not $readable) {
        return @{ status = 'OK'; message = '容器处于锁定态——请先解锁私密盘后再查看保护器清单'; data = @{ protectors = @() } }
    }
    return @{ status = 'OK'; message = '保护器清单暂不可读（本机 WMI 枚举 VHD 卷缺陷，不影响解锁使用）'; data = @{ protectors = @() } }
}

function Invoke-ActionDiagnose {
    # 全量诊断（吸收 v0.3 diag-key.ps1 检查项 + v0.4 通道/任务健康），输出 markdown 报告
    $cfg = Read-ConfigFile
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add('# 私密盘诊断报告')
    $lines.Add(('- 时间：{0}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')))
    $lines.Add(('- 引擎提权：{0}' -f (Test-IsAdmin)))
    $lines.Add(('- Windows：{0}' -f [Environment]::OSVersion.VersionString))
    $lines.Add(('- AlightVaultAgent 任务：{0}' -f $(if (Test-TaskExists $AgentTaskName) { '在位 ✓' } else { '**缺失**（请重新运行环境引导）' })))
    $lines.Add(('- VBS 包装（run-agent.vbs）：{0}' -f $(if (Test-Path -LiteralPath (Join-Path $VaultRoot 'run-agent.vbs')) { '在位 ✓' } else { '缺失（请重启 Alight 自动重建）' })))
    $lines.Add(('- 自动锁定延迟任务：{0}' -f $(if (Test-TaskExists $AutoLockTaskName) { '存在（将按时锁定）' } else { '无（未开启或已取消）' })))
    $stale = @(Get-ChildItem -LiteralPath $JobDir -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'result-*.json' -or $_.Name -like 'running-*.json' })
    $lines.Add(('- 任务通道残留：{0}' -f $(if ($stale.Count -eq 0) { '干净 ✓' } else { '{0} 个（下次引擎运行自动清理）' -f $stale.Count })))

    if ($cfg) {
        $c = @($cfg.containers)[0]
        $lines.Add('## 容器')
        $lines.Add(('- 容器路径：{0}' -f $c.vhd))
        if (-not (Test-Path -LiteralPath $c.vhd)) {
            $lines.Add('- 容器文件不存在（未初始化）')
        } else {
            $lines.Add(('- 文件实占：{0:N1} MB / 上限 {1} GB' -f ((Get-Item -LiteralPath $c.vhd).Length / 1MB), $cfg.sizeGB))
            $attached = Test-Attached $c.vhd
            $lines.Add(('- 挂载状态：{0}' -f $(if ($attached) { '已挂载' } else { '未挂载（已锁定）' })))
            if ($attached) {
                $letter = Get-ContainerLetterSafe $c.vhd $c.label
                $lines.Add(('- 盘符：{0}' -f $(if ($letter) { $letter } else { '拿不到（异常）' })))
                if ($letter) {
                    $readable = Test-VolumeReadable $letter
                    $lines.Add(('- 卷可读（真实锁定判定，规约 B2）：{0}' -f $(if ($readable) { '可读（已解锁）' } else { '不可读（锁定态）' })))
                    try {
                        $bl = Get-BitLockerVolume -MountPoint $letter -ErrorAction Stop
                        $types = @($bl.KeyProtectors | ForEach-Object { $_.KeyProtectorType } | Sort-Object -Unique)
                        $lines.Add(('- BitLocker 报表（仅参考）：{0} / 保护 {1} / 加密 {2:P0} / 保护器 {3}' -f $bl.VolumeStatus, $bl.ProtectionStatus, $bl.EncryptionPercentage, $(if ($types.Count) { $types -join ',' } else { '清单不可读（规约 B3）' })))
                    } catch {
                        $lines.Add('- BitLocker 报表：WMI 读取失败（规约 B3 已知缺陷，不影响解锁使用）')
                    }
                    try {
                        $mb = (& manage-bde.exe -status $letter 2>&1 | Out-String).Trim()
                        $lines.Add('### manage-bde 输出')
                        $lines.Add('```')
                        $lines.Add($mb)
                        $lines.Add('```')
                    } catch { }
                    # manage-bde 保护器清单（诊断 WMI 空枚举时 manage-bde 通道是否可用）
                    try {
                        $prevEap2 = $ErrorActionPreference
                        $ErrorActionPreference = 'Continue'
                        $pl = (& manage-bde.exe -protectors -get $letter 2>&1 | Out-String).Trim()
                        $ErrorActionPreference = $prevEap2
                        $lines.Add('### manage-bde -protectors -get')
                        $lines.Add('```')
                        $lines.Add($pl)
                        $lines.Add('```')
                    } catch { }
                }
            }
            try {
                $am = Invoke-Diskpart 'automount'
                if ($am -match 'enabled') { $lines.Add('- diskpart automount：已启用 ✓') } else { $lines.Add(('- diskpart automount：{0}' -f ($am -split "`n")[0])) }
            } catch { }
        }
    } else {
        $lines.Add('## 未初始化（vault.json 不存在）——请运行初始化向导')
    }
    $rk = @(Get-RecoveryKeyFileCandidates $(if ($cfg -and @($cfg.containers)[0]) { @($cfg.containers)[0].vhd } else { '' }))
    $rkDirsShown = @($rk | ForEach-Object { $_.DirectoryName } | Sort-Object -Unique)
    $lines.Add(('- 恢复密钥导出文件：{0}' -f $(if ($rk.Count) { '{0} 个（{1}；确认已转移后请删除）' -f $rk.Count, ($rkDirsShown -join '、') } else { '无' })))
    $latest = Get-ChildItem -LiteralPath $LogDir -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 3
    if ($latest) {
        $lines.Add('## 最近日志（尾部 10 行）')
        foreach ($f in $latest) {
            $lines.Add(('### {0}' -f $f.Name))
            $lines.Add('```')
            $lines.Add(((Get-Content -LiteralPath $f.FullName -Tail 10 -ErrorAction SilentlyContinue) -join "`n"))
            $lines.Add('```')
        }
    }
    return @{ status = 'OK'; message = '诊断完成'; data = @{ report = ($lines -join "`n") } }
}

function Invoke-ActionUninstall([hashtable]$p) {
    # 危险操作：锁定 → 注销任务 → 按参数删除数据（confirmText 必须等于容器文件名）
    $deleteData = [bool]$p['deleteData']
    $cfg = Read-ConfigFile
    if ($deleteData) {
        if (-not $cfg) { throw '未初始化，无需卸载' }
        $c = @($cfg.containers)[0]
        $expected = Split-Path -Leaf $c.vhd
        if (([string]$p['confirmText']).Trim() -ine $expected) { throw ('确认文字不匹配（应输入容器文件名：{0}）' -f $expected) }
    }
    if ($cfg) { try { Invoke-ActionLock @{ force = $true } | Out-Null } catch { } }
    foreach ($t in @($AgentTaskName, $AutoLockTaskName)) {
        try { & schtasks.exe /delete /tn $t /f 2>&1 | Out-Null } catch { }
    }
    if ($deleteData -and $cfg) {
        $c = @($cfg.containers)[0]
        # 卸载挂载壳（落锁已由上方 lock 保证）——否则容器文件被挂载占用删不掉
        if (Test-Attached $c.vhd) { Dismount-Container $c.vhd | Out-Null }
        foreach ($f in @($c.vhd, $ConfigPath, (Join-Path $VaultRoot 'init-result.json'), (Join-Path $VaultRoot 'run-agent.vbs'))) {
            try { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction Stop } } catch { }
        }
        # 恢复密钥文件清理：容器目录（新）+ 引擎根（旧），两处都扫
        Get-RecoveryKeyFileCandidates $c.vhd | Remove-Item -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath $JobDir -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath $LogDir -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        return @{ status = 'OK'; message = '已卸载：容器、配置与全部痕迹已删除，计划任务已注销'; data = @{ dataDeleted = $true } }
    }
    return @{ status = 'OK'; message = '软件层已卸载（计划任务已注销），容器数据已保留——重新安装后可用修复模式接管'; data = @{ dataDeleted = $false } }
}

# ---------- 任务协议（docs/01 §3） ----------

function Write-JobResult([string]$id, [string]$status, [string]$message, $data) {
    $obj = [ordered]@{
        id = $id
        status = $status
        message = $message
        data = $(if ($data) { $data } else { @{} })
        startedAt = $script:StartedAt
        finishedAt = (Get-Date).ToString('o')
    }
    $json = $obj | ConvertTo-Json -Depth 6
    Write-Utf8NoBom (Join-Path $JobDir ("result-{0}.json" -f $id)) $json
}

function Clear-StaleJobFiles {
    # 残留清理（规约 E4）：超过 1 小时的结果文件与孤儿认领文件
    $cutoff = (Get-Date).AddHours(-$StaleJobHours)
    Get-ChildItem -LiteralPath $JobDir -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -like 'result-*.json' -or $_.Name -like 'running-*.json') -and $_.LastWriteTime -lt $cutoff
    } | Remove-Item -Force -ErrorAction SilentlyContinue
}

function Invoke-ProtocolRun {
    New-Item -ItemType Directory -Path $JobDir -Force | Out-Null
    Clear-StaleJobFiles

    $pending = Join-Path $JobDir 'pending.json'
    if (-not (Test-Path -LiteralPath $pending)) { return }   # 空触发幂等退出（docs/01 §3.3）

    # 读任务元信息（写方落盘可能有毫秒级窗口，短暂重试；规约 A4/D2：绝不挂起）
    $meta = $null
    foreach ($i in 1..5) {
        try { $meta = ([IO.File]::ReadAllText($pending, [Text.Encoding]::UTF8) | ConvertFrom-Json); break } catch { Start-Sleep -Milliseconds 200 }
    }
    $id = if ($meta -and $meta.id) { [string]$meta.id } else { ('unknown-{0}' -f (Get-Date -Format 'yyyyMMdd-HHmmss')) }
    $script:JobId = $id

    # 原子认领：rename 成功者独占（防双跑）；失败 = 已被别的引擎进程认领，静默退出
    $running = Join-Path $JobDir ("running-{0}.json" -f $id)
    try {
        Rename-Item -LiteralPath $pending -NewName ("running-{0}.json" -f $id) -ErrorAction Stop
    } catch { return }

    $logName = "job-{0}.log" -f $id
    try {
        # 读 payload 后立即删除文件（敏感字段秒级落盘双侧清理，规约 D3；L1 侧 finally 也会删）
        $job = $null
        foreach ($i in 1..5) {
            try { $job = ([IO.File]::ReadAllText($running, [Text.Encoding]::UTF8) | ConvertFrom-Json); break } catch { Start-Sleep -Milliseconds 200 }
        }
        Remove-Item -LiteralPath $running -Force -ErrorAction SilentlyContinue
        if (-not $job -or -not $job.action) { throw '任务文件损坏（无法解析 action）' }

        $actionName = [string]$job.action
        $logName = "{0}-{1}.log" -f $actionName, $id
        Start-AgentTranscript $logName

        # 提权守卫：特权操作必须由 AlightVaultAgent 任务（最高权限）拉起
        if ($actionName -ne 'status' -and -not (Test-IsAdmin)) {
            throw '引擎未以管理员身份运行（AlightVaultAgent 任务缺失或被改动，请重新运行环境引导）'
        }

        # 参数收紧为 hashtable（PSCustomObject -> 显式字段）
        $p = @{}
        if ($job.params) {
            foreach ($prop in $job.params.PSObject.Properties) { $p[$prop.Name] = $prop.Value }
        }

        $result = switch ($actionName) {
            'setup'            { Invoke-ActionSetup $p }
            'backup'           { Invoke-ActionBackup $p }
            'recovery-rotate'  { Invoke-ActionRecoveryRotate }
            'unlock'           { Invoke-ActionUnlock $p }
            'unlock-recovery'  { Invoke-ActionUnlockRecovery $p }
            'lock'             { Invoke-ActionLock $p }
            'status'           { Invoke-ActionStatus }
            'change-password'  { Invoke-ActionChangePassword $p }
            'resize'           { Invoke-ActionResize $p }
            'add'              { Invoke-ActionAdd $p }
            'remove'           { Invoke-ActionRemove $p }
            'recovery-export'  { Invoke-ActionRecoveryExport }
            'recovery-usb'     { Invoke-ActionRecoveryUsb $p }
            'protectors'       { Invoke-ActionProtectors }
            'diagnose'         { Invoke-ActionDiagnose }
            'uninstall'        { Invoke-ActionUninstall $p }
            default            { throw "未知 action：$actionName" }
        }
        Write-JobResult $id ([string]$result.status) ([string]$result.message) $result.data
    } catch {
        Write-JobResult $id 'ERROR' ("{0}" -f $_.Exception.Message) @{}
    } finally {
        if ($script:TranscriptOn) { try { Stop-Transcript -ErrorAction SilentlyContinue | Out-Null } catch { } }
    }
}

function Invoke-DirectRun([string]$directAction) {
    # 直接模式：自动锁定延迟任务（P4）与调试用；仅开放无参数动作
    if ($directAction -notin @('lock', 'status')) {
        throw '直接模式仅支持 lock/status（其余动作必须走任务协议）'
    }
    Start-AgentTranscript ("direct-{0}-{1}.log" -f $directAction, (Get-Date -Format 'yyyyMMdd-HHmmss'))
    try {
        $result = switch ($directAction) {
            'lock'   { Invoke-ActionLock @{ source = 'autolock' } }
            'status' { Invoke-ActionStatus }
        }
        # 结果以 JSON 打到 stdout（调试用），不写 result 文件
        ([ordered]@{ status = $result.status; message = $result.message; data = $result.data } | ConvertTo-Json -Depth 6)
    } finally {
        if ($script:TranscriptOn) { try { Stop-Transcript -ErrorAction SilentlyContinue | Out-Null } catch { } }
    }
}

# ---------- 入口（规约 D2：顶层 catch 兜底写结果，绝不挂起） ----------

try {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
    if ($Action -ne '') {
        Invoke-DirectRun $Action
    } else {
        Invoke-ProtocolRun
    }
} catch {
    if ($script:JobId) {
        try { Write-JobResult $script:JobId 'ERROR' ("{0}" -f $_.Exception.Message) @{} } catch { }
    } else {
        # 直接模式出错：落日志供诊断
        try {
            [IO.File]::AppendAllText((Join-Path $LogDir 'agent-error.log'), ("[{0}] {1}`n" -f (Get-Date -Format 'o'), $_.Exception.Message), [Text.Encoding]::UTF8)
        } catch { }
    }
}
