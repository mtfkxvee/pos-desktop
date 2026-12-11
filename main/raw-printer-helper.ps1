# Loads the RawPrinterHelper class (RawPrinterHelper.cs) for print-worker.ps1
# and print-raw.ps1.
#
# Add-Type with inline C# recompiles from source on every load unless the
# compiled assembly is cached, and that compile took ~0.5-0.8s (far more on
# a slow PC). So it is compiled once to a DLL in CacheDir and loaded from
# there afterwards. CacheDir must be user-writable: the scripts live under
# Program Files, where a standard Windows account can't create files.
function Import-RawPrinterHelper([string]$CacheDir) {
  if ('RawPrinterHelper' -as [type]) { return }
  New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null
  # Versioned: bump with every change to RawPrinterHelper.cs.
  $dll = Join-Path $CacheDir 'RawPrinterHelper-2.dll'
  if (Test-Path $dll) {
    try {
      Add-Type -Path $dll
      return
    } catch {
      # Half-written or corrupt DLL (e.g. a compile cut off by a shutdown):
      # rebuild it below rather than failing every print from now on.
      Remove-Item -Force $dll -ErrorAction SilentlyContinue
    }
  }
  $source = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'RawPrinterHelper.cs'))
  # -OutputAssembly writes the DLL but does not load it into this session.
  Add-Type -OutputAssembly $dll -OutputType Library -TypeDefinition $source
  Add-Type -Path $dll
}
