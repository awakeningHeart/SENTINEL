// Connexion, verrouillage, rotation et détection de rejeu
// (TASKS.md 2.1 et 2.5, SECURITY.md §1).
//
// Sans HTTP : ce sont des règles de sécurité, pas des routes. Les éprouver ici
// permet de manipuler l'horloge, de compter les écritures d'audit et de
// vérifier ce qui n'apparaît nulle part dans une réponse HTTP — l'état des
// familles de jetons, par exemple.

import { hashSecret } from '@sentinel/shared/crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { HttpError } from '../src/http/errors';
import type { AuditWriter } from '../src/modules/audit/writer';
import { createAuthService } from '../src/modules/auth/service';
import type { AuthService } from '../src/modules/auth/service';
import { createTokenService } from '../src/modules/auth/tokens';
import { createFakeAuthRepository } from './helpers/fake-auth-repository';
import type { FakeAuthRepository } from './helpers/fake-auth-repository';

const PASSWORD = 'Zephyr-4291-Dune';
const NEW_PASSWORD = 'Harmattan-7712-Sel';
const CONTEXT = { ip: '10.0.0.12' };

const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_MINUTES = 15;

let passwordHash: string;
let decoyHash: string;

beforeAll(async () => {
  // Un seul hachage argon2id pour toute la suite : l'opération est
  // volontairement coûteuse, inutile de la répéter par cas de test.
  passwordHash = await hashSecret(PASSWORD);
  decoyHash = await hashSecret('leurre');
}, 30_000);

type Harness = {
  service: AuthService;
  repository: FakeAuthRepository;
  audit: Mock<AuditWriter>;
  // Propriétés-fonctions et non méthodes : les cas de test les déstructurent
  // (`const { setClock } = build()`), ce qu'une méthode ne supporte pas — elle
  // perdrait son `this`.
  setClock: (iso: string) => void;
  actions: () => string[];
};

function build(seeds?: Parameters<typeof createFakeAuthRepository>[0]): Harness {
  let clock = new Date('2026-08-12T10:00:00.000Z');

  const repository = createFakeAuthRepository(
    seeds ?? [
      { username: 'operateur.niamey', passwordHash, role: 'OPERATEUR' },
      { username: 'admin', passwordHash, role: 'ADMIN' },
    ],
  );

  const audit = vi.fn<AuditWriter>(() => Promise.resolve());

  const service = createAuthService({
    repository,
    tokens: createTokenService({
      secret: 'secret-de-test-suffisamment-long-pour-hs256',
      accessTtlMinutes: 15,
      refreshTtlDays: 7,
      now: () => clock,
    }),
    audit,
    lockoutThreshold: LOCKOUT_THRESHOLD,
    lockoutMinutes: LOCKOUT_MINUTES,
    decoyHash,
    now: () => clock,
  });

  return {
    service,
    repository,
    audit,
    setClock: (iso) => {
      clock = new Date(iso);
    },
    actions: () => audit.mock.calls.map(([record]) => record.action),
  };
}

/** Récupère le code d'erreur d'un appel qui doit échouer. */
async function failureOf(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }

  throw new Error("l'appel a réussi alors qu'il devait échouer");
}

