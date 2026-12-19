import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

const TARGET_BASE_URL = 'http://127.0.0.1:5099';
const TARGET_CONTROL_URL = `${TARGET_BASE_URL}/__control`;

async function fetchSignupOtp(request: APIRequestContext, email: string): Promise<string> {
  const response = await request.get(
    `${TARGET_BASE_URL}/__otp?to=${encodeURIComponent(email)}`,
  );
  expect(response.ok(), 'fetching the captured signup verification code').toBeTruthy();
  const body = (await response.json()) as { otp?: string };
  expect(body.otp, 'captured signup verification code').toMatch(/^\d{6}$/);
  return body.otp!;
}

async function setTargetMode(request: APIRequestContext, mode: 'ok' | 'fail' | 'slow') {
  const response = await request.post(TARGET_CONTROL_URL, { data: { mode } });
  expect(response.ok(), `setting target mode to ${mode}`).toBeTruthy();
}

function sidebarLink(page: Page, name: string): Locator {
  return page.getByRole('complementary').getByRole('link', { name, exact: true });
}

async function clickCheckNow(
  page: Page,
  expectedBadge: 'Operational' | 'Down',
): Promise<void> {
  await page.getByRole('button', { name: 'Check now', exact: true }).click();
  await expect(page.getByText(expectedBadge, { exact: true }).first()).toBeVisible();
}

