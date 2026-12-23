# tools/install/create-desktop-shortcut.ps1 — pose l'icône de démarrage sur
# le bureau (TASKS.md 8.7).
#
# Un seul geste à faire une fois, pendant l'installation à distance — jamais
# par la personne qui utilisera le poste ensuite. Après ce script, « SENTINEL »
# apparaît sur le bureau comme n'importe quelle autre application : double-clic,
# et `start-sentinel.bat` (donc `start-sentinel.ps1`) s'en charge.
#
# Usage (depuis Git Bash, à la fin de install.sh, ou seul) :
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/install/create-desktop-shortcut.ps1

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent (Split-Path -Parent $ScriptDir)
$Target = Join-Path $ScriptDir 'start-sentinel.bat'

if (-not (Test-Path $Target)) {
  Write-Host "ERREUR : introuvable : $Target" -ForegroundColor Red
  exit 1
}

$DesktopPath = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $DesktopPath 'SENTINEL.lnk'

$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $Target
$Shortcut.WorkingDirectory = $RepoRoot
$Shortcut.Description = 'Ouvrir SENTINEL'
# Icône générique de repère/carte, fournie par Windows — évite de livrer un
# fichier .ico séparé pour un simple raccourci de bureau. Si l'index n'existe
# pas sur cette version de Windows, le raccourci garde une icône par défaut ;
# ce n'est jamais bloquant.
$Shortcut.IconLocation = "$env:SystemRoot\System32\shell32.dll,137"
$Shortcut.Save()

Write-Host "OK : icone SENTINEL posee sur le bureau." -ForegroundColor Green
