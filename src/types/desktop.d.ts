import type { DetectedBrowser } from '../core/types';

export interface MultiGridDesktopBridge {
  isElectron: true;
  platform: string;
  appVersion: string;
  scanInstalledBrowsers: () => Promise<{
    hostPlatform: string;
    scannedAt: string;
    browsers: DetectedBrowser[];
  }>;
  pickBrowserExe: () => Promise<{
    name: string;
    exePath: string;
    version: string;
    engine: 'chromium' | 'gecko';
    cdp: boolean;
  } | null>;
  launchSlotBrowser: (payload: {
    slotId: number;
    exePath: string;
    profileDir: string;
    url: string;
    cdpPort: number;
    left?: number;
    top?: number;
    width?: number;
    height?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  launchAllBrowsers: (
    items: Array<{
      slotId: number;
      exePath: string;
      profileDir: string;
      url: string;
      cdpPort: number;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
    }>
  ) => Promise<{ ok: boolean; launched: number; error?: string }>;
}

declare global {
  interface Window {
    multiGridDesktop?: MultiGridDesktopBridge;
  }

  namespace React {
    namespace JSX {
      interface IntrinsicElements {
        webview: React.DetailedHTMLProps<
          React.HTMLAttributes<HTMLElement> & {
            src?: string;
            partition?: string;
            allowpopups?: string;
            preload?: string;
            useragent?: string;
          },
          HTMLElement
        >;
      }
    }
  }
}

export {};
