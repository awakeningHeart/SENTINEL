import { describe, expect, it } from 'vitest';

import {
  formatAge,
  formatArea,
  formatBattery,
  formatCardinal,
  formatClock,
  formatDay,
  formatDistance,
  formatHeading,
  formatHourMinute,
  formatLatLon,
  formatLongDate,
  formatSpeed,
} from '../lib/format';

describe('formatAge', () => {
  it('descend à la seconde sous la minute', () => {
    expect(formatAge(0)).toBe('0 s');
    expect(formatAge(12_400)).toBe('12 s');
    expect(formatAge(59_999)).toBe('59 s');
  });

  it('passe à la minute puis à l’heure', () => {
    expect(formatAge(60_000)).toBe('1 min');
    expect(formatAge(4 * 60_000 + 40_000)).toBe('4 min');
    expect(formatAge(60 * 60_000)).toBe('1 h');
    expect(formatAge(95 * 60_000)).toBe('1 h 35');
  });

  it('arrondit toujours vers le bas', () => {
    // 4 min 40 s ne doit pas s'afficher « 5 min » : le seuil de RETARD est à
    // cinq minutes, et le texte annoncerait un basculement que la couleur du
    // marqueur, elle, n'aurait pas encore fait.
    expect(formatAge(4 * 60_000 + 59_000)).toBe('4 min');
  });

  it('complète les minutes à deux chiffres', () => {
    // `1 h 5` se lirait « une heure cinq » ou « une heure, cinq minutes » ;
    // `1 h 05` ne se lit que d'une façon.
    expect(formatAge(65 * 60_000)).toBe('1 h 05');
  });

  it('compte en jours au-delà de vingt-quatre heures', () => {
    expect(formatAge(26 * 60 * 60_000)).toBe('1 j');
    expect(formatAge(9 * 24 * 60 * 60_000)).toBe('9 j');
  });

  it('refuse de deviner une durée impossible', () => {
    expect(formatAge(-1)).toBe('—');
    expect(formatAge(Number.NaN)).toBe('—');
  });
});

describe('formatHeading', () => {
  it('écrit le cap sur trois chiffres', () => {
    expect(formatHeading(7)).toBe('007°');
    expect(formatHeading(90)).toBe('090°');
    expect(formatHeading(359)).toBe('359°');
  });

  it('ramène le tour complet à zéro', () => {
    expect(formatHeading(360)).toBe('000°');
    expect(formatHeading(-90)).toBe('270°');
  });

  it('rend un tiret pour un cap inconnu', () => {
    expect(formatHeading(null)).toBe('—');
  });
});

describe('formatSpeed', () => {
  it('arrondit au kilomètre par heure', () => {
    expect(formatSpeed(43.7)).toBe('44 km/h');
    expect(formatSpeed(0)).toBe('0 km/h');
  });

  it('rend un tiret pour une vitesse inconnue', () => {
    expect(formatSpeed(null)).toBe('—');
  });
});

describe('formatLatLon', () => {
  it('écrit les degrés décimaux avec leur hémisphère', () => {
    expect(formatLatLon(13.51042, 2.11238)).toBe('13.51042° N, 2.11238° E');
  });

  it('nomme les hémisphères sud et ouest en français', () => {
    // « O » et non « W » : l'interface est française (PRD.md §4).
    expect(formatLatLon(-4.5, -12.25)).toBe('4.50000° S, 12.25000° O');
  });

  it('garde cinq décimales, ni plus ni moins', () => {
    // Au-delà on afficherait le bruit du GPS comme s'il était de l'information.
    expect(formatLatLon(0, 0)).toBe('0.00000° N, 0.00000° E');
    expect(formatLatLon(13.123456789, 2)).toBe('13.12346° N, 2.00000° E');
  });
});

describe('formatBattery', () => {
  it('arrondit au pour cent', () => {
    expect(formatBattery(19.4)).toBe('19 %');
  });

  it('rend un tiret pour une batterie non rapportée', () => {
    // Un terminal qui ne rapporte pas sa batterie n'a pas une batterie à zéro.
    expect(formatBattery(null)).toBe('—');
  });
});

