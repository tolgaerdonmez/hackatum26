import Parser from 'tree-sitter';
import TS from 'tree-sitter-typescript';
import type { Collector } from './common.js';

/** Stands for a path part whose value is unknown statically (`{id}` on the server, `${expr}` on the client). */
const ANY = '\u0000';

/** A server endpoint: HTTP method ("ANY" when unrestricted) and path segments, with ANY for `{param}`. */
export interface Endpoint {
    method: string;
    segments: string[];
    line: number;
}

/** An HttpClient-style call in a client file, with the URL reduced to segments (ANY marks unknown parts). */
export interface ClientCall {
    from: string;
    line: number;
    method: string;
    segments: string[];
}

const MAPPINGS: Record<string, string> = {
    RequestMapping: 'ANY', GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH',
};

function annotationsOf(decl: Parser.SyntaxNode): Parser.SyntaxNode[] {
    const mods = decl.namedChildren.find((c) => c.type === 'modifiers');
    return mods ? mods.namedChildren.filter((c) => c.type === 'annotation' || c.type === 'marker_annotation') : [];
}

/** Value of a Java string expression: literals and `+` concatenations, with ANY for every non-literal operand. */
function javaString(node: Parser.SyntaxNode): string {
    if (node.type === 'string_literal') return node.text.startsWith('"""') ? ANY : node.text.slice(1, -1);
    if (node.type === 'binary_expression' && node.child(1)?.type === '+') return javaString(node.child(0)!) + javaString(node.child(2)!);
    if (node.type === 'parenthesized_expression' && node.namedChildCount === 1) return javaString(node.namedChild(0)!);
    return ANY;
}

