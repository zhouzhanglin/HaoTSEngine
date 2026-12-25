import { GameHttpError, HttpErrorCode, makeHttpResponse, type HttpTransport } from '@haots/core';
import { decodeUtf8 } from '@haots/backend-three/resource-offset';
import { getWx } from './wx';

export const weixinHttp: HttpTransport = options => {
  let task: { abort(): void } | undefined;
  let rejectRequest: (error: Error) => void;
  const abort = () => {
    rejectRequest(new Error('Request aborted'));
    task?.abort();
  };
  const promise = new Promise<ReturnType<typeof makeHttpResponse>>((resolve, reject) => {
    rejectRequest = reject;
    if (options.signal?.aborted) return reject(new Error('Request aborted'));
    if (options.followRedirects === false) return reject(new GameHttpError(HttpErrorCode.Unsupported, 'Manual redirects are unavailable in wx.request', options.url));
    const wx = getWx();
    if (!wx.request) return reject(new GameHttpError(HttpErrorCode.Unsupported, 'wx.request is unavailable', options.url));
    const body = ArrayBuffer.isView(options.body)
      ? new Uint8Array(options.body.buffer, options.body.byteOffset, options.body.byteLength).slice().buffer
      : options.body;
    options.signal?.addEventListener('abort', abort, { once: true });
    task = wx.request({
      url: options.url,
      method: (options.method || 'GET').toUpperCase(),
      header: options.headers,
      data: body,
      dataType: 'text',
      responseType: 'arraybuffer',
      timeout: (options.timeoutMs ?? 0) > 0 ? options.timeoutMs : 30000,
      success(result) {
        if (!(result.data instanceof ArrayBuffer)) return reject(new Error('Expected an ArrayBuffer from wx.request'));
        const headers: Record<string, string> = Object.create(null);
        for (const [key, value] of Object.entries(result.header ?? {})) headers[key.toLowerCase()] = String(value);
        resolve(makeHttpResponse({
          status: result.statusCode, statusText: '', url: options.url, headers, body: result.data,
        }, decodeUtf8));
      },
      fail: error => reject(new Error(error.errMsg || 'wx.request failed')),
    });
  }).finally(() => options.signal?.removeEventListener('abort', abort));
  return Object.assign(promise, { abort });
};
