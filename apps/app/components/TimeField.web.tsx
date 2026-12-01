// The browser's own time input.
import { color, radius, space, textSize } from '../lib/theme';

export function TimeField({ value, onChange, label }: { value: Date; onChange: (d: Date) => void; label: string }) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <input
      type="time"
      aria-label={label}
      value={`${pad(value.getHours())}:${pad(value.getMinutes())}`}
      onChange={(e) => {
        const [h, m] = e.target.value.split(':').map(Number);
        if (h === undefined || m === undefined || Number.isNaN(h)) return;
        const d = new Date(value);
        d.setHours(h, m, 0, 0);
        onChange(d);
      }}
      style={{ minHeight: 44, fontSize: textSize.body, fontWeight: 700, color: color.iron, background: color.raised, border: 'none', borderRadius: radius.input, padding: `0 ${space(3)}px`, fontVariantNumeric: 'tabular-nums' }}
    />
  );
}
