export interface GameFileStorage {
  read(name: string): Promise<ArrayBuffer | null>;
  write(name: string, data: ArrayBuffer): Promise<void>;
  remove(name: string): Promise<void>;
}

let storage: GameFileStorage | undefined;
export function setGameFileStorage(value: GameFileStorage): void {
  storage = value;
}

function fileStorage(name: string): GameFileStorage {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(name) || name.endsWith('.') ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('Expected a portable filename without directory segments');
  }
  if (!storage) throw new Error('Game file storage has not been installed');
  return storage;
}

export const GameFiles = {
  async read(name: string) { return fileStorage(name).read(name); },
  async write(name: string, data: ArrayBuffer) { await fileStorage(name).write(name, data); },
  async remove(name: string) { await fileStorage(name).remove(name); },
};
