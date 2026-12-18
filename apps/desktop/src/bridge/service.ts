import { createInterface } from 'node:readline';
import { registerIpcHandlers } from '../main/ipc';
import { dispatch } from './native-host';
import { stopAssetEditor } from '../main/services/asset-editor';
import { stopNativeRunner } from '../main/services/native-runner';
import { stopPreview } from '../main/services/preview';
import { tasks } from '../main/services/tasks';

const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
console.log = (...args) => console.error(...args);
console.warn = (...args) => console.error(...args);
const window = {
  isDestroyed: () => false,
  webContents: { send: (event: string, payload: unknown) => send({ event, payload }) },
};
registerIpcHandlers(() => window as never);
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  void (async () => {
    let id: unknown;
    try {
      const request = JSON.parse(line);
      id = request.id;
      const result = await dispatch(request.channel, request.args ?? []);
      send({ id, result: result ?? null });
    } catch (error) {
      send({ id, error: error instanceof Error ? error.message : String(error) });
    }
  })();
});
input.on('close', () => {
  tasks.cancelAll();
  stopAssetEditor();
  stopPreview();
  stopNativeRunner();
});
