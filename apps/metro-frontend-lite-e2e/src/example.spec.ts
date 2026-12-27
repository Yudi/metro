import { test, expect, type Locator } from '@playwright/test';

test('renders the Lite navigation page at the root', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/sp$/);

  await expect(
    page.getByRole('heading', { name: 'Transporte Metropolitano' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'São Paulo' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Painel' })).toBeVisible();
});

const searchActivations = [
  { name: 'click', activate: (button: Locator) => button.click() },
  { name: 'Enter', activate: (button: Locator) => button.press('Enter') },
  { name: 'Space', activate: (button: Locator) => button.press('Space') },
];

for (const activation of searchActivations) {
  test(`searches for a bus stop and opens its detail view using ${activation.name}`, async ({
    page,
  }) => {
    await page.route('**/graphql', async (route) => {
      const request = route.request().postDataJSON() as { query?: string };
      const query = request.query ?? '';

      if (query.includes('LiteSpecialRailServices')) {
        await route.fulfill({
          json: { data: { railSpecialServices: [] } },
        });
        return;
      }

      if (query.includes('LiteSearch')) {
        await route.fulfill({
          json: {
            data: {
              search: [
                {
                  __typename: 'SearchBusStop',
                  id: 'stop-1',
                  type: 'busStop',
                  stop_id: 'stop-1',
                  stop_name: 'Terminal Central',
                  stop_lat: -23.55,
                  stop_lon: -46.63,
                  routes: [
                    {
                      id: 'route-100',
                      route_id: 'route-100',
                      route_short_name: '100',
                      route_long_name: 'Terminal Central - Centro',
                      route_type: 3,
                      route_color: '0055aa',
                      route_text_color: 'ffffff',
                    },
                  ],
                },
              ],
            },
          },
        });
        return;
      }

      await route.fulfill({ json: { data: {} } });
    });

    await page.goto('/sp/proxima-chegada');
    const searchButton = page.getByRole('button', {
      name: 'Buscar',
      exact: true,
    });
    await expect(searchButton).toBeDisabled();
    await page.locator('input[type="search"]').fill('Terminal');
    await expect(searchButton).toBeEnabled();
    await activation.activate(searchButton);
    await expect(
      page.locator('.stop-name').filter({ hasText: 'Terminal Central' }),
    ).toBeVisible();

    const back = page.getByRole('button', { name: 'Voltar', exact: true });
    await expect(back).toBeEnabled();
    await expect(page.getByText('1 linha', { exact: true })).toBeVisible();

    await page
      .locator('lite-card')
      .filter({ hasText: 'Terminal Central' })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Terminal Central', level: 2 }),
    ).toBeVisible();
    await back.focus();
    await expect(back).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.stop-name')).toBeVisible();
  });
}

test('keeps the clear button separate from the loading indicator on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/graphql', async (route) => {
    if (route.request().postData()?.includes('LiteSearch')) {
      await pending;
    }
    await route.fulfill({ json: { data: { search: [] } } });
  });
  await page.goto('/sp/proxima-chegada');
  const input = page.getByRole('searchbox');
  await input.fill('Terminal Central');
  await input.press('Enter');
  try {
    const spinner = page.locator('.lite-input-spinner');
    const clear = page.getByRole('button', { name: 'Limpar' });
    await expect(spinner).toBeVisible();
    const right = await spinner.evaluate((el) => el.getBoundingClientRect().right);
    const left = await clear.evaluate((el) => el.getBoundingClientRect().left);
    expect(right).toBeLessThan(left);
    await clear.click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  } finally {
    release();
  }
});
