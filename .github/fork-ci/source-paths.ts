/** Resolve workspace package imports to source files through the `paths` of `tsconfig.base.json`. */

/** The `compilerOptions.paths` map; every value names one path that starts with `./`. */
export type Paths = Record<string, string[]>

/**
 * @param paths - path map to read.
 * @param isFile - whether a repository-relative path names a file.
 * @returns a function from an import specifier to its repository-relative source file, if it has one.
 */
export function sourcePaths(paths: Paths, isFile: (path: string) => boolean): (specifier: string) => string | undefined {
  // TypeScript prefers the pattern with the longest text before the `*`.
  const patterns = Object.entries(paths).filter(([key]) => key.includes('*')).map(([key, [target]]) => {
    const [prefix, suffix] = key.split('*') as [string, string]
    return { prefix, suffix, target: target! }
  }).sort((a, b) => b.prefix.length - a.prefix.length)

  return (specifier) => {
    let path = paths[specifier]?.[0]
    if (path === undefined) {
      const pattern = patterns.find(({ prefix, suffix }) => specifier.length > prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix))
      path = pattern?.target.replace('*', specifier.slice(pattern.prefix.length, specifier.length - pattern.suffix.length))
    }
    const base = path?.slice(2)
    return base && ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(suffix => base + suffix).find(isFile)
  }
}
