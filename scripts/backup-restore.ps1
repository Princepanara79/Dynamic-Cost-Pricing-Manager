param(
  [string]$SourceDb = "manufacturing_costing",
  [string]$BackupDir = ".\backups",
  [string]$PgBinDir = "C:\Program Files\PostgreSQL\18\bin"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$outFile = Join-Path $BackupDir "${SourceDb}_${ts}.dump"

$pgDump = Join-Path $PgBinDir "pg_dump.exe"
if (-not (Test-Path $pgDump)) { throw "pg_dump.exe not found at $pgDump" }

& $pgDump --format=custom --no-owner --no-acl --file="$outFile" "$env:DATABASE_URL"
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }

# Verify archive readability
$pgRestore = Join-Path $PgBinDir "pg_restore.exe"
& $pgRestore --list "$outFile" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "pg_restore --list verification failed" }

Write-Host "Backup verified: $outFile"
