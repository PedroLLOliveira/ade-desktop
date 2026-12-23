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
function Find-AdeControl([string]$Name) {
    $query = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Name
    )
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        Start-Sleep -Milliseconds 250
        $targets = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $query)
        foreach ($control in $targets) {
            if ($control.Current.IsEnabled) { return $control }
        }
    } until ([DateTime]::UtcNow -gt $deadline)
    throw "Cannot find enabled control: $Name"
}

function Invoke-AdeButton([string]$Name) {
    $control = Find-AdeControl $Name
    $action = $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $action.Invoke()
}

function Send-AdeKeys($Control, [string[]]$Keys) {
    $Control.SetFocus()
    foreach ($key in $Keys) {
        Start-Sleep -Milliseconds 350
        if ([AdeWindow]::GetForegroundWindow() -ne $hwnd -or !$Control.Current.HasKeyboardFocus) {
            throw 'Keyboard focus left the ADE control'
        }
        [System.Windows.Forms.SendKeys]::SendWait($key)
    }
}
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
    [System.Windows.Forms.Clipboard]::SetText($change)
    Send-AdeKeys $input @('^{HOME}', '^v', '^s')
    $limit = [DateTime]::UtcNow.AddSeconds(15)
    do {
        Start-Sleep -Milliseconds 250
        $saved = [IO.File]::ReadAllText($Document).StartsWith($change)
    } until ($saved -or [DateTime]::UtcNow -gt $limit)
    if (!$saved) { throw 'The edit was not saved' }
    Write-Output 'OK WebView2 Ctrl+S'
    foreach ($action in @('Preparar tarefa local', 'Ver contexto', 'Revisar confiança do projeto',
            'Autorizar projeto', 'Executar tarefa', 'Permitir uma vez')) {
        Invoke-AdeButton $action
    }
    1..3 | ForEach-Object { Invoke-AdeButton 'Avançar no roteiro' }
    Invoke-AdeButton 'Abrir proposta'
    $file = Join-Path $env:ADE_HOME 'exemplo\orbita\tests\limites.test.mjs'
    if (Test-Path -LiteralPath $file) { throw 'Patch was applied before approval' }
    Invoke-AdeButton 'Revisar aplicação (1)'
    Invoke-AdeButton 'Aprovar e gravar'
    $limit = [DateTime]::UtcNow.AddSeconds(15)
    while (!(Test-Path -LiteralPath $file)) {
        if ([DateTime]::UtcNow -gt $limit) { throw 'Approved file is missing' }
        Start-Sleep -Milliseconds 250
    }
    1..3 | ForEach-Object { Invoke-AdeButton 'Avançar no roteiro' }
    Invoke-AdeButton 'Abrir terminal do Órbita'
    $terminal = Find-AdeControl 'Entrada do terminal'
    Start-Sleep -Seconds 2
    # Keep the terminal command short and let Node own the output encoding.
    $probe = Join-Path $env:ADE_HOME 'verificar.cjs'
    $source = @'
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], {
  encoding: 'utf8', timeout: 20000
})
process.stdout.write(run.stdout || '')
const ok = run.status === 0 && /^# pass 4\s*$/m.test(run.stdout)
const temp = path.join(__dirname, 'parcial.txt')
fs.writeFileSync(temp, ok ? 'pass 4' : 'Falha no teste do Orbita: ' + run.status)
fs.renameSync(temp, path.join(__dirname, 'resultado.txt'))
process.exitCode = ok ? 0 : 1
'@
    [IO.File]::WriteAllText($probe, $source)
    [System.Windows.Forms.Clipboard]::SetText('node ../../verificar.cjs')
    Send-AdeKeys $terminal @('^v', '{ENTER}')
    $limit = [DateTime]::UtcNow.AddSeconds(30)
    $report = Join-Path $env:ADE_HOME 'resultado.txt'
    do {
        Start-Sleep -Milliseconds 300
        if ([DateTime]::UtcNow -gt $limit) { throw 'No result in the terminal' }
    } until (Test-Path -LiteralPath $report)
    if ([IO.File]::ReadAllText($report) -ne 'pass 4') { throw 'Node did not pass four tests' }
    Write-Output 'OK WebView2 node --test'
} finally {
    if (!$appProcess.HasExited) {
        [void]$appProcess.CloseMainWindow()
        if (!$appProcess.WaitForExit(10000)) { $appProcess.Kill() }
    }
}