describe('connexion', () => {
  it('ouvre une session sur des identifiants valides', async () => {
    const { service } = build();

    const session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    expect(session.user.username).toBe('operateur.niamey');
    expect(session.access.token).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(session.refresh.token).not.toBe(session.access.token);
  });

  it("ne fait jamais sortir l'empreinte du mot de passe", async () => {
    const { service } = build();

    const session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    expect(JSON.stringify(session.user)).not.toContain('$argon2');
    expect(session.user).not.toHaveProperty('passwordHash');
  });

  it('journalise la connexion avec son adresse (SECURITY.md §1)', async () => {
    const { service, audit } = build();

    await service.login({ username: 'operateur.niamey', password: PASSWORD }, CONTEXT);

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LOGIN', ip: '10.0.0.12' }),
    );
  });

  it("remet le compteur d'échecs à zéro", async () => {
    const { service, repository } = build();
    repository.user('operateur.niamey').failedLoginCount = 3;

    await service.login({ username: 'operateur.niamey', password: PASSWORD }, CONTEXT);

    expect(repository.user('operateur.niamey').failedLoginCount).toBe(0);
  });

  describe('refus', () => {
    it('répond la même chose à un compte inconnu et à un mot de passe erroné', async () => {
      const { service } = build();

      const unknown = await failureOf(
        service.login({ username: 'fantome', password: PASSWORD }, CONTEXT),
      );
      const wrong = await failureOf(
        service.login({ username: 'operateur.niamey', password: 'Mauvais-4291-Dune' }, CONTEXT),
      );

      expect(unknown.status).toBe(wrong.status);
      expect(unknown.code).toBe(wrong.code);
      expect(unknown.message).toBe(wrong.message);
    });

    /**
     * Sans vérification factice, un nom inconnu répondrait sans passer par
     * argon2id (19 MiB, deux passes) : la différence de durée suffirait à
     * énumérer les comptes existants.
     */
    it('vérifie une empreinte factice pour un compte inconnu', async () => {
      const { service } = build();

      const start = performance.now();
      await failureOf(service.login({ username: 'fantome', password: PASSWORD }, CONTEXT));
      const elapsed = performance.now() - start;

      // Argon2id à 19 MiB ne descend pas sous quelques millisecondes ; une
      // comparaison omise se lirait en microsecondes.
      expect(elapsed).toBeGreaterThan(1);
    });

    it('journalise un échec sur compte inconnu sans auteur', async () => {
      const { service, audit } = build();

      await failureOf(service.login({ username: 'fantome', password: PASSWORD }, CONTEXT));

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'LOGIN_FAILED', ip: '10.0.0.12' }),
      );
      expect(audit.mock.calls[0]?.[0]).not.toHaveProperty('actorId', expect.any(String));
    });

    it('refuse un compte désactivé dont le mot de passe est pourtant bon', async () => {
      const { service, audit } = build([
        { username: 'ancien', passwordHash, isActive: false, role: 'OPERATEUR' },
      ]);

      const error = await failureOf(
        service.login({ username: 'ancien', password: PASSWORD }, CONTEXT),
      );

      expect(error.status).toBe(403);
      expect(error.code).toBe('ACCOUNT_DISABLED');
      // Distingué d'un simple échec : une série de LOGIN_DENIED signale que
      // les identifiants d'un compte fermé circulent encore.
      expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'LOGIN_DENIED' }));
    });

    /**
     * PRD.md §1 : un `TERMINAL` est un compte machine. Il s'authentifie par
     * `X-Device-Key` auprès du service d'ingestion et n'ouvre jamais de
     * session sur la console.
     */
    it("refuse d'ouvrir une session à un compte machine", async () => {
      const { service } = build([{ username: 'terminal.demo', passwordHash, role: 'TERMINAL' }]);

      const error = await failureOf(
        service.login({ username: 'terminal.demo', password: PASSWORD }, CONTEXT),
      );

      expect(error.status).toBe(403);
    });

    it('ne renvoie jamais le motif exact dans le message destiné au client', async () => {
      const { service } = build();

      const error = await failureOf(
        service.login({ username: 'fantome', password: PASSWORD }, CONTEXT),
      );

      expect(error.message).toBe('identifiants invalides');
      // Le détail existe, mais il reste dans les journaux.
      expect(error.logDetail).toContain('fantome');
    });
  });
});

describe('verrouillage de compte (SECURITY.md §1 : 5 échecs → 15 min)', () => {
  async function failLogin(service: AuthService, times: number): Promise<void> {
    for (let i = 0; i < times; i += 1) {
      await failureOf(
        service.login({ username: 'operateur.niamey', password: 'Mauvais-4291-Dune' }, CONTEXT),
      );
    }
  }

  it('laisse le compte ouvert après quatre échecs', async () => {
    const { service, repository } = build();

    await failLogin(service, LOCKOUT_THRESHOLD - 1);

    expect(repository.user('operateur.niamey').lockedUntil).toBeNull();
  });

  it('ferme le compte au cinquième', async () => {
    const { service, repository } = build();

    await failLogin(service, LOCKOUT_THRESHOLD);

    const locked = repository.user('operateur.niamey').lockedUntil;
    expect(locked?.toISOString()).toBe('2026-08-12T10:15:00.000Z');
  });

  it('refuse ensuite le bon mot de passe, avec un motif explicite', async () => {
    const { service } = build();
    await failLogin(service, LOCKOUT_THRESHOLD);

    const error = await failureOf(
      service.login({ username: 'operateur.niamey', password: PASSWORD }, CONTEXT),
    );

    // 423 et non 401 : la console dessert une population fermée sur un réseau
    // interne, et un opérateur bloqué en plein incident doit comprendre qu'il
    // s'agit d'un verrou et non d'une faute de frappe.
    expect(error.status).toBe(423);
    expect(error.code).toBe('ACCOUNT_LOCKED');
    expect(error.details).toEqual({ retryAfterSeconds: 900 });
  });

  it('journalise le verrouillage', async () => {
    const { service, actions } = build();

    await failLogin(service, LOCKOUT_THRESHOLD);

    expect(actions()).toContain('ACCOUNT_LOCKED');
    expect(actions().filter((a) => a === 'LOGIN_FAILED')).toHaveLength(LOCKOUT_THRESHOLD);
  });

  it('rouvre le compte à expiration, avec cinq essais neufs', async () => {
    const { service, setClock, repository } = build();
    await failLogin(service, LOCKOUT_THRESHOLD);

    setClock('2026-08-12T10:15:01.000Z');
    const session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    expect(session.user.username).toBe('operateur.niamey');
    // Le compteur avait été remis à zéro en posant le verrou : sinon le
    // premier échec suivant reverrouillerait aussitôt.
    expect(repository.user('operateur.niamey').failedLoginCount).toBe(0);
  });

  /**
   * Un compte fermé ne doit pas coûter un argon2id par tentative : c'est
   * exactement ce qu'un attaquant chercherait à provoquer une fois le
   * verrouillage acquis.
   */
  it('ne vérifie plus aucun mot de passe pendant le verrou', async () => {
    const { service } = build();
    await failLogin(service, LOCKOUT_THRESHOLD);

    const start = performance.now();
    await failureOf(service.login({ username: 'operateur.niamey', password: PASSWORD }, CONTEXT));

    expect(performance.now() - start).toBeLessThan(5);
  });
});

