@echo off
REM tools/install/start-sentinel.bat — raccourci de démarrage en un clic.
REM
REM Un `.ps1` ouvert directement par double-clic déclenche l'avertissement de
REM stratégie d'exécution de Windows ("ce script n'est pas signé numériquement") ;
REM un `.bat`, lui, s'exécute sans poser de question. C'est ce fichier — pas
REM start-sentinel.ps1 — qui doit recevoir le raccourci posé sur le bureau.
REM
REM `-ExecutionPolicy Bypass` ne s'applique qu'à ce lancement précis, pas au
REM reste de la machine ; `-NoProfile` évite d'attendre le chargement d'un
REM profil PowerShell personnalisé qui n'a rien à faire ici.

title SENTINEL
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-sentinel.ps1"
