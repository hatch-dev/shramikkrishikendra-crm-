import { createRootRouteWithContext, createRoute, createRouter, lazyRouteComponent, Outlet, redirect } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import { lazy, Suspense, type ComponentType } from 'react';
import { authReady, auth, P } from '@/lib/auth';
import { AppShell } from '@/components/layout/AppShell';
import { RequirePermission, NotFoundPage } from '@/components/layout/Guards';
import { queryClient } from '@/lib/queries';

const anySearch = (s: Record<string, unknown>) => s;

const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFoundPage,
});

// ── Account screens outside the sidebar ──
const publicOnly = async () => {
  await authReady();
  if (auth.get().status === 'authenticated') throw redirect({ to: '/' });
};
const login = createRoute({ getParentRoute: () => root, path: '/login', validateSearch: anySearch, beforeLoad: publicOnly, component: lazyRouteComponent(() => import('@/features/auth/LoginPage'), 'LoginPage') });
const forgot = createRoute({ getParentRoute: () => root, path: '/forgot-password', component: lazyRouteComponent(() => import('@/features/auth/ForgotPasswordPage'), 'ForgotPasswordPage') });
const reset = createRoute({ getParentRoute: () => root, path: '/reset-password', validateSearch: anySearch, component: lazyRouteComponent(() => import('@/features/auth/ResetPasswordPage'), 'ResetPasswordPage') });

// ── Signed-in application ──
const app = createRoute({
  getParentRoute: () => root,
  id: 'app',
  beforeLoad: async ({ location }) => {
    await authReady();
    if (auth.get().status !== 'authenticated') {
      throw redirect({ to: '/login', search: { redirect: location.href } });
    }
  },
  component: AppShell,
});

function page<const TPath extends string>(path: TPath, loader: () => Promise<Record<string, unknown>>, name: string, perm: string) {
  // React.lazy + an explicit Suspense boundary, so the permission check wraps the lazily loaded page.
  const Lazy = lazy(() => loader().then((m) => ({ default: m[name] as ComponentType })));
  return createRoute({
    getParentRoute: () => app,
    path,
    validateSearch: anySearch,
    component: () => (
      <RequirePermission perm={perm}>
        <Suspense fallback={<PageLoading />}>
          <Lazy />
        </Suspense>
      </RequirePermission>
    ),
  });
}

function PageLoading() {
  return (
    <div aria-busy="true" aria-label="Loading page" className="flex flex-col gap-4">
      <div className="skeleton h-8 w-56" />
      <div className="skeleton h-4 w-96 max-w-full" />
      <div className="skeleton mt-2 h-64 w-full" />
    </div>
  );
}

const dashboard = () => import('@/features/dashboard/DashboardPage');
const customers = () => import('@/features/customers/CustomersPage');
const customerForm = () => import('@/features/customers/CustomerFormPage');
const customerProfile = () => import('@/features/customers/CustomerProfilePage');
const duplicates = () => import('@/features/customers/DuplicatesPage');
const orders = () => import('@/features/orders/OrdersPage');
const products = () => import('@/features/products/ProductsPage');
const segmentBuilder = () => import('@/features/segments/SegmentBuilderPage');
const seasonal = () => import('@/features/segments/SeasonalPage');
const lists = () => import('@/features/lists/ListsPage');
const listDetail = () => import('@/features/lists/ListDetailPage');
const campaigns = () => import('@/features/campaigns/CampaignsPage');
const campaignWizard = () => import('@/features/campaigns/CampaignWizardPage');
const campaignApproval = () => import('@/features/campaigns/CampaignApprovalPage');
const campaignResults = () => import('@/features/campaigns/CampaignResultsPage');
const templates = () => import('@/features/campaigns/TemplatesCompliancePage');
const reports = () => import('@/features/reports/ReportsPage');
const importExport = () => import('@/features/import-export/ImportExportPage');
const importWizard = () => import('@/features/import-export/ImportWizardPage');
const users = () => import('@/features/users/UsersPage');
const audit = () => import('@/features/users/AuditLogPage');
const settings = () => import('@/features/settings/SettingsPage');
const account = () => import('@/features/account/AccountPage');

const routeTree = root.addChildren([
  login,
  forgot,
  reset,
  app.addChildren([
    page('/', dashboard, 'DashboardPage', P.DASHBOARD_VIEW),
    page('/customers', customers, 'CustomersPage', P.CUSTOMERS_VIEW),
    page('/customers/new', customerForm, 'CustomerFormPage', P.CUSTOMERS_EDIT),
    page('/customers/duplicates', duplicates, 'DuplicatesPage', P.CUSTOMERS_MERGE),
    page('/customers/$customerId', customerProfile, 'CustomerProfilePage', P.CUSTOMERS_VIEW),
    page('/customers/$customerId/edit', customerForm, 'CustomerFormPage', P.CUSTOMERS_EDIT),
    page('/orders', orders, 'OrdersPage', P.ORDERS_VIEW),
    page('/products', products, 'ProductsPage', P.PRODUCTS_VIEW),
    page('/segments', segmentBuilder, 'SegmentBuilderPage', P.CUSTOMERS_VIEW),
    page('/segments/seasonal', seasonal, 'SeasonalPage', P.CUSTOMERS_VIEW),
    page('/segments/$segmentId', segmentBuilder, 'SegmentBuilderPage', P.CUSTOMERS_VIEW),
    page('/lists', lists, 'ListsPage', P.CUSTOMERS_VIEW),
    page('/lists/$listId', listDetail, 'ListDetailPage', P.CUSTOMERS_VIEW),
    page('/campaigns', campaigns, 'CampaignsPage', P.CAMPAIGNS_PREPARE),
    page('/campaigns/new', campaignWizard, 'CampaignWizardPage', P.CAMPAIGNS_PREPARE),
    page('/campaigns/approvals', campaignApproval, 'CampaignApprovalPage', P.CAMPAIGNS_APPROVE),
    page('/campaigns/templates', templates, 'TemplatesCompliancePage', P.CAMPAIGNS_PREPARE),
    page('/campaigns/$campaignId', campaignResults, 'CampaignResultsPage', P.CAMPAIGNS_PREPARE),
    page('/campaigns/$campaignId/edit', campaignWizard, 'CampaignWizardPage', P.CAMPAIGNS_PREPARE),
    page('/reports', reports, 'ReportsPage', P.REPORTS_VIEW),
    page('/import-export', importExport, 'ImportExportPage', P.IMPORT_RUN),
    page('/import-export/import/new', importWizard, 'ImportWizardPage', P.IMPORT_RUN),
    page('/import-export/import/$importId', importWizard, 'ImportWizardPage', P.IMPORT_RUN),
    page('/users', users, 'UsersPage', P.USERS_MANAGE),
    page('/users/audit', audit, 'AuditLogPage', P.AUDIT_VIEW),
    page('/settings', settings, 'SettingsPage', P.SETTINGS_MANAGE),
    page('/account', account, 'AccountPage', P.DASHBOARD_VIEW),
  ]),
]);

export const router = createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent', scrollRestoration: true });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
