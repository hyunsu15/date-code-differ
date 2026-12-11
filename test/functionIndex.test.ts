import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFileDiff } from '../src/lib/diffEngine.ts'
import { compareFunctions, extractFunctions } from '../src/lib/functionIndex.ts'
import { DEFAULT_OPTIONS } from '../src/lib/normalize.ts'

const names = (path: string, text: string): string[] => extractFunctions(path, text).map((d) => d.name)

/* ---------------- C (Pro*C) ---------------- */

test('C — 본문이 붙은 정의만 잡고, 위에 미리 적은 선언(원형)은 뺀다', () => {
  const src = [
    'static int chk_qty(long qty);', // 선언
    'int ord_create(ORD_REQ *req, ORD_RES *res);', // 선언
    '',
    'static int chk_qty(long qty)',
    '{',
    '    if (qty <= 0) return -1;',
    '    return 0;',
    '}',
    '',
    'int ord_create(ORD_REQ *req, ORD_RES *res) {',
    '    return chk_qty(req->qty);',
    '}',
  ].join('\n')
  assert.deepEqual(extractFunctions('ord/ord_create.pc', src), [
    { name: 'chk_qty', line: 4, endLine: 8 },
    { name: 'ord_create', line: 10, endLine: 12 },
  ])
})

test('C — 헤더의 원형뿐인 파일은 비어 있다', () => {
  const src = '#ifndef ORD_H\n#define ORD_H\nint ord_create(ORD_REQ *req, ORD_RES *res);\nextern int g_cnt;\n#endif\n'
  assert.deepEqual(names('ord/ord_common.h', src), [])
})

test('C — 주석 · 문자열 · 전처리 줄 속의 함수 모양에는 걸리지 않는다', () => {
  const src = [
    '/* int fake_block(void) { } */',
    '// int fake_line(void) { }',
    '#define MAX(a, b) { (a) > (b) ? (a) : (b) }',
    'static const char *msg = "int fake_str(void) {";',
    'int real(void)',
    '{',
    '    char c = \'{\';',
    '    if (c) { return 1; }',
    '    return 0;',
    '}',
  ].join('\n')
  assert.deepEqual(extractFunctions('a/a.pc', src), [{ name: 'real', line: 5, endLine: 10 }])
})

test('C — 함수 안의 블록 · 구조체 · 초기화 중괄호는 함수가 아니다', () => {
  const src = [
    'typedef struct { int a; } REC;',
    'struct ord { int qty; };',
    'static int tbl[] = { 1, 2, 3 };',
    'int run(void)',
    '{',
    '    while (1) { if (x) { break; } }',
    '    for (i = 0; i < 3; i++) { }',
    '    EXEC SQL SELECT NVL(A, 0) INTO :a FROM T WHERE B = \'{\';',
    '    return 0;',
    '}',
  ].join('\n')
  assert.deepEqual(names('a/a.pc', src), ['run'])
})

test('C — 반환형이 윗줄에 있어도, K&R 형식이어도 잡는다', () => {
  const src = [
    'static int',
    'split_line(char *s)',
    '{',
    '    return 0;',
    '}',
    'int knr(a, b)',
    '    int a;',
    '    char *b;',
    '{',
    '    return a;',
    '}',
  ].join('\n')
  assert.deepEqual(extractFunctions('a/a.pc', src), [
    { name: 'split_line', line: 2, endLine: 5 },
    { name: 'knr', line: 6, endLine: 11 },
  ])
})

test('C — #ifdef 갈래로 같은 이름이 두 번 나오면 처음 것만', () => {
  const src = ['#ifdef X', 'int f(int a) { return a; }', '#else', 'int f(long a) { return 0; }', '#endif'].join('\n')
  assert.deepEqual(extractFunctions('a/a.pc', src), [{ name: 'f', line: 2, endLine: 2 }])
})

test('모르는 확장자 · 빈 본문은 비어 있다', () => {
  assert.deepEqual(names('a/readme.txt', 'int f(void) { }'), [])
  assert.deepEqual(names('a/a.pc', ''), [])
})

/* ---------------- PL/SQL ---------------- */

