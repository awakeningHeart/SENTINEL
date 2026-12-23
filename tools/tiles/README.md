# Fond de carte hors-ligne

Le poste de commandement doit fonctionner **sans accès Internet**.
Le fond de carte est donc produit une fois, sur une machine connectée, puis servi
localement pour toujours. Ce répertoire porte toute cette chaîne.

```
extrait OpenStreetMap  ──build.sh──────▶  data/sentinel.mbtiles  ─┐
Copernicus DEM GLO-30  ──build-terrain.sh──▶  data/relief.mbtiles    ─┼─▶ tileserver:8080
        (le même MNT)  ──build-contours.sh─▶  data/courbes.mbtiles   ─┤
image tileserver-gl    ──assets.sh──────▶  data/fonts/…           ─┘
                                          apps/web/public/styles/sprite*  (frontend)
                                          apps/web/public/styles/sentinel-dark.json
```

---

## Mise en route

Trois commandes, depuis la racine du dépôt. La première demande Internet et une
demi-heure ; les deux autres sont immédiates.

```bash
pnpm tiles:build     # extrait OSM → tuiles vectorielles, zoom 0–14
pnpm tiles:terrain -- --bbox=<ouest,sud,est,nord>   # relief : ombrage
pnpm tiles:contours  # courbes de niveau, sur le même modèle d'altitude
pnpm tiles:assets    # glyphes (2,1 Mo) + sprites (2 Ko)
pnpm tiles:up        # contrôle préalable, puis docker compose up -d tileserver
pnpm tiles:verify    # contrôle : tout ce que le style réclame répond
```

Le relief et les courbes ne sont **plus optionnels** : le style les dessine, et
c'est ce qui donne au fond de carte sa lecture topographique. Les omettre ne
casse rien — leurs couches restent vides — mais la carte perd son terrain.

Emprise réduite, pour une première construction rapide (Niamey, ~2 minutes de
calcul une fois les sources téléchargées) :

```bash
pnpm tiles:build -- --bbox=1.85,13.35,2.35,13.75
```

`./build.sh --help` liste les options : `--area`, `--bbox`, `--input`,
`--max-zoom`, `--languages`, `--memory`.

---

## Ce que produit chaque étape

### `build.sh` — les tuiles

