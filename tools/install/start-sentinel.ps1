# tools/install/start-sentinel.ps1 — raccourci de démarrage en un clic
# (TASKS.md 8.7, simplification de l'installation pour un public non
# technique).
#
# Ce que le CEO voit à Niamey doit tenir en un geste : ouvrir l'ordinateur,
# double-cliquer une icône, attendre quelques secondes, le navigateur
# s'ouvre déjà sur la bonne page. Ce script fait tout le travail entre les
# deux : s'assurer que Docker tourne, que les conteneurs sont démarrés
# (`restart: unless-stopped` dans docker-compose.prod.yml les relève déjà
# seuls après un redémarrage — ce script couvre le cas où Docker Desktop
# lui-même n'a pas encore démarré), attendre que le site réponde, puis
# ouvrir le navigateur. Si quelque chose ne va pas, la fenêtre reste ouverte
# avec un message clair plutôt que de se refermer sur une erreur muette.
#
# Invoqué par `start-sentinel.bat` — jamais directement par double-clic :
# Windows demande une confirmation de stratégie d'exécution pour un `.ps1`
# ouvert seul, ce qu'un `.bat` évite.

$ErrorActionPreference = 'Stop'

function Write-Step($text) {
  Write-Host ""
  Write-Host "==> $text" -ForegroundColor Green
}

function Write-Info($text) {
  Write-Host "    $text" -ForegroundColor Gray
}

function Wait-Failure($text) {
  Write-Host ""
  Write-Host "ERREUR : $text" -ForegroundColor Red
  Write-Host ""
  Write-Host "  Voir la fiche de démonstration pour le numéro à appeler." -ForegroundColor Yellow
  Write-Host ""
  Read-Host "  Appuyez sur Entrée pour fermer cette fenêtre"
  exit 1
}

# --- Emplacement du dépôt --------------------------------------------------
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent (Split-Path -Parent $ScriptDir)
Set-Location $RepoRoot

Write-Host ""
Write-Host "  SENTINEL — démarrage du poste" -ForegroundColor Green
Write-Host "  ------------------------------"

# --- Adresse du poste, lue dans .env ---------------------------------------
$WebOrigin = 'https://localhost'
$EnvPath = Join-Path $RepoRoot '.env'
if (Test-Path $EnvPath) {
  $line = Select-String -Path $EnvPath -Pattern '^WEB_ORIGIN=' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $line) {
    $value = ($line.Line -split '=', 2)[1]
    if ($value) { $WebOrigin = $value.Trim() }
  }
}

# --- 1. Docker Desktop -------------------------------------------------
Write-Step "Vérification de Docker"

function Test-DockerReady {
  try {
    docker info *> $null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

if (-not (Test-DockerReady)) {
  Write-Info "Docker n'est pas encore démarré — lancement de Docker Desktop..."

  $dockerExe = "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
  if (Test-Path $dockerExe) {
    Start-Process -FilePath $dockerExe | Out-Null
  }

  $waited = 0
  $timeout = 90
  while (-not (Test-DockerReady)) {
    Start-Sleep -Seconds 3
    $waited += 3
    if ($waited -ge $timeout) {
      Wait-Failure "Docker met trop de temps à démarrer (plus de $timeout secondes). Démarrez Docker Desktop manuellement depuis le menu Démarrer, attendez que son icône devienne verte, puis relancez cette icône."
    }
  }
}
Write-Info "Docker est prêt."

# --- 2. Services -------------------------------------------------------
Write-Step "Vérification des services"
& docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d *> $null
if ($LASTEXITCODE -ne 0) {
  Wait-Failure "Le démarrage des services a échoué. Vérifiez que Docker Desktop est bien lancé, puis relancez cette icône."
}
Write-Info "Services démarrés."

# --- 3. Attente que le site réponde -----------------------------------
Write-Step "Ouverture de SENTINEL"

# Le certificat est auto-signé (poste d'évaluation, SECURITY.md section 4) :
# la vérification habituelle du certificat le rejetterait ici alors que le
# navigateur, lui, saura proposer de l'accepter.
if (-not ("TrustAllCertsPolicy" -as [type])) {
  Add-Type @"
using System.Net;
using System.Security.Cryptography.X509Certificates;
public class TrustAllCertsPolicy : ICertificatePolicy {
    public bool CheckValidationResult(ServicePoint sp, X509Certificate cert, WebRequest req, int problem) {
        return true;
    }
}
"@
}
[System.Net.ServicePointManager]::CertificatePolicy = New-Object TrustAllCertsPolicy
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$ready = $false
$waited = 0
$timeout = 60
while (-not $ready -and $waited -lt $timeout) {
  try {
    $response = Invoke-WebRequest -Uri $WebOrigin -UseBasicParsing -TimeoutSec 5
    if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) { $ready = $true }
  } catch {
    Start-Sleep -Seconds 2
    $waited += 2
  }
}

if (-not $ready) {
  Wait-Failure "Le site ne répond pas après $timeout secondes. Vérifiez la connexion réseau de cet ordinateur, puis relancez cette icône."
}

Start-Process $WebOrigin

Write-Host ""
Write-Host "  C'est prêt. Cette fenêtre va se refermer." -ForegroundColor Green
Start-Sleep -Seconds 3
