<#
.SYNOPSIS
  采样桌宠（Electron）整条进程树的 GPU 内存 / GPU 引擎 / CPU 占用，用于改动前后对比。

.DESCRIPTION
  按主进程 pid 圈定整棵进程树（main / gpu / renderer / network），
  读取 Windows 性能计数器的 GPU Process Memory、GPU Engine 利用率，
  并用 TotalProcessorTime 差值算各进程 CPU 占用。

.PARAMETER Seconds
  采样窗口秒数，默认 10。每秒采一次。

.PARAMETER Name
  进程名（不含 .exe）。安装版是「桌宠」，开发版 npx electron 是「electron」。

.PARAMETER TargetPid
  指定主进程 pid（参数名 TargetPid）。同名进程有多套时必填（脚本会列出候选）。

.PARAMETER Csv
  以 CSV 形式输出每个角色一行，便于贴进文档。

.EXAMPLE
  pwsh -File scripts\gpu-probe.ps1 -Seconds 10

.EXAMPLE
  pwsh -File scripts\gpu-probe.ps1 -Name electron -TargetPid 12345 -Seconds 20 -Csv
#>
param(
  [int]$Seconds = 10,
  [string]$Name = '桌宠',
  [int]$TargetPid = 0,
  [switch]$Csv
)

$ErrorActionPreference = 'Stop'

function Get-Role {
  param([string]$CommandLine)
  if ($CommandLine -match '--utility-sub-type=network') { return 'network' }
  if ($CommandLine -match '--type=gpu-process') { return 'gpu' }
  if ($CommandLine -match '--type=renderer') { return 'renderer' }
  if ($CommandLine -match '--type=utility') { return 'utility' }
  if ($CommandLine -match '--type=') { return 'other' }
  return 'main'
}

# ---- 圈定进程树 ----------------------------------------------------------
$all = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "$Name.exe" }
if (-not $all) { throw "没有找到进程 $Name.exe" }

$mains = @($all | Where-Object { (Get-Role $_.CommandLine) -eq 'main' })
if ($TargetPid -gt 0) {
  $mainPid = $TargetPid
} elseif ($mains.Count -eq 1) {
  $mainPid = $mains[0].ProcessId
} else {
  $candidates = $mains | ForEach-Object { "  pid=$($_.ProcessId)  started=$($_.CreationDate)" }
  throw "找到 $($mains.Count) 个主进程，请用 -TargetPid 指定：`n$($candidates -join "`n")"
}

$tree = @($all | Where-Object { $_.ProcessId -eq $mainPid -or $_.ParentProcessId -eq $mainPid })
$roles = @{}
foreach ($p in $tree) { $roles[[int]$p.ProcessId] = Get-Role $p.CommandLine }
$pids = @($roles.Keys)

Write-Host ("probe: {0}.exe main={1}  roles={2}  window={3}s" -f $Name, $mainPid,
  (($roles.GetEnumerator() | ForEach-Object { "$($_.Value):$($_.Key)" }) -join ' '), $Seconds)

# ---- 采样 ---------------------------------------------------------------
$cpu0 = @{}
foreach ($p in $pids) {
  try { $cpu0[$p] = (Get-Process -Id $p).TotalProcessorTime.TotalSeconds } catch { $cpu0[$p] = 0 }
}
$cores = (Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors

$memSum = @{}
$engSum = @{}
$memSamples = 0
$engSamples = 0
$started = Get-Date

try {
  $mem = Get-Counter -Counter '\GPU Process Memory(*)\Dedicated Usage',
    '\GPU Process Memory(*)\Local Usage',
    '\GPU Process Memory(*)\Shared Usage',
    '\GPU Process Memory(*)\Total Committed' `
    -SampleInterval 1 -MaxSamples $Seconds -ErrorAction Stop
  foreach ($s in $mem.CounterSamples) {
    if ($s.InstanceName -match 'pid_(\d+)') {
      $p = [int]$Matches[1]
      if ($pids -notcontains $p) { continue }
      $metric = ($s.Path -split '\\')[-1]
      if (-not $memSum.ContainsKey($p)) { $memSum[$p] = @{} }
      if (-not $memSum[$p].ContainsKey($metric)) { $memSum[$p][$metric] = 0.0 }
      $memSum[$p][$metric] += $s.CookedValue
    }
  }
  $memSamples = $Seconds
} catch {
  Write-Warning "GPU Process Memory 采样失败: $($_.Exception.Message)"
}

