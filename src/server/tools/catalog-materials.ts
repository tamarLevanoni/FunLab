import type { Activity } from './catalog-schema';

export function materialLabels(materials: Activity['materials']) {
  return materials?.map((item) => typeof item === 'string' ? item : item.label) ?? null;
}

export function requiredMaterials(materials: NonNullable<Activity['materials']>) {
  return materials.flatMap((item) => {
    if (typeof item === 'string') return [{ label: item, choices: [item] }];
    if ('optional' in item) return [];
    return [{ label: item.label, choices: [item.label, ...item.alternatives] }];
  });
}
