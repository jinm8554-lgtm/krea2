$ErrorActionPreference = 'Stop'

$projectRoot = $PSScriptRoot
$previewPort = if ($env:KREA_PREVIEW_PORT) { [int]$env:KREA_PREVIEW_PORT } else { 5173 }
$workbenchPort = if ($env:H3_PORT) { [int]$env:H3_PORT } else { 3789 }
$runningHubPort = if ($env:H3_RUNNINGHUB_PORT) { [int]$env:H3_RUNNINGHUB_PORT } else { 4173 }
$url = "http://127.0.0.1:$previewPort"

try {
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  if (-not (Get-NetTCPConnection -State Listen -LocalPort $workbenchPort -ErrorAction SilentlyContinue)) {
    $workbenchRoot = Join-Path $projectRoot 'h3-video-workbench'
    $originalWorkbench = 'D:\H3视频工作台'
    $originalData = Join-Path $originalWorkbench '.data'
    if ((Test-Path -LiteralPath (Join-Path $originalData 'workbench.sqlite')) -and -not $env:H3_DATA_DIR) {
      $env:H3_DATA_DIR = $originalData
    }
    Start-Process -FilePath $node -ArgumentList 'server.mjs' `
      -WorkingDirectory $workbenchRoot -WindowStyle Hidden
  }

  if (-not (Get-NetTCPConnection -State Listen -LocalPort $runningHubPort -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $node -ArgumentList 'server/index.js' `
      -WorkingDirectory (Join-Path $projectRoot 'h3-runninghub') -WindowStyle Hidden
  }

  if (-not (Get-NetTCPConnection -State Listen -LocalPort $previewPort -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $node `
      -ArgumentList 'preview.mjs' `
      -WorkingDirectory $projectRoot `
      -WindowStyle Hidden
  }

  $h3Url = "$url/h3-video-workbench/api/catalog"
  $requestOptions = @{ TimeoutSec = 1 }
  if ((Get-Command Invoke-RestMethod).Parameters.ContainsKey('NoProxy')) {
    $requestOptions.NoProxy = $true
  }
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    try {
      $response = Invoke-RestMethod -Uri $h3Url @requestOptions
      $rhResponse = Invoke-RestMethod -Uri "$url/h3-runninghub/api/health" @requestOptions
      if ($null -ne $response.connected -and $rhResponse.service -eq 'h3-runninghub') { break }
    } catch {}
    Start-Sleep -Milliseconds 250
  }
  if ($null -eq $response.connected) {
    throw 'H3 视频工作台未就绪。请检查 Node 版本和本地预览端口是否被其他服务占用。'
  }
  if ($rhResponse.service -ne 'h3-runninghub') {
    throw 'RunningHub 版工作台未就绪。请检查 4173 端口和总站预览进程。'
  }
  Start-Process $url
} catch {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show("八草AI创作工具箱启动失败：$($_.Exception.Message)", '八草AI创作工具箱') | Out-Null
}
