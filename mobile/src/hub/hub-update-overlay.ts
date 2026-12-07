const SETUP_ROUTES = new Set(['/', '/mobile-onboarding', '/pair', '/pair-confirm', '/pair-scan'])

/**
 * A session opened from a notification skips the home screen, where Hub updates normally live.
 * Keep setup and the home screen uncluttered, but surface an available APK over every working route.
 */
export function shouldOverlayHubUpdate(pathname: string): boolean {
  return !SETUP_ROUTES.has(pathname)
}
