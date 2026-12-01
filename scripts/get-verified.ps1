# Downloads one file and checks its SHA-256 before anything uses it (Plan 5, Task 13n). GitHub's release downloads
# sometimes fail on their own ("Error 618 jwt:expired" twice on 2026-12-01, before any scan ran), so a failed download is
# tried again, a few times with a short pause; each try asks the original address again, so GitHub signs a fresh download
# link. A copy whose SHA-256 differs is deleted and refused at once, never retried. Runs on PowerShell 7 (the CI step) and
# Windows PowerShell 5.1 (the local test). Tested by scripts/get-verified.test.mjs.
#
#   ./scripts/get-verified.ps1 -Url <https address> -Sha256 <64 hex> -Path <where to save> [-Tries 4] [-DelaySeconds 5]
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$Sha256,
  [Parameter(Mandatory = $true)][string]$Path,
  [ValidateRange(1, 10)][int]$Tries = 4,
  [ValidateRange(0, 60)][int]$DelaySeconds = 5
)
$ErrorActionPreference = 'Stop'
# Windows PowerShell's progress bar slows a download many times over.
$ProgressPreference = 'SilentlyContinue'

for ($try = 1; ; $try++) {
  try {
    # A download that hangs counts as a failed try instead of running until the job's own time limit.
    Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing -TimeoutSec 180
    break
  } catch {
    $why = $_.Exception.Message
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force }
    if ($try -ge $Tries) { throw "download failed after $Tries tries: $Url ($why)" }
    Write-Host "download try $try of $Tries failed for ${Url}: $why; trying again in $DelaySeconds s"
    Start-Sleep -Seconds $DelaySeconds
  }
}

# -ne ignores case: the workflow pins lowercase hashes and Get-FileHash prints capitals.
if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha256) {
  Remove-Item -LiteralPath $Path -Force
  throw "SHA-256 mismatch for $Url"
}
