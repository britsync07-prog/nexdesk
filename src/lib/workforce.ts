export const WORKERS_BY_LOCATION = {
  Mirpur: ["Palash", "Rezaul", "Rashed", "Polok"],
  Narshinghpur: ["Tuhin", "Mithu", "Sajinur", "Sujon", "Sakil", "Shakib", "Susanto", "Rana", "Sagor", "Likhon", "Mamun", "Hussain"],
} as const;

// The entry form shows one roster, independent of location.
export const ALL_WORKERS = [
  "Hajira",
  ...Object.values(WORKERS_BY_LOCATION).flat(),
] as const;

export const DEFAULT_SUPPLIERS = [
  "Xh textile",
  "Sister denim",
  "Pioneer denim",
  "Nz denim",
  "Suovojit sir",
  "Mekotex",
  "Haries sir",
  "Vistuba bd",
  "Fabric fushion",
  "Sm denim",
] as const;

export function parseManagedListOptions(options: string | null | undefined, defaults: readonly string[]) {
  const cleanNames = (items: unknown) => Array.isArray(items)
    ? Array.from(new Set(items
      .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
      .map((item) => item.trim())))
    : [];

  if (!options) return [...defaults];

  try {
    const parsed: unknown = JSON.parse(options);

    // Older saved rosters were bare arrays. Keep the hardcoded defaults when
    // reading that legacy shape, then future settings saves use the managed shape.
    if (Array.isArray(parsed)) return Array.from(new Set([...defaults, ...cleanNames(parsed)]));

    if (parsed && typeof parsed === "object" && "items" in parsed) {
      return cleanNames((parsed as { items?: unknown }).items);
    }
  } catch {
    // Use the shipped defaults if a saved option cannot be read.
  }

  return [...defaults];
}

export const LOCATIONS = Object.keys(WORKERS_BY_LOCATION) as (keyof typeof WORKERS_BY_LOCATION)[];

export function isAllowedWorker(location: string, name: string) {
  return name === "Hajira" || (WORKERS_BY_LOCATION[location as keyof typeof WORKERS_BY_LOCATION] || []).includes(name as never);
}
