# Long-lived RAW printer process, started once by main/printer.js and kept
# running so a receipt no longer pays for a new powershell.exe each time.
# Starting PowerShell and loading .NET took ~2-2.5s per receipt on outlet PCs
# (the "POS Slow Checkout Stage: print" Error Log rows), and up to ~37s for
# the first receipt after the PC booted.
#
# Protocol, one line each way (stdin/stdout, tab-separated):
#   -> <id> TAB <base64 UTF-8 printer name> TAB <base64 ESC/POS bytes>
#   <- <id> TAB OK            or   <id> TAB ERR TAB <message>
# Startup prints READY once the helper is loaded, or FATAL TAB <message>.
# Base64 keeps printer names and binary data clear of console encodings.
# Exits when stdin closes, or when NursaPOS (ParentPid) exits: after a hard
# crash the stdin read alone kept blocking and left this process running, so
# ParentWatch (RawPrinterHelper.cs) watches the parent from its own thread.
param(
  [Parameter(Mandatory = $true)][string]$CacheDir,
  [Parameter(Mandatory = $true)][int]$ParentPid
)

$ErrorActionPreference = 'Stop'

function Write-Line([string]$text) {
  [Console]::Out.WriteLine($text)
  [Console]::Out.Flush()
}

function Clean([string]$text) {
  return ($text -replace "[`r`n`t]+", ' ').Trim()
}

try {
  . (Join-Path $PSScriptRoot 'raw-printer-helper.ps1')
  Import-RawPrinterHelper -CacheDir $CacheDir
  [ParentWatch]::Start($ParentPid)
} catch {
  Write-Line ("FATAL`t" + (Clean $_.Exception.Message))
  exit 1
}
Write-Line 'READY'

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $parts = $line.Split("`t")
  $id = $parts[0]
  try {
    $name = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))
    $bytes = [Convert]::FromBase64String($parts[2])
    $err = ''
    if ([RawPrinterHelper]::SendBytesToPrinter($name, $bytes, [ref]$err)) {
      Write-Line "$id`tOK"
    } else {
      Write-Line ("$id`tERR`t" + (Clean $err))
    }
  } catch {
    Write-Line ("$id`tERR`t" + (Clean $_.Exception.Message))
  }
}
