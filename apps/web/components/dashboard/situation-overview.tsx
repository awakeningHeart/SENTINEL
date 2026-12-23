'use client';

import { cn } from '../../lib/cn';
import type { FleetOverview } from '../../lib/fleet/overview';
import { sharesOf } from '../../lib/fleet/overview';
import { Card, CardHeader } from '../ui/card';
import { Icon } from '../ui/icon';

function Kpi({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-md border border-line bg-elevated px-2.5 pb-1.5 pt-[7px]">
      {/* Le libellé tient sur deux lignes fixes : sans cela, « EN MOUVEMENT »
          et « IMMOBILES » ne posent pas leurs chiffres à la même hauteur. */}
      <p className="min-h-[2.4em] text-[11px] leading-[1.2] tracking-[1.2px] text-ink-muted">
        {label}
      </p>
      <p className={cn('font-mono text-[25px] font-semibold leading-[1.15]', tone)}>{value}</p>
    </div>
  );
}

/**
 * Aperçu de la situation (design SITAC v2, § 6).
 *
 * Quatre chiffres, un anneau, une moyenne — tous dérivés du **même** instantané
 * par `overviewOf`, ce qui garantit que la somme des parts fait le total. Le
 * détail compte : quatre composants qui compteraient chacun de leur côté
 * afficheraient quatre vérités prises à des instants différents.
 *
 * L'anneau est un `conic-gradient`, pas un graphique : trois secteurs sur
 * soixante-quatre pixels ne justifient ni bibliothèque ni SVG, et la légende à
 * côté porte les chiffres — l'anneau n'est là que pour donner la proportion
 * d'un coup d'œil.
 */
export function SituationOverview({ overview }: { overview: FleetOverview }) {
  const shares = sharesOf(overview);

  const legend = [
    { color: 'var(--color-ok)', label: 'En mouvement', share: shares.moving },
    { color: 'var(--color-warn)', label: 'Immobiles', share: shares.still },
    { color: 'var(--color-alert)', label: 'Hors ligne', share: shares.offline },
  ];

  return (
    <Card>
      <CardHeader
        title="APERÇU DE LA SITUATION"
        icon={<Icon name="dashboard" size={16} className="text-khaki" strokeWidth={1.8} />}
      />

      <div className="grid shrink-0 grid-cols-4 gap-2 p-2.5">
        <Kpi label="VÉHICULES SUIVIS" value={String(overview.tracked)} />
        <Kpi label="EN MOUVEMENT" value={String(overview.moving)} />
        <Kpi label="IMMOBILES" value={String(overview.still)} tone="text-warn" />
        <Kpi label="HORS LIGNE" value={String(overview.offline)} tone="text-alert" />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[1.25fr_1fr] gap-2 px-2.5 pb-2.5">
        <div className="flex min-h-0 items-center gap-3.5 rounded-md border border-line bg-elevated px-3 py-2">
          <span
            aria-hidden="true"
            className="relative size-16 shrink-0 rounded-full after:absolute after:inset-[11px] after:rounded-full after:bg-elevated after:content-['']"
            style={{
              background: `conic-gradient(var(--color-ok) 0 ${shares.moving}%, var(--color-warn) ${shares.moving}% ${
                shares.moving + shares.still
              }%, var(--color-alert) ${shares.moving + shares.still}% 100%)`,
            }}
          />

          <div className="min-w-0">
            <h3 className="text-[11.5px] tracking-[1.5px] text-ink-muted">
              RÉPARTITION PAR STATUT
            </h3>
            <ul className="mt-1 grid gap-[3px] text-[12.5px] text-ink-muted">
              {legend.map((row) => (
                <li key={row.label} className="flex items-center gap-[7px]">
                  <span
                    aria-hidden="true"
                    className="size-[9px] shrink-0 rounded-[2px]"
                    style={{ background: row.color }}
                  />
                  {row.label}
                  <b className="ml-1 font-mono font-medium text-ink">{row.share} %</b>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="flex min-h-0 items-center gap-3 rounded-md border border-line bg-elevated px-3 py-2">
          <Icon name="gauge" size={46} className="text-ok" strokeWidth={1.6} />
          <div className="min-w-0">
            <h3 className="text-[11.5px] tracking-[1.5px] text-ink-muted">VITESSE MOYENNE</h3>
            <p className="font-mono text-[31px] font-semibold leading-none text-accent-hi">
              {overview.averageSpeedKmh === null ? '—' : Math.round(overview.averageSpeedKmh)}
            </p>
            {/* La moyenne ne porte que sur les véhicules qui roulent : y inclure
                les véhicules à l'arrêt donnerait un chiffre qui ne décrit
                personne. */}
            <p className="text-[12px] tracking-[1px] text-ink-muted">km/h — flotte en mouvement</p>
          </div>
        </div>
      </div>
    </Card>
  );
}
