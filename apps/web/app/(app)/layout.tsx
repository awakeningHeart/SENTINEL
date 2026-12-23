import type { ReactNode } from 'react';

import { RealtimeBridge } from '../../components/realtime/realtime-bridge';
import { SessionGate } from '../../components/shell/session-gate';

/**
 * Toutes les pages applicatives passent par la garde de session, et par elle
 * seule : une page qui s'en dispenserait afficherait son cadre avant de se
 * remplir d'erreurs 401.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <SessionGate>
      {/* Monté dans la disposition et non dans une page : le lien doit survivre
          au passage de la carte au panneau flotte. Un socket rouvert à chaque
          navigation rejouerait un handshake, un rattrapage et une montée en
          charge pour rien. Le composant n'affiche rien. */}
      <RealtimeBridge />
      {children}
    </SessionGate>
  );
}