`planetiler` (dans son conteneur, aucune JVM sur l'hôte) transforme un extrait
`.osm.pbf` en `.mbtiles` au schéma OpenMapTiles, zoom 0 à 14.

Le premier lancement télécharge environ **1,5 Go** de sources planétaires
(littoraux, Natural Earth, centres de lacs) dans `data/sources/`, réutilisées
ensuite. C'est le seul moment de toute la chaîne où le réseau sert.

Ordres de grandeur mesurés le 19/08/2026, sur un poste de développement :

| Emprise                                 | Poids                                  | Durée (sources déjà là) |
| --------------------------------------- | -------------------------------------- | ----------------------- |
| Niamey (`--bbox=1.85,13.35,2.35,13.75`) | 5,3 Mo                                 | ~2 min                  |
| Niger entier                            | < 2 Go attendus (ARCHITECTURE.md §6.6) | —                       |

Le zoom s'arrête à 14 volontairement : une tuile y couvre déjà 2,5 km, MapLibre
sur-zoome les tuiles vectorielles sans perte de netteté, et chaque niveau
supplémentaire quadruple le poids.

### `assets.sh` — glyphes et sprites

**Glyphes.** Extraits de l'image `tileserver-gl`, qui embarque _Noto Sans
Regular_ (256 plages, 2,1 Mo). Ils atterrissent dans `data/fonts/` et ne sont
pas versionnés.

Une seule famille est disponible : le style n'a donc **pas de graisse**, et sa
hiérarchie de libellés repose sur la taille, la couleur et le halo. Un style qui
demanderait « Noto Sans Bold » afficherait des libellés vides, avec pour seul
signal un 404 dans la console — `tests/offline.test.ts` interdit ce cas.

**Sprites.** Engendrés par `make-sprite.mjs`, sans aucune dépendance : Node sait
déjà compresser, et un PNG n'est qu'un en-tête et des lignes compressées. Cinq
formes géométriques plutôt que cinq pictogrammes — à seize pixels un pictogramme
devient une tache, alors qu'un cercle, une croix, un losange, un carré et un
triangle restent distincts. Chaque marque est doublée de son libellé : la forme
classe, le texte nomme.

| Marque   | Classes OpenMapTiles                                        |
| -------- | ----------------------------------------------------------- |
| croix    | `hospital`, `pharmacy`, `doctors`, `clinic`                 |
| losange  | `fuel`                                                      |
| carré    | `police`, `town_hall`, `fire_station`, `post`, `government` |
| triangle | `aerodrome`, `airport`, `bus`, `railway`, `harbor`          |
| cercle   | tout le reste                                               |

Les sprites vivent auprès du style, dans `apps/web/public/styles/`, et **sont**
versionnés (2 Ko) : `tileserver-gl` n'expose de sprites que rattachés à un style
qu'il héberge lui-même, ce qui aurait déplacé `sentinel-dark.json` hors de
l'emplacement fixé par ARCHITECTURE.md §6.4.

### Le style

`apps/web/public/styles/sentinel-dark.json`. Palette sombre de console
opérationnelle : la carte doit rester en arrière-plan des marqueurs de véhicules
et des alertes, pas rivaliser avec eux.

---

## Chemins et origine unique

Le navigateur **ne s'adresse jamais au port 8080**. Il demande `/tiles/…` sur sa
propre origine, et `apps/web/next.config.ts` réachemine vers
`TILES_UPSTREAM_URL` côté serveur.

| Ressource | Demandée par le navigateur             | Servie par      |
| --------- | -------------------------------------- | --------------- |
| style     | `/styles/sentinel-dark.json`           | Next (statique) |
| sprites   | `/styles/sprite{,@2x}.{json,png}`      | Next (statique) |
| tuiles    | `/tiles/data/sentinel/{z}/{x}/{y}.pbf` | tileserver-gl   |
| glyphes   | `/tiles/fonts/{fontstack}/{range}.pbf` | tileserver-gl   |

Deux raisons, et la seconde est la vraie :

1. SECURITY.md §4 impose une CSP `default-src 'self'` sans exception de domaine.
   _Servi localement_ ne veut pas dire _de même origine_ : `http://localhost:8080`
   en est une autre, et la CSP la refuserait.
2. En production, un proxy inverse fronte l'ensemble derrière une seule origine
   TLS (tâche 8.6). Le style porte alors exactement les mêmes chemins qu'en
   développement — un fichier statique, aucun gabarit à substituer au build.

Le style n'utilise pas de TileJSON (`"url"`) mais liste ses tuiles en clair :
`tileserver-gl` construit les adresses d'un TileJSON à partir de l'en-tête
`Host`, qui traverse mal un proxy.

---

## Relief et courbes de niveau

```bash
pnpm tiles:terrain -- --bbox=1.85,13.35,2.35,13.75
pnpm tiles:contours -- --interval=10
docker compose restart tileserver
```

**`build-terrain.sh`** produit `data/relief.mbtiles` : un modèle numérique de
terrain encodé en terrain-RGB depuis **Copernicus DEM GLO-30** (dépôt public
AWS, sans compte). ARCHITECTURE.md §6.5 dit « SRTM 30 m » ; SRTM impose un
compte Earthdata, qu'un script ne peut pas automatiser, et GLO-30 est plus
récent à résolution égale. Le style le lit en source `raster-dem` et l'ombre
dans la couche `ombrage`.

**`build-contours.sh`** en tire les isohypses et les tuile en vectoriel
(`data/courbes.mbtiles`). Il **ne retélécharge rien** : il consomme la mosaïque
reprojetée que le script précédent laisse dans `data/sources/terrain/`. C'est
une dépendance réelle et non une commodité — des courbes et un ombrage tirés de
deux modèles différents ne se superposeraient pas.

Une courbe sur cinq est marquée `maitresse` **à la construction**, et non à
l'affichage : une expression MapLibre ne sait pas faire de modulo sur un
attribut, et le style devrait énumérer les altitudes. C'est la convention des
cartes au 1:50 000 — trait renforcé tous les cinq intervalles, altitude
écrite dessus à partir du zoom 13.

Mesuré sur l'emprise de Niamey : altitudes de **180 à 270 m**, 4 907 courbes à
10 m d'équidistance, 2,1 Mo de tuiles. Le Sahel est plat ; l'ombrage y est
discret et c'est la vallée du fleuve qui se lit. Sur une emprise de montagne,
il faudra probablement remonter l'équidistance (`--interval=20`) pour que les
traits ne se touchent pas.

### Une archive déclarée doit exister

`tileserver-gl` refuse de démarrer si une archive citée dans sa configuration
manque : il boucle en répétant _« Not valid input file »_, sans nommer le
fichier ni la commande qui le produit. Le fond de carte disparaît entièrement,
et le message est le même que pour une archive corrompue.

`preflight.mjs`, joué par `pnpm tiles:up`, rend cette panne lisible **avant**
qu'elle n'arrive : il vérifie chaque archive déclarée et nomme la commande qui
produit celle qui manque. C'est ce qui permet de déclarer le relief et les
courbes dans la configuration versionnée sans qu'un dépôt fraîchement cloné se
retrouve avec un serveur en boucle de redémarrage. Une couche se retire
proprement : `bash tools/tiles/build-terrain.sh --remove`.

Vérification faite le 19/08/2026 : altitude source à Niamey 200,11 m ; octets
encodés R=1 G=142 B=116, soit −10000 + (1×65536 + 142×256 + 116) × 0,1 =
**200,4 m**. L'écart est le pixel voisin de 30 m.

Le ré-échantillonnage des aperçus est au plus proche voisin, jamais en moyenne :
une couleur terrain-RGB n'est pas une couleur, c'est un nombre écrit sur trois
octets, et moyenner deux voisins octet par octet produit une altitude qui n'a
rien à voir avec les deux d'origine.

---

## Vérification

**Automatique** — `tools/tiles/tests/offline.test.ts`, joué par `pnpm test` :
aucune URL absolue dans les artefacts servis au navigateur, cohérence entre le
style, les sprites et les glyphes, images Docker épinglées, port fermé sur la
boucle locale, données hors dépôt.

**En conditions réelles** — `pnpm tiles:verify` demande, une par une, chaque
ressource que le style réclamera : tuiles à trois zooms sur le centre déclaré,
plages de glyphes, fichiers de sprites.

À jouer **la machine débranchée** : c'est tout l'intérêt. Si une seule ressource
venait d'Internet, elle échouerait là et nulle part ailleurs.

---

## Fichiers

| Chemin                   | Versionné | Rôle                                    |
| ------------------------ | --------- | --------------------------------------- |
| `build.sh`               | oui       | tuiles vectorielles                     |
| `assets.sh`              | oui       | glyphes + sprites                       |
| `make-sprite.mjs`        | oui       | atlas de sprites, sans dépendance       |
| `build-terrain.sh`       | oui       | relief (ombrage)                        |
| `build-contours.sh`      | oui       | courbes de niveau                       |
| `preflight.mjs`          | oui       | contrôle des archives avant démarrage   |
| `verify.mjs`             | oui       | contrôle en conditions réelles          |
| `config/tileserver.json` | oui       | configuration du serveur                |
| `data/`                  | **non**   | tuiles, sources, glyphes — plusieurs Go |

`serveAllFonts: true` dans la configuration n'est pas un oubli de durcissement :
`tileserver-gl` ne sert que les polices citées par les styles qu'il héberge, et
il n'en héberge aucun — le style est un fichier du frontend. Sans ce drapeau, il
ne servirait aucun glyphe.
