import { GameFiles } from './files';

export interface HttpProgress {
  receivedBytes: number;
  totalBytes: number;
  progress: number;
}

export interface HttpOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | ArrayBufferView;
  timeoutMs?: number;
  followRedirects?: boolean;
  onProgress?: (progress: HttpProgress) => void;
  signal?: AbortSignal;
}

export interface HttpResponse {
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

export type HttpTask<T> = Promise<T> & { abort(): void };
export type HttpTransport = (options: HttpOptions) => HttpTask<HttpResponse>;
let transport: HttpTransport | undefined;

export function setHttpTransport(value: HttpTransport): void {
  transport = value;
}

export function makeHttpResponse(
  data: Omit<HttpResponse, 'ok' | 'arrayBuffer' | 'text' | 'json'>,
  decode: (body: ArrayBuffer) => string,
): HttpResponse {
  return {
    ...data,
    ok: data.status >= 200 && data.status < 300,
    async arrayBuffer() { return data.body; },
    async text() { return decode(data.body); },
    async json<T>() { return JSON.parse(decode(data.body)) as T; },
  };
}

type RequestOptions = Omit<HttpOptions, 'url' | 'method'>;

function request(options: HttpOptions | string): HttpTask<HttpResponse> {
  if (transport) return transport(typeof options === 'string' ? { url: options } : options);
  return Object.assign(Promise.reject(new Error('HTTP transport has not been installed')), { abort() {} });
}

async function json<T>(task: HttpTask<HttpResponse>): Promise<T> {
  const response = await task;
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText} (${response.url})`);
  return response.json<T>();
}

export const GameHttp = {
  request,
  get(url: string, options?: Omit<RequestOptions, 'body'>) {
    return request({ ...options, url, method: 'GET' });
  },
  post(url: string, body?: HttpOptions['body'], options?: Omit<RequestOptions, 'body'>) {
    return request({ ...options, url, method: 'POST', body });
  },
  getJson<T = unknown>(url: string, options?: Omit<RequestOptions, 'body'>) {
    return json<T>(request({ ...options, url, method: 'GET' }));
  },
  postJson<T = unknown>(url: string, data: unknown, options?: Omit<RequestOptions, 'body'>) {
    const headers = { ...options?.headers };
    if (!Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    return json<T>(request({ ...options, url, method: 'POST', headers, body: JSON.stringify(data) }));
  },
  download(url: string, name: string, options?: Omit<RequestOptions, 'body'>): HttpTask<HttpResponse> {
    const task = request({ ...options, url, method: 'GET' });
    let aborted = false;
    const result = task.then(async response => {
      if (aborted || options?.signal?.aborted) throw new Error('Request aborted');
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText} (${response.url})`);
      await GameFiles.write(name, response.body);
      return response;
    });
    return Object.assign(result, { abort() { aborted = true; task.abort(); } });
  },
};
