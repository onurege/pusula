# Insider FMCG Demo - kurulum/guncelleme ortak yardimcilari (dot-source edilir).

function Fail([string]$Message) {
  Write-Host "HATA: $Message" -ForegroundColor Red
  exit 1
}

function Assert-Tool([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) { Fail "'$Name' bulunamadi (PATH)." }
}

function Install-And-Build([string]$Root, [string]$Origins) {
  Write-Host "npm install ..." -ForegroundColor Cyan
  Set-Location $Root
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Fail "npm install basarisiz." }

  Write-Host "Dashboard build (TENANT=fmcg-demo) ..." -ForegroundColor Cyan
  $env:TENANT = "fmcg-demo"
  $env:NODE_ENV = "production"
  # Server Actions CSRF: IIS arkasindaki tarayici origin'i build'e gomulur.
  $env:DASHBOARD_ALLOWED_ORIGINS = $Origins
  Push-Location (Join-Path $Root "apps\dashboard")
  try {
    npm run build
    if ($LASTEXITCODE -ne 0) { Fail "Dashboard build basarisiz." }
  } finally {
    Pop-Location
  }
}

function Start-DemoServices([string]$ApiService, [string]$WebService) {
  Write-Host "Servisler baslatiliyor ..." -ForegroundColor Cyan
  nssm start $ApiService | Out-Null
  Start-Sleep -Seconds 5
  nssm start $WebService | Out-Null
}

function Test-Demo([int]$WebPort, [int]$ApiPort) {
  $checks = @(
    @{ Name = "API"; Url = "http://127.0.0.1:$ApiPort/api/health" },
    @{ Name = "Web"; Url = "http://127.0.0.1:$WebPort/login" }
  )
  foreach ($c in $checks) {
    $ok = $false
    for ($i = 0; $i -lt 24 -and -not $ok; $i++) {
      try {
        $r = Invoke-WebRequest -Uri $c.Url -UseBasicParsing -TimeoutSec 5
        $ok = $r.StatusCode -lt 500
      } catch { Start-Sleep -Seconds 5 }
    }
    if ($ok) { Write-Host "  $($c.Name) OK  ($($c.Url))" -ForegroundColor Green }
    else { Write-Host "  $($c.Name) yanit vermiyor ($($c.Url)) - logs\ klasorune bakin." -ForegroundColor Yellow }
  }
}
