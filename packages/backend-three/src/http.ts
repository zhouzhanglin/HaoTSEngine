import { makeHttpResponse, type HttpTransport } from '@haots/core';

export const browserHttp: HttpTransport = options => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, (options.timeoutMs ?? 0) > 0 ? options.timeoutMs : 30000);
  const promise = (async () => {
    const body = ArrayBuffer.isView(options.body)
      ? new Uint8Array(options.body.buffer, options.body.byteOffset, options.body.byteLength).slice()
      : options.body;
    const response = await fetch(options.url, {
      method: options.method, headers: options.headers, body,
      signal: controller.signal, redirect: options.followRedirects === false ? 'manual' : 'follow',
    });
    let buffer: ArrayBuffer;
    if (!options.onProgress || !response.body) {
      buffer = await response.arrayBuffer();
    } else {
      const total = Number(response.headers.get('content-length')) || -1;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          options.onProgress({ receivedBytes: received, totalBytes: total,
            progress: total > 0 ? Math.min(1, received / total) : -1 });
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      buffer = bytes.buffer;
    }
    const headers: Record<string, string> = Object.create(null);
    response.headers.forEach((value, key) => { headers[key] = value; });
    return makeHttpResponse({
      status: response.status, statusText: response.statusText, url: response.url,
      headers, body: buffer,
    }, bytes => new TextDecoder().decode(bytes));
  })().finally(() => {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  });
  return Object.assign(promise, { abort });
};
