'use client';

import type { SessionUser } from '@sentinel/shared';

import { ROLE_LABELS } from '../../lib/labels';
import { Button } from '../ui/button';
import { useSession } from '../session-provider';
import { ThemeToggle } from './theme-toggle';

export function SessionMenu({ user }: { user: SessionUser }) {
  const signOut = useSession((state) => state.signOut);
  const busy = useSession((state) => state.busy);

  return (
    <div className="flex items-center gap-3">
      <ThemeToggle />

      <div className="hidden text-right leading-tight sm:block">
        <div className="text-sm text-ink">{user.fullName}</div>
        <div className="text-xs text-ink-faint">{ROLE_LABELS[user.role]}</div>
      </div>

      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => {
          void signOut();
        }}
      >
        Déconnexion
      </Button>
    </div>
  );
}
