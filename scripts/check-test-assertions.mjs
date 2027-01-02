import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'

// Check only obvious false positives. Mocks and helper-based assertions are
// legitimate, and their coverage still needs to be checked against behavior.
export function checkTestAssertions(file, text) {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const issues = []
  const report = (node, why) => {
    const { line } = src.getLineAndCharacterOfPosition(node.getStart(src))
    issues.push(file + ':' + (line + 1) + ' ' + why)
  }
  const literal = x => ts.isLiteralExpression(x) || x.kind === ts.SyntaxKind.TrueKeyword ||
    x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.NullKeyword
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText(src)
      const [a, b] = node.arguments
      if (/^(?:t\.)?assert\.(?:rejects|doesNotReject)$/.test(call) && ts.isExpressionStatement(node.parent))
        report(node, '异步断言需要 await 或 return')
      if (a && /^(?:t\.)?assert(?:\.ok)?$/.test(call)) {
        if (a.kind === ts.SyntaxKind.TrueKeyword ||
          (ts.isBinaryExpression(a) && (
            (a.operatorToken.kind === ts.SyntaxKind.BarBarToken && a.right.kind === ts.SyntaxKind.TrueKeyword) ||
            (ts.isPropertyAccessExpression(a.left) && a.left.name.text === 'length' &&
              a.operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken && a.right.getText(src) === '0')
          ))) report(node, '请验证实际结果，避免恒真的条件')
      }
      if (a && b && /^(?:t\.)?assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)$/.test(call)) {
        if ((literal(a) && literal(b)) || (ts.isIdentifier(a) && ts.isIdentifier(b) && a.text === b.text))
          report(node, '请将真实结果与独立的预期值比较')
      }
      if (/^(?:t\.)?(?:test|it)$/.test(call)) {
        const fn = node.arguments.at(-1)
        if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body)) {
          for (const stmt of fn.body.statements) {
            if (!ts.isIfStatement(stmt) || stmt.elseStatement) continue
            const then = stmt.thenStatement
            const branch = ts.isBlock(then) && then.statements.length === 1 ? then.statements[0] : then
            if (ts.isReturnStatement(branch) && !branch.expression)
              report(stmt, '前置条件不满足时请断言失败，缺少可选环境时显式 t.skip 并说明原因')
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(src)
  return issues
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = fileURLToPath(new URL('../test/', import.meta.url))
  const files = readdirSync(dir, { recursive: true }).filter(name => /\.[cm]?[jt]sx?$/.test(name))
  const issues = files.flatMap(name => {
    const file = join(dir, name)
    return checkTestAssertions(relative(process.cwd(), file), readFileSync(file, 'utf8'))
  })
  if (issues.length) {
    console.error(issues.join('\n'))
    process.exitCode = 1
  } else console.log('[test] 已检查 ' + files.length + ' 个文件中的断言和静默提前退出')
}
