# PRD — SENTINEL

## 1. Utilisateurs et rôles

| Rôle | Description | Droits |
|---|---|---|
| `ADMIN` | Administrateur système | Tout, y compris utilisateurs, terminaux, journal d'audit |
| `COMMANDANT` | Chef de centre d'opérations | Vue complète, création de zones, diffusion de messages, clôture d'alertes |
| `OPERATEUR` | Opérateur de veille | Vue complète, messagerie, acquittement d'alertes. Pas de config |
| `ANALYSTE` | Analyse post-mission | Historique et exports uniquement. Pas de temps réel, pas de messagerie |
| `TERMINAL` | Compte machine d'un véhicule | Émet des positions et des messages depuis son seul véhicule |

Un utilisateur appartient à une **unité** (`Unit`, arborescente). La visibilité par
défaut se limite à son unité et à ses sous-unités. `ADMIN` et `COMMANDANT` de niveau
supérieur voient tout.

---

## 2. Fonctionnalités MVP (v1)

### F1 — Ingestion des positions
- Endpoint dédié sur le service `ingest`, authentifié par **clé de terminal**
  (token opaque long, hashé en base), distinct du JWT des utilisateurs.
- Trame minimale : `deviceId`, `deviceTime`, `lat`, `lon`, `speedKmh`, `headingDeg`,
  `hdop`, `batteryPct`, `ignition`, `seq`.
- Acceptation de **lots** (`[]`) pour les remontées différées.
- Idempotence : `UNIQUE(device_id, device_time)`, conflit → ignoré silencieusement.
- Validation : coordonnées plausibles, `deviceTime` pas plus de 48 h dans le passé
  ni plus de 5 min dans le futur, vitesse < 300 km/h. Trame invalide → stockée en
  `dead_letter` avec la raison, jamais silencieusement perdue.
- Chaque position acceptée publie un événement interne → temps réel + moteur d'alertes.

### F2 — Carte opérationnelle temps réel
- Carte MapLibre plein écran, fond de carte servi localement (hors-ligne).
- Un marqueur par véhicule : icône orientée selon le cap, couleur selon le statut
  (`EN_LIGNE` vert, `RETARD` ambre > 5 min, `PERDU` rouge > 20 min, `PANNE` gris).
- Clustering au-delà de ~150 marqueurs.
- Panneau latéral : liste de la flotte, recherche, filtres (unité, statut, type).
- Clic sur un véhicule → fiche : dernière position, vitesse, cap, batterie, âge de
  la trame, 5 derniers messages, bouton « voir l'historique ».
- Trace de la dernière heure affichable par véhicule.
- Couches activables : zones (géorepères), unités, points d'intérêt, itinéraires.
- Mise à jour par Socket.IO ; **pas de polling**. Reconnexion automatique avec
  rattrapage des événements manqués (`since=<timestamp>`).
- Indicateur explicite de fraîcheur : « dernière mise à jour il y a X ». Un opérateur
  ne doit jamais confondre « rien ne bouge » et « la liaison est coupée ».

### F3 — Historique et rejeu
- Sélection véhicule(s) + fenêtre temporelle.
- Affichage de la trace, avec **lecture chronologique** (play/pause, vitesse ×1 à ×60,
  curseur temporel).
- Statistiques : distance parcourue, vitesse moyenne/max, temps à l'arrêt, arrêts
  détectés (> 10 min sous 3 km/h).
- Export **GeoJSON**, **CSV**, **KML**.
- Simplification de trace (Douglas-Peucker) au-delà de 5 000 points pour l'affichage.
- Politique de rétention configurable (défaut 180 jours) + agrégation au-delà.

### F4 — Messagerie tactique
- Messages **courts et structurés**, pas de chat libre par défaut. Codes prédéfinis :

  | Code | Libellé | Priorité |
  |---|---|---|
  | `RENFORT` | Demande de renfort | Urgente |
  | `MISSION_RECUE` | Mission reçue / accusé | Normale |
  | `OBSERVATION` | Observation à signaler | Haute |
  | `CARBURANT` | Besoin de carburant | Normale |
  | `PANNE` | Véhicule immobilisé | Haute |
  | `MEDICAL` | Besoin d'assistance médicale | Urgente |
  | `RAS` | Rien à signaler | Basse |
  | `LIBRE` | Texte libre (max 200 car.) | Normale |

- Un message porte toujours la **position au moment de l'envoi**.
- Sens véhicule → PC et PC → véhicule (individuel, par unité, ou diffusion générale).
- États : `ENVOYE` → `RECU` → `LU` → `TRAITE`. Accusés horodatés.
- File d'attente locale côté terminal en cas de coupure (à la charge de l'adaptateur ;
  côté serveur, accepter les messages en retard et les ordonner par `deviceTime`).
