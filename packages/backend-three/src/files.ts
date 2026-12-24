import type { GameFileStorage } from '@haots/core';

async function directory() {
  if (!navigator.storage?.getDirectory) throw new Error('Browser private file storage is unavailable');
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('haots-files', { create: true });
}

export const browserFiles: GameFileStorage = {
  async read(name) {
    try {
      const handle = await (await directory()).getFileHandle(name);
      return (await handle.getFile()).arrayBuffer();
    } catch (error) {
      if ((error as Error).name === 'NotFoundError') return null;
      throw error;
    }
  },
  async write(name, data) {
    const handle = await (await directory()).getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    try {
      await writer.write(data);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
  },
  async remove(name) {
    try { await (await directory()).removeEntry(name); }
    catch (error) {
      if ((error as Error).name !== 'NotFoundError') throw error;
    }
  },
};
