import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 反馈渠道规范守卫（对应 UI-SHELL-032 / UI-SHELL-056 / UI-SHELL-065）。
 *
 * 右上角 toast 只承载两类内容：事件通知（EventNotificationBridge）与用户显式操作成功
 * 提示；报错必须走阻塞操作的全局错误弹窗（useErrorDialog / emitErrorDialog）或页面就地
 * 错误态，不得回到右上角 toast。
 *
 * 新 `web/` 的 `useToast()` 仍暴露 `error()` 方法，但它在实现内部把 danger 路由到
 * `emitErrorDialog`（见 `Toast.tsx`），不会渲染 toast；业务代码调用它不构成“报错走 toast”。
 * 因此本守卫扫描的是“是否会绕过错误弹窗、把错误/警告以非成功语义直接送进 toast”的调用：
 *   - `toast.notify({ tone: 'danger' | 'warning' | 'error' ... })`
 *   - `toast.warning(...)`（warning 仅用于事件通知桥）
 *   - `useErrorToast` 残留（旧 API，新 web 已删除）
 *   - `window.alert/confirm/prompt` 等原生阻塞弹窗
 *   - 业务代码直接渲染 toast 视图 / 直接调用 `setToasts`
 * 事件通知桥是唯一允许 `warning` 与 `notify` 的业务文件。
 */
const SRC_ROOT = join(process.cwd(), 'src');

/** 允许直接使用完整 toast API 的基础设施文件（相对 `web/src`）。 */
const INFRASTRUCTURE = [
  /^components\/ui\/Toast\.tsx$/,
  /^components\/ui\/toast\./,
  /^components\/ui\/errorDialog\.tsx$/,
  /^components\/layout\/EventNotificationBridge\.tsx$/,
  /^mocks\//,
  /\.test\.tsx?$/,
  /^test\//,
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = join(directory, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) ? [full] : [];
  });
}

const allFiles = sourceFiles(SRC_ROOT).map((file) => ({
  file,
  path: relative(SRC_ROOT, file).replace(/\\/g, '/'),
}));

/** 业务源码：排除 ui 基础设施、mock 与测试。 */
const businessFiles = allFiles.filter(({ path }) => !INFRASTRUCTURE.some((pattern) => pattern.test(path)));

/** 只有页面、外壳与 hooks 会被计入“业务代码”的调用点（排除纯类型/文案模块）。 */
const businessCode = businessFiles.filter(({ path }) => /^(pages|components|hooks|stores|app|api)\//.test(path));

function stripComments(source: string): string {
  // 只移除整行注释与块注释，避免把文档字符串里提到的 API 名字误判为调用。
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('toast feedback policy', () => {
  it('finds business sources to scan', () => {
    // 防止守卫因路径解析错误而空扫（例如在错误的工作目录下运行）。
    expect(businessCode.length).toBeGreaterThan(80);
    expect(allFiles.length).toBeGreaterThan(150);
  });

  it('has no legacy useErrorToast anywhere in the new app', () => {
    const offenders = allFiles
      .filter(({ path }) => !/\.test\.tsx?$/.test(path))
      .filter(({ file }) => /\buseErrorToast\b/.test(stripComments(readFileSync(file, 'utf8'))))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('never routes errors or warnings through toast in business code', () => {
    const offenders: string[] = [];
    for (const { file, path } of businessCode) {
      const text = stripComments(readFileSync(file, 'utf8'));
      const patterns: { name: string; re: RegExp }[] = [
        { name: 'toast.warning(', re: /\btoast\s*\.\s*warning\s*\(/ },
        { name: 'toast.notify(', re: /\btoast\s*\.\s*notify\s*\(/ },
        { name: "toast.notify tone 'danger'", re: /\btoast\s*\.\s*notify\s*\(\s*\{[^}]*tone\s*:\s*['"](?:danger|error)['"]/ },
        { name: 'useErrorToast', re: /\buseErrorToast\b/ },
      ];
      for (const { name, re } of patterns) {
        if (re.test(text)) offenders.push(`${path}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps useToast itself limited to the pages/shell and the event bridge', () => {
    // 允许业务页通过 useToast 的 success()/error()，但基础设施与纯工具不得私自持有 provider API。
    const offenders = businessFiles
      .filter(({ path }) => !/^(pages|components\/layout|hooks)\//.test(path))
      .filter(({ file }) => /\buseToast\b/.test(stripComments(readFileSync(file, 'utf8'))))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('does not use native blocking dialogs in business code', () => {
    const offenders: string[] = [];
    for (const { file, path } of businessCode) {
      const text = stripComments(readFileSync(file, 'utf8'));
      const re = /\b(?:window\s*\.\s*)?(alert|confirm|prompt)\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        // `confirm(` / `prompt(` 只有在不是对象方法调用（前面是 `.`）时才算原生弹窗。
        const before = text.slice(Math.max(0, m.index - 2), m.index);
        if (before.endsWith('.')) continue;
        offenders.push(`${path}: ${m[1]}()`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('only lets the event notification bridge flag a danger toast as a non-blocking notice', () => {
    // `eventNotice: true` bypasses the danger→error-dialog routing (UI-SHELL-065).
    // It is reserved for backend process-event notices; business code must never
    // use it to turn a blocking-operation error into a toast again.
    const offenders = businessFiles
      .filter(({ file }) => /\beventNotice\b/.test(stripComments(readFileSync(file, 'utf8'))))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('does not import the raw toast context or render toast views outside the ui kit', () => {
    const offenders = businessFiles
      .filter(({ file }) => /ToastContext\b/.test(stripComments(readFileSync(file, 'utf8'))))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });
});
