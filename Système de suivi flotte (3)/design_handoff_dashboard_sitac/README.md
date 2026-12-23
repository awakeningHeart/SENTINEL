# Handoff : Dashboard SITAC v2 — Système de Commandement et de Situation

## Overview

Poste de travail d'un opérateur de veille dans un centre de commandement militaire. Écran unique, dense, sans défilement de page : l'opérateur doit comprendre la situation de la flotte d'un seul coup d'œil et agir (prendre en compte une alerte, contacter un équipage) sans quitter la vue.

Quatre modules fonctionnels :
1. **Carte de situation** — véhicules orientés selon leur cap, code couleur d'état, zones, points d'intérêt, tracé de parcours.
2. **Suivi de flotte / fiche véhicule** — recherche, filtres par unité, liste, fiche détaillée en surimpression sur la carte.
3. **Alertes automatiques** — 5 types, cycle *nouvelle → prise en compte → clôturée*.
4. **Messagerie tactique** — messages libres + messages codés prédéfinis, marquage urgent, accusés de réception.

Modules d'appoint : *Aperçu de la situation* (KPI + répartition + vitesse moyenne), *Statut des communications*, barre d'état en pied de page.

## About the Design Files

`Dashboard SITAC v2.html` est une **référence de design réalisée en HTML/CSS/JS** : un prototype montrant l'apparence et le comportement voulus, **pas du code de production à copier tel quel**. Les données (véhicules, alertes, messages) sont des tableaux statiques en dur.

La tâche est de **recréer ce design dans l'environnement existant du codebase cible** (React, Vue, Angular, SwiftUI…) en utilisant ses conventions, sa bibliothèque de composants et sa couche de données. Si aucun environnement n'existe encore, choisir le framework le plus adapté (React + TypeScript + Vite est un défaut raisonnable, avec `react-leaflet` pour la carte) et y implémenter le design.

Le fichier HTML se lance directement dans un navigateur : l'ouvrir est le meilleur moyen de valider le rendu final.

## Fidelity

**Haute fidélité (hifi).** Couleurs, typographie, espacements et interactions sont définitifs. L'UI doit être reproduite au pixel près, en substituant les composants du design system du codebase quand ils existent (boutons, champs, select, badges) sans dévier des valeurs listées dans « Design Tokens ».

## Layout global

Grille CSS pleine hauteur, `padding: 10px`, `gap: 10px` partout.

```
┌──────────────────────────────────────────────────────────────┐
│ HEADER  (grid-column 1/3, hauteur 76px)                      │
├────────────┬─────────────────────────────────┬───────────────┤
│ NAV        │ CARTE OPÉRATIONNELLE  (1fr)     │ ALERTES       │
│ 216px      │                                 │ (flex 1.3)    │
│            ├────────────────┬────────────────┤───────────────┤
│            │ VÉHICULES      │ APERÇU DE LA   │ MESSAGERIE    │
│            │ EN SERVICE     │ SITUATION      │ (flex 1.15)   │
│            │ (1.15fr)       │ (1fr)          ├───────────────┤
│            │ ligne = 236px  │                │ STATUT COMMS  │
│            │                │                │ (flex:none)   │
├────────────┴─────────────────────────────────┴───────────────┤
│ FOOTER  (grid-column 1/3, hauteur 58px, 5 cellules égales)   │
└──────────────────────────────────────────────────────────────┘
```

- `#app` : `display:grid; grid-template-rows:76px 1fr 58px; grid-template-columns:216px 1fr; height:100vh; min-height:820px; min-width:1280px`.
- `.wrap` (zone centrale) : `grid-template-columns: 1fr 316px`.
- `.cmain` : `grid-template-rows: 1fr 236px`.
- `.crow` (ligne basse) : `grid-template-columns: 1.15fr 1fr`.
- `.cright` : colonne flex, `gap:10px`.
- Sous 1280×820 la page devient défilable (`body{overflow:auto}`) plutôt que de s'écraser — c'est un outil de poste fixe, pas une UI responsive. Aucun breakpoint mobile n'est prévu.

### Fond camouflage

Le `body` porte `background-color:#232615` + un motif camouflage SVG inline en `background-image` (data-URI, tuile 420×420, taches organiques dans `#1d2012 #262a17 #303524 #393c22 #444a2b`). Reproduire tel quel depuis le fichier HTML, ou remplacer par un PNG/SVG asset équivalent. Toutes les cartes par-dessus utilisent `rgba(23,26,14,.94)` pour laisser deviner le motif.

