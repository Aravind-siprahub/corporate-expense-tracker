import * as Sentry from '@sentry/react-native';

const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;

if (!__DEV__ && dsn) {
  Sentry.init({
    dsn,
    environment: process.env.EXPO_PUBLIC_RELEASE_ENV ?? 'production',
    sendDefaultPii: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    maxBreadcrumbs: 0,
    beforeSend(event) {
      delete event.user;
      delete event.request;
      delete event.extra;
      delete event.breadcrumbs;
      delete event.message;
      delete event.logentry;
      for (const exception of event.exception?.values ?? []) {
        exception.value = 'Mobile application error';
        for (const frame of exception.stacktrace?.frames ?? []) {
          delete frame.vars;
        }
      }
      return event;
    },
  });
}

export function reportRenderError(error: Error) {
  if (!__DEV__ && dsn) Sentry.captureException(error);
}
