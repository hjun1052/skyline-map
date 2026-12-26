// Small signs for cities and mayors, on the cards of the gallery and on a mayor's page. A city's come from its own figures; a
// mayor's from the server: `early`, their number among the first hundred who shared a city, and `helper`, given by whoever runs
// the site. None are for being busy here (comments written, days in a row): those would only make people write for the badge.
import { locale, t } from './i18n';

const ICON = {
  early: '<path d="m12 3 2.7 5.8 6.3.8-4.6 4.3 1.2 6.3L12 17.1l-5.600 3.100 1.200-6.300L3 9.600l6.300-.8z"/>',
  helper: '<path d="M8.600 6 10 7.400 5.400 12l4.600 4.600L8.600 18l-6-6zm6.800 0-1.400 1.400 4.600 4.600-4.600 4.600 1.400 1.400 6-6z"/>',
  people: '<path d="M4 21V9h5V3h7v8h4v10h-6v-4h-3v4zm3-9v2h2v-2zm0 4v2h2v-2zm5-10v2h2V6zm0 4v2h2v-2z"/>',
  buildings: '<path d="M3 21V12l4.500-4L12 12v9zm11 0V11.100L9.800 7.400 14 3.500 21 9.700V21zm-7.500-6v3h2v-3zm10-3v3h2v-3z"/>',
};
type Kind = keyof typeof ICON;
const badge = (kind: Kind, text: string) => { const s = text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`); return `<button type="button" class="badge ${kind}" data-badge title="${s}" aria-label="${s}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[kind]}</svg></button>`; };
const n = (v: number) => v.toLocaleString(locale());

export const BIG = { population: 100_000, buildings: 10_000 };
export interface MayorSigns { early: number | null; helper: boolean }
export const mayorBadges = (m: MayorSigns) => (m.early ? badge('early', t('Early mayor no. {n}: one of the first 100 to share a city', { n: m.early })) : '') + (m.helper ? badge('helper', t('Contributor: helped to build Skyline Map')) : '');
export const cityBadges = (c: { population: number | null; buildings: number | null }) =>
  ((c.population ?? 0) >= BIG.population ? badge('people', t('Metropolis: {n} people or more', { n: n(BIG.population) })) : '') + ((c.buildings ?? 0) >= BIG.buildings ? badge('buildings', t('Built up: {n} buildings or more', { n: n(BIG.buildings) })) : '');