### Conteneur « card » (répété 6 fois)

```
background: rgba(23,26,14,.94);
border: 1px solid #4d5430;
border-radius: 8px;
overflow: hidden;
display: flex; flex-direction: column;
```
En-tête `.card-h` : `padding:8px 12px; background:#31371e; border-bottom:1px solid #4d5430; font-size:13.5px; font-weight:600; letter-spacing:2px`, icône 16px optionnelle à gauche (stroke `#c9bd8a`), lien texte `VOIR TOUT` optionnel poussé à droite (12px, `letter-spacing:1.5px`, `#c9bd8a`, hover `#ece7d2`).

## Screens / Composants

### 1. Header (76px)

- **Drapeau** 64×44, `border-radius:4px`, bordure `#5d6538`. Trois bandes horizontales `#e05e10` / `#f2ede0` / `#0f7038` (33.4 % / 33.3 % / 33.3 %) + disque central `#e05e10` de 12px. Réalisé en `linear-gradient` + `::after` — dans une app réelle, utiliser un asset SVG de drapeau.
- **Titre** : `SYSTÈME DE COMMANDEMENT` / `ET DE SITUATION` sur deux lignes, 21px/700/`letter-spacing:1.5px`, `line-height:1.05`. Sous-titre `FORCES ARMÉES NIGÉRIENNES`, 13.5px/500, `letter-spacing:2.5px`, `#c9bd8a`.
- **Trois hcards** poussées à droite (`margin-left:auto`, gap 10px). Chacune : `background:#232818; border:1px solid #4d5430; border-radius:6px; padding:7px 14px; min-height:52px`.
  1. Date + horloge : date `12.5px letter-spacing:2px #c9bd8a` (format `04 SEPTEMBRE 2026`, mois en français majuscules), horloge IBM Plex Mono 21px/600 `#9ccb5e` (`HH:MM:SS`, tick 250 ms), légende `HEURE LOCALE` 10.5px `#767355`.
  2. Icône cadenas (24px, stroke `#7fb347`) + `CONNEXION` / `SÉCURISÉE` (`#9ccb5e`).
  3. Icône utilisateur (stroke `#c9bd8a`) + `UTILISATEUR` / `OPÉRATEUR 01`.
  - Labels `.l1` : 12px, `letter-spacing:1.5px`, `#a7a184`. Valeurs `.l2` : 13.5px/600, `letter-spacing:1.5px`.

### 2. Navigation latérale (216px)

Carte verticale, `padding:8px`. Items : `padding:9px 10px; border-radius:6px; gap:11px; font-size:14.5px; font-weight:500; letter-spacing:1.5px`, icône 17px stroke-only.
- Repos : texte `#a7a184`, fond transparent. Hover : texte `#ece7d2`, fond `#2c3120`. Actif : fond `#31371e`, bordure `1px solid #5d6538`, texte + icône `#c9bd8a`.
- Entrées : **TABLEAU DE BORD** (actif), CARTE OPÉRATIONNELLE, VÉHICULES, MESSAGERIE TACTIQUE, ALERTES *(badge `5` : pilule `#d9534a`, texte blanc, mono 11px/600, `border-radius:9px`, `padding:0 6px`)*, HISTORIQUE, COMMUNICATIONS, RAPPORTS, PARAMÈTRES.
- Pied (`margin-top:auto`, `border-top:1px solid #4d5430`, centré) : emblème bouclier 46px dans un cercle `1.5px solid #c9bd8a`, puis `UNIS · FORTS · VICTORIEUX` (13px/600, `letter-spacing:2.5px`, `#c9bd8a`) et `SAHEL NOTRE NATION, NOTRE MISSION` (11.5px, `letter-spacing:1.5px`, `#767355`).

### 3. Carte opérationnelle

Leaflet 1.9.4, `position:absolute; inset:0`, fond de secours `#1b1e10`.
- **Tuiles** : OpenTopoMap `https://a.tile.opentopomap.org/{z}/{x}/{y}.png`, `maxZoom:17`, attribution *« © OpenStreetMap contributors, SRTM · © OpenTopoMap (CC-BY-SA) »*. Teinte militaire obtenue par filtre CSS sur `.leaflet-tile` :
  `filter: grayscale(.3) sepia(.4) hue-rotate(45deg) saturate(1.2) brightness(.62) contrast(1.12)`.
  ⚠️ OpenTopoMap est un service de démonstration à usage limité — en production, prévoir un fond de carte propre (tuiles internes, MapTiler, IGN…) ou un style vectoriel sombre, et conserver le filtre ou l'équivalent dans le style.
