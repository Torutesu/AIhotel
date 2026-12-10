import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Exercise the exact ExcelJS -> Archiver -> archiver-utils dependency edge.
const req = createRequire(import.meta.url)
const excel = createRequire(req.resolve('exceljs'))
const archive = createRequire(excel.resolve('archiver'))
const utils = archive('archiver-utils') as { file: { expand(options: object, patterns: string[]): string[] } }

describe('ExcelJS archive glob compatibility (CLIENT-Q10)', () => {
  it('keeps exclusions effective in brace-containing roots and supports negative patterns', () => {
    const parent = mkdtempSync(join(tmpdir(), 'archive-regression-'))
    const cwd = join(parent, 'root{7,8}')
    mkdirSync(cwd)
    writeFileSync(join(cwd, 'keep.txt'), 'public fixture')
    writeFileSync(join(cwd, 'skip.log'), 'excluded fixture')
    try {
      expect(utils.file.expand({ cwd, root: cwd, ignore: ['/skip.log'] }, ['*'])).toEqual(['keep.txt'])
      expect(utils.file.expand({ cwd }, ['*', '!*.log'])).toEqual(['keep.txt'])
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
})
