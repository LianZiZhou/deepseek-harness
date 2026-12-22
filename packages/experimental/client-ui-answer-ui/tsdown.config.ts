import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Rolldown, type UserConfig } from 'tsdown'
import { clientBundle } from '../../client/tsdown.client.ts'

const WORKER = '\0dsh-answer-ui-worker-source'

/** Embed the sandbox Worker as text; the dynamic client factory has no module URL from which to load a file. */
const workerSource = (onLicenses: (banner: string) => void): NonNullable<UserConfig['plugins']> => [{
  name: 'dsh-answer-ui-worker-source',
  resolveId(source) { return source === './worker.ts?raw' ? WORKER : null },
  async load(id) {
    if (id !== WORKER) return null
    const parent = this
    const worker = await Rolldown.rolldown({
      input: join(import.meta.dirname, 'src/client/runtime/worker.ts'), platform: 'browser',
      transform: { define: { 'process.env.NODE_ENV': JSON.stringify('production') } },
      plugins: [{
        name: 'dsh-answer-ui-worker-dependencies',
        async resolveId(source, importer) {
          // The outer build's license analysis must also see imports embedded in Worker text.
          if (importer?.startsWith(join(import.meta.dirname, 'src')) && !source.startsWith('.')) await parent.resolve(source, importer)
          return null
        },
      }],
    })
    try {
      const result = await worker.generate({ format: 'iife', minify: true, codeSplitting: false })
      const chunk = result.output[0]
      if (chunk?.type !== 'chunk') throw new Error('The sandbox Worker did not emit a JavaScript chunk')
      const roots = new Set(Object.keys(chunk.modules).flatMap((path) => {
        const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(path.replaceAll('\\', '/'))
        return match?.[1] === undefined ? [] : [match[1]]
      }))
      const notices = [...roots].sort().map(root => `${root.replace(/^.*\/node_modules\//u, '')}\n\n${readFileSync(join(root, 'LICENSE'), 'utf8').trimEnd()}`)
      onLicenses(['//! Bundled sandbox license notices', ...notices.join('\n\n').split('\n').map(line => `// ${line}`)].join('\n'))
      for (const path of Object.keys(chunk.modules)) this.addWatchFile(path)
      return `export default ${JSON.stringify(chunk.code)};`
    } finally { await worker.close() }
  },
}]

export default (options: Parameters<ReturnType<typeof clientBundle>>[0]): UserConfig[] => {
  let licenses = ''
  const bundle = clientBundle(import.meta.dirname, ['lib/types/index.js'], { clientBanner: () => licenses })
  return bundle(options).map(config => config.name?.endsWith('/client') === true
    ? { ...config, plugins: [config.plugins, workerSource((banner) => { licenses = banner })] } : config)
}