- **Vue initiale** : centre `[14.05, 6.40]`, zoom 7 (Niger). Contrôles zoom + échelle métrique en **haut à droite** (`position:'topright'`) pour ne pas heurter la légende.
- **Zone d'opération** (polygone) : `[[14.95,3.2],[15.15,6.9],[14.4,9.0],[13.1,9.3],[12.75,5.6],[13.3,3.0]]`, `color:#8fbe55, weight:2, dashArray:'8 6', fillColor:#6f9e3d, fillOpacity:.05`. Étiquette `ZONE OPS «LIPTAKO»` en `#8fbe55`.
- **Secteur interdit** : `[[14.55,9.6],[14.95,10.9],[14.25,11.6],[13.75,10.5]]`, `color:#d9534a, dashArray:'4 4', fillOpacity:.10`. Étiquette `SECTEUR INTERDIT S-4` en `#e08a7c`.
- **Étiquettes de zone** : mono 11px/600, `letter-spacing:2px`, `text-shadow:0 1px 3px #000`, non interactives.
- **Points d'intérêt** : carré 20×20, `border:1.5px solid <couleur>`, `border-radius:3px`, fond `rgba(24,27,14,.9)`, abréviation mono 11px/600 ; sous-titre mono 10px `#a7a184` sur fond `rgba(24,27,14,.75)`.
  - `BM` BASE NIAMEY `[13.52,2.11]` et `BM` BASE TAHOUA `[14.89,5.26]` — `#5a8fc7`
  - `CB` DÉPÔT CARBURANT `[13.05,3.60]` — `#c9bd8a`
  - `PS` POSTE SANTÉ PS-2 `[13.50,7.10]` — `#e08a7c`
- **Menaces détectées** : losange 16px (`rect` rotée 45°), remplissage `rgba(217,83,74,.45)`, contour `#d9534a` 1.6px, aux positions `[14.45,7.5] [13.75,9.35] [14.7,4.6]`.
- **Marqueur véhicule** (`divIcon`, `iconSize:[80,34]`, `iconAnchor:[40,13]`) : flèche SVG 26px `path="M12 2 L19.5 20.5 L12 15.8 L4.5 20.5 Z"`, remplie de la couleur d'état, contour `#171a0e` 1.4px, **rotée de `transform: rotate(<cap>deg)`** — le cap est la donnée, l'icône doit tourner avec. Sous la flèche, une étiquette : mono 10.5px/600, `background:rgba(24,27,14,.88)`, `border:1px solid #4d5430`, `border-radius:3px`, contenu `INDICATIF` + vitesse en 9.5px `#a7a184`. Sélection : bordure et texte de l'étiquette passent à `#9ccb5e`.
- **Halo « silencieux »** : pseudo-élément 26px, `border:2px solid #d9534a`, `border-radius:50%`, animation `pl` 1.6 s `ease-out` infinie — `scale(.5) opacity 1` → `scale(1.9) opacity 0`. Uniquement pour l'état `silent`.
- **Tracé de parcours** : polyligne pointillée `dashArray:'1 7'`, `weight:2.5`, couleur = couleur d'état, plus un `circleMarker` r=4 au point le plus ancien. Dans le prototype les points sont générés à rebours du cap ; **en production, tracer l'historique réel des positions** (n dernières positions horodatées).
- **Légende** (bas gauche, `z-index:900`) : `rgba(23,26,14,.95)`, bordure `#4d5430`, radius 6px, `padding:9px 13px`, titre `LÉGENDE` 11.5px/600 `letter-spacing:2px #c9bd8a`, lignes 12.5px `#a7a184` : pastilles rondes 11px pour les 3 états, losange pour menace, carré `#5a8fc7` pour base, rectangle pointillé pour chaque zone.

### 4. Fiche véhicule (overlay carte)

`position:absolute; top:10px; right:10px; width:252px; z-index:950`, `background:rgba(23,26,14,.97)`, `border:1px solid #5d6538`, `border-radius:8px`, `box-shadow:0 6px 24px rgba(0,0,0,.5)`. Masquée quand aucun véhicule n'est sélectionné.

