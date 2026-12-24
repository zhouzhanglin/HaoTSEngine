import { getNativeHost } from './platform';

export interface NativeHttpProgress {
  receivedBytes: number;
  /** 服务器未提供 Content-Length 时为 -1 */
  totalBytes: number;
  /** 0..1 进度；totalBytes 未知时为 -1 */
  progress: number;
}

export interface NativeHttpRequestOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | ArrayBufferView;
  timeoutMs?: number;
  followRedirects?: boolean;
  onProgress?: (progress: NativeHttpProgress) => void;
  signal?: { aborted: boolean; addEventListener?: (type: string, listener: () => void, opts?: AddEventListenerOptions) => void };
}

export interface NativeHttpResponse {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  body: ArrayBuffer;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface NativeDownloadOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | ArrayBufferView;
  timeoutMs?: number;
  followRedirects?: boolean;
  onProgress?: (progress: NativeHttpProgress) => void;
  signal?: NativeHttpRequestOptions['signal'];
}

export interface NativeDownloadResult {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  path: string;
  bytesReceived: number;
}

export interface AbortablePromise<T> extends Promise<T> {
  abort(): void;
}

/**
 * 原生 HTTP/HTTPS 网络请求与文件下载 API（对应 HaoEngineCpp HttpClient）。
 */
export const NativeHttp = {
  request(options: NativeHttpRequestOptions | string): AbortablePromise<NativeHttpResponse> {
    return getNativeHost().httpRequest(options);
  },

  get(
    url: string,
    options?: Omit<NativeHttpRequestOptions, 'url' | 'method'>,
  ): AbortablePromise<NativeHttpResponse> {
    return getNativeHost().httpRequest({ ...options, url, method: 'GET' });
  },

  post(
    url: string,
    body?: string | ArrayBuffer | ArrayBufferView,
    options?: Omit<NativeHttpRequestOptions, 'url' | 'method' | 'body'>,
  ): AbortablePromise<NativeHttpResponse> {
    return getNativeHost().httpRequest({ ...options, url, method: 'POST', body });
  },

  async getJson<T = unknown>(
    url: string,
    options?: Omit<NativeHttpRequestOptions, 'url' | 'method'>,
  ): Promise<T> {
    const res = await getNativeHost().httpRequest({ ...options, url, method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
    return res.json<T>();
  },

  async postJson<T = unknown>(
    url: string,
    payload: unknown,
    options?: Omit<NativeHttpRequestOptions, 'url' | 'method' | 'body'>,
  ): Promise<T> {
    const headers = { 'Content-Type': 'application/json', ...(options?.headers ?? {}) };
    const res = await getNativeHost().httpRequest({
      ...options,
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
    return res.json<T>();
  },

  download(
    url: string,
    saveToPath: string,
    options?: NativeDownloadOptions,
  ): AbortablePromise<NativeDownloadResult> {
    return getNativeHost().httpDownload(url, saveToPath, options);
  },
};