describe('rotation du jeton de rafraîchissement', () => {
  it('rend un jeton neuf et condamne le précédent', async () => {
    const { service } = build();
    const first = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    const second = await service.refresh(first.refresh.token, CONTEXT);

    expect(second.refresh.token).not.toBe(first.refresh.token);
    // Le précédent ne vaut plus rien : le représenter est même le signal de
    // vol traité plus bas.
    expect((await failureOf(service.refresh(first.refresh.token, CONTEXT))).status).toBe(401);
  });

  /**
   * Le jeton d'accès est une fonction pure de ses revendications et de
   * l'instant d'émission : à horloge figée, deux rotations successives le
   * reproduisent à l'octet près. Ce n'est pas un défaut — il ne porte aucun
   * état — mais il ne faut pas confondre « jeton neuf » et « chaîne
   * différente ». Ce qui compte est qu'il reste valide.
   */
  it("émet un jeton d'accès exploitable à chaque rotation", async () => {
    const { service, setClock } = build();
    const first = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    setClock('2026-08-12T10:10:00.000Z');
    const second = await service.refresh(first.refresh.token, CONTEXT);

    expect(second.access.expiresAt.toISOString()).toBe('2026-08-12T10:25:00.000Z');
    expect(second.access.token).not.toBe(first.access.token);
  });

  it('conserve la famille au fil des rotations successives', async () => {
    const { service, repository } = build();

    let session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    for (let i = 0; i < 3; i += 1) {
      session = await service.refresh(session.refresh.token, CONTEXT);
    }

    // Quatre jetons émis, une seule famille : une session de sept jours est
    // une chaîne de jetons courts, pas un secret unique qui traîne.
    expect(repository.tokens.size).toBe(4);
    expect(new Set([...repository.tokens.values()].map((row) => row.familyId)).size).toBe(1);
  });

  it('relit le compte à chaque rotation', async () => {
    const { service, repository } = build();
    const session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    // Désactivation en cours de session : elle doit prendre effet au
    // rafraîchissement suivant, pas sept jours plus tard.
    repository.user('operateur.niamey').isActive = false;

    const error = await failureOf(service.refresh(session.refresh.token, CONTEXT));
    expect(error.code).toBe('ACCOUNT_DISABLED');
  });

  it('refuse un jeton absent', async () => {
    const { service } = build();

    expect((await failureOf(service.refresh(undefined, CONTEXT))).status).toBe(401);
  });

  it('refuse un jeton expiré', async () => {
    const { service, setClock } = build();
    const session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    setClock('2026-08-20T10:00:00.000Z');

    expect((await failureOf(service.refresh(session.refresh.token, CONTEXT))).status).toBe(401);
  });
});