- En-tête : indicatif 20px/700 `letter-spacing:1.5px`, unité 12.5px `#c9bd8a`, croix de fermeture `✕` 17px `#767355` (hover `#ece7d2`) à droite.
- Pastille d'état, `padding:2px 9px`, 12px/600, `letter-spacing:1.5px`, `border-radius:3px` :
  - `LIAISON NORMALE` → fond `#3d5722`, texte `#9ccb5e`
  - `RETARD DE TRANSMISSION` → fond `#3a2c10`, texte `#e0a83c`
  - `SILENCIEUX — EN DIFFICULTÉ` → fond `#3a1a14`, texte `#e08a7c`
- Grille 2×2 de cellules `#232818` séparées par des filets `#4d5430` de 1px (obtenu par `gap:1px` sur fond `#4d5430`) : label 11px `letter-spacing:1.5px #767355`, valeur mono 14px.
  1. **VITESSE** — `68 km/h`
  2. **DIRECTION** — `075° ENE` (cap sur 3 chiffres + point cardinal sur 16 secteurs)
  3. **DERNIÈRE POSITION** — `14:32 (-1 min)`, le delta en `#767355`
  4. **BATTERIE BOÎTIER** — `84 %` coloré par seuil, plus une barre 5px (`background:#15170c`, bordure `#4d5430`, radius 3px) remplie à `batt%`. Seuils : `< 25 %` → `#d9534a`, `< 50 %` → `#e0a83c`, sinon `#7fb347`.
- Deux boutons (`flex:1`, `padding:6px 0`, `border-radius:5px`, 13.5px, `letter-spacing:1.5px`) :
  - `PARCOURS` — neutre : fond `#2c3120`, bordure `#5d6538`, hover bordure `#c9bd8a`. Actif (parcours affiché) : libellé `MASQUER PARCOURS`, fond `#3a3320`, bordure + texte `#c9bd8a`.
  - `CONTACTER` — primaire : fond `#3d5722`, bordure `#7fb347`, texte `#9ccb5e`, hover fond `#4a6a2a` texte `#fff`. Sélectionne le véhicule comme destinataire dans la messagerie et met le focus sur le champ de saisie.

### 5. Véhicules en service

En-tête : titre + compteur mono 12px `(6/6)` + lien `VOIR TOUT` (réinitialise recherche et filtre).

Barre d'outils (`padding:8px 10px`, gap 6px) : champ de recherche `flex:1`, `background:#15170c`, bordure `#4d5430`, radius 5px, mono 12px, focus bordure `#7fb347`, placeholder `Rechercher…` en `#767355`. Puis les chips d'unité (`TOUS`, `ESC 1`, `ESC 2`, `LOG`, `SAN`) : `padding:3px 9px`, radius 4px, 12.5px, `letter-spacing:1px` ; repos bordure `#4d5430` texte `#a7a184` ; hover bordure `#c9bd8a` ; actif fond `#3d5722`, bordure `#7fb347`, texte `#9ccb5e`.

Lignes de liste — `display:grid; grid-template-columns:9px 74px 1fr auto auto; gap:10px; padding:7px 12px; border-bottom:1px solid #272b18` :
1. pastille d'état 9px ronde
2. indicatif 15.5px/600 `letter-spacing:1px`
3. unité 12px `#a7a184`
4. vitesse mono 12.5px `#a7a184`, alignée à droite
5. indicateur de signal + heure mono 12px `#767355`

Indicateur de signal : 4 barres de 3px de large, hauteurs 4/7/10/12px, gap 1.5px, radius 1px ; barres inactives `#767355`. Nombre de barres pleines et couleur selon l'état : normal 4 barres `#7fb347`, retard 2 barres `#e0a83c`, silencieux 1 barre `#d9534a`.

Hover ligne : fond `#2c3120`. Ligne sélectionnée : fond `#232a15` + `box-shadow: inset 3px 0 0 #7fb347`.

### 6. Aperçu de la situation

Quatre KPI (grille 4 colonnes, gap 8px, `padding:10px`) — carte `#232818`, bordure `#4d5430`, radius 6px, `padding:7px 10px 6px` ; label 11px `letter-spacing:1.2px #a7a184` sur deux lignes, valeur mono 25px/600.
`VÉHICULES EN MISSION` (6) · `EN MOUVEMENT` (4) · `IMMOBILES` (1, `#e0a83c`) · `HORS LIGNE` (1, `#d9534a`).

