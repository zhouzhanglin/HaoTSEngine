import type { GameFileStorage } from '@haots/core';
import { getWx } from './wx';

function localFile(name: string) {
  const wx = getWx();
  const fs = wx.getFileSystemManager?.();
  const root = wx.env?.USER_DATA_PATH;
  if (!fs || !root) throw new Error('Weixin user file storage is unavailable');
  return { fs, path: `${root}/haots-file-${name}` };
}

function missing(error: unknown): boolean {
  return /ENOENT|no such file/i.test(String((error as { errMsg?: string })?.errMsg ?? error));
}

export const weixinFiles: GameFileStorage = {
  async read(name) {
    const { fs, path } = localFile(name);
    return new Promise((resolve, reject) => fs.readFile({
      filePath: path,
      success: ({ data }) => data instanceof ArrayBuffer ? resolve(data) : reject(new Error('Expected file bytes')),
      fail: error => missing(error) ? resolve(null) : reject(new Error(error.errMsg || 'File read failed')),
    }));
  },
  async write(name, data) {
    const { fs, path } = localFile(name);
    if (!fs.writeFile) throw new Error('Weixin file writes are unavailable');
    const write = fs.writeFile.bind(fs);
    await new Promise<void>((resolve, reject) => write({
      filePath: path, data, success: resolve, fail: error => reject(new Error(error.errMsg || 'File write failed')),
    }));
  },
  async remove(name) {
    const { fs, path } = localFile(name);
    if (!fs.unlinkSync) throw new Error('Weixin file removal is unavailable');
    try { fs.unlinkSync(path); }
    catch (error) { if (!missing(error)) throw error; }
  },
};
