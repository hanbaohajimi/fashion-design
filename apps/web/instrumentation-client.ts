import * as Sentry from "@sentry/nextjs";

import { installRandomUUID } from "./src/browser-uuid";
import { initializeAnalytics } from "./src/observability/analytics";
import { installSlowApiMonitoring } from "./src/observability/slow-api-monitor";
import { webSentryOptions } from "./sentry.config";

installRandomUUID(globalThis.crypto);
Sentry.init(webSentryOptions("browser"));
installSlowApiMonitoring();
initializeAnalytics();

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
