[CmdletBinding()]
param(
  [switch]$NoBrowser,
  [switch]$SkipInstall,
  [switch]$DryRun
)

$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding =
  [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Set-StrictMode -Version Latest

$projectRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $projectRoot ".env"
$envExampleFile = Join-Path $projectRoot ".env.example"
$utf8NoBom = [Text.UTF8Encoding]::new($false)
$installArguments = @("install", "--frozen-lockfile", "--prefer-offline", "--network-concurrency=4")
$previousEnvironment = @{}

function Write-Step {
  param([Parameter(Mandatory)][string]$Message)

  Write-Host ""
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Get-NativeCommand {
  param([Parameter(Mandatory)][string]$Name)

  $command = Get-Command $Name -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandType -in @("Application", "ExternalScript") } |
    Select-Object -First 1

  if (-not $command) {
    throw "未找到 $Name，请先安装后重试。"
  }

  return $command.Source
}

function Invoke-Native {
  param(
    [Parameter(Mandatory)][string]$FilePath,
    [Parameter(ValueFromRemainingArguments)][string[]]$Arguments
  )

  # Windows PowerShell 5.1 may turn redirected stderr warnings into terminating
  # errors under Stop. Native command success is determined by the exit code.
  $ErrorActionPreference = "Continue"
  $PSNativeCommandUseErrorActionPreference = $false
  & $FilePath @Arguments
  $commandExitCode = $LASTEXITCODE
  if ($commandExitCode -ne 0) {
    throw "命令执行失败（退出码 $commandExitCode）：$FilePath $($Arguments -join ' ')"
  }
}

function Get-NativeOutput {
  param(
    [Parameter(Mandatory)][string]$FilePath,
    [Parameter(Mandatory)][string[]]$Arguments
  )

  $ErrorActionPreference = "Continue"
  $PSNativeCommandUseErrorActionPreference = $false
  $output = @(& $FilePath @Arguments 2>$null)
  $commandExitCode = $LASTEXITCODE
  if ($commandExitCode -ne 0) {
    throw "命令执行失败（退出码 $commandExitCode）：$FilePath $($Arguments -join ' ')；可单独运行该命令查看详细信息。"
  }
  return $output
}

function Test-DockerDaemon {
  param([Parameter(Mandatory)][string]$DockerCommand)

  try {
    Get-NativeOutput -FilePath $DockerCommand -Arguments @("info", "--format", "{{.ServerVersion}}") | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Start-DockerDesktop {
  $dockerDesktopCandidates = @(
    (Join-Path $env:ProgramFiles "Docker/Docker/Docker Desktop.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Docker/Docker/Docker Desktop.exe"),
    (Join-Path $env:LOCALAPPDATA "Docker/Docker Desktop.exe")
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

  $dockerDesktop = $dockerDesktopCandidates | Select-Object -First 1
  if (-not $dockerDesktop) {
    throw "Docker 服务未运行，且未找到 Docker Desktop。请先启动 Docker Desktop。"
  }

  Write-Host "Docker 服务未运行，正在启动 Docker Desktop..." -ForegroundColor Yellow
  Start-Process -FilePath $dockerDesktop -WindowStyle Hidden
}

function Wait-DockerDaemon {
  param(
    [Parameter(Mandatory)][string]$DockerCommand,
    [int]$TimeoutSeconds = 180
  )

  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    if (Test-DockerDaemon -DockerCommand $DockerCommand) {
      return
    }

    Start-Sleep -Seconds 3
  } while ([DateTime]::UtcNow -lt $deadline)

  throw "等待 Docker Desktop 就绪超时（$TimeoutSeconds 秒）。"
}

function Test-HttpEndpoint {
  param([Parameter(Mandatory)][string]$Uri)

  try {
    $response = Invoke-WebRequest -Uri $Uri -UseBasicParsing -TimeoutSec 3
    return $response.StatusCode -ge 200 -and $response.StatusCode -lt 300
  } catch {
    return $false
  }
}

function Test-TcpPort {
  param(
    [Parameter(Mandatory)][Net.IPAddress]$Address,
    [Parameter(Mandatory)][int]$Port,
    [int]$TimeoutMilliseconds = 500
  )

  $client = $null
  try {
    $client = [Net.Sockets.TcpClient]::new($Address.AddressFamily)
    $connection = $client.BeginConnect($Address, $Port, $null, $null)
    return $connection.AsyncWaitHandle.WaitOne($TimeoutMilliseconds) -and $client.Connected
  } catch {
    return $false
  } finally {
    if ($null -ne $client) { $client.Dispose() }
  }
}

function ConvertFrom-EnvOutput {
  param([Parameter(Mandatory)][string[]]$Lines)

  $values = @{}
  foreach ($line in $Lines) {
    if ($line -match '^([A-Z][A-Z0-9_]*)=(.*)$') {
      $value = $Matches[2].Trim()
      if ($value.Length -ge 2 -and $value[0] -eq '"' -and $value[-1] -eq '"') {
        $value = $value.Substring(1, $value.Length - 2)
      }
      $values[$Matches[1]] = $value
    }
  }

  return $values
}

function Set-DotEnvValues {
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][hashtable]$Values
  )

  $content = [IO.File]::ReadAllText($Path, $utf8NoBom)
  $newline = if ($content.Contains("`r`n")) { "`r`n" } else { "`n" }

  foreach ($name in $Values.Keys) {
    $escapedName = [Regex]::Escape($name)
    $replacement = "$name=$($Values[$name])"
    $pattern = "(?m)^$escapedName=.*$"

    if ([Regex]::IsMatch($content, $pattern)) {
      $content = [Regex]::Replace($content, $pattern, $replacement)
    } else {
      if ($content.Length -gt 0 -and -not $content.EndsWith("`n")) {
        $content += $newline
      }
      $content += $replacement + $newline
    }
  }

  [IO.File]::WriteAllText($Path, $content, $utf8NoBom)
}

try {
  Set-Location -LiteralPath $projectRoot
  Write-Host "AI 服装设计平台 · 本地一键启动" -ForegroundColor Green

  $node = Get-NativeCommand -Name "node.exe"
  $nodeVersionText = (& $node --version).TrimStart("v")
  $nodeVersion = [Version]$nodeVersionText
  if ($nodeVersion -lt [Version]"22.12.0") {
    throw "Node.js 版本过低：v$nodeVersionText；项目要求 v22.12.0 或更高版本。"
  }

  $configFile = if (Test-Path -LiteralPath $envFile) { $envFile } else { $envExampleFile }
  $configJson = & $node "--env-file=$configFile" (Join-Path $PSScriptRoot "local-start-config.mjs")
  if ($LASTEXITCODE -ne 0) {
    throw "无法读取本地启动配置，请检查 APP_ORIGIN、API_PORT 和 API_INTERNAL_URL。"
  }
  $localConfig = $configJson | ConvertFrom-Json
  $webUrl = $localConfig.webUrl
  $apiHealthUrl = "http://127.0.0.1:$($localConfig.apiPort)/health/ready"

  if ($DryRun) {
    Write-Step "预览启动顺序（不会安装依赖、修改配置、迁移数据库或启动服务）"
    if (-not $SkipInstall) {
      Write-Host "pnpm $($installArguments -join ' ')"
    }
    Write-Host "node scripts/check-ports.mjs --repair-local（同步本地端口与连接地址）"
    Write-Host "pnpm infra:up"
    Write-Host "pnpm auth:start"
    Write-Host "同步 .env 中的本地 Supabase 地址与公钥"
    Write-Host "pnpm db:deploy"
    Write-Host "检查实际数据库结构与 Prisma schema 是否一致"
    Write-Host "若 RUNWAY_ENABLED=true，初始化检查点并启动服装秀 Python 执行器"
    Write-Host "pnpm dev（Web 端口 $($localConfig.webPort)，API 端口 $($localConfig.apiPort)）"
    Write-Host "Web: $webUrl"
    Write-Host "API: $apiHealthUrl"
    if (-not $NoBrowser) {
      Write-Host "Web 与 API 就绪后打开 $webUrl"
    }
    return
  }

  Write-Step "检查运行环境"
  $pnpm = Get-NativeCommand -Name "pnpm.cmd"
  $docker = Get-NativeCommand -Name "docker.exe"
  Write-Host "Node.js v$nodeVersionText、pnpm 与 Docker 已找到。"

  if (-not (Test-DockerDaemon -DockerCommand $docker)) {
    Start-DockerDesktop
    Wait-DockerDaemon -DockerCommand $docker
  }
  Write-Host "Docker 已就绪。"

  if (-not (Test-Path -LiteralPath $envFile)) {
    Write-Step "创建本地环境配置"
    Copy-Item -LiteralPath $envExampleFile -Destination $envFile
    Write-Host "已从 .env.example 创建 .env。"
  }

  if (-not $SkipInstall) {
    Write-Step "检查并安装项目依赖（优先使用缓存）"
    Invoke-Native -FilePath $pnpm -Arguments $installArguments
  }

  # Installation is handled once above (or deliberately skipped by the user).
  # Avoid pnpm 11 starting another install before every subsequent run/exec.
  $previousEnvironment["npm_config_verify_deps_before_run"] = [Environment]::GetEnvironmentVariable("npm_config_verify_deps_before_run", "Process")
  $env:npm_config_verify_deps_before_run = "false"

  Write-Step "检查本地端口并避让系统保留或占用端口"
  Invoke-Native $node (Join-Path $PSScriptRoot "check-ports.mjs") "--repair-local"

  Write-Step "启动 PostgreSQL、Redis 与 MinIO"
  Invoke-Native $pnpm "infra:up"

  Write-Step "启动本地 Supabase"
  Get-NativeOutput -FilePath $pnpm -Arguments @("auth:start") | Out-Null
  Write-Host "Supabase 已就绪。"

  Write-Step "同步本地认证配置"
  $statusOutput = @(Get-NativeOutput -FilePath $pnpm -Arguments @("exec", "supabase", "status", "-o", "env"))

  $supabaseValues = ConvertFrom-EnvOutput -Lines $statusOutput
  $publishableKey = if ($supabaseValues.ContainsKey("PUBLISHABLE_KEY")) {
    $supabaseValues["PUBLISHABLE_KEY"]
  } else {
    $supabaseValues["ANON_KEY"]
  }

  if (-not $supabaseValues.ContainsKey("API_URL") -or [string]::IsNullOrWhiteSpace($publishableKey)) {
    throw "Supabase 状态中缺少 API_URL 或 publishable/anon key。"
  }

  Set-DotEnvValues -Path $envFile -Values @{
    SUPABASE_URL = $supabaseValues["API_URL"]
    SUPABASE_PUBLISHABLE_KEY = $publishableKey
  }
  Write-Host "已更新 .env 中的本地 Supabase 地址与公钥（密钥内容不会输出）。"

  Write-Step "应用已保存的数据库迁移"
  Invoke-Native $pnpm "db:deploy"

  Write-Step "核对数据库结构"
  Invoke-Native -FilePath $pnpm -Arguments @(
    "--filter", "@fashion/db", "exec", "prisma", "migrate", "diff",
    "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"
  )

  $runwayConfig = ConvertFrom-EnvOutput -Lines @(
    Get-Content -LiteralPath $envFile -Encoding utf8 |
      Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
  )
  if ($runwayConfig.ContainsKey("RUNWAY_ENABLED") -and $runwayConfig["RUNWAY_ENABLED"] -match "^(true|1|yes)$") {
    Write-Step "初始化并启动服装秀 Python 执行器"
    Invoke-Native $pnpm "runway:up"
  }

  $apiReady = Test-HttpEndpoint -Uri $apiHealthUrl

  if ($apiReady -and (Test-HttpEndpoint -Uri $webUrl)) {
    Write-Step "平台已经在运行"
    Invoke-Native $node "--env-file=$envFile" (Join-Path $PSScriptRoot "local-fitting-media.mjs")
    Write-Host "Web 与 API 均已就绪，无需重复启动。"
    Write-Host "Web: $webUrl"
    Write-Host "API: $apiHealthUrl"
    if (-not $NoBrowser) {
      Start-Process $webUrl
    }
    return
  }

  $occupiedPorts = @()
  if ((Test-TcpPort -Address "127.0.0.1" -Port $localConfig.webPort) -or
      (Test-TcpPort -Address "::1" -Port $localConfig.webPort)) {
    $occupiedPorts += $localConfig.webPort
  }
  if (Test-TcpPort -Address "127.0.0.1" -Port $localConfig.apiPort) {
    $occupiedPorts += $localConfig.apiPort
  }
  if ($occupiedPorts.Count -gt 0) {
    throw "端口 $($occupiedPorts -join '、') 已被其他或未完全启动的进程占用。请先关闭占用进程后重试。"
  }

  if (-not $NoBrowser) {
    $browserJob = Start-Job -ScriptBlock {
      param($WebUrl, $ApiHealthUrl)

      $deadline = [DateTime]::UtcNow.AddMinutes(3)
      do {
        try {
          $apiResponse = Invoke-WebRequest -Uri $ApiHealthUrl -UseBasicParsing -TimeoutSec 3
          $webResponse = Invoke-WebRequest -Uri $WebUrl -UseBasicParsing -TimeoutSec 3
          if ($apiResponse.StatusCode -ge 200 -and $apiResponse.StatusCode -lt 300 -and
              $webResponse.StatusCode -ge 200 -and $webResponse.StatusCode -lt 300) {
            Start-Process $WebUrl
            return
          }
        } catch {}
        Start-Sleep -Seconds 2
      } while ([DateTime]::UtcNow -lt $deadline)
    } -ArgumentList $webUrl, $apiHealthUrl
  }

  $devEnvironment = @{
    APP_ORIGIN = $webUrl
    API_PORT = [string]$localConfig.apiPort
    API_INTERNAL_URL = $localConfig.apiInternalUrl
    PORT = [string]$localConfig.webPort
  }
  foreach ($name in $devEnvironment.Keys) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
    [Environment]::SetEnvironmentVariable($name, $devEnvironment[$name], "Process")
  }

  Write-Step "启动 Web、API 与 Worker"
  Write-Host "Web: $webUrl"
  Write-Host "API: $apiHealthUrl"
  Write-Host "按 Ctrl+C 可停止开发服务；Docker 与 Supabase 数据服务会继续保留。" -ForegroundColor Yellow
  Invoke-Native $pnpm "dev"
} catch {
  Write-Host ""
  Write-Host "启动失败：$($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  foreach ($name in $previousEnvironment.Keys) {
    if ($null -eq $previousEnvironment[$name]) {
      Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    } else {
      [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], "Process")
    }
  }
  if (Get-Variable -Name browserJob -ErrorAction SilentlyContinue) {
    Remove-Job -Job $browserJob -Force -ErrorAction SilentlyContinue
  }
}
