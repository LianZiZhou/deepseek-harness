/** The two halves of an entry's page: its settings, and what they produce beside them. */
import { useId, useState, type ReactNode } from 'react'
import { SegmentedControl } from '../SegmentedControl.tsx'
import css from './PageColumns.module.css'

/** Props of {@link PageColumns}. */
export interface PageColumnsProps {
  /** Labels of the control that chooses the half to show where the page is too narrow for both. */
  readonly labels: { readonly choice: string; readonly settings: string; readonly result: string }
  /** The settings, in the order they show. */
  readonly settings: ReactNode
  /** The save bar while there are staged edits; it stays with either half. */
  readonly saveBar?: ReactNode
  /**
   * What the settings produce. It stays in view beside longer settings and scrolls on its own. A heading that repeats
   * `labels.result` takes `display: var(--dsh-page-result-title-display, block)`, which hides it while one half shows.
   */
  readonly result: ReactNode
}

/**
 * Render the halves side by side in a container at least 800px wide, and one at a time in a narrower one.
 * @param props - the two halves, the save bar, and the labels of the choice between the halves.
 * @returns the choice and the columns.
 */
export function PageColumns({ labels, settings, saveBar, result }: PageColumnsProps): ReactNode {
  const [half, setHalf] = useState<'settings' | 'result'>('settings')
  const id = useId()
  return (
    <>
      <SegmentedControl id={id} kind="radio" className={css.choice} label={labels.choice} value={half} onChange={setHalf}
        options={[{ value: 'settings', label: labels.settings }, { value: 'result', label: labels.result }]} />
      <div className={css.columns} data-half={half}>
        <div className={css.settings}>
          <div className={css.fields}>{settings}</div>
          {saveBar}
        </div>
        <div className={css.result}>{result}</div>
      </div>
    </>
  )
}
