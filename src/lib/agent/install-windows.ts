/**
 * O SCRIPT DE INSTALAÇÃO DA TORRE (marco 6) — o que `GET /install/windows` entrega. No PowerShell de
 * administrador da torre:
 *
 *   irm https://render.example.com/install/windows | iex
 *
 * Instala e atualiza com o MESMO comando. Na primeira vez pede o token da máquina (o "Add machine"
 * mostra) e a senha do Windows de quem instala (a tarefa agendada roda como ele, sem ninguém logado:
 * o desenho testado na TOWER-01 em 14/10, notas internas). Nas outras, troca o `.exe` e
 * mantém o token, a configuração e a tarefa. Já atualizado e rodando: não mexe em nada.
 *
 * - Tudo em `C:\Rende`: o `rende-agent.exe`, o `rende-agent.json` ao lado (o padrão do agente) e o
 *   `token.txt`, que só o usuário, o SYSTEM e os administradores leem (pelos SIDs).
 * - O `.exe` vem de `/api/agent/download/windows`, com o token: sem token, nada baixa. Token recusado
 *   (um "New token" no painel): o script pede o novo.
 * - A configuração nova põe um C4D por GPU (`renderLanes`, até 4): ~12% mais rápido na torre.
 * - A tarefa agendada "Rende Agent": no boot (com 30 s de espera) e a cada 5 min (só confere), volta
 *   se cair, prioridade normal, sem tempo máximo, `RunLevel Highest`.
 *
 * O texto do PowerShell não tem crase nem `${`: ele mora num template do JavaScript. O teste confere.
 */

/** O endereço do Rende entra no script entre aspas simples do PowerShell: só `http(s)://host[:porta]`. */
export function isInstallServerUrl(url: string): boolean {
  return /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/u.test(url);
}

export function installWindowsScript(serverUrl: string): string {
  if (!isInstallServerUrl(serverUrl)) throw new Error(`"${serverUrl}" is not a plain server address (https://host).`);
  return SCRIPT.replaceAll('{{SERVER}}', serverUrl).replaceAll('\n', '\r\n');
}