/** Paths and method of a Spring mapping annotation; undefined if it is not one, "opaque" if its paths are unknown. */
function mapping(ann: Parser.SyntaxNode): { method: string; paths: string[] } | 'opaque' | undefined {
    const name = ann.childForFieldName('name')?.text ?? '';
    let method = MAPPINGS[name.slice(name.lastIndexOf('.') + 1)];
    if (!method) return undefined;
    const args = ann.childForFieldName('arguments');
    if (!args) return { method, paths: [''] };
    const values: Parser.SyntaxNode[] = [];
    for (const arg of args.namedChildren) {
        if (arg.type === 'element_value_pair') {
            const key = arg.childForFieldName('key')?.text;
            const value = arg.childForFieldName('value');
            if (!value) continue;
            if (key === 'value' || key === 'path') values.push(value);
            else if (key === 'method' && method === 'ANY') {
                const m = value.text.match(/\b(GET|POST|PUT|DELETE|PATCH)\b/g);
                if (m && m.length === 1) method = m[0];
            }
        } else values.push(arg);
    }
    if (!values.length) return { method, paths: [''] };
    const paths: string[] = [];
    for (const v of values) {
        const items = v.type === 'element_value_array_initializer' ? v.namedChildren : [v];
        for (const item of items) {
            const s = javaString(item);
            // A path that is only a constant reference (`@GetMapping(SOME_PATH)`) carries no usable information.
            if (s.split(ANY).join('').replace(/\//g, '') === '' && s.includes(ANY)) continue;
            paths.push(s);
        }
    }
    return paths.length ? { method, paths } : 'opaque';
}

function serverSegments(p: string): string[] {
    return p.split('/').filter(Boolean).map((s) => (s.startsWith('{') || s.includes('*') || s.includes(ANY) ? ANY : s));
}

/** Endpoints declared by a top-level Spring controller class (class-level @RequestMapping + method mappings). */
export function javaEndpoints(cls: Parser.SyntaxNode): Endpoint[] {
    if (cls.type !== 'class_declaration') return [];
    let bases = [''];
    for (const a of annotationsOf(cls)) {
        const m = mapping(a);
        // An unknown class-level prefix would make every method path wrong: skip the controller.
        if (m === 'opaque') return [];
        if (m) bases = m.paths;
    }
    const body = cls.childForFieldName('body');
    if (!body) return [];
    const result: Endpoint[] = [];
    for (const member of body.namedChildren) {
        if (member.type !== 'method_declaration') continue;
        for (const a of annotationsOf(member)) {
            const m = mapping(a);
            if (!m || m === 'opaque') continue;
            for (const base of bases)
                for (const p of m.paths) result.push({ method: m.method, segments: serverSegments(`${base}/${p}`), line: member.startPosition.row + 1 });
        }
    }
    return result;
}

const CALL_SOURCE = `(call_expression
        function: (member_expression object: (_) @obj property: (property_identifier) @method)
        arguments: (arguments . (_) @url)) @call
    (variable_declarator name: (identifier) @name value: (_) @value)
    (public_field_definition name: (property_identifier) @name value: (_) @value)`;
// `#any-of?` is avoided on purpose (global-state bug in node tree-sitter 0.21.1); methods are filtered in JS.
const HTTP_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch', 'head']);
const CALL_QUERY = new Parser.Query(TS.typescript, CALL_SOURCE);
const CALL_QUERY_TSX = new Parser.Query(TS.tsx, CALL_SOURCE);

/** Finds HttpClient calls (`<something named *http*>.get(url, ...)`) and reduces their URL argument to segments. */
export function tsHttpCalls(from: string, root: Parser.SyntaxNode, tsx: boolean): ClientCall[] {
    const query = tsx ? CALL_QUERY_TSX : CALL_QUERY;
    const consts = new Map<string, Parser.SyntaxNode | null>();
    const found: { node: Parser.SyntaxNode; method: string; url: Parser.SyntaxNode }[] = [];
    for (const m of query.matches(root)) {
        const cap = (n: string) => m.captures.find((c) => c.name === n)?.node;
        const name = cap('name');
        if (name) {
            // A name bound more than once in the file (different scopes) is ambiguous: treat it as unknown.
            consts.set(name.text, consts.has(name.text) ? null : cap('value')!);
            continue;
        }
        const method = cap('method')!.text;
        if (!HTTP_METHODS.has(method)) continue;
        const obj = cap('obj')!;
        const last = obj.type === 'member_expression' ? obj.childForFieldName('property')?.text : obj.text;
        if (!last || !/http/i.test(last)) continue;
        found.push({ node: cap('call')!, method: method.toUpperCase(), url: cap('url')! });
    }
    const calls: ClientCall[] = [];
    for (const f of found) {
        let url = evalUrl(f.url, consts, 0);
        if (/^[a-z]+:\/\//i.test(url) || url.startsWith('//')) continue;
        const q = url.indexOf('?');
        if (q >= 0) url = url.slice(0, q);
        calls.push({ from, line: f.node.startPosition.row + 1, method: f.method, segments: url.split('/').filter(Boolean) });
    }
    return calls;
}

/** Evaluates a URL expression to a string, with ANY for every part that is not a known string constant. */
function evalUrl(node: Parser.SyntaxNode, consts: Map<string, Parser.SyntaxNode | null>, depth: number): string {
    if (depth > 5) return ANY;
    switch (node.type) {
        case 'string':
            return node.text.slice(1, -1);
        case 'template_string': {
            let s = '';
            for (const c of node.namedChildren) {
                if (c.type === 'string_fragment') s += c.text;
                else if (c.type === 'template_substitution') s += c.namedChild(0) ? evalUrl(c.namedChild(0)!, consts, depth + 1) : ANY;
                else s += ANY;
            }
            return s;
        }
        case 'binary_expression':
            if (node.child(1)?.type !== '+') return ANY;
            return evalUrl(node.child(0)!, consts, depth + 1) + evalUrl(node.child(2)!, consts, depth + 1);
        case 'parenthesized_expression':
            return node.namedChild(0) ? evalUrl(node.namedChild(0)!, consts, depth + 1) : ANY;
        case 'identifier': {
            const v = consts.get(node.text);
            return v ? evalUrl(v, consts, depth + 1) : ANY;
        }
        case 'member_expression': {
            if (node.childForFieldName('object')?.type !== 'this') return ANY;
            const v = consts.get(node.childForFieldName('property')?.text ?? '');
            return v ? evalUrl(v, consts, depth + 1) : ANY;
        }
        default:
            return ANY;
    }
}

const segmentRegex = (seg: string) =>
    new RegExp(`^${seg.split(ANY).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);

/**
 * Links client calls to controller files. A call needs at least two fully literal segments; among the endpoints
 * whose method and segments match, those with the most literal-to-literal segment matches win, and an edge is
 * emitted only when they all live in one file.
 */
export function matchHttp(calls: ClientCall[], servers: { id: string; endpoints: Endpoint[] }[], out: Collector): void {
    const byLength = new Map<number, { id: string; ep: Endpoint }[]>();
    for (const s of servers)
        for (const ep of s.endpoints) (byLength.get(ep.segments.length) ?? byLength.set(ep.segments.length, []).get(ep.segments.length)!).push({ id: s.id, ep });
    for (const call of calls) {
        if (call.segments.filter((s) => !s.includes(ANY)).length < 2) continue;
        const regexes = call.segments.map((s) => (s.includes(ANY) ? segmentRegex(s) : undefined));
        let bestScore = -1;
        let bestFiles = new Set<string>();
        for (const { id, ep } of byLength.get(call.segments.length) ?? []) {
            if (ep.method !== 'ANY' && ep.method !== call.method) continue;
            let score = 0;
            let ok = true;
            for (let i = 0; i < ep.segments.length && ok; i++) {
                const s = ep.segments[i];
                const c = call.segments[i];
                if (s === ANY) continue;
                if (regexes[i]) ok = regexes[i]!.test(s);
                else if (c === s) score++;
                else ok = false;
            }
            if (!ok) continue;
            if (score > bestScore) {
                bestScore = score;
                bestFiles = new Set([id]);
            } else if (score === bestScore) bestFiles.add(id);
        }
        if (bestFiles.size !== 1) continue;
        const [to] = bestFiles;
        out.edge({ from: call.from, to, kind: 'http', line: call.line, spec: call.segments.join('/').split(ANY).join('*') });
    }
}
