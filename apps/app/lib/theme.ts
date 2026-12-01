// Forkbell's colours, in a light and a dark version. Gym chalk and iron, with
// macros in competition bumper-plate colours (20 kg blue, 15 kg yellow,
// 10 kg green, 25 kg red for "over").
//
// The bright macro colours are for rings, bars and icons. Words in those
// colours use the *Text versions, which are darker in light mode so they stay
// readable on white (4.5:1 or better); in dark mode they're the same colour.
//
// On the web every colour is a CSS variable, so switching light/dark is
// instant and follows the system setting (see ThemeStyle). On phones the
// palette is fixed when the app's code loads, because every screen's styles
// are built from it then. So the choice is kept in the iPhone's own settings
// store, which can be read instantly at that moment, and changing it reloads
// the app's screens (a second, with no sign-in or data lost).
import { Appearance, Platform, Settings } from 'react-native';

const light = {
  chalk: '#F4F5F2',
  card: '#FFFFFF',
  raised: '#EEF0EC',
  iron: '#1C252B',
  ironSoft: '#5F6B73',
  line: '#DDE2E4',
  protein: '#2B6BD6',
  carbs: '#D99A00',
  fat: '#2E9E62',
  carbsText: '#8A5A00',
  fatText: '#1F7A4A',
  over: '#D2423A',
  accent: '#2B6BD6',
  onAccent: '#FFFFFF',
  placeholder: '#6B757B', // 4.7:1 on white
  successBg: '#E5F4EC',
  infoBg: '#EAF1FC',
  warnBg: '#FFF4D6',
  warnText: '#8A5A00',
  dangerBg: '#FDECEA',
  restFill: '#2F4350',
  track: '#E6E9EA',
  water: '#1E88C8',
  waterText: '#13689C',
  waterBg: '#E4F2FB',
  // Fasting has its own colour: it isn't a macro, and it isn't "done".
  fast: '#6A4BD1',
  fastText: '#5A3DBF',
  // Icon tiles (Settings rows, Health metrics). Kept clear of the plates: no
  // protein blue, carb yellow, fat green, over red or water blue, so a tile's
  // colour never reads as a macro. White icons on these reach 3:1.
  tilePurple: '#6A4BD1',
  tileMagenta: '#B0337A',
  tileTeal: '#0F7F80',
  tileCopper: '#A4572A',
  tileSlate: '#1C252B',
  tileGrey: '#5B6B73',
  // The plate calculator's drawing: the 5 kg white and 2.5 kg black plates
  // and the bar's sleeve (the coloured plates use the macro plates above).
  plateWhite: '#E9EDEF',
  plateBlack: '#1C252B',
  sleeve: '#9BA7AE',
} as const;

const dark: Record<keyof typeof light, string> = {
  chalk: '#0E1215',
  card: '#171C20',
  raised: '#1F252A',
  iron: '#E9EDEF',
  ironSoft: '#9BA7AE',
  line: '#283036',
  protein: '#5C9BFF',
  carbs: '#F2C14E',
  fat: '#4CC38A',
  carbsText: '#F2C14E',
  fatText: '#4CC38A',
  over: '#FF6B61',
  accent: '#5C9BFF',
  onAccent: '#0E1215',
  placeholder: '#8A969D', // 5.4:1 on card
  successBg: '#13281D',
  infoBg: '#152238',
  warnBg: '#30260C',
  warnText: '#F2C14E',
  dangerBg: '#3A1A18',
  restFill: '#33505F',
  track: '#262D32',
  water: '#4FB3F0',
  waterText: '#4FB3F0',
  waterBg: '#122A3A',
  fast: '#A58BFF',
  fastText: '#A58BFF',
  tilePurple: '#A48BFF',
  tileMagenta: '#F27AC0',
  tileTeal: '#3CC9C4',
  tileCopper: '#E39A6B',
  tileSlate: '#C9D2D8',
  tileGrey: '#9BA7AE',
  plateWhite: '#E9EDEF',
  plateBlack: '#46525A', // lifted so it still shows on a dark card
  sleeve: '#7D8A92',
};

export type ColorName = keyof typeof light;
export type SchemeChoice = 'system' | 'light' | 'dark';
const isWeb = Platform.OS === 'web';