test('PL/SQL — 패키지 본문의 FUNCTION · PROCEDURE 정의를 잡는다', () => {
  const src = [
    'CREATE OR REPLACE PACKAGE BODY PKG_PAY AS',
    '    FUNCTION get_total(',
    '        p_acct IN VARCHAR2',
    '    ) RETURN NUMBER IS',
    '    BEGIN RETURN 0; END;',
    '    procedure Cancel_Pay(p_no IN VARCHAR2 DEFAULT \'A;B\') AS',
    '    BEGIN NULL; END;',
    'END PKG_PAY;',
  ].join('\n')
  assert.deepEqual(extractFunctions('pay/pay.pkb', src), [
    { name: 'get_total', line: 2, endLine: 5 },
    { name: 'Cancel_Pay', line: 6, endLine: 8 },
  ])
})

test('PL/SQL — 스펙의 선언(`;` 로 끝남) · 주석 · DROP 은 뺀다', () => {
  const src = [
    'CREATE OR REPLACE PACKAGE PKG_PAY AS',
    '    FUNCTION get_total(p_acct IN VARCHAR2) RETURN NUMBER;',
    '    PROCEDURE cancel_pay(p_no IN VARCHAR2);',
    '    -- FUNCTION fake_line RETURN NUMBER IS',
    '    /* PROCEDURE fake_block IS */',
    'END PKG_PAY;',
    'DROP PROCEDURE old_proc;',
  ].join('\n')
  assert.deepEqual(names('pay/pay.pks', src), [])
})

test('PL/SQL — 스키마가 붙은 단독 프로시저 · 따옴표 이름', () => {
  const src = 'CREATE OR REPLACE PROCEDURE scott."Do_It" (p IN NUMBER) IS\nBEGIN NULL; END;\n/'
  assert.deepEqual(names('x/do_it.sql', src), ['scott.Do_It'])
})

/* ---------------- 좌우 합치기 ---------------- */

function compare(left: string | null, right: string | null) {
  const rows = buildFileDiff(left ?? '', right ?? '').rows
  return compareFunctions('a/a.pc', left, right, rows)
}

test('좌우 합치기 — 추가 · 삭제 · 변경 · 동일을 함수 범위 안의 바뀐 줄로 가린다', () => {
  const left = [
    'int keep(void)', '{', '    return 1;', '}',
    'int edit(void)', '{', '    return 1;', '}',
    'int gone(void)', '{', '    return 1;', '}',
  ].join('\n')
  const right = [
    'int keep(void)', '{', '    return 1;', '}',
    'int edit(void)', '{', '    return 2;', '}',
    'int born(void)', '{', '    return 1;', '}',
  ].join('\n')
  assert.deepEqual(compare(left, right), [
    { name: 'keep', status: 'same', leftLine: 1, rightLine: 1 },
    { name: 'edit', status: 'modified', leftLine: 5, rightLine: 5 },
    // 같은 자리면 왼쪽(지워진 것)이 먼저
    { name: 'gone', status: 'removed', leftLine: 9, rightLine: null },
    { name: 'born', status: 'added', leftLine: null, rightLine: 9 },
  ])
})

test('좌우 합치기 — 한쪽에만 있는 파일은 그쪽 함수가 모두 추가(삭제)다', () => {
  const text = 'int f(void) { return 0; }\nint g(void) { return 1; }'
  assert.deepEqual(
    compare(null, text).map((f) => `${f.name}:${f.status}`),
    ['f:added', 'g:added']
  )
  assert.deepEqual(
    compare(text, null).map((f) => `${f.name}:${f.status}`),
    ['f:removed', 'g:removed']
  )
})

test('좌우 합치기 — 무시 옵션으로 걸러진 변경(공백)은 함수를 변경으로 만들지 않는다', () => {
  const left = 'int f(void)\n{\n    return 0;\n}'
  const right = 'int f(void)\n{\n        return 0;\n}'
  const rows = buildFileDiff(left, right, { ...DEFAULT_OPTIONS, ignoreWhitespace: true }).rows
  assert.equal(compareFunctions('a/a.pc', left, right, rows)[0].status, 'same')
})
