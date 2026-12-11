import { test } from 'node:test'
import assert from 'node:assert/strict'
import { functionTarget, matchFile } from '../src/lib/fileSearch.ts'
import type { ComparedFunction } from '../src/types.ts'

const fn = (name: string, over: Partial<ComparedFunction> = {}): ComparedFunction => ({
  name,
  status: 'same',
  leftLine: 1,
  rightLine: 1,
  ...over,
})

const file = { path: 'ord/ord_create.pc', functions: [fn('chk_ord_qty'), fn('chk_ord_prc'), fn('ord_create')] }

test('검색어가 비어 있으면 늘 맞고 함수는 달지 않는다', () => {
  assert.deepEqual(matchFile(file, ''), [])
  assert.deepEqual(matchFile(file, '   '), [])
})

test('경로가 맞으면 함수명은 달지 않는다 — 함수명에도 들어 있어도', () => {
  assert.deepEqual(matchFile(file, 'ord_create'), [])
  assert.deepEqual(matchFile(file, 'ORD/'), [])
})

test('경로는 안 맞고 함수명이 맞으면 걸린 함수만 (대소문자 무시)', () => {
  assert.deepEqual(
    matchFile(file, ' CHK_ord ')?.map((f) => f.name),
    ['chk_ord_qty', 'chk_ord_prc']
  )
})

test('둘 다 안 맞으면 null', () => {
  assert.equal(matchFile(file, 'settle'), null)
})

test('이동할 줄 — 오른쪽에 있으면 오른쪽, 지워진 함수면 왼쪽', () => {
  assert.deepEqual(functionTarget(fn('a', { leftLine: 3, rightLine: 7 })), { side: 'b', line: 7 })
  assert.deepEqual(functionTarget(fn('a', { leftLine: 3, rightLine: null })), { side: 'a', line: 3 })
  assert.equal(functionTarget(fn('a', { leftLine: null, rightLine: null })), null)
})
