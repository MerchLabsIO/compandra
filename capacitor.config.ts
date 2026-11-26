import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Native iPhone / iPad shell for compandra.
 *
 * Live mode (default): the app opens https://compandra.merch-labs.io inside the native shell, so every
 * Netlify deploy updates the app on every device. No new TestFlight build is needed for web changes.
 * The site is an App-Bound Domain (see ios/App/App/Info.plist), which lets its service worker run in the
 * app, so events opened before still load without a connection.
 *
 * Bundled mode (COMPANDRA_BUNDLED=1 npm run ios): ships the built web app inside the app instead.
 */
const SITE = process.env.COMPANDRA_SITE || 'https://compandra.merch-labs.io';
const bundled = process.env.COMPANDRA_BUNDLED === '1';

const config: CapacitorConfig = {
  appId: 'io.merchlabs.compandra',
  appName: 'compandra.',
  webDir: 'dist',
  backgroundColor: '#FBFAF6',
  ...(bundled ? {} : { server: { url: SITE, errorPath: 'offline.html' } }),
  ios: {
    contentInset: 'never',
    scheme: 'compandra',
    limitsNavigationsToAppBoundDomains: true,
  },
  plugins: {
    SplashScreen: { launchShowDuration: 600, backgroundColor: '#FBFAF6', showSpinner: false },
    StatusBar: { style: 'LIGHT', overlaysWebView: true },
  },
};
export default config;