describe('détection de réutilisation (SECURITY.md §1)', () => {
  it("révoque toute la famille au rejeu d'un jeton déjà consommé", async () => {
    const { service, repository } = build();

    const first = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );
    const second = await service.refresh(first.refresh.token, CONTEXT);

    // Le jeton initial se représente : deux détenteurs pour un même secret.
    const error = await failureOf(service.refresh(first.refresh.token, CONTEXT));
    expect(error.status).toBe(401);

    // On ignore lequel des deux est légitime : aucun n'est privilégié.
    expect((await failureOf(service.refresh(second.refresh.token, CONTEXT))).status).toBe(401);

    for (const row of repository.tokens.values()) {
      expect(row.revokedAt).not.toBeNull();
    }
  });

  it('journalise le rejeu et la famille révoquée', async () => {
    const { service, audit } = build();

    const first = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );
    await service.refresh(first.refresh.token, CONTEXT);
    await failureOf(service.refresh(first.refresh.token, CONTEXT));

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'REFRESH_REPLAYED', targetType: 'refresh_family' }),
    );
  });

  it('épargne les autres sessions du même utilisateur', async () => {
    const { service } = build();

    const poste1 = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );
    const poste2 = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    await service.refresh(poste1.refresh.token, CONTEXT);
    await failureOf(service.refresh(poste1.refresh.token, CONTEXT));

    // Le vol constaté sur un poste ne doit pas déconnecter tout un centre
    // d'opérations : c'est la famille qui tombe, pas le compte.
    const rotated = await service.refresh(poste2.refresh.token, CONTEXT);
    expect(rotated.user.username).toBe('operateur.niamey');
  });
});

describe('déconnexion', () => {
  it('révoque la famille et interdit tout rafraîchissement ultérieur', async () => {
    const { service } = build();
    const session = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    await service.logout(session.refresh.token, CONTEXT);

    expect((await failureOf(service.refresh(session.refresh.token, CONTEXT))).status).toBe(401);
  });

  it("n'échoue pas sans jeton exploitable", async () => {
    const { service } = build();

    await expect(service.logout(undefined, CONTEXT)).resolves.toBeUndefined();
    await expect(service.logout('pas-un-jeton', CONTEXT)).resolves.toBeUndefined();
  });
});

describe('changement de mot de passe', () => {
  it('applique la politique au nouveau mot de passe', async () => {
    const { service, repository } = build();
    const id = repository.user('operateur.niamey').id;

    const error = await failureOf(
      service.changePassword(id, { currentPassword: PASSWORD, newPassword: 'court' }, CONTEXT),
    );

    expect(error.status).toBe(422);
  });

  it('exige le mot de passe courant', async () => {
    const { service, repository } = build();
    const id = repository.user('operateur.niamey').id;

    const error = await failureOf(
      service.changePassword(
        id,
        { currentPassword: 'Mauvais-4291-Dune', newPassword: NEW_PASSWORD },
        CONTEXT,
      ),
    );

    expect(error.status).toBe(401);
  });

  /**
   * Sans cela, la route offrirait un oracle de mot de passe sans limite de
   * tentatives à quiconque détient un jeton d'accès de quinze minutes.
   */
  it('compte un mot de passe courant erroné comme un échec de connexion', async () => {
    const { service, repository, actions } = build();
    const id = repository.user('operateur.niamey').id;

    await failureOf(
      service.changePassword(
        id,
        { currentPassword: 'Mauvais-4291-Dune', newPassword: NEW_PASSWORD },
        CONTEXT,
      ),
    );

    expect(repository.user('operateur.niamey').failedLoginCount).toBe(1);
    expect(actions()).toContain('LOGIN_FAILED');
  });

  it('lève le drapeau de changement obligatoire', async () => {
    const { service, repository } = build([
      { username: 'nouveau', passwordHash, mustChangePassword: true },
    ]);
    const id = repository.user('nouveau').id;

    await service.changePassword(
      id,
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      CONTEXT,
    );

    expect(repository.user('nouveau').mustChangePassword).toBe(false);
  });

  /**
   * On ignore *pourquoi* le mot de passe est changé. S'il l'est parce qu'il a
   * fuité, laisser vivre les autres sessions annulerait l'opération.
   */
  it('révoque toutes les sessions, y compris la sienne', async () => {
    const { service, repository } = build();
    const poste1 = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );
    const poste2 = await service.login(
      { username: 'operateur.niamey', password: PASSWORD },
      CONTEXT,
    );

    await service.changePassword(
      repository.user('operateur.niamey').id,
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      CONTEXT,
    );

    expect((await failureOf(service.refresh(poste1.refresh.token, CONTEXT))).status).toBe(401);
    expect((await failureOf(service.refresh(poste2.refresh.token, CONTEXT))).status).toBe(401);
  });

  it('journalise le changement', async () => {
    const { service, repository, actions } = build();

    await service.changePassword(
      repository.user('operateur.niamey').id,
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      CONTEXT,
    );

    expect(actions()).toContain('PASSWORD_CHANGED');
  });
});

beforeEach(() => {
  vi.restoreAllMocks();
});
