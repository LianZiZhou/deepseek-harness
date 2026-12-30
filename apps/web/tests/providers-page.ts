/** Drives the sidebar's Providers page for the scenarios that assert the shipped Chinese copy. */

import type { Locator, Page } from 'playwright'
import { revealNavigationDrawer } from './support.ts'

/** Selector of the Providers page, for accessibility captures. */
export const PROVIDERS_PAGE = 'section[aria-label="供应商"]'

/**
 * Open the Providers page from the sidebar and wait for its list.
 * @param page - browser page with the mounted sidebar.
 * @returns the Providers page.
 */
export async function openProviders(page: Page): Promise<Locator> {
  await revealNavigationDrawer(page, 'zh')
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '供应商', exact: true }).click()
  const providers = page.locator(PROVIDERS_PAGE)
  // The page offers adding a provider once its first read has answered.
  await providers.locator('button:enabled').getByText('添加', { exact: true }).waitFor({ timeout: 15_000 })
  return providers
}

/**
 * Find a provider's row in the list by the name it is shown under.
 * @param providers - the Providers page.
 * @param name - the shown name.
 * @returns the row.
 */
export function providerRow(providers: Locator, name: string): Locator {
  return providers.getByRole('listitem').filter({ has: providers.page().getByText(name, { exact: true }) })
}

/**
 * Open a listed provider's own page.
 * @param providers - the Providers page, showing its list.
 * @param name - the shown name.
 */
export async function openProvider(providers: Locator, name: string): Promise<void> {
  await providerRow(providers, name).getByRole('button').click()
  await providers.getByRole('heading', { level: 1, name, exact: true }).waitFor()
}

/**
 * Return from a provider's page, or from the page of providers to add, to the list.
 * @param providers - the Providers page.
 */
export async function openProviderList(providers: Locator): Promise<void> {
  await providers.getByRole('button', { name: '供应商', exact: true }).click()
  await providers.getByRole('button', { name: '添加', exact: true }).waitFor()
}

/**
 * Open the page of a provider that an adapter ships, by its route ID.
 * @param providers - the Providers page, showing its list.
 * @param provider - the route ID.
 */
export async function openShippedProvider(providers: Locator, provider: string): Promise<void> {
  await providers.getByRole('button', { name: '添加', exact: true }).click()
  await providers.getByRole('searchbox', { name: '搜索供应商' }).fill(provider)
  await providers.getByRole('listitem').getByRole('button').first().click()
  await providers.getByRole('button', { name: '更多操作' }).waitFor()
}

/**
 * Wait until the shown provider holds no unsaved changes. The save button is
 * renamed while it saves, so only the bar's count of changes marks the end.
 * @param providers - the Providers page, showing a provider that is being saved.
 */
export async function waitForSaved(providers: Locator): Promise<void> {
  await providers.getByText(/^\d+ 项修改未保存$/).waitFor({ state: 'detached', timeout: 15_000 })
}

/**
 * Save the changes of the shown provider and wait until the page holds none.
 * @param providers - the Providers page, showing a provider with unsaved changes.
 */
export async function saveProvider(providers: Locator): Promise<void> {
  await providers.getByRole('button', { name: '保存', exact: true }).click()
  await waitForSaved(providers)
}
