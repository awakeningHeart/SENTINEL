# Jeu de démonstration

Une course de dix minutes, entièrement reproductible, pour présenter le poste
sans improviser un scénario en direct. Pour l'installation, voir
[`INSTALLATION.md`](INSTALLATION.md) ; pour l'usage courant de l'écran, voir
[`GUIDE_OPERATEUR.md`](GUIDE_OPERATEUR.md).

## Avant de commencer

- Le poste tourne (`pnpm dev`, ou l'installation de production démarrée).
- `pnpm db:seed` a déjà été exécuté au moins une fois — c'est lui qui crée les
  comptes de démonstration et les clés de terminal
  (`devices.local.json`). Le relancer juste avant une démonstration
  fonctionne aussi, mais redistribue un nouveau mot de passe commun aux six
  comptes (affiché une seule fois, dans la console) et exige un changement de
  mot de passe à la connexion.
- Un navigateur ouvert sur l'écran de connexion, identifiant `commandant`.

## Lancer la course

```bash
pnpm demo
```

C'est le simulateur de flotte (`tools/simulator`) lancé avec des paramètres
fixes — douze véhicules, scénario `sortie-de-zone`, graine `42`, durée dix
minutes — de sorte que **deux lancements produisent exactement le même
déroulé**, au mètre et à la seconde près. `pnpm demo` réaffiche systématiquement
le déroulé ci-dessous, avec les échéances, avant de démarrer la course.

## Déroulé, minute par minute

| Instant | Ce qui se passe | Ce qu'il faut montrer |
|---|---|---|
| 00:00 | La flotte démarre : douze véhicules sur quatre itinéraires, dans la zone d'opérations de Niamey. | Ouvrir la carte opérationnelle ; les marqueurs se mettent en mouvement. |
| 01:00 | `NIA-01` quitte son itinéraire (Rocade nord) et prend un cap plein ouest. | Rien à l'écran pour l'instant — c'est voulu : une sortie de zone se confirme sur plusieurs positions, pas sur la première. |
| ≈ 06:00–07:00 | `NIA-01` franchit la limite de la zone d'opérations : alerte **SORTIE_DE_ZONE** (sévérité Haute). | Le bandeau d'alerte apparaît en haut de l'écran. Cliquer dessus, puis **Acquitter**. Ouvrir la fiche du véhicule et envoyer un message tactique. |
| 10:00 | Fin de la course (le simulateur s'arrête seul). | Ouvrir l'écran **Historique**, filtrer sur `NIA-01` sur les dix dernières minutes, rejouer la trace, puis l'exporter (GeoJSON ou KML). |

La fenêtre « ≈ 06:00–07:00 » n'est pas arrondie par prudence littéraire : la
confirmation de sortie de zone (PRD.md §2 F5) exige deux positions
consécutives hors de la zone avec 200 m de marge, et l'instant exact dépend de
la position de `NIA-01` sur son itinéraire au moment où le cap change. La
graine fixe garantit que cet instant est **le même à chaque lancement** — pas
qu'il tombe pile à la sixième minute.

## Pourquoi ce scénario

`sortie-de-zone` a été préféré aux cinq autres scénarios du simulateur
(CONVENTIONS.md §7) pour une démonstration de dix minutes :

- **Immédiat à l'œil** — un véhicule qui part en ligne droite hors de son
  dispositif se voit sur la carte, contrairement à une mesure qui franchit un
  seuil hors champ (batterie, vitesse).
- **Aucun réglage du moteur d'alertes.** `PERTE_COMM` (20 min) et
  `IMMOBILISATION` (30 min) dépassent la durée de la course avec leurs seuils
  par défaut ; les changer pour la démonstration reviendrait à démontrer un
  système différent de celui qui tourne en usage réel.
- **Couvre trois écrans d'un geste** — carte (mouvement, alerte), fiche
  véhicule (acquittement, message), historique (rejeu, export) — sans sortir
  du fil narratif d'un seul véhicule.
