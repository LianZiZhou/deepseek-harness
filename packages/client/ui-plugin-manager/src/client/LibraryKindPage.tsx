/** The Library's own rail pages: the Skills and the MCP servers of the `capabilityLibrary` Remote. */
import { useEffect, type ReactNode } from 'react'
import { IconHubOutlineRegular, IconSkillOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { LibraryDetail } from './LibraryDetail.tsx'
import type { LibraryKindPageFace } from './library-pages.ts'

/** Props of {@link LibraryKindPage}: the rail share, the library dictionary, and one kind's face. */
export type LibraryKindPageProps = PropsRuntime<'library.page'>
  & PropsLocale<'capabilityLibrary'>
  & InjectFace<LibraryKindPageFace>

/**
 * Render one part of a kind's rail page.
 * @param props - the asked part, the dictionary, and the kind's face.
 * @returns the rail glyph, the number of listed items, or the page.
 */
export function LibraryKindPage(props: LibraryKindPageProps): ReactNode {
  switch (props.view) {
    case 'icon': return props.kind === 'skill' ? <IconSkillOutlineRegular size={16} /> : <IconHubOutlineRegular size={16} />
    case 'count': return <KindCount {...props} />
    case 'page': return <LibraryDetail {...props} />
    default: return assertNever(props.view)
  }
}

/** The number of listed items of one kind, which reads the listing on first display. */
function KindCount({ ensure, kind, useLibrary }: LibraryKindPageProps): ReactNode {
  useEffect(() => { ensure() }, [ensure])
  return useLibrary(state => state.status === 'ready' ? state.items.filter(item => item.kind === kind).length : null)
}