test.describe('CloudPulse end-to-end', () => {
  test('register, monitor a live endpoint, handle incidents, review history and analytics, verify skipped email alerts, then sign back in', async ({
    page,
    request,
  }) => {
    const unique = Date.now();
    const email = `e2e.${unique}@example.com`;
    const password = 'CloudPulse123!';
    const serviceName = 'E2E Health Target';
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // --- Signed-out visitor is redirected to login and bad credentials are rejected ---
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in to CloudPulse' })).toBeVisible();

    await page.getByLabel('Email address').fill('nobody@example.com');
    await page.getByLabel('Password', { exact: true }).fill('WrongPassword1');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Invalid email or password' })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);

    // --- Register a fresh account ---
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(
      page.getByRole('heading', { name: 'Create your CloudPulse account' }),
    ).toBeVisible();

    await page.getByLabel('Full name').fill('E2E Operator');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();

    // The account is not created until the emailed OTP is verified.
    await expect(
      page.getByRole('heading', { name: 'Verify your email address' }),
    ).toBeVisible();
    const otp = await fetchSignupOtp(request, email);
    await page.getByLabel('Verification code').fill(otp);
    await page.getByRole('button', { name: 'Verify and create account' }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await expect(page.getByText('No services monitored yet')).toBeVisible();
    expect(pageErrors, 'no uncaught browser errors after OTP verification').toEqual([]);

    // --- Add a monitored service pointing at the local controllable target ---
    await sidebarLink(page, 'Services').click();
    await expect(page).toHaveURL(/\/services$/);
    await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();

    await page.getByRole('button', { name: 'Add service' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add a service' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Service name').fill(serviceName);
    await dialog.getByLabel('Endpoint URL').fill('http://127.0.0.1:5099/health');
    await dialog.getByRole('button', { name: 'Add service' }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole('link', { name: serviceName, exact: true })).toBeVisible();
    await page.getByRole('link', { name: serviceName, exact: true }).click();
    await expect(page).toHaveURL(/\/services\/[a-f0-9]{24}$/);
    await expect(page.getByRole('heading', { name: serviceName })).toBeVisible();

    // --- Healthy target: manual check reports operational ---
    await clickCheckNow(page, 'Operational');
    await expect(page.getByText(`${serviceName} is operational`).first()).toBeVisible();
    await expect(page.getByText('An incident is currently active for this service.')).toHaveCount(0);

    // --- Failing target: manual check goes down and opens an incident ---
    await setTargetMode(request, 'fail');
    await clickCheckNow(page, 'Down');
    await expect(page.getByText(`${serviceName} is down`).first()).toBeVisible();
    await expect(
      page.getByText('An incident is currently active for this service.'),
    ).toBeVisible();

    // --- Incidents: acknowledge, then resolve manually ---
    await sidebarLink(page, 'Incidents').click();
    await expect(page).toHaveURL(/\/incidents$/);
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible();

    const incidentItems = page.locator('main li').filter({ hasText: serviceName });
    await expect(incidentItems).toHaveCount(1);
    const firstIncident = incidentItems.first();
    await expect(firstIncident.getByText('Open', { exact: true })).toBeVisible();

    await firstIncident.getByRole('button', { name: 'Acknowledge', exact: true }).click();
    await expect(page.getByText('Incident acknowledged').first()).toBeVisible();
    await expect(firstIncident.getByText('Acknowledged', { exact: true })).toBeVisible();
    await expect(firstIncident.getByRole('button', { name: 'Acknowledge' })).toHaveCount(0);

    await firstIncident.getByRole('button', { name: 'Resolve', exact: true }).click();
    const resolveDialog = page.getByRole('alertdialog', { name: 'Resolve this incident?' });
    await expect(resolveDialog).toBeVisible();
    await resolveDialog.getByRole('button', { name: 'Resolve incident' }).click();
    await expect(page.getByText('Incident resolved').first()).toBeVisible();
    await expect(firstIncident.getByText('Resolved', { exact: true })).toBeVisible();
    await expect(firstIncident.getByRole('button', { name: 'Resolve', exact: true })).toHaveCount(0);

    // --- Recovery auto-resolves a new incident; another failure opens a fresh one ---
    await setTargetMode(request, 'ok');
    await firstIncident.getByRole('link', { name: serviceName, exact: true }).click();
    await expect(page.getByRole('heading', { name: serviceName })).toBeVisible();
    await clickCheckNow(page, 'Operational');
    await expect(page.getByText('An incident is currently active for this service.')).toHaveCount(0);

    await setTargetMode(request, 'fail');
    await clickCheckNow(page, 'Down');
    await expect(
      page.getByText('An incident is currently active for this service.'),
    ).toBeVisible();

    await setTargetMode(request, 'ok');
    await clickCheckNow(page, 'Operational');
    await expect(page.getByText('An incident is currently active for this service.')).toHaveCount(0);

    await sidebarLink(page, 'Incidents').click();
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible();
    await expect(incidentItems).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      await expect(incidentItems.nth(index).getByText('Resolved', { exact: true })).toBeVisible();
    }

    // Filtering to open incidents shows the filtered empty state.
    const statusFilter = page.getByRole('group', { name: 'Filter by incident status' });
    await statusFilter.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByText('No incidents match these filters')).toBeVisible();
    await statusFilter.getByRole('button', { name: 'All', exact: true }).click();
    await expect(incidentItems).toHaveCount(2);

    // --- Monitoring history lists the recorded checks ---
    await sidebarLink(page, 'History').click();
    await expect(page).toHaveURL(/\/history$/);
    await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();
    await expect(page.getByText(/Showing \d+–\d+ of \d+ checks/)).toBeVisible();
    await expect(page.locator('tbody').getByRole('link', { name: serviceName }).first()).toBeVisible();
    await expect(page.locator('tbody').getByText('Down', { exact: true }).first()).toBeVisible();
    await expect(page.locator('tbody').getByText('Up', { exact: true }).first()).toBeVisible();

    // --- Analytics are aggregated from real recorded checks ---
    await sidebarLink(page, 'Analytics').click();
    await expect(page).toHaveURL(/\/analytics$/);
    await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
    const analyticsRow = page.locator('tr').filter({ hasText: serviceName }).first();
    await expect(analyticsRow).toBeVisible();
    await expect(analyticsRow).toContainText('%');

    // --- Alert settings: honest "Not configured" state and skipped test email ---
    await sidebarLink(page, 'Alert settings').click();
    await expect(page).toHaveURL(/\/settings\/alerts$/);
    await expect(page.getByRole('heading', { name: 'Alert settings' })).toBeVisible();
    await expect(page.getByText('Not configured', { exact: true })).toBeVisible();
    await expect(page.getByText('Provider: none')).toBeVisible();

    await page.getByRole('button', { name: 'Send test email' }).click();
    await expect(page.getByText('Test alert recorded as skipped').first()).toBeVisible();
    const skippedRow = page.getByRole('row').filter({ hasText: email }).filter({ hasText: 'Skipped' });
    await expect(skippedRow.first()).toBeVisible();
    await expect(skippedRow.first()).toContainText('Test');
    await expect(skippedRow.first()).toContainText('AGENTMAIL_API_KEY is missing');

    // --- Sign out, then protected routes redirect to login ---
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in to CloudPulse' })).toBeVisible();

    await page.goto('/services');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in to CloudPulse' })).toBeVisible();

    // --- Sign back in and return to the originally requested page ---
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/services$/);
    await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();
    await expect(page.getByRole('link', { name: serviceName, exact: true })).toBeVisible();

    // Session survives a reload, and an expired access cookie is refreshed transparently.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();
    await page.context().clearCookies({ name: 'cp_access' });
    await page.reload();
    await expect(page).toHaveURL(/\/services$/);
    await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();
    await expect(page.getByRole('link', { name: serviceName, exact: true })).toBeVisible();

    // --- Unknown authenticated routes render the 404 page with a way back ---
    await page.goto('/this-route-does-not-exist');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to workspace' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('unauthenticated deep links never render protected content', async ({ page }) => {
    for (const path of ['/incidents', '/analytics', '/settings/alerts', '/services']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('heading', { name: 'Sign in to CloudPulse' })).toBeVisible();
    }
  });
});