const isIos = Platform.OS === 'ios';
/** The phone's saved look. Only iPhone has an instant store; elsewhere, follow the system. */
const savedNative = <T,>(key: string): T | null => (isIos ? ((Settings.get(key) as T | undefined) ?? null) : null);
const systemScheme = () => (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light');
export const nativeChoice: SchemeChoice = savedNative<SchemeChoice>('fb.theme') ?? 'system';
const nativeAccent = savedNative<string>('fb.accent');
/** The scheme the phone's colours were built with, at start-up. */
export const nativeScheme: 'light' | 'dark' = nativeChoice === 'system' ? systemScheme() : nativeChoice;

export const color = Object.fromEntries(
  (Object.keys(light) as ColorName[]).map((k) => [k, isWeb ? `var(--fb-${k})` : (nativeScheme === 'dark' ? dark : light)[k]]),
) as Record<ColorName, string>;

/** CSS for the web: light by default, dark when the system says so, or forced by the setting. */
export function themeCss() {
  const vars = (p: Record<string, string>) => Object.entries(p).map(([k, v]) => `--fb-${k}:${v};`).join('');
  return [
    `:root{${vars(light)}color-scheme:light}`,
    `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${vars(dark)}color-scheme:dark}}`,
    `:root[data-theme="dark"]{${vars(dark)}color-scheme:dark}`,
    `:root[data-theme="light"]{${vars(light)}color-scheme:light}`,
    'html,body{background:var(--fb-chalk)}',
    // Keyboard focus is always visible, in the accent (3:1 or better on chalk, card and iron).
    ':focus-visible{outline:3px solid var(--fb-accent);outline-offset:2px}',
  ].join('\n');
}

export function setWebScheme(choice: SchemeChoice) {
  if (!isWeb) return;
  if (choice === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', choice);
}

/** Whether dark colours are showing right now (for the status bar). */
export function isDark(choice: SchemeChoice) {
  if (choice === 'dark') return true;
  if (choice === 'light') return false;
  return isWeb ? window.matchMedia?.('(prefers-color-scheme: dark)').matches === true : nativeScheme === 'dark';
}

/**
 * Accent colours you can pick in Settings, each with a light and a dark version.
 * Buttons put white words on the light version and dark words on the dark one,
 * so each pair is kept at 4.5:1 or better for those words.
 */
export const ACCENTS = {
  blue: { label: 'Blue', light: '#2B6BD6', dark: '#5C9BFF' },
  teal: { label: 'Teal', light: '#0C7A7C', dark: '#3CC9C4' },
  green: { label: 'Green', light: '#277A4C', dark: '#4CC38A' },
  orange: { label: 'Orange', light: '#B8520F', dark: '#FF9A52' },
  red: { label: 'Red', light: '#C8382E', dark: '#FF6B61' },
  pink: { label: 'Pink', light: '#B03A72', dark: '#FF7AB6' },
  purple: { label: 'Purple', light: '#6A4BD1', dark: '#A48BFF' },
} as const;
export type AccentName = keyof typeof ACCENTS;

// Phones: the picked accent, in the version for this scheme.
if (!isWeb && nativeAccent && nativeAccent in ACCENTS) color.accent = ACCENTS[nativeAccent as AccentName][nativeScheme];

/** Can this phone save a look and switch to it? (iPhone yes; Android follows the system.) */
export const nativeThemeSupported = isIos;
/** Whether a look has ever been saved in the instant store. */
/** The accent saved on this phone, if any. */
export const savedNativeAccent = () => (nativeAccent && nativeAccent in ACCENTS ? (nativeAccent as AccentName) : null);

export const nativeThemeSaved = () => savedNative<string>('fb.theme') !== null || nativeAccent !== null;

/**
 * Save the phone's look and reload the app's screens so every colour updates.
 * Returns false when nothing changed (no reload needed).
 */
export async function setNativeTheme(next: { scheme?: SchemeChoice; accent?: AccentName }) {
  if (!isIos) return false;
  const changes: Record<string, string> = {};
  if (next.scheme && next.scheme !== nativeChoice) changes['fb.theme'] = next.scheme;
  if (next.accent && next.accent !== (nativeAccent ?? 'blue')) changes['fb.accent'] = next.accent;
  if (!Object.keys(changes).length) {
    // Nothing visible changes, but remember that a look was chosen.
    if (next.scheme && savedNative<string>('fb.theme') === null) Settings.set({ 'fb.theme': next.scheme });
    return false;
  }
  Settings.set(changes);
  // Only reload if it really saved, or the reload would bring back the old look (and could repeat).
  if (Object.entries(changes).some(([k, v]) => Settings.get(k) !== v)) return false;
  const { reloadAppAsync } = await import('expo');
  await reloadAppAsync('Forkbell look changed');
  return true;
}

/** True when the system switched light/dark since start-up and the phone follows the system. */
function nativeSchemeOutdated() {
  return !isWeb && nativeChoice === 'system' && systemScheme() !== nativeScheme;
}

/** Catch up with a system light/dark switch (call when the app comes back to the front). */
export async function followSystemScheme() {
  if (!nativeSchemeOutdated()) return;
  const { reloadAppAsync } = await import('expo');
  await reloadAppAsync('System appearance changed');
}

/** Apply an accent on the web, for light and dark. */
export function setWebAccent(name: AccentName) {
  if (!isWeb) return;
  const a = ACCENTS[name] ?? ACCENTS.blue;
  let el = document.getElementById('fb-accent');
  if (!el) {
    el = document.createElement('style');
    el.id = 'fb-accent';
    document.head.appendChild(el);
  }
  // html:root beats the base theme's :root rules wherever they sit in the page.
  el.textContent = [
    `html:root{--fb-accent:${a.light}}`,
    `@media (prefers-color-scheme: dark){html:root:not([data-theme="light"]){--fb-accent:${a.dark}}}`,
    `html:root[data-theme="dark"]{--fb-accent:${a.dark}}`,
    `html:root[data-theme="light"]{--fb-accent:${a.light}}`,
  ].join('\n');
}

export const space = (n: number) => n * 4;

/** Corners: cards and sheets, buttons and rows, text fields and inner items, and round things. */
export const radius = { card: 18, row: 12, input: 10, pill: 999 };

/**
 * Every text size in the app, smallest to largest. Screens use these (or the
 * type styles below) rather than their own numbers, so a size means one thing
 * everywhere. The only exceptions are the rotated plate labels and the
 * weekday cells (9 and 10, to fit fixed-size shapes) and the sign-in wordmark.
 */
export const textSize = {
  /** Credits, units under a ring, "Based on 30 days". */
  caption: 11,
  /** Uppercase labels, tags and badges. */
  label: 12,
  /** Secondary lines under a row. */
  small: 13,
  /** Words on small buttons, links, chips and toasts. */
  control: 15,
  /** Reading text, rows, main buttons. */
  body: 16,
  /** A card's own heading (Breakfast, Water, Variations). */
  heading: 18,
  /** A sheet's or section's title. */
  title: 20,
  /** Numbers you type or read at a glance in a card. */
  stat: 22,
  /** Page titles and big numbers (kcal left, hours fasted). */
  large: 32,
  /** The biggest words: onboarding and the day's main number. */
  hero: 44,
  /** Timers and the plate calculator's target, read from across a room. */
  display: 48,
} as const;

export const type = {
  // Tabular figures keep columns of numbers from jittering as they change.
  number: { fontVariant: ['tabular-nums' as const] },
  hero: { fontSize: textSize.hero, fontWeight: '800' as const, letterSpacing: -1, color: color.iron },
  /** The title at the top of every page, tab or not. */
  pageTitle: { fontSize: textSize.large, fontWeight: '800' as const, letterSpacing: -1, color: color.iron },
  title: { fontSize: textSize.title, fontWeight: '700' as const, color: color.iron },
  heading: { fontSize: textSize.heading, fontWeight: '700' as const, color: color.iron },
  body: { fontSize: textSize.body, color: color.iron },
  small: { fontSize: textSize.small, color: color.ironSoft },
  /** A small label over a group or a field. Sentence case, like iOS; no shouting capitals. */
  label: { fontSize: textSize.small, fontWeight: '700' as const, color: color.ironSoft },
};