const SCRIPT = String.raw`# Rende: installs or updates the render agent on this Windows machine, and makes it start with Windows.
#
# In PowerShell as administrator:
#   irm {{SERVER}}/install/windows | iex
#
# First time: asks the machine token (Machines > Add machine in Rende shows it) and the Windows
# password of this user (the agent runs as this user even when nobody is logged in, like the
# Deadline service). Next times: updates the agent and keeps the token, the settings and the task.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Server = '{{SERVER}}'
$TaskName = 'Rende Agent'
$Dir = 'C:\Rende'
$Exe = Join-Path $Dir 'rende-agent.exe'
$NewExe = Join-Path $Dir 'rende-agent.new.exe'
$TokenFile = Join-Path $Dir 'token.txt'
$ConfigFile = Join-Path $Dir 'rende-agent.json'
$Log = 'C:\ProgramData\Rende\agent\logs\agent.log'

function Write-Step($text) { Write-Host ''; Write-Host ('== ' + $text) -ForegroundColor Cyan }
function Write-NoBom($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding $false)) }

function Read-Token {
  Write-Host '  In Rende: Machines > Add machine (or New token). Copy the token and paste it here.'
  Write-Host '  It will not show on the screen.'
  $secure = Read-Host '  Token' -AsSecureString
  $value = (New-Object System.Net.NetworkCredential('', $secure)).Password.Trim()
  if ($value -notmatch '^rende_m_[A-Za-z0-9_-]{43}$') { throw 'That does not look like a Rende machine token (rende_m_...). Run this again and paste it again.' }
  Write-NoBom $TokenFile $value
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  icacls $TokenFile /inheritance:r /grant:r ('*' + $me + ':F') '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
  Write-Host ('  Saved in ' + $TokenFile)
  return $value
}

function Get-Agent($token) {
  Invoke-WebRequest -Uri ($Server + '/api/agent/download/windows') -Headers @{ Authorization = ('Bearer ' + $token) } -OutFile $NewExe -UseBasicParsing
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Open PowerShell as administrator (right click > Run as administrator) and run this again.'
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null

Write-Step 'Machine token'
if (Test-Path $TokenFile) {
  $token = (Get-Content $TokenFile -Raw).Trim()
  Write-Host ('  Keeping ' + $TokenFile)
} else {
  $token = Read-Token
}

Write-Step 'Downloading the agent'
try {
  Get-Agent $token
} catch {
  $status = 0
  if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
  if ($status -ne 401) { throw }
  Write-Host '  Rende refused the saved token (a new one was made, or the machine was removed).'
  $token = Read-Token
  Get-Agent $token
}
Unblock-File $NewExe
$newVersion = (& $NewExe --version)
$oldVersion = ''
if (Test-Path $Exe) { $oldVersion = (& $Exe --version) }
Write-Host ('  ' + $newVersion)

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$running = Get-Process -Name 'rende-agent' -ErrorAction SilentlyContinue
if ($running -and $newVersion -eq $oldVersion) {
  Remove-Item -Force $NewExe
  Write-Host '  Already up to date.'
} else {
  if ($running) {
    Write-Step 'Stopping the agent to update it'
    Write-Host '  The frame in progress here is rendered again later. Finished frames stay saved.'
    if ($task) { Disable-ScheduledTask -TaskName $TaskName | Out-Null }
    taskkill /F /T /IM rende-agent.exe | Out-Null
  }
  # O Windows pode segurar o .exe por uns segundos depois de matar o processo.
  for ($i = 0; $i -lt 15; $i++) {
    try { Move-Item -Force $NewExe $Exe; break } catch { if ($i -eq 14) { throw }; Start-Sleep -Seconds 1 }
  }
}

Write-Step 'Settings'
if (Test-Path $ConfigFile) {
  Write-Host ('  Keeping ' + $ConfigFile)
} else {
  $gpus = 0
  try { $gpus = @(& nvidia-smi -L 2>$null | Where-Object { $_ -match '^GPU ' }).Count } catch { $gpus = 0 }
  $lanes = [Math]::Max(1, [Math]::Min($gpus, 4))
  $config = [ordered]@{ serverUrl = $Server; tokenFile = $TokenFile; renderLanes = $lanes }
  Write-NoBom $ConfigFile ($config | ConvertTo-Json)
  Write-Host ('  One Cinema 4D per GPU: ' + $lanes + ' render lane(s). Saved in ' + $ConfigFile)
}

Write-Step 'Check (settings, Cinema 4D and GPUs)'
& $Exe --check
if ($LASTEXITCODE -ne 0) { throw ('The check failed (exit ' + $LASTEXITCODE + '). The agent is not running: send this window to whoever takes care of Rende.') }

if (-not $task) {
  Write-Step 'Start with Windows'
  $account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  Write-Host ('  The agent runs as ' + $account + ' even when nobody is logged in, so Windows needs this password once.')
  Write-Host '  It goes straight to the Task Scheduler. It will not show on the screen.'
  $secure = Read-Host '  Windows password' -AsSecureString
  $password = (New-Object System.Net.NetworkCredential('', $secure)).Password
  $action = New-ScheduledTaskAction -Execute $Exe -WorkingDirectory $Dir
  $atBoot = New-ScheduledTaskTrigger -AtStartup
  $atBoot.Delay = 'PT30S'
  $every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd -StartWhenAvailable -Priority 4
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atBoot, $every5) -Settings $settings -User $account -Password $password -RunLevel Highest -Force | Out-Null
  $password = $null
  Write-Host ('  Scheduled task ''' + $TaskName + ''' registered.')
} else {
  Enable-ScheduledTask -TaskName $TaskName | Out-Null
}

if (-not (Get-Process -Name 'rende-agent' -ErrorAction SilentlyContinue)) {
  Write-Step 'Starting the agent'
  Start-ScheduledTask -TaskName $TaskName
}
$process = $null
for ($i = 0; $i -lt 20 -and -not $process; $i++) {
  Start-Sleep -Seconds 1
  $process = Get-Process -Name 'rende-agent' -ErrorAction SilentlyContinue | Select-Object -First 1
}
if (-not $process) {
  $info = Get-ScheduledTaskInfo -TaskName $TaskName
  Write-Host ('  Last result: ' + $info.LastTaskResult)
  if (Test-Path $Log) { Get-Content $Log -Tail 15 -Encoding UTF8 | ForEach-Object { Write-Host ('  ' + $_) } }
  throw 'The agent did not start. Send this window to whoever takes care of Rende.'
}
Start-Sleep -Seconds 5

Write-Step 'Running'
Write-Host ('  Process ' + $process.Id + ' in session ' + $process.SessionId + ' (0: no window, it runs even when nobody is logged in).')
if (Test-Path $Log) { Get-Content $Log -Tail 3 -Encoding UTF8 | ForEach-Object { Write-Host ('  ' + $_) } }
Write-Host ''
Write-Host '  Update later: run the same command again.'
Write-Host '  Stop it taking work: switch off "Takes jobs" in Machines (it keeps running, idle).'
Write-Host ('  Stop it for good: Disable-ScheduledTask ''' + $TaskName + '''; taskkill /F /T /IM rende-agent.exe')
`;
