# Guide opérateur

Ce guide couvre les cinq écrans qu'un opérateur utilise au quotidien :
tableau de bord, carte opérationnelle, alertes, historique et messagerie
tactique. Pour l'installation du poste, voir
[`INSTALLATION.md`](INSTALLATION.md).

## Se connecter

À la première connexion, le mot de passe fourni par l'administrateur doit
être changé — le système bloque l'accès à la console tant que ce n'est pas
fait. Le nouveau mot de passe fait au moins 12 caractères, ni trop répétitif
ni trop courant, et ne peut pas contenir le nom de connexion.

Une fois le mot de passe changé, toutes les sessions précédentes sont
invalidées et une nouvelle connexion est demandée.

## 1. Tableau de bord

![Tableau de bord](images/tableau-de-bord.jpg)

Écran d'entrée après connexion. Il condense en un coup d'œil ce que les
quatre autres écrans détaillent :

- **Carte opérationnelle** (aperçu, en haut à gauche) — un raccourci vers
  l'écran carte, pas une carte indépendante.
- **Aperçu de la situation** — nombre de véhicules suivis, en mouvement,
  immobiles, hors ligne ; répartition par statut ; vitesse moyenne de la
  flotte.
- **Véhicules en service** — liste filtrable par type (léger, camion,
  ambulance, citerne…), avec la dernière vitesse et l'ancienneté du dernier
  relevé.
- **Alertes récentes** — les dernières alertes non traitées, avec un bouton
  « Prendre en compte » directement depuis le tableau de bord.
- **Messagerie tactique** — un aperçu du dernier échange, sans quitter
  l'écran.
- **Statut des liaisons** — l'état du fil temps réel (Socket.IO), la
  fraîcheur des remontées terminaux et la couverture de la flotte.

Le bandeau du haut (indicatif, distance, ancienneté) reste affiché sur tous
les écrans dès qu'une alerte urgente est active — il n'est pas propre au
tableau de bord.

## 2. Carte opérationnelle

![Carte opérationnelle](images/carte-operationnelle.jpg)

La vue principale. Le panneau de gauche liste la flotte (onglet **Flotte**),
les zones géoréférencées (onglet **Zones**) et les notes tactiques (onglet
**Notes**) ; il se replie (« Replier le panneau ») pour laisser toute la
place à la carte.

**Sélectionner un véhicule** — dans la liste ou directement sur la carte —
ouvre sa fiche à droite : position, ancienneté du relevé, vitesse, cap,
niveau de contact et de batterie, et les derniers messages échangés avec ce
véhicule.

**Code couleur des marqueurs** (légende en bas à droite de la carte) :

| Couleur | Statut         | Seuil                                |
| ------- | -------------- | ------------------------------------ |
| Vert    | En ligne       | dernier relevé il y a moins de 5 min |
| Orange  | Retard         | plus de 5 min                        |
| Rouge   | Liaison perdue | plus de 20 min                       |
| Gris    | Hors service   | retiré du service                    |

Un marqueur en forme de flèche indique un cap connu ; un disque, un cap
inconnu (véhicule à l'arrêt ou sans donnée de direction récente).

**Zones** : les zones autorisées (vert) lèvent une alerte quand un véhicule
en **sort** ; les zones interdites (rouge) en lèvent une quand un véhicule y
**entre** ; les zones de surveillance et les points de contrôle repèrent une
situation sans déclencher d'alerte. Le tracé (contour plein ou pointillé)
distingue une zone active d'une zone inactive sur la légende.

La carte se met à jour en temps réel via le fil Socket.IO — aucun rafraîchi
manuel n'est nécessaire.

## 3. Alertes

![Console d'alertes](images/alertes.jpg)

La console d'alertes liste tout ce que le tableau de bord et la carte ne
font qu'annoncer. Filtres disponibles en haut :

- **État** — à traiter, acquittée, résolue, ou toutes.
- **Sévérité** — basse, normale, haute, urgente.
- **Type** — immobilisation, sortie de zone, entrée en zone interdite, perte
  de liaison, batterie faible, excès de vitesse, déviation d'itinéraire.

Chaque alerte affiche le véhicule concerné, la distance ou le contexte
déclencheur, la position et l'ancienneté. Le bouton **Acquitter** marque
l'alerte comme prise en compte — un geste tracé (journal d'audit), qui
n'efface pas l'alerte mais change son état pour les autres opérateurs.

Un signal sonore accompagne les alertes urgentes par défaut ; **Couper le
son** le désactive pour la session en cours, **Écouter le signal** permet de
le tester sans attendre une alerte réelle.

## 4. Historique

![Historique](images/historique.jpg)

Rejoue la trace passée d'un véhicule, sur une fenêtre temporelle choisie :

1. Choisir un **véhicule**.
2. Choisir une **fenêtre** — les préréglages (dernière heure, 3 h, 12 h,
   24 h) ajustent début et fin d'un coup, ou saisir des dates précises.
3. **Charger la trace**.

La carte affiche la trace en entier et l'ajuste automatiquement à chaque
chargement — à la différence de la carte opérationnelle, qui ne recadre
jamais la vue de l'opérateur de son propre chef. Le panneau de droite donne
les statistiques de la fenêtre : distance parcourue, vitesses moyenne et
maximale, temps en mouvement et à l'arrêt, arrêts détectés (plus de 10 min
sous 3 km/h), et signale si la trace ne couvre qu'une partie de la fenêtre
demandée (aucune trame reçue au-delà).

Les commandes de lecture (**Lecture**, vitesses ×1 à ×60, curseur temporel)
rejouent le déplacement sur la carte. **Export** propose trois formats :
GeoJSON (SIG), CSV (tableur), KML (Google Earth) — chaque export est
consigné au journal d'audit.

## 5. Messagerie tactique

![Messagerie tactique](images/messagerie-tactique.jpg)

Échange de messages courts et codifiés avec les équipages — pensée pour un
lien radio/satellite à bande passante coûteuse, pas pour du texte libre
verbeux.

Le panneau de gauche liste les conversations par indicatif, plus une entrée
**Diffusions** pour les messages envoyés à toute la flotte. Un badge donne
l'ancienneté du dernier message ; « aucun message récent » signale un
véhicule sans échange en cours.

Dans une conversation, les messages entrants et sortants s'affichent avec
leur horodatage et leur état (envoyé, reçu, lu). Pour répondre, choisir un
**code** parmi les boutons proposés (Demande de renfort, Mission reçue,
Observation, Carburant, Panne, Urgence médicale, Rien à signaler, Message
libre) puis **Envoyer** — un message est enregistré au poste dès l'envoi ;
sa remise effective à l'équipage suit la liaison du terminal, qui peut être
différée si le lien est momentanément coupé.

---

_Ce guide couvre l'usage courant du rôle opérateur. Les écrans « Véhicules »,
« Zones » et « Admin » (gestion des utilisateurs, des zones et le journal
d'audit) relèvent des rôles commandant/administrateur et sortent du périmètre
de ce document._
