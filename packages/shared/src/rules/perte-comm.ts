// `PERTE_COMM` — « aucune trame reçue », 20 min par défaut (PRD.md §2 F5).
//
// Règle **par absence** : rien ne la réveille, puisque son déclencheur est
// justement qu'il n'arrive rien. D'où `onTick`, et le balayage périodique de
// TASKS.md 5.2.
//
// Trois choix portent toute la règle :
//
//   1. **Elle mesure la réception, pas l'horodatage terminal.** `lastFrameAt`
//      vient de `devices.last_seen_at`, qui suit `server_time` : un terminal
//      dont l'horloge retarde d'une heure n'est pas un terminal silencieux, et
//      un terminal qui vide sa file après une coupure émet des trames anciennes
//      mais bien présentes. Lire `deviceTime` déclencherait sur le premier cas
//      et manquerait la fin du second.
//   2. **Un véhicule qui n'a jamais émis ne déclenche pas.** Il n'y a pas de
//      liaison perdue là où il n'y en a jamais eu — un véhicule enregistré sans
//      terminal affecté ouvrirait sinon une alerte perpétuelle, impossible à
//      résoudre, exactement le bruit que PRD.md §2 F5 proscrit. Son absence de
//      position est déjà dite ailleurs : `vehicleStatus` le rend `PERDU` et la
//      carte l'affiche en rouge.
//   3. **Un véhicule hors service ne déclenche pas.** `isActive = false` désigne
//      un véhicule retiré du parc ; qu'il se taise est attendu.

import { DEFAULT_PERTE_COMM_MINUTES } from '../alerts';
import type { AlertDecision, Rule, RuleContext, VehicleState } from './types';

export type PerteCommParams = { minutes: number };

export const PERTE_COMM_DEFAULTS: PerteCommParams = { minutes: DEFAULT_PERTE_COMM_MINUTES };

export const perteCommRule: Rule<PerteCommParams> = {
  type: 'PERTE_COMM',
  /**
   * `HAUTE` : un véhicule dont on n'a plus de nouvelles est un véhicule qu'on
   * ne peut plus secourir. Pas `URGENTE`, réservée à ce qui appelle une
   * réaction immédiate du poste — une coupure de vingt minutes en zone de
   * mauvaise couverture est fréquente et ne doit pas sonner comme une
   * pénétration en zone interdite.
   */
  severity: 'HAUTE',
  trigger: 'tick',

  onTick(ctx: RuleContext, vehicle: VehicleState, params: PerteCommParams): AlertDecision | null {
    if (!vehicle.isActive) return null;
    if (vehicle.lastFrameAt === null) return null;

    const silenceMs = ctx.now.getTime() - vehicle.lastFrameAt.getTime();
    const thresholdMs = params.minutes * 60_000;

    // Au seuil exact, la liaison n'est pas encore perdue : le paramètre se lit
    // alors comme il s'écrit — « vingt minutes sans nouvelles » déclenche à la
    // vingt-et-unième, pas à la vingtième. Le balayage suivant tranchera.
    if (silenceMs <= thresholdMs) return null;

    return {
      type: 'PERTE_COMM',
      severity: 'HAUTE',
      // Datée du **début du silence**, pas de l'instant où on le constate. Le
      // balayage tourne toutes les 60 s : dater l'alerte de sa détection
      // décalerait l'incident d'autant, et la relecture chronologique d'une
      // mission ferait apparaître la coupure après des faits qui l'ont suivie.
      triggeredAt: vehicle.lastFrameAt,
      evidence: {
        callSign: vehicle.callSign,
        lastFrameAt: vehicle.lastFrameAt.toISOString(),
        silenceMinutes: Math.floor(silenceMs / 60_000),
        thresholdMinutes: params.minutes,
        // Le dernier endroit connu : c'est de là que part une recherche.
        lastLat: vehicle.lastFix?.lat ?? null,
        lastLon: vehicle.lastFix?.lon ?? null,
      },
    };
  },
};
