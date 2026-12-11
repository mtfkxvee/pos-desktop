// Win32 RAW printing (WritePrinter through the spooler), compiled at run time
// by PowerShell's Add-Type and cached as a DLL. Used by print-worker.ps1 (the
// long-lived printer process) and print-raw.ps1 (the one-shot fallback).
// Changing this file? Bump the DLL name in raw-printer-helper.ps1, or PCs
// keep loading their cached older build.
using System;
using System.Runtime.InteropServices;

public class RawPrinterHelper
{
    [StructLayout(LayoutKind.Sequential)]
    public class DOCINFOA
    {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

    public static bool SendBytesToPrinter(string printerName, byte[] bytes, out string error)
    {
        error = "";
        IntPtr hPrinter;
        DOCINFOA di = new DOCINFOA();
        di.pDocName = "POS Receipt";
        di.pDataType = "RAW";

        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
        {
            error = "OpenPrinter failed for '" + printerName + "' (Win32 error " + Marshal.GetLastWin32Error() + ")";
            return false;
        }
        try
        {
            if (!StartDocPrinter(hPrinter, 1, di))
            {
                error = "StartDocPrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")";
                return false;
            }
            StartPagePrinter(hPrinter);
            IntPtr pUnmanagedBytes = Marshal.AllocHGlobal(bytes.Length);
            try
            {
                Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                int written;
                if (!WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out written))
                {
                    error = "WritePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")";
                    return false;
                }
            }
            finally
            {
                Marshal.FreeHGlobal(pUnmanagedBytes);
            }
            EndPagePrinter(hPrinter);
            EndDocPrinter(hPrinter);
        }
        finally
        {
            ClosePrinter(hPrinter);
        }
        return true;
    }
}

public static class ParentWatch
{
    // Ends this process once the given parent process exits. print-worker.ps1
    // can't notice that itself: on Windows PowerShell 5.1 a stdin read blocks
    // even after the parent is gone, so a crashed NursaPOS left it running.
    public static void Start(int parentPid)
    {
        System.Diagnostics.Process parent;
        try
        {
            parent = System.Diagnostics.Process.GetProcessById(parentPid);
        }
        catch (ArgumentException)
        {
            Environment.Exit(0);
            return;
        }
        System.Threading.Thread watcher = new System.Threading.Thread(delegate ()
        {
            parent.WaitForExit();
            Environment.Exit(0);
        });
        watcher.IsBackground = true;
        watcher.Start();
    }
}
