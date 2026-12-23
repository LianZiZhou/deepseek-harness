/** Walk a rendered viewer page back to an earlier part of the transcript. */
import { act, fireEvent, screen } from '@testing-library/react'

/**
 * Press the load-earlier control until the page shows a text. The first page and each earlier one hold a
 * bounded number of turns, so a distant turn takes several presses. The control is gone while a page
 * loads and once the transcript has no earlier turns.
 * @param name - accessible name of the control.
 * @param text - page text that ends the walk.
 */
export async function loadEarlierUntil(name: string, text: string): Promise<void> {
  while (!document.body.textContent.includes(text)) {
    const control = await screen.findByRole('button', { name }, { timeout: 15_000 })
    await act(async () => { fireEvent.click(control) })
  }
}
