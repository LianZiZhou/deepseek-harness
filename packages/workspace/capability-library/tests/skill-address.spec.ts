import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSkillAddress, repositoryName } from '../src/skill-address.ts'

const git = (url: string, rest: object = {}) => ({ kind: 'git', url, pick: [], ...rest })

describe('Skill addresses', () => {
  it.each([
    ['anthropics/skills', git('https://github.com/anthropics/skills')],
    ['anthropics/skills.git', git('https://github.com/anthropics/skills')],
    ['anthropics/skills#v1.2', git('https://github.com/anthropics/skills', { ref: 'v1.2' })],
    ['anthropics/skills/document-skills/pdf', git('https://github.com/anthropics/skills', { path: 'document-skills/pdf' })],
    ['anthropics/skills@pdf', git('https://github.com/anthropics/skills', { pick: ['pdf'] })],
    ['github.com/anthropics/skills', git('https://github.com/anthropics/skills')],
    ['https://github.com/anthropics/skills/tree/main/skills/pdf', git('https://github.com/anthropics/skills', { ref: 'main', path: 'skills/pdf' })],
    ['https://github.com/anthropics/skills/blob/main/skills/pdf/SKILL.md', git('https://github.com/anthropics/skills', { ref: 'main', path: 'skills/pdf' })],
    ['https://gitlab.com/group/sub/repo/-/tree/dev/skills', git('https://gitlab.com/group/sub/repo', { ref: 'dev', path: 'skills' })],
    ['https://gitlab.com/group/sub/repo', git('https://gitlab.com/group/sub/repo')],
    ['https://codeberg.org/me/repo/src/branch/main/a', git('https://codeberg.org/me/repo', { ref: 'main', path: 'a' })],
    ['https://git.example.com/me/repo.git', git('https://git.example.com/me/repo.git')],
    ['git@github.com:me/repo.git', git('git@github.com:me/repo.git')],
    ['ssh://git@git.example.com:2222/me/repo.git', git('ssh://git@git.example.com:2222/me/repo.git')],
    ['https://www.skills.sh/anthropics/skills/pdf', git('https://github.com/anthropics/skills', { pick: ['pdf'] })],
    ['npx skills add anthropics/skills --skill pdf docx -g -y', git('https://github.com/anthropics/skills', { pick: ['pdf', 'docx'] })],
    ['npx -y skills@latest add https://github.com/me/repo -a claude-code --skill "one"', git('https://github.com/me/repo', { pick: ['one'] })],
    ['~/my-skills', { kind: 'directory', path: join(homedir(), 'my-skills'), pick: [] }],
  ])('reads %s', (text, expected) => {
    expect(parseSkillAddress(text)).toEqual(expected)
  })

  it.each([
    ['', 'empty'], ['--upload-pack=touch', 'unsupported'], ['ext::sh -c touch', 'unsupported'], ['just words here', 'unsupported'],
    ['a', 'unsupported'], ['ftp://example.com/a/b', 'unsupported'], ['me/../etc', 'unsupported'], ['me/repo#-x', 'unsupported'],
    ['https://user:secret@github.com/me/repo', 'credentials'],
  ])('refuses %j', (text, problem) => {
    expect(() => parseSkillAddress(text)).toThrow(expect.objectContaining({ problem }))
  })

  it('names a remote the same for every protocol', () => {
    for (const url of ['https://github.com/me/repo', 'https://www.github.com/me/repo.git', 'git@github.com:me/repo.git', 'ssh://git@github.com/me/repo']) {
      expect(repositoryName(url)).toBe('github.com/me/repo')
    }
    expect(repositoryName('/srv/repo.git')).toBeUndefined()
    expect(repositoryName('file:///srv/repo.git')).toBeUndefined()
  })
})
