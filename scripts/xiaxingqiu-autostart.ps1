param(
    [switch]$Remove
)

$ErrorActionPreference = "Stop"
$taskName = "GoldEarth Xiaxingqiu"

if ($Remove) {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    Write-Output "Xiaxingqiu auto-start has been disabled."
    exit 0
}

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot "start-xiaxingqiu-background.ps1"
$powerShell = Join-Path $PSHOME "powershell.exe"
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction `
    -Execute $powerShell `
    -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $launcher) `
    -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description "Start the GoldEarth Xiaxingqiu local service after Windows sign-in." `
    -Force | Out-Null

& $launcher
if ($LASTEXITCODE -ne 0) {
    throw "Xiaxingqiu background launcher returned exit code $LASTEXITCODE"
}

$task = Get-ScheduledTask -TaskName $taskName
Write-Output "Xiaxingqiu auto-start is enabled for the current Windows user."
Write-Output "Task: $($task.TaskName); State: $($task.State)"
Write-Output "服务：http://127.0.0.1:3000"
