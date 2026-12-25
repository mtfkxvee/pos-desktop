# Long-lived customer/pole-display process, started once by main/pole-display.js
# and kept running so the COM port is opened ONCE and each update is instant.
#
# Spawning powershell.exe per update (as print-serial.ps1 does for receipts)
# cost ~1-2s each — fine for a once-per-sale receipt, far too slow for a pole
# display that refreshes on every item the cashier adds. So the port is held
# open here and each update is one line written to this process's stdin, the
# same design as main/print-worker.ps1.
#
# Protocol, one line each way (stdin/stdout, tab-separated):
#   -> <id> TAB <base64 raw bytes to write to the port>
#   <- <id> TAB OK            or   <id> TAB ERR TAB <message>
# Startup prints READY once the port is open, or FATAL TAB <message>.
# Base64 keeps the binary payload (control codes like 0x0C) clear of any
# console encoding. The caller (main/pole-display.js) builds the exact byte
# layout — clear + padded lines — so this stays protocol-agnostic.
#
# Exits when stdin closes, or when NursaPOS (ParentPid) exits: on Windows
# PowerShell 5.1 a stdin read keeps blocking after a parent crash, so
# ParentWatch (RawPrinterHelper.cs, loaded via raw-printer-helper.ps1)
# watches the parent from its own thread — same as print-worker.ps1.
param(
  [Parameter(Mandatory = $true)][string]$PortName,
  [int]$BaudRate = 9600,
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

$script:port = $null

function Open-Port {
  $p = New-Object System.IO.Ports.SerialPort($PortName, $BaudRate, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One)
  $p.WriteTimeout = 3000
  $p.Open()
  $script:port = $p
}

try {
  . (Join-Path $PSScriptRoot 'raw-printer-helper.ps1')
  Import-RawPrinterHelper -CacheDir $CacheDir
  [ParentWatch]::Start($ParentPid)
  Open-Port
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
    $bytes = [Convert]::FromBase64String($parts[1])
    # A cable pulled and re-seated, or the adapter re-enumerating, can leave
    # the handle dead; reopen once before giving up so the display recovers
    # without restarting the whole process.
    if ($null -eq $script:port -or -not $script:port.IsOpen) { Open-Port }
    try {
      $script:port.Write($bytes, 0, $bytes.Length)
    } catch {
      try { $script:port.Close() } catch {}
      $script:port = $null
      Open-Port
      $script:port.Write($bytes, 0, $bytes.Length)
    }
    Write-Line "$id`tOK"
  } catch {
    Write-Line ("$id`tERR`t" + (Clean $_.Exception.Message))
  }
}

try { if ($script:port -and $script:port.IsOpen) { $script:port.Close() } } catch {}
