<#
  Insider FMCG Demo - demo-guncelle.ps1 (git pull ile guncelleme)
  ================================================================
  Repo klonunun KOKUNDE, yonetici PowerShell'de:
    powershell -ExecutionPolicy Bypass -File .\deploy\demo\demo-guncelle.ps1

  Ne yapar (yalniz InsiderDemoApi / InsiderDemoWeb servislerine dokunur):
    1. origin'den <Branch> dalini ceker (git fetch).
    2. Iki demo servisini durdurur.
    3. Calisma kopyasini origin/<Branch>'e esitler (git reset --hard).
       .env, node_modules, logs ve .content-overrides (git disi) KORUNUR.
       data\fmcg-demo.sqlite commit'li surume doner -> demo verisi her
       guncellemede temiz baslar (calisirken yazilan WAL dosyalari silinir).
    4. npm install + dashboard build, servisleri baslatir, saglik kontrolu.
  Kesinti: build suresi kadar (~3-5 dk).
#>
param(
  [string]$Branch = "demo",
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

Write-Host "Insider demo guncelleniyor: $Root (dal: $Branch)" -ForegroundColor Cyan
git fetch origin $Branch
if ($LASTEXITCODE -ne 0) { Fail "git fetch basarisiz (GitHub erisimi / kimlik bilgisi?)." }
$before = (git rev-parse --short HEAD).Trim()
$after = (git rev-parse --short "origin/$Branch").Trim()
Write-Host "Mevcut: $before  ->  Yeni: $after"

Write-Host "Servisler durduruluyor ..." -ForegroundColor Cyan
nssm stop $WebService | Out-Null
nssm stop $ApiService | Out-Null

git reset --hard "origin/$Branch"
if ($LASTEXITCODE -ne 0) { Fail "git reset basarisiz." }
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $Root "data\fmcg-demo.sqlite-wal"), (Join-Path $Root "data\fmcg-demo.sqlite-shm")

Install-And-Build -Root $Root -Origins $Origins
Start-DemoServices -ApiService $ApiService -WebService $WebService
Test-Demo -WebPort $WebPort -ApiPort $ApiPort
Write-Host "`nGuncelleme tamam ($before -> $after)." -ForegroundColor Green
