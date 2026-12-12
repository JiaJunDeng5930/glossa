import manifest from "../../../assets/dictionaries/ecdict/manifest.json" with { type: "json" };

// Native TypeScript consumers read the checked-in ranges. The build supplies
// the same exports for its finer-grained, losslessly repacked dictionary.
export const { id, version } = manifest;
export const partitions: Record<string, { file: string; entries: number }> = manifest.partitions;
