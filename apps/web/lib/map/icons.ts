import { STATUS_COLORS, allIcons } from './status';

/** Côté du marqueur, en pixels logiques. */
export const ICON_SIZE = 22;

/** Contour sombre : le marqueur doit tenir sur du sable clair comme sur de l'eau. */
const OUTLINE = '#171a0e';

/**
 * Tracé d'un marqueur, en coordonnées normalisées autour de l'origine.
 *
 * Deux formes, et la différence porte du sens : une **flèche** quand le cap est
 * connu, un **disque** quand il ne l'est pas. Un véhicule arrêté sans cap et un
 * véhicule roulant plein nord seraient sinon dessinés à l'identique, et le
 * second passerait pour le premier.
 *
 * La flèche est échancrée à la base plutôt que triangulaire pleine : à vingt
 * pixels, un triangle isocèle ne dit pas de quel côté il pointe.
 */
function trace(context: CanvasRenderingContext2D, heading: boolean, half: number): void {
  context.beginPath();

  if (!heading) {
    context.arc(0, 0, half * 0.55, 0, Math.PI * 2);
    context.closePath();
    return;
  }

  context.moveTo(0, -half * 0.85);
  context.lineTo(half * 0.62, half * 0.72);
  context.lineTo(0, half * 0.34);
  context.lineTo(-half * 0.62, half * 0.72);
  context.closePath();
}

/**
 * Dessine un marqueur et rend ses pixels.
 *
 * Produit à l'exécution plutôt que livré en feuille de sprites, pour trois
 * raisons. Les huit images dépendent d'une palette qui vit déjà dans le code
 * (`STATUS_COLORS`) et se désynchroniseraient d'un fichier binaire ; la feuille
 * de la phase 6 est rattachée au style du fond de carte, dont les marqueurs
 * n'ont pas à dépendre ; et aucun octet n'est ajouté au dépôt pour des formes
 * qui tiennent en quinze lignes. Rien ne sort du poste : `canvas` est dans le
 * navigateur.
 *
 * Le marqueur pointe vers le **haut** au repos ; c'est `icon-rotate` qui
 * l'oriente au cap, la carte étant alignée sur le nord vrai.
 */
export function markerImage(color: string, heading: boolean, ratio: number): ImageData {
  const side = Math.round(ICON_SIZE * ratio);

  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;

  const context = canvas.getContext('2d');
  if (context === null) throw new Error('canvas 2d indisponible');

  context.translate(side / 2, side / 2);
  context.scale(ratio, ratio);

  trace(context, heading, ICON_SIZE / 2);

  context.fillStyle = color;
  context.fill();

  context.lineWidth = 1.5;
  context.lineJoin = 'round';
  context.strokeStyle = OUTLINE;
  context.stroke();

  return context.getImageData(0, 0, side, side);
}

/**
 * Enregistre les huit marqueurs auprès de la carte.
 *
 * `pixelRatio` dit à MapLibre que l'image est fournie en double densité : sans
 * lui, un marqueur dessiné à 44 pixels s'afficherait deux fois trop grand au
 * lieu d'être deux fois plus net.
 */
export function registerMarkers(
  map: {
    hasImage: (id: string) => boolean;
    addImage: (id: string, image: ImageData, options?: { pixelRatio?: number }) => void;
  },
  ratio = 2,
): void {
  for (const icon of allIcons()) {
    if (map.hasImage(icon.id)) continue;
    map.addImage(icon.id, markerImage(STATUS_COLORS[icon.status], icon.heading, ratio), {
      pixelRatio: ratio,
    });
  }
}
