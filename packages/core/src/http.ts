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
  retry?: number;
  retryDelay?: number;
  onSuccess?: (response: HttpResponse) => void;
  onError?: (error: GameHttpError) => void;
  onComplete?: () => void;
}

export enum HttpErrorCode {
  Network = 'Network',
  Timeout = 'Timeout',
  Aborted = 'Aborted',
  HttpStatus = 'HttpStatus',
  ParseError = 'ParseError',
  FileWriteError = 'FileWriteError',
  InvalidOptions = 'InvalidOptions',
  Unsupported = 'Unsupported',
  Unknown = 'Unknown',
}

export class GameHttpError extends Error {
  override readonly name = 'GameHttpError';
  constructor(
    public readonly code: HttpErrorCode,
    message: string,
    public readonly url: string,
    public readonly status = 0,
    public readonly originalError?: unknown,
  ) { super(message); }
}

function notify(callback: (() => void) | undefined): void {
  try { callback?.(); } catch (error) { console.error('[GameHttp callback]', error); }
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

function run<T>(options: HttpOptions, consume: (response: HttpResponse) => Promise<T>, requireOk = false, inputError?: GameHttpError): HttpTask<T> {
  const adapter = transport;
  let active: HttpTask<HttpResponse> | undefined;
  let cancelWait: (() => void) | undefined;
  let cancelled = false;
  let finished = false;
  const abortError = () => new GameHttpError(HttpErrorCode.Aborted, 'Request aborted', options.url);
  const abort = () => {
    if (finished) return;
    cancelled = true;
    cancelWait?.();
    active?.abort();
  };
  const promise = (async () => {
    let response: HttpResponse | undefined;
    try {
      if (inputError) throw inputError;
      if (!adapter) throw new GameHttpError(HttpErrorCode.Unsupported, 'HTTP transport has not been installed', options.url);
      if (!options.url || (options.retry !== undefined && (!Number.isSafeInteger(options.retry) || options.retry < 0)) ||
        (options.retryDelay !== undefined && (!Number.isFinite(options.retryDelay) || options.retryDelay < 0)) ||
        (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0))) {
        throw new GameHttpError(HttpErrorCode.InvalidOptions, 'Invalid HTTP options', options.url);
      }
      options.signal?.addEventListener('abort', abort, { once: true });
      const retries = options.retry ?? 0;
      for (let attempt = 0;; attempt++) {
        if (cancelled || options.signal?.aborted) throw abortError();
        try {
          response = await new Promise<HttpResponse>((resolve, reject) => {
            const timer = setTimeout(() => {
              reject(new GameHttpError(HttpErrorCode.Timeout, 'Request timed out', options.url));
              active?.abort();
            }, options.timeoutMs || 30000);
            cancelWait = () => { clearTimeout(timer); reject(abortError()); };
            const { retry, retryDelay, onSuccess, onError, onComplete, ...requestOptions } = options;
            try {
              active = adapter({
                ...requestOptions,
                onProgress: options.onProgress ? progress => notify(() => options.onProgress?.(progress)) : undefined,
              });
              active.then(resolve, reject).finally(() => clearTimeout(timer));
            } catch (error) { clearTimeout(timer); reject(error); }
          });
          active = undefined;
          cancelWait = undefined;
          if (!response.ok && (requireOk || attempt < retries)) {
            throw new GameHttpError(HttpErrorCode.HttpStatus, `HTTP ${response.status} ${response.statusText}`,
              options.url, response.status);
          }
          break;
        } catch (original) {
          active = undefined;
          cancelWait = undefined;
          const message = original instanceof Error ? original.message : String(original);
          const error = cancelled || options.signal?.aborted ? abortError() :
            original instanceof GameHttpError ? original :
            new GameHttpError(/timeout|timed out/i.test(message) ? HttpErrorCode.Timeout : HttpErrorCode.Network,
              message, options.url, 0, original);
          const retryable = error.code === HttpErrorCode.Network || error.code === HttpErrorCode.Timeout ||
            (error.code === HttpErrorCode.HttpStatus && [408, 429, 500, 502, 503, 504].includes(error.status));
          if (!retryable || attempt >= retries) {
            if (!requireOk && error.code === HttpErrorCode.HttpStatus && response) break;
            throw error;
          }
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, options.retryDelay ?? 1000);
            cancelWait = () => { clearTimeout(timer); reject(abortError()); };
          });
          cancelWait = undefined;
        }
      }
      if (cancelled || options.signal?.aborted) throw abortError();
      if (!response) throw new GameHttpError(HttpErrorCode.Unknown, 'Missing HTTP response', options.url);
      const completedResponse = response;
      const value = await consume(completedResponse);
      finished = true;
      notify(() => options.onSuccess?.(completedResponse));
      return value;
    } catch (original) {
      const error = original instanceof GameHttpError ? original :
        new GameHttpError(HttpErrorCode.Unknown, original instanceof Error ? original.message : String(original),
          options.url, response?.status, original);
      finished = true;
      notify(() => options.onError?.(error));
      throw error;
    } finally {
      finished = true;
      cancelWait = undefined;
      options.signal?.removeEventListener('abort', abort);
      notify(options.onComplete);
    }
  })();
  return Object.assign(promise, { abort });
}

function request(options: HttpOptions | string): HttpTask<HttpResponse> {
  return run(typeof options === 'string' ? { url: options } : { ...options }, async response => response);
}

function json<T>(options: HttpOptions): HttpTask<T> {
  return run(options, async response => {
    try { return await response.json<T>(); }
    catch (error) {
      throw new GameHttpError(HttpErrorCode.ParseError, 'Invalid JSON response', options.url, response.status, error);
    }
  }, true);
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
    return json<T>({ ...options, url, method: 'GET' });
  },
  postJson<T = unknown>(url: string, data: unknown, options?: Omit<RequestOptions, 'body'>) {
    const headers = { ...options?.headers };
    if (!Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    let body: string | undefined;
    try { body = JSON.stringify(data); }
    catch (error) {
      return run<T>({ ...options, url }, async () => { throw error; }, true,
        new GameHttpError(HttpErrorCode.InvalidOptions, 'Could not serialize request JSON', url, 0, error));
    }
    return json<T>({ ...options, url, method: 'POST', headers, body });
  },
  download(url: string, name: string, options?: Omit<RequestOptions, 'body'>): HttpTask<HttpResponse> {
    return run({ ...options, url, method: 'GET' }, async response => {
      try { await GameFiles.write(name, response.body); }
      catch (error) {
        throw new GameHttpError(HttpErrorCode.FileWriteError, `Could not save ${name}`, url, response.status, error);
      }
      return response;
    }, true);
  },
};
