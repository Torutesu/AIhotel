import test from 'node:test'
import assert from 'node:assert/strict'
import { tapStructure } from '../src/tap-inspect.mjs'

test('横形式のTAPで見出し候補と合計行だけを報告し、任意文字列や金額を出力しない', () => {
  const result = tapStructure(Buffer.from('経路,16日,17日,合計\r\n架空予約者名,1,2,3\r\n小計,1,2,3\r\n合計,"12,340",2,12342'))
  assert.equal(result.dateDirectionCandidate, '横')
  assert.equal(result.totalRowCandidates, 1)
  assert.equal(result.subtotalRowCandidates, 1)
  assert.equal(result.possiblePii, true)
  assert.doesNotMatch(JSON.stringify(result), /架空|12342|12,340/)
})
test('縦形式・CP932・判定不能を区別する', () => {
  const result = tapStructure(Buffer.from('宿泊日\t室数\n2026/12/16\t2\n2026/12/17\t4\n'))
  assert.equal(result.dateDirectionCandidate, '縦')
  assert.equal(result.delimiter, 'タブ')
  const legacy = tapStructure(Buffer.from([0x8e, 0xba, 0x90, 0x94, 0x2c, 0x31]))
  assert.equal(legacy.encoding, 'shift_jis')
  assert.deepEqual(legacy.recognizedLabels, ['室数'])
  assert.equal(legacy.dateDirectionCandidate, '要確認')
  assert.throws(() => tapStructure(Buffer.from([0, 1])))
})
