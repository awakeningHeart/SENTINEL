// Chargement du style de carte, partagé par les deux instances MapLibre de
// l'application (`FleetMap`, `TrackMap`) — deux copies du même correctif
// auraient fini par diverger, comme c'est déjà arrivé une fois : `TrackMap`
// portait encore l'ancienne version, directement passée en URL à MapLibre,
// alors que `FleetMap` avait reçu celle ci-dessous.

import type { StyleSpecification } from 'maplibre-gl';

/** Style local, servi par l'application elle-même (ARCHITECTURE.md §6.4). */
export const STYLE_URL = '/styles/sentinel-dark.json';

/**
 * Rend absolues les URL de tuiles et de glyphes du style.
 *
 * Le fichier les écrit en chemins relatifs (`/tiles/…`) à dessein — portable
 * tel quel derrière n'importe quel proxy inverse, sans gabarit à substituer au
 * moment du build. Mais MapLibre fabrique son *worker* de tuiles à partir d'un
 * `blob:` (`next.config.ts`, CSP `worker-src`), et un chemin relatif ne s'y
 * résout pas : `new URL('/tiles/…', 'blob:…')` échoue purement et simplement,
 * ce que Chrome rapporte comme « Failed to construct 'Request' ». Les sources
 * GeoJSON et le greffon RTL, eux, passent par la résolution `<a href>` de
 * MapLibre sur le fil principal — seuls les gabarits de tuiles et les glyphes,
 * transmis tels quels au *worker*, ont besoin de cette étape.
 *
 * Résolu une fois ici, sur le fil principal, où `window.location` est fiable
 * — le fichier sur disque reste inchangé.
 */
function absolute(style: StyleSpecification): StyleSpecification {
  const origin = window.location.origin;
  const toAbsolute = (path: string): string => (path.startsWith('/') ? origin + path : path);

  const sources = Object.fromEntries(
    Object.entries(style.sources).map(([id, source]) => {
      if (!('tiles' in source) || source.tiles === undefined) return [id, source];
      return [id, { ...source, tiles: source.tiles.map(toAbsolute) }];
    }),
  );

  return {
    ...style,
    sources,
    glyphs: style.glyphs === undefined ? undefined : toAbsolute(style.glyphs),
  };
}

/** Récupère le style de carte et en rend les URL absolues, prêt pour `new maplibre.Map`. */
export async function loadMapStyle(): Promise<StyleSpecification> {
  const response = await fetch(STYLE_URL);
  const style = (await response.json()) as StyleSpecification;

  return absolute(style);
}