describe('formatDistance', () => {
  it('reste au mètre entier sous le kilomètre', () => {
    // Un rayon dessiné à la souris n'a pas de décimale de sens.
    expect(formatDistance(0)).toBe('0 m');
    expect(formatDistance(847.4)).toBe('847 m');
  });

  it('passe au kilomètre avec une décimale', () => {
    // Entre 1,2 km et 1 km, l'écart compte pour une zone.
    expect(formatDistance(1_000)).toBe('1,0 km');
    expect(formatDistance(12_460)).toBe('12,5 km');
  });

  it('écrit la virgule décimale, quelle que soit la localisation du poste', () => {
    // `toLocaleString` dépend des données embarquées dans le navigateur : un
    // poste à l'ICU réduite mettrait un point au milieu d'une interface qui
    // met des virgules partout ailleurs.
    expect(formatDistance(2_500)).toContain(',');
  });

  it('rend un tiret pour une distance absurde', () => {
    expect(formatDistance(Number.NaN)).toBe('—');
    expect(formatDistance(-1)).toBe('—');
  });
});

describe('formatArea', () => {
  it('compte en hectares sous le kilomètre carré', () => {
    // Un carré de 100 m de côté fait un hectare : c'est l'unité dans laquelle
    // se lisent les emprises de quelques centaines de mètres.
    expect(formatArea(10_000)).toBe('1,0 ha');
    expect(formatArea(125_000)).toBe('12,5 ha');
  });

  it('passe au kilomètre carré au-delà', () => {
    expect(formatArea(1_000_000)).toBe('1,00 km²');
    expect(formatArea(12_345_678)).toBe('12,35 km²');
  });

  it('rend un tiret pour une surface absurde', () => {
    expect(formatArea(Number.NaN)).toBe('—');
  });
});

describe('formatClock', () => {
  it('rend l’heure locale à la seconde', () => {
    // Composée à partir d'une date locale : le test vaut quel que soit le
    // fuseau de la machine, ce qu'un littéral UTC ne permettrait pas.
    const instant = new Date(2026, 7, 30, 14, 7, 32);

    expect(formatClock(instant.getTime())).toBe('14:07:32');
  });

  it('remplit les zéros', () => {
    expect(formatClock(new Date(2026, 7, 30, 9, 5, 3).getTime())).toBe('09:05:03');
  });

  it('rend un tiret pour un instant illisible', () => {
    expect(formatClock(Number.NaN)).toBe('—');
  });
});

describe('formatDay', () => {
  it('rend la date locale à la française', () => {
    expect(formatDay(new Date(2026, 7, 30, 14, 0, 0).getTime())).toBe('30/08/2026');
  });

  it('rend un tiret pour un instant illisible', () => {
    expect(formatDay(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('formatCardinal', () => {
  it('nomme les secteurs en français, avec un O pour ouest', () => {
    expect(formatCardinal(0)).toBe('N');
    expect(formatCardinal(75)).toBe('ENE');
    expect(formatCardinal(270)).toBe('O');
    expect(formatCardinal(210)).toBe('SSO');
  });

  it('accepte un cap hors bornes plutôt que de rendre indéfini', () => {
    // Un terminal peut envoyer 360 ou un cap négatif après un calcul flottant.
    expect(formatCardinal(360)).toBe('N');
    expect(formatCardinal(-90)).toBe('O');
  });

  it('rend un tiret quand le cap est inconnu', () => {
    expect(formatCardinal(null)).toBe('—');
    expect(formatCardinal(Number.NaN)).toBe('—');
  });
});

describe('formatLongDate', () => {
  it('compose la date en français majuscules', () => {
    // Composée à la main : `toLocaleDateString` dépend des données de
    // localisation du navigateur, et un poste à l'ICU réduite afficherait
    // « August » en haut d'un écran français.
    expect(formatLongDate(Date.parse('2026-08-30T12:00:00'))).toBe('30 AOÛT 2026');
    expect(formatLongDate(Date.parse('2026-02-05T12:00:00'))).toBe('05 FÉVRIER 2026');
  });
});

describe('formatHourMinute', () => {
  it('coupe les secondes de l’horloge', () => {
    expect(formatHourMinute(Date.parse('2026-08-30T14:32:57'))).toBe('14:32');
    expect(formatHourMinute(Number.NaN)).toBe('—');
  });
});
