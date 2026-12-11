import type { SantanaApi } from '../shared/types';

declare global {
  interface Window {
    santana: SantanaApi;
  }
}

export {};