try {
  $eng = Get-Counter -Counter '\GPU Engine(*)\Utilization Percentage' `
    -SampleInterval 1 -MaxSamples $Seconds -ErrorAction Stop
  $engSampleCount = @($eng.CounterSamples | Where-Object { $_.InstanceName -match 'pid_\d+_luid' -and $_.InstanceName -match 'engtype_' }).Count
  foreach ($s in $eng.CounterSamples) {
    if ($s.InstanceName -match 'pid_(\d+)' -and $s.CookedValue -gt 0) {
      $p = [int]$Matches[1]
      if ($pids -notcontains $p) { continue }
      if (-not $engSum.ContainsKey($p)) { $engSum[$p] = 0.0 }
      $engSum[$p] += $s.CookedValue
    }
  }
  $engSamples = $Seconds
} catch {
  Write-Warning "GPU Engine 采样失败: $($_.Exception.Message)"
}

$elapsed = ((Get-Date) - $started).TotalSeconds
$cpu1 = @{}
foreach ($p in $pids) {
  try { $cpu1[$p] = (Get-Process -Id $p).TotalProcessorTime.TotalSeconds } catch { $cpu1[$p] = 0 }
}

# ---- 汇总 ---------------------------------------------------------------
$rows = foreach ($p in ($pids | Sort-Object)) {
  $role = $roles[$p]
  $mem = $memSum[$p]
  $ded = if ($mem -and $memSamples -gt 0) { $mem['Dedicated Usage'] / $memSamples / 1MB } else { 0 }
  $loc = if ($mem -and $memSamples -gt 0) { $mem['Local Usage'] / $memSamples / 1MB } else { 0 }
  $sha = if ($mem -and $memSamples -gt 0) { $mem['Shared Usage'] / $memSamples / 1MB } else { 0 }
  $com = if ($mem -and $memSamples -gt 0) { $mem['Total Committed'] / $memSamples / 1MB } else { 0 }
  $eng = if ($engSum.ContainsKey($p) -and $engSamples -gt 0) { $engSum[$p] / $engSamples } else { 0 }
  $cpu = if ($elapsed -gt 0) { ($cpu1[$p] - $cpu0[$p]) / $elapsed * 100 } else { 0 }
  [pscustomobject]@{
    Role          = $role
    Pid           = $p
    'GPU_Ded_MB'  = [math]::Round($ded, 1)
    'GPU_Local_MB'= [math]::Round($loc, 1)
    'GPU_Shared_MB'=[math]::Round($sha, 1)
    'GPU_Committed_MB'=[math]::Round($com, 1)
    'GPU_Eng_%'   = [math]::Round($eng, 1)
    'CPU_%_core'  = [math]::Round($cpu, 1)
    'CPU_%_host'  = [math]::Round($cpu / $cores, 2)
  }
}

$total = [pscustomobject]@{
  Role            = 'TOTAL'
  Pid             = $mainPid
  'GPU_Ded_MB'    = [math]::Round((($rows | Measure-Object GPU_Ded_MB -Sum).Sum), 1)
  'GPU_Local_MB'  = [math]::Round((($rows | Measure-Object GPU_Local_MB -Sum).Sum), 1)
  'GPU_Shared_MB' = [math]::Round((($rows | Measure-Object GPU_Shared_MB -Sum).Sum), 1)
  'GPU_Committed_MB' = [math]::Round((($rows | Measure-Object GPU_Committed_MB -Sum).Sum), 1)
  'GPU_Eng_%'     = [math]::Round((($rows | Measure-Object 'GPU_Eng_%' -Sum).Sum), 1)
  'CPU_%_core'    = [math]::Round((($rows | Measure-Object 'CPU_%_core' -Sum).Sum), 1)
  'CPU_%_host'    = [math]::Round((($rows | Measure-Object 'CPU_%_host' -Sum).Sum), 2)
}

$all = @($rows) + $total

if ($Csv) {
  $all | ConvertTo-Csv -NoTypeInformation
} else {
  $all | Format-Table -AutoSize
  Write-Host ("samples: gpu-mem={0} gpu-engine={1}  cores={2}  window={3:N1}s" -f $memSamples, $engSamples, $cores, $elapsed)
}
