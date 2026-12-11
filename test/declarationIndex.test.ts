import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareDeclarations, extractDeclarations } from '../src/lib/declarationIndex.ts'

/**
 * 함수 정의 밖의 매크로 · 함수 선언 · 타입 — 헤더가 바뀌었을 때 보고서가 "무엇이" 를 말하게 한다.
 */

const brief = (path: string, text: string): string[] =>
  extractDeclarations(path, text).map((d) => `${d.kind}:${d.name}`)

const where = (path: string, text: string) =>
  extractDeclarations(path, text).map(({ kind, name, line, endLine }) => ({ kind, name, line, endLine }))

/* ---------------- C ---------------- */

test('C 헤더 — 매크로 · 타입 · 함수 선언을 잡고 인클루드 가드는 뺀다', () => {
  const src = [
    '#ifndef _ORD_COMMON_H_',
    '#define _ORD_COMMON_H_',
    '#define ERR_QTY_UNIT   -27',
    '#  define MAX_ORD_QTY  1000000',
    'typedef struct {',
    '    long ord_qty;',
    '} ORD_REQ;',
    'struct ord_hist { int seq; };',
    'typedef int (*ORD_CB)(ORD_REQ *req);',
    'typedef unsigned long ULONG;',
    'int ord_create(ORD_REQ *req, ORD_RES *res);',
    'extern int g_cnt;',
    '#endif',
  ].join('\n')
  assert.deepEqual(brief('ord/ord_common.h', src), [
    'macro:ERR_QTY_UNIT',
    'macro:MAX_ORD_QTY',
    'type:ORD_REQ',
    'type:ord_hist',
    'type:ORD_CB',
    'type:ULONG',
    'prototype:ord_create',
  ])
})

test('C — 줄 끝 \\ 로 이어진 매크로는 마지막 줄까지 한 선언', () => {
  const src = '#define CHK(x) \\\n    do { if (x) return -1; } \\\n    while (0)\nint a;'
  assert.deepEqual(where('a.h', src), [{ kind: 'macro', name: 'CHK', line: 1, endLine: 3 }])
})

test('C — 같은 파일에 정의가 있는 함수의 선언은 뺀다 (함수 목록이 말한다)', () => {
  const src = 'static int chk(long q);\nint ext_only(void);\nstatic int chk(long q)\n{\n    return 0;\n}'
  assert.deepEqual(brief('a.pc', src), ['prototype:ext_only'])
})

test('C — 주석 · 문자열 · 함수 본문 안 · EXEC SQL 은 선언이 아니다', () => {
  const src = [
    '/* #define FAKE 1 */',
    '// int fake_proto(void);',
    'EXEC SQL INCLUDE SQLCA;',
    'EXEC SQL WHENEVER SQLERROR DO sql_error();',
    'static const char *msg = "int fake_str(void);";',
    'int run(void)',
    '{',
    '    int local(void);',
    '    typedef int INNER;',
    '    return 0;',
    '}',
  ].join('\n')
  assert.deepEqual(brief('a.pc', src), [])
})

/* ---------------- PL/SQL ---------------- */

test('PL/SQL 스펙 — 본문 없는 FUNCTION · PROCEDURE 선언을 잡는다', () => {
  const src = [
    'CREATE OR REPLACE PACKAGE pay_pg AS',
    '  FUNCTION get_total(p_dt IN VARCHAR2)',
    '    RETURN NUMBER;',
    '  PROCEDURE do_close;',
    '  -- FUNCTION fake RETURN NUMBER;',
    'END pay_pg;',
  ].join('\n')
  assert.deepEqual(where('pay/pay_pg.pks', src), [
    { kind: 'prototype', name: 'get_total', line: 2, endLine: 3 },
    { kind: 'prototype', name: 'do_close', line: 4, endLine: 4 },
  ])
})

test('PL/SQL 본문 — 정의는 선언이 아니다', () => {
  const src = 'CREATE OR REPLACE PACKAGE BODY p AS\n  FUNCTION f RETURN NUMBER IS BEGIN RETURN 1; END;\nEND p;'
  assert.deepEqual(brief('p.pkb', src), [])
})

test('모르는 확장자 · 빈 본문은 빈 목록', () => {
  assert.deepEqual(extractDeclarations('a.txt', '#define A 1'), [])
  assert.deepEqual(extractDeclarations('a.h', ''), [])
})

/* ---------------- 좌우 합치기 ---------------- */

const compare = (left: string | null, right: string | null, path = 'ord/ord_common.h') =>
  compareDeclarations(path, left, right)

test('좌우 합치기 — 바뀐 것만, 파일 안 위치 순으로', () => {
  const left = ['#define KEEP 1', '#define EDIT 1', '#define GONE 1', 'typedef struct {', '    int a;', '} REC;'].join('\n')
  const right = ['#define KEEP 1', '#define EDIT 2', '#define BORN 1', 'typedef struct {', '    long a;', '} REC;'].join('\n')
  assert.deepEqual(compare(left, right), [
    { kind: 'macro', name: 'EDIT', status: 'modified' },
    { kind: 'macro', name: 'GONE', status: 'removed' },
    { kind: 'macro', name: 'BORN', status: 'added' },
    { kind: 'type', name: 'REC', status: 'modified' },
  ])
})

test('좌우 합치기 — 같은 이름이라도 종류가 다르면 따로 본다', () => {
  assert.deepEqual(compare('#define ORD 1', 'typedef int ORD;'), [
    { kind: 'macro', name: 'ORD', status: 'removed' },
    { kind: 'type', name: 'ORD', status: 'added' },
  ])
})

test('좌우 합치기 — 새로 생긴 헤더는 전부 추가, 내용이 같으면 빈 목록', () => {
  const text = '#define A 1\nint f(void);'
  assert.deepEqual(
    compare(null, text).map((d) => `${d.name}:${d.status}`),
    ['A:added', 'f:added']
  )
  assert.deepEqual(compare(text, text), [])
})

test('좌우 합치기 — 공백 · 줄바꿈 · 주석만 다른 선언은 그대로다', () => {
  const left = '#define A 1\nint f(int a, int b);'
  const right = '#define A    1 /* 기본값 */\nint f(int a,\n      int b);'
  assert.deepEqual(compare(left, right, 'a.h'), [])
})

test('좌우 합치기 — 구조체 사이에 새 구조체를 끼워도 옆 구조체는 그대로다', () => {
  const block = (name: string, field: string) => ['typedef struct {', `    ${field};`, `} ${name};`, '']
  const left = [...block('A', 'int a'), ...block('C', 'int c')].join('\n')
  const right = [...block('A', 'int a'), ...block('B', 'int b'), ...block('C', 'int c')].join('\n')
  assert.deepEqual(compare(left, right), [{ kind: 'type', name: 'B', status: 'added' }])
})

test('PL/SQL — 대소문자만 다른 선언은 그대로다', () => {
  const left = 'PACKAGE p AS\n  FUNCTION f RETURN NUMBER;\nEND;'
  const right = 'PACKAGE p AS\n  function f return number;\nEND;'
  assert.deepEqual(compare(left, right, 'p.pks'), [])
})

test('좌우 합치기 — 줄이 밀리기만 한 선언은 그대로다', () => {
  const left = '#define A 1\nint f(void);'
  const right = '/* 머리말 */\n\n#define A 1\nint f(void);'
  assert.deepEqual(compare(left, right, 'a.h'), [])
})
