import type { ComponentType } from 'react';
import { createBrowserRouter, Navigate, Outlet, type RouteObject } from 'react-router-dom';
import { RootLayout } from './RootLayout';
import { Shell } from './app/_components/Shell';
import ErrorBoundary from './app/error';
import NotFound from './app/not-found';
import { Loading } from './app/_components/ui';

/**
 * Route table: one place that lists every screen, replacing Next's folder-based routing.
 * Each page is loaded the first time it is opened, so the first screen downloads less code.
 */
const page = (load: () => Promise<{ default: ComponentType }>): Pick<RouteObject, 'lazy'> => ({
  lazy: async () => ({ Component: (await load()).default }),
});

/** The logged-in screens share one layout: the navigation Shell (sidebar, bottom bar, login check). */
function AppLayout() {
  return (
    <Shell>
      <Outlet />
    </Shell>
  );
}

export const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <ErrorBoundary />,
    // Shown while the first screen's code is still downloading (pages load on demand).
    hydrateFallbackElement: <Loading />,
    children: [
      // Home page: go straight to the dashboard.
      { index: true, element: <Navigate to="/dashboard" replace /> },

      // Public screens
      { path: 'login', ...page(() => import('./app/login/page')) },
      { path: 'forgot', ...page(() => import('./app/forgot/page')) },
      { path: 'reset', ...page(() => import('./app/reset/page')) },
      { path: 'join', ...page(() => import('./app/join/page')) },
      // Public legal pages (Meta's app settings need both addresses to open without a login).
      { path: 'privacy', ...page(() => import('./app/privacy/page')) },
      { path: 'data-deletion', ...page(() => import('./app/data-deletion/page')) },

      // Logged-in screens
      {
        element: <AppLayout />,
        children: [
          { path: 'dashboard', ...page(() => import('./app/(app)/dashboard/page')) },
          { path: 'expenses', ...page(() => import('./app/(app)/expenses/page')) },
          { path: 'expenses/new', ...page(() => import('./app/(app)/expenses/new/page')) },
          { path: 'expenses/scan', ...page(() => import('./app/(app)/expenses/scan/page')) },
          { path: 'expenses/:id', ...page(() => import('./app/(app)/expenses/[id]/page')) },
          { path: 'expenses/:id/confirm', ...page(() => import('./app/(app)/expenses/[id]/confirm/page')) },
          { path: 'expenses/:id/edit', ...page(() => import('./app/(app)/expenses/[id]/edit/page')) },
          { path: 'approvals', ...page(() => import('./app/(app)/approvals/page')) },
          { path: 'reimbursements', ...page(() => import('./app/(app)/reimbursements/page')) },
          { path: 'policies', ...page(() => import('./app/(app)/policies/page')) },
          { path: 'accounts', ...page(() => import('./app/(app)/accounts/page')) },
          { path: 'employees', ...page(() => import('./app/(app)/employees/page')) },
          { path: 'settings', ...page(() => import('./app/(app)/settings/page')) },
          // Development and authorised demos only: the page itself says so when the server has the simulator off.
          { path: 'test-chat', ...page(() => import('./app/(app)/test-chat/page')) },
        ],
      },

      // Anything else
      { path: '*', element: <NotFound /> },
    ],
  },
]);
