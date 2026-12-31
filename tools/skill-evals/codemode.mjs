import { parse } from 'acorn';
import { fullAncestor } from 'acorn-walk';

const OPTIONS = {
  ecmaVersion: 'latest',
  allowAwaitOutsideFunction: true,
  allowReturnOutsideFunction: true,
};
const MAX_DEPTH = 20;
const UNKNOWN = '_';

const isFunction = (node) => /Function/.test(node?.type);
const nameOf = (node) =>
  node?.type === 'MemberExpression' ? nameOf(node.property) : (node?.name ?? node?.value);
const asText = (value) => (typeof value === 'string' ? value : UNKNOWN);

function survey(code) {
  const calls = [];
  const values = [];
  const functions = new Map();
  fullAncestor(parse(code, OPTIONS), (node, _, path) => {
    if (/^(Call|New)Expression$/.test(node.type)) calls.push({ node, outer: path.slice(0, -1) });
    if (node.type === 'FunctionDeclaration') functions.set(node.id.name, node);
    if (node.type !== 'VariableDeclarator') return;
    if (isFunction(node.init)) functions.set(node.id.name, node.init);
    else values.push(node);
  });
  return { calls, values, functions };
}

export function bashCommands(code) {
  const { calls, values, functions } = survey(code);

  function evaluate(node, env, depth = 0) {
    if (!node || depth > MAX_DEPTH) return UNKNOWN;
    const of = (part) => evaluate(part, env, depth + 1);
    if (node.type === 'Literal') return asText(node.value);
    if (node.type === 'TemplateLiteral')
      return node.quasis
        .map(({ value }, i) => (i ? asText(of(node.expressions[i - 1])) : '') + value.cooked)
        .join('');
    if (node.type === 'BinaryExpression' && node.operator === '+')
      return asText(of(node.left)) + asText(of(node.right));
    if (node.type === 'ArrayExpression') return node.elements.map(of);
    if (node.type === 'ObjectExpression')
      return Object.fromEntries(node.properties.map(({ key, value }) => [nameOf(key), of(value)]));
    if (node.type === 'CallExpression' && nameOf(node.callee) === 'join') {
      const list = of(node.callee.object);
      return Array.isArray(list) ? list.map(asText).join(of(node.arguments[0])) : UNKNOWN;
    }
    if (node.type !== 'Identifier') return UNKNOWN;
    if (env.has(node.name)) return env.get(node.name);
    const named = values.filter(({ id }) => id.name === node.name);
    return of((named.findLast(({ end }) => end <= node.start) ?? named[0])?.init);
  }

  const each = (list) => (Array.isArray(list) ? list : [UNKNOWN]);

  function runsOf(fn, path) {
    if (path.includes(fn)) return [];
    const isIt = (node) => node === fn || (node && functions.get(node.name) === fn);
    return calls.flatMap((call) => {
      const { callee, arguments: args } = call.node;
      if (!isIt(callee) && !args.some(isIt)) return [];
      return contexts(call, [...path, fn]).flatMap((env) => {
        const given = isIt(callee)
          ? [args.map((arg) => evaluate(arg, env))]
          : each(evaluate(callee.object, env)).map((value) => [value]);
        return given.map(
          (value) => new Map([...env, ...fn.params.map(({ name }, i) => [name, value[i]])])
        );
      });
    });
  }

  function contexts({ outer }, path = []) {
    const inner = outer.findLastIndex(isFunction);
    let runs = inner < 0 ? [new Map()] : runsOf(outer[inner], path);
    for (const { type, left, right } of outer.slice(inner + 1))
      if (type === 'ForOfStatement')
        runs = runs.flatMap((env) =>
          each(evaluate(right, env)).map((value) =>
            new Map(env).set(left.declarations?.[0].id.name, value)
          )
        );
    return runs;
  }

  const isBash = (callee) =>
    nameOf(callee) === 'bash'
      ? !functions.has(callee.name)
      : values.some(({ id, init }) => id.name === callee.name && nameOf(init) === 'bash');

  return calls
    .filter(({ node }) => isBash(node.callee))
    .flatMap((call) =>
      contexts(call).map((env) => {
        const input = evaluate(call.node.arguments[0], env);
        return asText(typeof input === 'string' ? input : input?.command);
      })
    );
}