- Les messages urgents déclenchent une alerte sonore + visuelle au PC.

### F5 — Zones et alertes automatiques
- **Zones** dessinées à la carte (polygone / cercle), stockées en PostGIS
  (`geography(Polygon,4326)`), typées : `AUTORISEE`, `INTERDITE`, `SURVEILLANCE`,
  `POINT_DE_CONTROLE`.
- Règles d'alerte configurables :
  | Règle | Déclencheur | Paramètre défaut |
  |---|---|---|
  | `IMMOBILISATION` | vitesse < 3 km/h en continu | 30 min |
  | `SORTIE_DE_ZONE` | franchissement sortant d'une zone `AUTORISEE` | — |
  | `ENTREE_ZONE_INTERDITE` | franchissement entrant | — |
  | `PERTE_COMM` | aucune trame reçue | 20 min |
  | `BATTERIE_FAIBLE` | `batteryPct` sous seuil | 20 % |
  | `EXCES_VITESSE` | vitesse au-dessus du seuil du type de véhicule | — |
  | `DEVIATION_ITINERAIRE` | écart à un itinéraire assigné | 2 km |
- Évaluation à chaque position reçue + balayage périodique (pg-boss, toutes les 60 s)
  pour les règles « par absence » (`PERTE_COMM`, `IMMOBILISATION`).
- **Anti-rebond obligatoire** : une alerte ne se redéclenche pas avant résolution ;
  hystérésis de 200 m sur les franchissements de zone pour absorber le bruit GPS.
  Une console noyée d'alertes est une console ignorée.
- Cycle de vie : `ACTIVE` → `ACQUITTEE` (par qui, quand) → `RESOLUE` (+ commentaire).
- Notification : bandeau + son au PC, e-mail/webhook optionnel.

### F6 — Image opérationnelle partagée
- Tous les postes connectés voient le même état, sans action de rafraîchissement.
- Annotations partagées sur la carte (marqueur, ligne, zone libre + libellé), visibles
  par toute l'unité, avec auteur et horodatage.
- Indicateur de présence : qui est connecté sur quel poste.

### F7 — Administration
- CRUD utilisateurs, unités, véhicules, terminaux (association véhicule ↔ terminal
  avec historique des affectations).
- Rotation/révocation des clés de terminal.
- **Journal d'audit inaltérable en append-only** : connexions, échecs de connexion,
  consultations d'historique, exports, modifications de zones, révocations de clés.
  Consultable et exportable par `ADMIN`.
- Tableau de bord santé système : terminaux actifs/silencieux, débit d'ingestion,
  taille de la base, trames en `dead_letter`.

---

## 3. Fonctionnalités v2 (documentées, non implémentées)

- Application mobile embarquée (Android durci) remplaçant le terminal dédié.
- Adaptateurs d'ingestion réels : TCP binaire, MQTT, passerelle satellite.
- Mode dégradé pair-à-pair entre postes de commandement.
- Ordres de mission structurés avec itinéraires assignés et jalons.
- Analyse post-mission avancée : cartes de chaleur, densité de présence, rapports PDF.
- Fédération multi-centres avec réplication différée.
- Chiffrement de bout en bout des messages au niveau applicatif.

---

## 4. Exigences non fonctionnelles

| Exigence | Cible |
|---|---|
| Latence position → affichage | < 2 s (hors latence du lien) |
| Charge | 200 véhicules × 1 trame / 10 s = 20 msg/s soutenus |
| Postes simultanés | 20 |
| Chargement carte + 200 véhicules | < 3 s |
| Requête historique 30 jours / 1 véhicule | < 2 s |
| Disponibilité | redémarrage automatique, reprise sans perte de trame |
| Hors-ligne | fonctionnement complet sans Internet |
| Navigateurs | Chromium et Firefox récents, écrans 1366×768 minimum |
| Langue | interface **française**, i18n prête (fr par défaut, en en option) |

---

## 5. Interface — principes

- **Sombre par défaut** (postes de veille, salle peu éclairée), thème clair optionnel.
- Densité d'information élevée, mais hiérarchie stricte : la carte domine, tout le
  reste est périphérique et repliable.
- Codes couleur limités et non ambigus : vert = nominal, ambre = attention,
  rouge = alerte. Le rouge est réservé aux alertes, jamais décoratif.
- Ne jamais afficher une donnée sans son âge. Toute position affichée porte un
  horodatage relatif lisible.
- Toutes les actions destructrices ou diffusées (diffusion générale, suppression de
  zone) demandent une confirmation explicite.
- Accessibilité : contraste AA minimum, tout est atteignable au clavier, la couleur
  n'est jamais le seul porteur d'information (forme + libellé aussi).
