# Exercise the installed copy with the native Windows accessibility tree.
param([Parameter(Mandatory)][string]$App, [Parameter(Mandatory)][string]$Document)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !(Test-Path -LiteralPath "$env:ADE_HOME\.native-test")) {
    throw 'An isolated CI desktop is required'
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AdeWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
}
'@
$editorName = 'Editor de c' + [char]0xF3 + 'digo ' + [char]0xB7 + ' src/orbita.mjs'
$change = '/* ' + [char]0xD3 + 'rbita ' + [char]0xE7 + ' */ '
$condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::NameProperty, $editorName
)
$appProcess = Start-Process -FilePath $App -PassThru
try {
    $limit = [DateTime]::UtcNow.AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 300
        $appProcess.Refresh()
        if ($appProcess.HasExited) { throw 'ADE exited before the editor appeared' }
        $hwnd = $appProcess.MainWindowHandle
        if ($hwnd -eq [IntPtr]::Zero) { continue }
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        $input = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
    } until ($input -or [DateTime]::UtcNow -gt $limit)
    if (!$input) {
        if ($window) {
            $count = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition).Count
            Write-Output "Accessible controls: $count"
        }
        throw 'No accessible editor in ADE'
    }
    $engine = Get-CimInstance -ClassName Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($appProcess.Id)" |
        Select-Object -First 1
    $version = (Get-Item -LiteralPath $engine.ExecutablePath).VersionInfo.FileVersion
    Write-Output "WebView2 $version"
    [void][AdeWindow]::SetForegroundWindow($hwnd)
    $input.SetFocus()
    [System.Windows.Forms.Clipboard]::SetText($change)
    foreach ($key in @('^{HOME}', '^v', '^s')) {
        Start-Sleep -Milliseconds 350
        if ([AdeWindow]::GetForegroundWindow() -ne $hwnd -or !$input.Current.HasKeyboardFocus) {
            throw 'Keyboard focus left the ADE editor'
        }
        [System.Windows.Forms.SendKeys]::SendWait($key)
    }
    $limit = [DateTime]::UtcNow.AddSeconds(15)
    do {
        Start-Sleep -Milliseconds 250
        $saved = [IO.File]::ReadAllText($Document).StartsWith($change)
    } until ($saved -or [DateTime]::UtcNow -gt $limit)
    if (!$saved) { throw 'The edit was not saved' }
    Write-Output 'OK WebView2 Ctrl+S'
} finally {
    if (!$appProcess.HasExited) {
        [void]$appProcess.CloseMainWindow()
        if (!$appProcess.WaitForExit(10000)) { $appProcess.Kill() }
    }
}
