# ============================================================
#  setup-bootstrap.ps1 — Alight 内置私密保险库一次性 UAC 引导
#
#  运行位置：%APPDATA%\com.alight.app\vault\setup-bootstrap.ps1
#    1. 环境校验（Windows 版本 / manage-bde / BDESVC）
#    2. 生成 run-agent.vbs 并注册 AlightVaultAgent 计划任务（/rl highest 零 UAC 通道）
#    3. 关闭 AutoPlay（修解锁弹双窗口）
#  幂等可重跑。结果写 logs\bootstrap-result.txt（UAC 窗口无输出可见）。
# ============================================================
$ErrorActionPreference = 'Continue'

$VaultRoot = $PSScriptRoot
$LogDir = Join-Path $VaultRoot 'logs'
$LogFile = Join-Path $LogDir 'bootstrap-result.txt'
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$res = New-Object System.Collections.Generic.List[string]
$res.Add(('bootstrap start ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')))

function Fail([string]$msg) {
    $res.Add('FATAL: ' + $msg)
    $res | Out-File -FilePath $LogFile -Encoding UTF8
    exit 1
}

function Write-VbsFile([string]$path, [string]$content) {
    $isAscii = $true
    foreach ($ch in $content.ToCharArray()) {
        if ([int]$ch -gt 127) { $isAscii = $false; break }
    }
    if ($isAscii) {
        [IO.File]::WriteAllText($path, $content, [Text.Encoding]::ASCII)
    } else {
        [IO.File]::WriteAllText($path, $content, (New-Object System.Text.UnicodeEncoding($false, $true)))
    }
}

# 1. Windows 版本（BitLocker 需 Pro/Enterprise/Education 等）
$edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue).EditionID
$okEdition = @('Professional', 'Enterprise', 'Education', 'ProfessionalWorkstation', 'ProfessionalEducation', 'ServerRdsh') -contains $edition
$res.Add(('edition=' + $edition + ' ok=' + $okEdition))
if (-not $okEdition) { Fail '当前 Windows 版本不含 BitLocker（需专业版/企业版/教育版）' }

# 2. manage-bde 存在
$mb = Join-Path $env:SystemRoot 'System32\manage-bde.exe'
if (-not (Test-Path $mb)) { Fail 'manage-bde.exe 缺失（BitLocker 组件不完整）' }
$res.Add('manage-bde ok')

# 3. BDESVC 服务
$svc = Get-Service -Name BDESVC -ErrorAction SilentlyContinue
if (-not $svc) { Fail 'BDESVC（BitLocker 驱动器加密服务）缺失' }
$res.Add(('BDESVC=' + $svc.StartType.ToString() + '/' + $svc.Status.ToString()))

# 4. 校验内置引擎并生成 run-agent.vbs（wscript 隐藏启动，支持含空格/中文路径）
$engine = Join-Path $VaultRoot 'vault-agent.ps1'
if (-not (Test-Path -LiteralPath $engine)) { Fail ('内置引擎不存在：' + $engine + '（请重启 Alight 自动释放引擎文件）') }

$vbsPath = Join-Path $VaultRoot 'run-agent.vbs'
$vbs = "Set sh = CreateObject(""WScript.Shell"")`r`ncmd = ""powershell.exe -NoProfile -ExecutionPolicy Bypass -File "" & Chr(34) & ""$engine"" & Chr(34)`r`nIf WScript.Arguments.Count > 0 Then cmd = cmd & "" -Action "" & WScript.Arguments(0)`r`nsh.Run cmd, 0, False"
Write-VbsFile $vbsPath $vbs
$res.Add(('vbs written: ' + $vbsPath))

# 5. 注册 AlightVaultAgent 计划任务（优先 Register-ScheduledTask，失败回退 schtasks.exe）
$taskName = 'AlightVaultAgent'
$taskRegistered = $false
try {
    $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbsPath + '"')
    $trigger = New-ScheduledTaskTrigger -Once -At ([DateTime]::Today)
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
    $taskRegistered = $true
    $res.Add(('create ' + $taskName + ' via Register-ScheduledTask -> OK'))
} catch {
    $res.Add(('Register-ScheduledTask fallback: ' + $_.Exception.Message))
}

if (-not $taskRegistered) {
    $tr = 'wscript.exe "' + $vbsPath + '"'
    $shortDateFmt = [System.Globalization.CultureInfo]::CurrentCulture.DateTimeFormat.ShortDatePattern
    $todayStr = ([DateTime]::Today).ToString($shortDateFmt)
    $d = & schtasks.exe /create /tn $taskName /tr $tr /sc once /sd $todayStr /st 00:00 /rl highest /f 2>&1
    if ($LASTEXITCODE -ne 0) {
        $d = & schtasks.exe /create /tn $taskName /tr $tr /sc once /st 00:00 /rl highest /f 2>&1
    }
    $res.Add(('create ' + $taskName + ' via schtasks -> ' + (($d | ForEach-Object { $_.ToString() }) -join ' ')))
    if ($LASTEXITCODE -ne 0) {
        Fail ('注册计划任务 ' + $taskName + ' 失败')
    }
}

# 6. 关闭 AutoPlay（HKCU，当前用户）
try {
    $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\AutoplayHandlers'
    if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
    Set-ItemProperty -Path $k -Name DisableAutoplay -Value 1 -Type DWord
    $res.Add('AutoPlay disabled=1')
} catch {
    $res.Add(('AutoPlay set failed: ' + $_.Exception.Message))
}

# 7. 清理历史遗留任务（VaultUnlock/VaultLock/VaultDiag/KiteVaultAgent/KiteVaultAutoLock）
foreach ($old in @('VaultUnlock', 'VaultLock', 'VaultDiag', 'KiteVaultAgent', 'KiteVaultAutoLock')) {
    $d = & schtasks.exe /query /tn $old 2>&1
    if ($LASTEXITCODE -eq 0) {
        $d = & schtasks.exe /delete /tn $old /f 2>&1
        $res.Add(('remove legacy ' + $old + ' -> ' + (($d | ForEach-Object { $_.ToString() }) -join ' ')))
    }
}

$res.Add('BOOTSTRAP OK')
$res | Out-File -FilePath $LogFile -Encoding UTF8
exit 0
