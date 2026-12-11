# Sends raw bytes (ESC/POS commands) directly to a Windows printer via the
# print spooler's RAW data type — the standard Microsoft-documented pattern
# for sending non-GDI data to a printer (see KB322091 / "RawPrinterHelper").
#
# One-shot fallback: receipts normally go through the long-lived
# print-worker.ps1. main/printer.js only runs this when that process can't
# start, so a receipt still prints.
#
# Used instead of a native Node addon (like the `printer` npm package) because
# that package's C++ source doesn't compile against modern MSVC/Node — see
# main/printer.js for the full story. This has zero native-module dependency:
# .NET's own C# compiler (bundled with every Windows install) handles the
# Win32 P/Invoke via Add-Type (RawPrinterHelper.cs), so this works out of the
# box on every outlet machine with no extra install step.
param(
  [Parameter(Mandatory = $true)][string]$PrinterName,
  [Parameter(Mandatory = $true)][string]$FilePath,
  [Parameter(Mandatory = $true)][string]$CacheDir
)

. (Join-Path $PSScriptRoot 'raw-printer-helper.ps1')
Import-RawPrinterHelper -CacheDir $CacheDir

$bytes = [System.IO.File]::ReadAllBytes($FilePath)
$err = ""
$result = [RawPrinterHelper]::SendBytesToPrinter($PrinterName, $bytes, [ref]$err)
if (-not $result) {
  Write-Error $err
  exit 1
}
Write-Output "OK"
