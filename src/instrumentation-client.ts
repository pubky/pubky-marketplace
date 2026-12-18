import * as Sentry from '@sentry/nextjs';
import { installTranslatorDomGuard } from '@/libs/dom/translator-dom-guard';
import { getSentryInitBase, shouldEnableSentry } from '@/libs/observability/sentry';
import { shouldEnableSentryReplay } from '@/libs/observability/sentry-replay';
import {
  getSentryReplaysOnErrorSampleRate,
  getSentryReplaysSessionSampleRate,
  readClientConfig,
  RUNTIME_CONFIG_WINDOW_KEY,
} from '@/libs/runtime-config/runtime-config';
import { consumeFragmentSessionExport } from '@/libs/vibe-session/fragment';

// Strip `#s=` before any client routing or network that depends on auth.
// Always, including when consumer mode is off — never leave a session export in the URL.
consumeFragmentSessionExport();

// Before React hydrates: a page translator rewriting React-owned text nodes otherwise crashes the route.
installTranslatorDomGuard();

// Safe to read runtime config here: ContainerRoot emits `window.__PUBKY_CONFIG__` as a raw
// inline <script> at the top of <body>, which the browser executes during HTML parsing —
// before this module (bundled into the main app chunks) evaluates. If the config is missing,
// shouldEnableSentry() would swallow the resolution error and silently disable client Sentry,
// so make the broken injection contract loud instead.
if (window[RUNTIME_CONFIG_WINDOW_KEY] === undefined) {
  let fallbackDescription = 'could not be resolved';
  try {
    fallbackDescription = `${readClientConfig().deployEnv} defaults`;
  } catch {
    // readClientConfig already throws the actionable runtime-config error in required environments.
  }

  console.error(
    `window.${RUNTIME_CONFIG_WINDOW_KEY} was not injected before client init — runtime-config injection is broken; ALL client runtime config (network URLs, moderation, analytics, ...) resolves to ${fallbackDescription} and client Sentry stays disabled.`,
  );
}

if (shouldEnableSentry()) {
  const replayEnabled = shouldEnableSentryReplay();
  Sentry.init({
    ...getSentryInitBase(),
    replaysSessionSampleRate: replayEnabled ? getSentryReplaysSessionSampleRate() : 0,
    replaysOnErrorSampleRate: replayEnabled ? getSentryReplaysOnErrorSampleRate() : 0,
    ...(replayEnabled
      ? {
          integrations: [
            Sentry.replayIntegration({
              maskAllText: true,
              blockAllMedia: true,
              maskAllInputs: true,
              networkCaptureBodies: false,
            }),
          ],
        }
      : {}),
  });
}

/**
 * Next.js framework convention export — discovered by name from this module.
 *
 * Next.js's App Router instrumentation invokes `onRouterTransitionStart` on every client-side
 * route transition; Sentry's `captureRouterTransitionStart` wires that signal into tracing so
 * navigation transactions stitch with the originating click/back-forward event. There is no
 * static import of this symbol in the codebase by design — it's a framework hook.
 *
 * See: https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation-client
 */
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