Deux encarts en dessous (`grid-template-columns:1.25fr 1fr`, gap 8px), mêmes fond/bordure/radius, `padding:8px 12px`, `align-items:center`, gap 14px :
- **Répartition par statut** : donut 64px en `conic-gradient(#7fb347 0 p1%, #e0a83c p1% p1+p2%, #d9534a p1+p2% 100%)` avec trou central (`::after`, `inset:11px`, fond `#232818`). Légende à droite : titre 11.5px `letter-spacing:1.5px #a7a184`, puis lignes 12.5px avec carré 9px radius 2px, libellé, pourcentage mono `#ece7d2` (En mouvement / Immobiles / Hors ligne).
- **Vitesse moyenne** : icône compteur 46px stroke `#7fb347`, titre identique, valeur mono 31px/600 `#9ccb5e`, sous-texte `km/h — flotte en mouvement` 12px `#a7a184`. Moyenne calculée sur les véhicules à vitesse > 0.

### 7. Alertes récentes

En-tête + badge `N NOUVELLES` : pilule `#d9534a`, texte blanc, mono 11px/600, radius 9px, `padding:1px 8px`.

Chaque alerte : `padding:8px 12px`, `gap:4px`, `border-bottom:1px solid #272b18`, `border-left:3px solid` — `#d9534a` si critique et nouvelle, `#e0a83c` si avertissement et nouvelle, `#767355` + `opacity:.72` si prise en compte.
- Ligne 1 : icône 20px stroke-only (couleur = couleur de niveau, `#767355` si prise en compte), titre 14px/600 `letter-spacing:.8px`, heure mono 11.5px `#a7a184` poussée à droite.
- Ligne 2 (`padding-left:28px`, 12.5px `#a7a184`) : indicatif du véhicule en mono 12px `#ece7d2` souligné pointillé et **cliquable** (sélectionne le véhicule), puis ` — ` et le détail.
- Si prise en compte : ligne mono 11.5px `#767355` — `Prise en compte 14:12 · OPÉRATEUR 01`.
- Actions (`padding-left:28px`) : boutons `padding:2px 10px`, radius 4px, 12.5px.
  - État *nouvelle* → `PRENDRE EN COMPTE` : bordure + texte `#e0a83c`, hover fond `#e0a83c` texte `#1a1206`.
  - État *prise en compte* → `CLÔTURER` : bordure `#7fb347`, texte `#9ccb5e`, hover fond `#3d5722`.
  - État *clôturée* → l'alerte disparaît de la liste.

Cinq types d'alertes, chacun avec son pictogramme (paths SVG dans le fichier, objet `AIC`) :

| Type | Titre affiché | Niveau | Exemple de détail |
|---|---|---|---|
| `immobile` | Véhicule immobilisé | warn | Immobile depuis 15 min hors point d'intérêt |
| `liaison` | Perte de communication | crit | Hors réseau depuis 3 min |
| `zone` | Sortie de zone autorisée | warn | A quitté la ZONE OPS «LIPTAKO» |
| `batt` | Batterie faible | warn | Boîtier à 18 % — autonomie < 2 h |
| `speed` | Vitesse excessive | warn | 92 km/h relevés — limite secteur 70 km/h |

### 8. Messagerie tactique

- Barre destinataire : `padding:7px 12px`, 12px `letter-spacing:1px #a7a184`, label `DESTINATAIRE`, `select` (`background:#15170c`, bordure `#4d5430`, radius 4px, mono 12px, `padding:3px 7px`) listant les indicatifs, mention `CANAL CHIFFRÉ · V/UHF` 10.5px `#767355` à droite.
- Fil de discussion : colonne flex, gap 7px, `padding:9px 11px`, défilement, auto-scroll en bas à chaque nouveau message. Bulles `max-width:92%`, `padding:5px 9px`, radius 6px, 13.5px, `line-height:1.3`.
  - **Entrant** : aligné à gauche, fond `#232818`, bordure `#4d5430`, `border-left:3px solid #c9bd8a`. Auteur = indicatif, en `#c9bd8a`.
  - **Sortant** : aligné à droite, fond `#20260f`, bordure `#3d5722`, `border-right:3px solid #7fb347`. Auteur = `PC → INDICATIF` en `#9ccb5e`.
  - **Urgent** : bordure `#d9534a`, `border-left:3px solid #d9534a`, fond `#2b1512`, plus une puce `URGENT` (fond `#d9534a`, texte blanc, mono, `padding:0 5px`, radius 2px, `letter-spacing:1px`).
  - Ligne d'en-tête de bulle : mono 10.5px `#a7a184` — auteur, badge urgent, heure, et pour les sortants l'accusé de réception à droite : `✓ envoyé` `#767355` → `✓ reçu` `#a7a184` → `✓✓ lu` `#9ccb5e`.
