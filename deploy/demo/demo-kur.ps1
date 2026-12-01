<#
  Insider FMCG Demo - demo-kur.ps1 (TEK SEFERLIK kurulum, Windows + NSSM)
  ======================================================================
  Repo klonunun KOKUNDE, yonetici PowerShell'de calistirin:
    powershell -ExecutionPolicy Bypass -File .\deploy\demo\demo-kur.ps1

  Ne yapar:
    1. .env yoksa sablondan olusturur (rastgele JWT_SECRET).
    2. npm install + dashboard prod build (TENANT=fmcg-demo).
    3. Iki Windows servisi kurar ve baslatir (NSSM):
         InsiderDemoApi  -> Hono API, 127.0.0.1:<ApiPort>   (disari kapali)
         InsiderDemoWeb  -> Next dashboard, 0.0.0.0:<WebPort> (IIS buraya proxy'ler)
    Mevcut hicbir servis/site/IIS ayarina DOKUNMAZ; ayni adli servis varsa durur.

  Guncelleme icin: deploy\demo\demo-guncelle.ps1
#>
param(
  [int]$WebPort = 3300,
  [int]$ApiPort = 3310,
  [string]$Origins = "pusula.univera.com.tr",
  [string]$ApiService = "InsiderDemoApi",
  [string]$WebService = "InsiderDemoWeb"
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $Root
. (Join-Path $PSScriptRoot "demo-ortak.ps1")

Write-Host "Insider demo kurulumu: $Root" -ForegroundColor Cyan
Assert-Tool "node"; Assert-Tool "npm"; Assert-Tool "nssm"; Assert-Tool "git"

foreach ($svc in @($ApiService, $WebService)) {
  if (Get-Service -Name $svc -ErrorAction SilentlyContinue) {
    Fail "'$svc' servisi zaten var. Guncelleme icin demo-guncelle.ps1 kullanin."
  }
}
foreach ($port in @($WebPort, $ApiPort)) {
  if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
    Fail "Port $port dolu - baska bir port secin (-WebPort / -ApiPort)."
  }
}

# 1) .env
$envPath = Join-Path $Root ".env"
if (-not (Test-Path $envPath)) {
  $secret = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
  $template = Get-Content (Join-Path $PSScriptRoot "env.demo.ornek") -Raw
  $template = $template.Replace("__JWT_SECRET__", $secret).Replace("__API_PORT__", "$ApiPort")
  [IO.File]::WriteAllText($envPath, $template)
  Write-Host ".env olusturuldu (JWT_SECRET rastgele)." -ForegroundColor Green
} else {
  Write-Host ".env mevcut - korunuyor." -ForegroundColor Green
}

# 2) Bagimliliklar + build
Install-And-Build -Root $Root -Origins $Origins

# 3) Servisler
$node = (Get-Command node).Source
$logDir = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Install-NodeService([string]$Name, [string]$Display, [string]$Dir, [string]$AppArgs, [string[]]$EnvPairs) {
  nssm install $Name $node $AppArgs | Out-Null
  nssm set $Name AppDirectory $Dir | Out-Null
  nssm set $Name DisplayName $Display | Out-Null
  nssm set $Name Description "Insider FMCG demo ($Display) - deploy\demo\demo-kur.ps1" | Out-Null
  nssm set $Name Start SERVICE_AUTO_START | Out-Null
  nssm set $Name AppEnvironmentExtra $EnvPairs | Out-Null
  nssm set $Name AppStdout (Join-Path $logDir "$Name.out.log") | Out-Null
  nssm set $Name AppStderr (Join-Path $logDir "$Name.err.log") | Out-Null
  nssm set $Name AppRotateFiles 1 | Out-Null
  nssm set $Name AppRotateOnline 1 | Out-Null
  nssm set $Name AppRotateBytes 10485760 | Out-Null
  nssm set $Name AppExit Default Restart | Out-Null
  nssm set $Name AppRestartDelay 5000 | Out-Null
}

Install-NodeService $ApiService "Insider Demo API" $Root `
  "node_modules\tsx\dist\cli.mjs apps\api\src\server.ts" `
  @("NODE_ENV=production", "TENANT=fmcg-demo", "API_PORT=$ApiPort", "API_HOST=127.0.0.1")

Install-NodeService $WebService "Insider Demo Web" (Join-Path $Root "apps\dashboard") `
  "..\..\node_modules\next\dist\bin\next start -p $WebPort" `
  @("NODE_ENV=production", "TENANT=fmcg-demo", "PORT=$WebPort", "ENROUTE_API_URL=http://127.0.0.1:$ApiPort", "COOKIE_INSECURE=1")

Start-DemoServices -ApiService $ApiService -WebService $WebService
Test-Demo -WebPort $WebPort -ApiPort $ApiPort

Write-Host "`nKurulum tamam. IIS 'Pusula' sitesi -> http://localhost:$WebPort" -ForegroundColor Green
Write-Host "Giris: .env'deki DEMO_LOGIN_USER / DEMO_LOGIN_PASSWORD" -ForegroundColor Green
