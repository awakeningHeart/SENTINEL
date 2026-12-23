#!/usr/bin/env node
//
// tools/demo/run.mjs — course de démonstration reproductible (TASKS.md 8.8).
//
// Ce script n'invente aucun mécanisme : il rejoue le simulateur de flotte
// (phase 1) avec des paramètres fixes — graine, scénario, durée — de sorte
// que deux lancements produisent exactement le même déroulé. C'est ce qui
// permet de préparer une démonstration à l'avance et de savoir, à la minute
// près, ce que la personne qui présente le poste doit montrer.
//
// Le scénario retenu est `sortie-de-zone` : il ne demande aucun réglage du
// moteur d'alertes (les seuils par défaut de PERTE_COMM et IMMOBILISATION
// dépassent dix minutes, SORTIE_DE_ZONE se confirme en quelques positions) et
// il est visuellement lisible sur la carte — un véhicule qui quitte le
// dispositif en ligne droite, plutôt qu'une mesure qui franchit un seuil en
// coulisse.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const DEVICES_FILE = join(REPO_ROOT, 'devices.local.json');

/** Fixes, pour que la course soit identique à chaque lancement. */
const SEED = 42;
const VEHICLES = 12;
const DURATION_S = 600; // 10 minutes, temps réel — le simulateur suit l'horloge murale.
const SCENARIO = 'sortie-de-zone';

const SCRIPT = `
Démonstration SENTINEL — 10 minutes, reproductible (graine ${String(SEED)})
${'='.repeat(70)}

Avant de commencer : le poste tourne (« pnpm dev »), et le navigateur est
ouvert sur l'écran de connexion.

  00:00  Se connecter en « commandant ». Ouvrir la carte opérationnelle.
         Les ${String(VEHICLES)} véhicules apparaissent et se mettent en mouvement —
         quatre itinéraires, tous dans la zone d'opérations de Niamey.

  01:00  NIA-01 quitte la Rocade nord et prend un cap plein ouest. Rien ne le
         signale encore à l'écran : c'est volontaire, la confirmation de
         sortie de zone se lit sur plusieurs positions, pas sur la première.

  ~06:00 à ~07:00
         Alerte SORTIE_DE_ZONE (sévérité HAUTE) sur NIA-01 : bandeau en haut
         de l'écran, marqueur rouge sur la carte. Cliquer le bandeau pour
         ouvrir la fiche de l'alerte, puis « Acquitter ».
         Ouvrir ensuite la fiche du véhicule et envoyer un message tactique
         (« RENFORT » ou libre) — l'équipage voit la même chose sur son
         terminal si le simulateur de terminal mobile est ouvert à côté.

  10:00  Fin de la course (le simulateur s'arrête de lui-même). Ouvrir
         l'écran Historique, filtrer sur NIA-01 et les dix dernières minutes :
         la trace montre la boucle nominale puis la sortie plein ouest.
         Rejouer la trace, puis l'exporter (GeoJSON ou KML).

${'='.repeat(70)}
Rejouable à l'identique : pnpm demo
`;

function devicesReady() {
  return existsSync(DEVICES_FILE);
}

console.log(SCRIPT);

if (!devicesReady()) {
  console.error(
    `Clés de terminal introuvables (${DEVICES_FILE}).\n` +
      'Lancer « pnpm db:seed » avant la démonstration — il crée la flotte et écrit ce fichier.\n',
  );
  process.exit(1);
}

// Une seule chaîne plutôt qu'un tableau d'arguments : `shell: true` avec un
// tableau avertit (DEP0190) que les éléments ne sont pas échappés — sans
// portée ici, tous les éléments sont des littéraux fixés ci-dessus, mais la
// chaîne unique évite l'avertissement et reproduit exactement l'invocation
// documentée (« pnpm sim -- --scenario=… »).
const command =
  `pnpm sim -- --scenario=${SCENARIO} --seed=${String(SEED)} ` +
  `--vehicles=${String(VEHICLES)} --duration=${String(DURATION_S)}`;

const child = spawn(command, { cwd: REPO_ROOT, stdio: 'inherit', shell: true });

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