- Boutons de messages codés (`padding:7px 11px 3px`, `border-top:1px solid #4d5430`, gap 5px, `flex-wrap`) : `padding:3px 9px`, radius 4px, mono 11px, fond `#241f10`, bordure `#6a5f38`, texte `#c9bd8a`, hover bordure + texte plus clairs.
  | Bouton | Variante | Message envoyé |
  |---|---|---|
  | RAS | bordure `#3d5722`, texte `#9ccb5e` | Rien à signaler — confirmez statut. |
  | RENFORT | défaut | Demande de renfort sur votre position. |
  | PANNE | défaut | Signalez nature de la panne et besoins. |
  | CARBURANT | défaut | Ravitaillement — rejoignez dépôt le plus proche. |
  | MÉDICAL | bordure `#6b332b`, texte `#e08a7c` | Précisez besoin médical — PS-2 en alerte. |
- Zone de saisie : champ `flex:1` (fond `#15170c`, bordure `#4d5430`, radius 5px, `padding:6px 9px`, placeholder `Instruction à l'équipage…`, focus bordure `#7fb347`) + bouton `ENVOYER` (`padding:0 15px`, fond `#3d5722`, bordure `#7fb347`, texte `#9ccb5e`, radius 5px, 13px, `letter-spacing:1.5px`, hover fond `#4a6a2a` texte `#fff`). `Entrée` envoie aussi.

### 9. Statut des communications

Quatre lignes, `padding:6px 12px`, `border-bottom:1px solid #272b18` sauf la dernière, 13.5px `letter-spacing:.8px` : icône 17px stroke `#c9bd8a`, libellé, statut à droite (12px/600 `letter-spacing:1.2px`), puis un indicateur de signal 4 barres coloré comme le statut.

| Canal | Statut | Couleur | Barres |
|---|---|---|---|
| GPS | OPÉRATIONNEL | `#9ccb5e` | 4 |
| RADIO TACTIQUE | OPÉRATIONNEL | `#9ccb5e` | 4 |
| SATELLITE | OPÉRATIONNEL | `#9ccb5e` | 3 |
| RÉSEAU MOBILE MILITAIRE | LIMITÉ | `#e0a83c` | 2 |

### 10. Barre d'état (58px)

Cinq cellules égales séparées par `border-right:1px solid #4d5430` (sauf la dernière), `padding:0 16px`, gap 11px : icône 22px stroke-only + label 11.5px `letter-spacing:1.5px #a7a184` au-dessus d'une valeur 15px/600 `letter-spacing:1px`.

| Label | Valeur | Couleur valeur | Couleur icône |
|---|---|---|---|
| SITUATION ACTUELLE | Stable | `#ece7d2` | `#7fb347` |
| NIVEAU DE MENACE | MODÉRÉ | `#e0a83c` | `#e0a83c` |
| CONDITIONS MÉTÉO | 31°C Ensoleillé | `#ece7d2` | `#e0a83c` |
| COUVERTURE GPS | EXCELLENTE | `#9ccb5e` | `#7fb347` |
| PROCHAINE SYNCHRO | 02:45 | `#ece7d2` | `#c9bd8a` |

## Interactions & Behavior

