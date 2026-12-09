export function mergeCharacterPacks(directory: string, files: string[], backupDirectory: string): {
  added: string[];
  count: number;
  activeId: string | null;
  backupDirectory?: string;
};
