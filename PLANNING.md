# PLANNING.md — SENTINEL

## 1. Estimation de charge (v1 / démonstrateur fonctionnel)

Hypothèse : **un seul développeur**, assisté par l'outillage, maîtrisant déjà
Next.js / Express / PostgreSQL. Les inconnues réelles sont PostGIS, MapLibre et le
temps réel à volume.

| Phase | Contenu | Jours-homme |
|---|---|---|
| 0 | Fondations, monorepo, Docker | 3 |
| 1 | Modèle de données, ingestion, simulateur | 5 |
| 2 | Auth, permissions, audit | 4 |
| 3 | API métier | 5 |
| 4 | Temps réel | 3 |
| 5 | Moteur d'alertes | 4 |
| 6 | Carte hors-ligne | 3 |
| 7 | Frontend complet | 10 |
| 8 | Durcissement, tests e2e, documentation | 4 |
| — | Marge d'imprévus (20 %) | 8 |
| **Total** | | **≈ 49 jours-homme** |

### Traduction en calendrier

| Rythme | Durée réelle |
|---|---|
| Temps plein (8 h/j, 5 j/sem) | **10 semaines**, soit ≈ 2,5 mois |
| Mi-temps (4 h/j) | ≈ 5 mois |
| En parallèle des cours (~15 h/semaine) | ≈ 6,5 mois |

### Version « démo présentable » (sous-ensemble)

Si l'objectif immédiat est de **montrer quelque chose** (jury, investisseur,
interlocuteur institutionnel) plutôt que de livrer :

Phases 0, 1, 2 (allégée), 3 (partielle), 4, 6, et 7.1–7.6 uniquement
→ carte temps réel + flotte simulée + fiche véhicule + connexion.
**≈ 18 jours-homme, soit 3 à 4 semaines à temps plein.**

C'est ce que je recommande de viser en premier. Une carte vivante avec douze
véhicules qui bougent convainc plus qu'un backend parfait sans interface.

---

## 2. Ordre de priorité si le temps manque

1. Ingestion + carte temps réel (le cœur, sans quoi rien n'a de sens)
2. Historique et rejeu (la valeur d'usage la plus immédiate après le temps réel)
3. Alertes (`PERTE_COMM` et `SORTIE_DE_ZONE` d'abord — les deux plus parlantes)
4. Messagerie
5. Annotations et image partagée
6. Administration fine

---

## 3. Risques identifiés

| Risque | Impact | Atténuation |
|---|---|---|
| Volume de positions non maîtrisé | Base lente en quelques semaines | Partitionnement + `vehicle_last_position` dès la phase 1, pas après |
| Génération des tuiles hors-ligne | Blocage inattendu de 2–3 jours | Traiter la phase 6 tôt, sur une petite zone, ne pas la garder pour la fin |
| Alertes trop bavardes | Système rejeté par les opérateurs | Hystérésis et anti-rebond dès la conception, jamais rétrofités |
| Absence de matériel réel | Écart entre démo et terrain | Simulateur riche + adaptateur d'ingestion isolé et remplaçable |
| Périmètre qui s'élargit | Rien n'est fini | `PRD.md` §3 est une liste de refus, pas une liste de souhaits |
| Sous-estimation du frontend | Dérive de 2–3 semaines | La phase 7 est la plus longue : ne pas la commencer avant que l'API soit stable |

---

## 4. Prompt de démarrage pour l'outillage

À coller dans une session neuve, à la racine du dépôt vide, avec les cinq fichiers
présents dans `docs/` :

```
Lis d'abord CONVENTIONS.md, puis PRD.md, ARCHITECTURE.md, SECURITY.md et TASKS.md.

Ne code rien pour l'instant. Réponds-moi avec :
1. Un résumé en 10 lignes de ta compréhension du projet.
2. La liste des points ambigus ou contradictoires que tu as relevés dans ces
   documents, avec ta proposition pour chacun.
3. Le plan précis de la Phase 0 : fichiers à créer, dépendances à installer.

Ensuite seulement, et après ma validation, tu commenceras la tâche 0.1.
Tu travailleras tâche par tâche, en cochant TASKS.md, et tu t'arrêteras à la fin de
chaque phase pour que je valide le critère de sortie.
```

Puis, pour chaque phase suivante :

```
Phase N terminée et validée. Passe à la Phase N+1, tâche N+1.1.
Rappelle-moi d'abord les fichiers que tu vas créer ou modifier.
```

**Conseil d'usage :** ouvrir une session l'outillage distincte par phase, en
laissant `CONVENTIONS.md` faire le lien. Une session unique sur 49 jours de travail perd
le fil ; le fichier `TASKS.md` coché est la vraie mémoire du projet.

---

## 5. Livrables attendus en fin de v1

- Dépôt Git avec historique propre
- `docker-compose.prod.yml` fonctionnel sur machine vierge
- Jeu de démonstration scripté de 10 minutes
- Guide d'installation + guide opérateur (5 pages)
- Rapport technique : architecture, choix, limites assumées (`SECURITY.md` §8)
- Vidéo de démonstration de 3 minutes — pour tout interlocuteur qui ne lancera
  jamais le `docker compose`