- **Sélection d'un véhicule** — clic sur un marqueur de carte *ou* sur une ligne de liste *ou* sur l'indicatif dans une alerte. Effets : la ligne de liste passe en état sélectionné, l'étiquette du marqueur passe au vert clair, la fiche véhicule s'ouvre. Un clic depuis la liste recentre la carte (`panTo`) ; un clic depuis la carte ne la déplace pas. Re-cliquer la ligne déjà sélectionnée désélectionne ; la croix de la fiche aussi.
- **Parcours** — bouton bascule dans la fiche. Un seul parcours affiché à la fois : afficher celui d'un autre véhicule remplace le précédent.
- **Filtres** — recherche par sous-chaîne d'indicatif (insensible à la casse) ET filtre d'unité, combinés. Le compteur d'en-tête reflète `résultats/total`.
- **Cycle d'alerte** — `nouvelle` → *Prendre en compte* → `prise en compte` (horodatée à l'heure courante, opérateur enregistré) → *Clôturer* → retirée de la liste. Le badge du compteur ne compte que les alertes `nouvelle`.
- **Envoi de message** — ajoute une bulle sortante au destinataire courant avec l'accusé `envoyé`, puis passe à `reçu` après 1,8 s et `lu` après 4,5 s. **Dans le prototype ces délais simulent le réseau ; en production l'état vient du serveur / de l'accusé réel du boîtier.**
- **Horloge** — mise à jour toutes les 250 ms, date et heure locales, mois en français.
- **Halo d'alerte** — seule animation continue de l'écran (2 s max de cycle) ; tout le reste est statique par choix : un écran de veille ne doit pas bouger sans raison.
- Aucune transition n'est définie sur les hovers (changement immédiat) — c'est volontaire pour la réactivité perçue ; si le design system du codebase applique des transitions, les garder ≤ 120 ms.

## State Management

État minimal du tableau de bord :

```
selectedVehicleId : string | null      // sélection partagée carte ↔ liste ↔ alertes
trackVehicleId    : string | null      // parcours affiché (un seul)
searchQuery       : string
unitFilter        : string             // 'TOUS' | nom d'unité
alerts            : Alert[]            // state: 'new' | 'ack' | 'closed'
messages          : Message[]          // ack: 1 envoyé | 2 reçu | 3 lu
messageRecipient  : string             // indicatif destinataire
```

Modèles de données :

```
Vehicle { id, unit, lat, lng, hdg (0-359), spd (km/h), st: 'ok'|'late'|'silent', batt (0-100), lastSeenAt }
Alert   { id, type: 'liaison'|'immobile'|'zone'|'batt'|'speed', lvl: 'crit'|'warn',
          title, vehicleId, detail, at, state, ackBy?, ackAt? }
Message { vehicleId, dir: 'in'|'out', at, text, urgent?, ack? }
```

