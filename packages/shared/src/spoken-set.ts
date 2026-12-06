// Logging a set by voice: what the phone heard ("100 for 8", "eight reps at
// sixty kilos", "same again") turned into a set. Rules, not AI, so it works
// with no signal and no AI key.
import { toKg, type WeightUnit } from './training.ts';

export interface SpokenSet {
  weightKg?: number;
  reps?: number;
  seconds?: number;
  rpe?: number;
  /** "same again": tick the set as suggested */
  same?: boolean;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS: Record<string, number> = { thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** Number words to digits: "forty five" → "45", "twenty two" → "22", "eight" → "8". */
function digits(text: string): string {
  return text
    .replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-](one|two|three|four|five|six|seven|eight|nine)\b/g, (_, t: string, o: string) => String((TENS[t] ?? 20) + ONES.indexOf(o)))
    .replace(/\b(thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/g, (t: string) => String(TENS[t]))
    .replace(new RegExp(`\\b(${ONES.join('|')})\\b`, 'g'), (w: string) => String(ONES.indexOf(w)))
    .replace(/\b(a|\d) hundred(?: and)?(?: (\d{1,2})\b)?/g, (_, h: string, n?: string) => String((h === 'a' ? 1 : Number(h)) * 100 + Number(n ?? 0)))
    .replace(/\s*and a half\b/g, '.5');
}

const NUM = '(\\d+(?:\\.\\d+)?)';
const UNIT = '(?:kg|kgs|kilos?|kilograms?|lbs?|pounds?)';

/**
 * A set from spoken words, or null when no set was heard. `kind` decides what
 * a lone number means: reps for bodyweight, seconds for timed exercises.
 */
export function parseSpokenSet(heard: string, unit: WeightUnit, kind: string): SpokenSet | null {
  const t = digits(heard.toLowerCase().replace(/[,!?]/g, ' ').replace(/(\d)\s*[x×]\s*(\d)/g, '$1 x $2')).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (!/\d/.test(t) && /\b(same|repeat|again)\b/.test(t)) return { same: true };

  const out: SpokenSet = {};
  const said: WeightUnit = /\b(kg|kgs|kilos?|kilograms?)\b/.test(t) ? 'kg' : /\b(lbs?|pounds?)\b/.test(t) ? 'lb' : unit;
  const weight = (n: string) => Math.round(toKg(Number(n), said) * 1000) / 1000;

  let rest = t;
  const rpe = rest.match(new RegExp(`\\b(?:rpe|r p e)\\s*(?:of\\s*)?${NUM}`));
  if (rpe) {
    const v = Number(rpe[1]);
    if (v >= 1 && v <= 10) out.rpe = Math.round(v * 2) / 2;
    rest = rest.replace(rpe[0], ' ').replace(/\b(at|@)\s*$/, '').trim();
  }

  const mins = rest.match(new RegExp(`${NUM}\\s*(?:minutes?|mins?)(?:\\s*(?:and\\s*)?${NUM}\\s*(?:seconds?|secs?))?`));
  const secs = rest.match(new RegExp(`${NUM}\\s*(?:seconds?|secs?)`));
  if (mins) out.seconds = Math.round(Number(mins[1]) * 60 + Number(mins[2] ?? 0));
  else if (secs) out.seconds = Math.round(Number(secs[1]));

  const bw = /\bbody ?weight\b/.test(rest);
  // weight then reps: "100 for 8", "100 by 8", "100 x 8", "100 pounds 8 reps"
  const wr = rest.match(new RegExp(`${NUM}\\s*${UNIT}?\\s*(?:for|by|x|times)\\s*${NUM}`)) ?? rest.match(new RegExp(`${NUM}\\s*${UNIT}\\s*${NUM}\\s*reps?\\b`));
  // reps then weight: "8 reps at 100", "8 at 100", "8 with 60 kilos"
  const rw = rest.match(new RegExp(`${NUM}\\s*(?:reps?\\s*)?(?:at|with|@)\\s*${NUM}`));
  const repsOnly = rest.match(new RegExp(`${NUM}\\s*(?:reps?|times)\\b`));
  if (wr) {
    out.weightKg = weight(wr[1]!);
    out.reps = Math.round(Number(wr[2]));
  } else if (rw) {
    out.reps = Math.round(Number(rw[1]));
    out.weightKg = weight(rw[2]!);
  } else if (repsOnly) {
    out.reps = Math.round(Number(repsOnly[1]));
    const w = rest.replace(repsOnly[0], ' ').match(new RegExp(`${NUM}\\s*${UNIT}`));
    if (w) out.weightKg = weight(w[1]!);
  } else if (out.seconds === undefined) {
    const lone = rest.replace(/\bbody ?weight\b/, '').replace(/\b(for|reps?)\b/g, '').trim().match(new RegExp(`^${NUM}$`));
    if (lone && kind === 'time') out.seconds = Math.round(Number(lone[1]));
    else if (lone && (kind === 'bodyweight' || bw)) out.reps = Math.round(Number(lone[1]));
  }
  if (bw) delete out.weightKg;
  if (out.reps !== undefined && (out.reps < 1 || out.reps > 1000)) return null;
  if (out.weightKg !== undefined && (out.weightKg <= 0 || out.weightKg > 1000)) return null;
  return out.reps !== undefined || out.seconds !== undefined ? out : null;
}
