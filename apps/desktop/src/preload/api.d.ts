import type { HaotsApi } from '../shared/types';

declare global {
  interface Window {
    haots: HaotsApi;
  }
}

export {};