Attentes côté données en production : positions poussées en temps réel (WebSocket / SSE) avec recalcul de l'état de liaison côté serveur (`ok` / `late` / `silent` selon l'ancienneté de la dernière trame), historique de positions pour le tracé, et alertes générées serveur (pas de règles métier dans l'UI). L'état `late`/`silent` doit se réévaluer même sans nouvelle trame — prévoir un tick client.

## Design Tokens

### Couleurs
```
/* fonds */
--bg-camo          #232615   fond de page (+ motif camouflage)
--panel            rgba(23,26,14,.94)   carte
--panel-solid      #232818   encart interne / KPI
--raise            #2c3120   hover, bouton neutre
--head             #31371e   en-tête de carte, item nav actif
--input            #15170c   champs de saisie
--divider-soft     #272b18   filet de liste

/* traits */
--line             #4d5430   bordure de carte
--line2            #5d6538   bordure accentuée / overlay

/* textes */
--txt              #ece7d2   texte principal
--khaki            #c9bd8a   accent secondaire, labels de section
--muted            #a7a184   texte secondaire
--dim              #767355   texte tertiaire, éléments inactifs

/* vert (identité + état normal) */
--green            #7fb347
--green-hi         #9ccb5e
--green-dk         #3d5722
--green-hover      #4a6a2a

/* états */
--ok               #7fb347
--warn             #e0a83c   + fond #3a2c10
--crit             #d9534a   + fond #3a1a14 / #2b1512
--crit-soft        #e08a7c   texte sur fond critique
--info             #5a8fc7   bases militaires

/* marron / kaki dérivés */
--brown-btn-bg     #241f10
--brown-btn-line   #6a5f38
--med-line         #6b332b
```

### Typographie
Deux familles seulement, chargées depuis Google Fonts :
- **Saira Condensed** 400/500/600/700 — toute l'interface. Condensée : c'est ce qui permet la densité sans écraser le texte.
- **IBM Plex Mono** 400/500/600 — toutes les valeurs numériques, horodatages, indicatifs, coordonnées.

Échelle utilisée : 10.5 / 11 / 11.5 / 12 / 12.5 / 13 / 13.5 / 14 / 14.5 / 15 / 15.5 / 20 / 21 / 25 / 31 px.
`letter-spacing` : 0.8px (lignes de liste) · 1–1.2px (valeurs) · 1.5px (labels, boutons) · 2px (en-têtes de carte) · 2.5px (sous-titre, devise). Les majuscules sont systématiques pour les labels et les libellés de boutons.

### Espacement, rayons, ombres
```
Espacements : 1 · 3 · 4 · 5 · 6 · 7 · 8 · 9 · 10 · 11 · 12 · 14 · 16 px
Rayons      : 2 (micro-badge) · 3 (étiquette carte) · 4 (chip, petit bouton) ·
              5 (champ, bouton) · 6 (encart, item nav) · 8 (carte) · 9px+ (pilule)
Ombres      : une seule — 0 6px 24px rgba(0,0,0,.5) sur la fiche véhicule en overlay.
              Marqueurs de carte : drop-shadow(0 1px 3px rgba(0,0,0,.8)).
Bordures    : 1px partout, 1.5px pour les repères de carte, 3px pour les accents latéraux.
```

## Assets

Aucun binaire. Tout est vectoriel ou généré :
- **Icônes** : SVG inline stroke-only, `stroke-width` 1.6–1.9, `viewBox 24×24`, sans remplissage — vocabulaire proche de Lucide/Feather. Dans le codebase cible, substituer les icônes de la bibliothèque maison en conservant le style *outline* fin et les tailles (16px en-têtes, 17px nav/comms, 20px alertes, 22px pied, 24px header).
- **Motif camouflage** : SVG en data-URI dans le CSS du `body`.
- **Drapeau** : dégradé CSS + pseudo-élément. À remplacer par un asset SVG propre.
- **Emblème / bouclier** : SVG inline.
- **Fond de carte** : tuiles distantes OpenTopoMap (voir la mise en garde § Carte).
- **Polices** : Google Fonts (`Saira Condensed`, `IBM Plex Mono`). En environnement hors-ligne / souverain, auto-héberger les fichiers.

## Contenu de démonstration

Six véhicules (données du prototype, à remplacer par le flux réel) :

| Indicatif | Unité | Position | Cap | Vitesse | État | Batterie | Dernière trame |
|---|---|---|---|---|---|---|---|
| VHL-07 | ESC 1 | 14.62, 3.62 | 075° | 68 | normal | 84 % | -1 min |
| VHL-03 | ESC 1 | 13.62, 8.12 | 120° | 42 | normal | 77 % | -1 min |
| VHL-09 | ESC 2 | 13.22, 4.92 | 095° | 71 | normal | 18 % | -1 min |
| TRK-12 | LOG | 14.18, 6.40 | 000° | 0 | retard | 41 % | -15 min |
| BTR-05 | ESC 2 | 13.92, 9.82 | 210° | 55 | silencieux | 62 % | -3 min |
| MED-02 | SAN | 13.42, 7.02 | 300° | 38 | normal | 90 % | -2 min |

Au chargement, `BTR-05` est présélectionné (véhicule silencieux) pour que la fiche et le halo soient visibles d'emblée — comportement de démonstration, à retirer en production.

Les six messages de démonstration et les cinq alertes sont dans le fichier HTML (`MSGS`, `ALERTS`).

## Screenshots

Dans `screenshots/` (captures à 1600×1000, la taille de conception) :

| Fichier | État montré |
|---|---|
| `01-vue-par-defaut.png` | Vue au repos, aucun véhicule sélectionné |
| `02-fiche-vehicule.png` | `BTR-05` sélectionné — fiche véhicule en overlay, halo rouge sur le marqueur |
| `03-trace-parcours.png` | Tracé de parcours affiché, bouton en état actif (`MASQUER PARCOURS`) |
| `04-alerte-prise-en-compte-message-envoye.png` | Alerte passée en *prise en compte* (bouton `CLÔTURER`, ligne d'horodatage) et message codé envoyé avec accusé de réception |

Les captures sont indicatives : la carte, l'horloge et les horodatages varient à chaque chargement.

## Files

- `Dashboard SITAC v2.html` — la maquette complète (HTML + CSS + JS, un seul fichier, aucune dépendance de build). Ouvrir dans un navigateur pour voir le rendu et tester les interactions. C'est la référence normative : en cas de doute entre ce README et le fichier, **le fichier gagne**.
