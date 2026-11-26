import { Capacitor } from '@capacitor/core';

/** True inside the iPhone / iPad app (Capacitor), false in a browser. */
export const isNative = Capacitor.isNativePlatform();

export async function initNative() {
  if (!isNative) return;
  document.documentElement.classList.add('native', `native-${Capacitor.getPlatform()}`);
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    // Light style = dark text, for the light page background.
    await StatusBar.setStyle({ style: Style.Light });
    await StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {});
  } catch { /* optional */ }
  try { const { SplashScreen } = await import('@capacitor/splash-screen'); await SplashScreen.hide(); } catch { /* optional */ }
}
