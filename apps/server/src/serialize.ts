import { cleanMicros, tidyName } from '@forkbell/shared';
import type { Food } from '@forkbell/shared';
import type { foods } from '@forkbell/db';

type FoodRow = typeof foods.$inferSelect;

export function toFood(r: FoodRow): Food {
  return {
    id: r.id,
    name: tidyName(r.name),
    brand: r.brand,
    source: r.source,
    sourceId: r.sourceId,
    per100: { kcal: r.kcal, protein: r.protein, carbs: r.carbs, fat: r.fat, fiber: r.fiber, sugar: r.sugar, sodium: r.sodiumMg, satFat: r.satFat, micros: cleanMicros(r.micros) },
    servingGrams: r.servingGrams,
    servingLabel: r.servingLabel,
    barcode: r.barcode,
    portions: r.portions ?? [],
    origin: r.origin ?? null,
  };
}
