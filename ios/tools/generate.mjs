#!/usr/bin/env node
// Turns the API contract (packages/contract/src, zod) into Swift:
// ios/Generated/Contract.swift. Plain Node, no dependencies of its own.
//
//   node ios/tools/generate.mjs           write the file
//   node ios/tools/generate.mjs --check   exit 1 when the file on disk is stale
//
// It reads the zod schemas themselves (not the OpenAPI document), because
// they still know what a default, a pipe or a discriminator is. Anything it
// does not know how to turn into Swift stops it with a message that names
// the route or schema: it never guesses and never skips.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const contractDir = join(root, 'packages', 'contract', 'src');
const outFile = join(root, 'ios', 'Generated', 'Contract.swift');

// --- choices that cannot be read from the contract -------------------------

/** Schema ids that would hide a Swift type of the same name. */
const TOP_RENAMES = { Task: 'ServerTask' };

/**
 * Shapes the contract leaves without a name but that a client passes around
 * a lot. Key: the name the rules would give; value: a top-level name. Two
 * keys with the same value become one type; they must be the same shape.
 */
const HOIST = {
  // DeviceInfo + active: the socket's "devices" message and GET /session/devices answer with the same thing.
  'SessionServerMessage.Device': 'ConnectedDevice',
  'ListSessionDevicesResponseItem': 'ConnectedDevice',
  // DeviceInfo + online: the device making the sound.
  'Session.Device': 'OutputDevice',
};

/**
 * The socket's two unions, by their export names in session.ts, and its path under the
 * prefix. The contract names the path in a comment only (a WebSocket is not a route), so
 * it is written here and checked against that comment.
 */
const SOCKET = { file: 'session.ts', client: 'ClientMessage', server: 'ServerMessage', path: '/session/socket' };

/** Names a generated top-level type may not take. */
const FORBIDDEN_TOP = new Set([
  'Task', 'Data', 'Date', 'URL', 'Result', 'Error', 'Type', 'Optional', 'Array', 'Dictionary', 'Set', 'String', 'Int', 'Double',
  'Bool', 'Never', 'Any', 'Self', 'Protocol', 'Character', 'Notification', 'Locale', 'Timer', 'Duration', 'Range', 'Unit', 'ID',
  'View', 'Text', 'Image', 'Color', 'State', 'Binding', 'Font', 'Label', 'List', 'Section', 'Group', 'Button', 'Menu', 'Picker',
  'Toggle', 'Link', 'Form', 'Table', 'Grid', 'Slider', 'Scene', 'App', 'Environment', 'Observable', 'Published',
  'Codable', 'Encodable', 'Decodable', 'Hashable', 'Identifiable', 'Sendable', 'Encoder', 'Decoder', 'CodingKey',
  'JSONValue', 'Timestamp', 'NoValue', 'Route', 'Routes', 'HTTPMethod', 'RouteAccess', 'RouteError', 'OpenStringEnum', 'ContractEncoding',
]);
/** Names a nested type may not take, because the code around it uses them (besides every generated top-level name). */
const FORBIDDEN_NESTED = new Set([
  'String', 'Int', 'Double', 'Bool', 'Data', 'Never', 'Optional', 'Array', 'Dictionary', 'Type', 'Self', 'Protocol', 'Any',
  'Encoder', 'Decoder', 'DecodingError', 'CodingKey', 'CodingKeys', 'RawValue', 'AllCases',
  'JSONValue', 'Timestamp', 'NoValue', 'OpenStringEnum',
]);
const FORBIDDEN_PROPERTIES = new Set(['hashValue', 'hash', 'self', 'init', 'Type', 'rawValue', 'allCases']);
const KEYWORDS = new Set(
  ('associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private ' +
    'precedencegroup protocol public rethrows static struct subscript typealias var break case catch continue default defer do ' +
    'else fallthrough for guard if in repeat return throw switch where while Any as false is nil self Self super throws true try')
    .split(' '),
);

// --- small helpers ---------------------------------------------------------

class GenError extends Error {}
const fail = (where, message) => {
  throw new GenError(`${where}: ${message}`);
};

const upperFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const words = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean);
/** "aac-96" -> "aac96", "unknown_track" -> "unknownTrack", "4w" -> "_4w". */
function camel(value, where) {
  const parts = words(value);
  if (parts.length === 0) fail(where, `cannot make a Swift name from ${JSON.stringify(value)}`);
  const name = lowerFirst(parts[0]) + parts.slice(1).map(upperFirst).join('');
  return /^[0-9]/.test(name) ? `_${name}` : name;
}
const pascal = (value, where) => upperFirst(camel(value, where).replace(/^_/, 'N'));
/** A name as Swift source: keywords in backticks. */
const ident = (name) => (KEYWORDS.has(name) ? `\`${name}\`` : name);
/** "devices" -> "Device", "entries" -> "Entry", "upNext" -> "UpNextItem". */
function singular(name) {
  if (/ies$/.test(name)) return name.replace(/ies$/, 'y');
  if (/sses$/.test(name)) return name.replace(/es$/, '');
  if (/[^su]s$/.test(name)) return name.replace(/s$/, '');
  return `${name}Item`;
}
function swiftString(s) {
  let out = '"';
  for (const ch of String(s)) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\u{${code.toString(16)}}`;
    else out += ch;
  }
  return `${out}"`;
}
const docLines = (text, indent) =>
  text ? String(text).split('\n').map((line) => `${indent}/// ${line}`.trimEnd()) : [];

// --- the contract ----------------------------------------------------------

const def = (s) => s._zod.def;
const meta = (s) => z.globalRegistry.get(s) ?? {};
const isSchema = (v) => Boolean(v && typeof v === 'object' && v._zod?.def);
const isRoute = (v) => Boolean(v && typeof v === 'object' && typeof v.id === 'string' && typeof v.method === 'string' && typeof v.path === 'string' && isSchema(v.response));
const isRouteGroup = (v) => Boolean(v && typeof v === 'object' && !isSchema(v) && Object.values(v).length > 0 && Object.values(v).every(isRoute));

async function loadContract() {
  const index = await import(pathToFileURL(join(contractDir, 'index.ts')).href);
  if (!index.routes || !isRouteGroup(index.routes)) fail('index.ts', 'does not export `routes`');
  if (typeof index.API_PREFIX !== 'string') fail('index.ts', 'does not export API_PREFIX');
  if (!isSchema(index.Timestamp)) fail('common.ts', 'does not export Timestamp');
  const keyOf = new Map(Object.entries(index.routes).map(([key, r]) => [r, key]));
  const files = [];
  const placed = new Set();
  for (const name of readdirSync(contractDir).filter((f) => f.endsWith('.ts') && f !== 'index.ts').sort()) {
    const mod = await import(pathToFileURL(join(contractDir, name)).href);
    const file = { name, schemas: [], routes: [], exports: mod };
    for (const [exportName, value] of Object.entries(mod).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (isSchema(value)) file.schemas.push({ exportName, schema: value });
      else if (isRouteGroup(value)) {
        for (const r of Object.values(value)) {
          const key = keyOf.get(r);
          if (key === undefined) fail(`${name} ${exportName}`, `route "${r.id}" is not in the exported \`routes\``);
          if (placed.has(r)) continue;
          placed.add(r);
          file.routes.push({ key, route: r });
        }
      }
    }
    files.push(file);
  }
  for (const [key, r] of Object.entries(index.routes)) if (!placed.has(r)) fail(`routes.${key}`, `route "${r.id}" is not exported by any contract file`);
  const version = JSON.parse(readFileSync(join(contractDir, '..', 'package.json'), 'utf8')).version;
  return { files, prefix: index.API_PREFIX, timestamp: index.Timestamp, version };
}

// --- reading zod -----------------------------------------------------------

let Timestamp;
const isTimestamp = (s) => def(s) === def(Timestamp); // .describe() makes a copy that shares the definition
const isInt = (s) => (def(s).checks ?? []).some((c) => ['safeint', 'int32', 'uint32'].includes(c._zod?.def?.format)) || ['safeint', 'int32', 'uint32'].includes(def(s).format);

/** Peels optional / nullable / default off a field. */
function unwrap(schema, where) {
  const out = { base: schema, optional: false, nullable: false, hasDefault: false, defaultValue: undefined, doc: undefined };
  for (;;) {
    const s = out.base;
    const m = meta(s);
    const named = Boolean(m.id) || isTimestamp(s);
    if (out.doc === undefined && m.description && !named) out.doc = m.description;
    const d = def(s);
    if (named) break;
    if (d.type === 'optional') out.optional = true;
    else if (d.type === 'nullable') out.nullable = true;
    else if (d.type === 'default' || d.type === 'prefault') {
      if (out.hasDefault) fail(where, 'two defaults on one field');
      out.hasDefault = true;
      out.defaultValue = d.defaultValue;
    } else break;
    out.base = d.innerType;
  }
  return out;
}

/** A string that is the same for two schemas of the same shape. Descriptions and limits do not count. */
const sigs = new WeakMap();
function rawSig(s) {
  let sig = sigs.get(s);
  if (sig !== undefined) return sig;
  const d = def(s);
  const id = meta(s).id;
  if (id) sig = `#${id}`;
  else if (isTimestamp(s)) sig = '#Timestamp';
  else {
    switch (d.type) {
      case 'string': sig = 's'; break;
      case 'number': sig = isInt(s) ? 'i' : 'n'; break;
      case 'boolean': sig = 'b'; break;
      case 'unknown': case 'any': sig = 'j'; break;
      case 'never': sig = '!'; break;
      case 'literal': sig = `l${JSON.stringify(d.values)}`; break;
      case 'enum': sig = `e${JSON.stringify(Object.values(d.entries))}`; break;
      case 'array': sig = `[${rawSig(d.element)}]`; break;
      case 'record': sig = `r<${rawSig(d.keyType)},${rawSig(d.valueType)}>`; break;
      case 'optional': sig = `?${rawSig(d.innerType)}`; break;
      case 'nullable': sig = `~${rawSig(d.innerType)}`; break;
      case 'default': case 'prefault': sig = `=${JSON.stringify(d.defaultValue)}:${rawSig(d.innerType)}`; break;
      case 'object': sig = `{${Object.entries(d.shape).map(([k, v]) => `${JSON.stringify(k)}:${rawSig(v)}`).join(',')}}`; break;
      case 'union': sig = `u(${d.discriminator ?? ''})<${d.options.map(rawSig).join('|')}>`; break;
      case 'pipe': sig = `p(${rawSig(d.in)}>${rawSig(d.out)})`; break;
      default: sig = `x:${d.type}`;
    }
  }
  sigs.set(s, sig);
  return sig;
}

// --- the Swift types, before they are written ------------------------------

const prim = (swift) => ({ k: 'prim', swift });
const STRING = prim('String'), INT = prim('Int'), DOUBLE = prim('Double'), BOOL = prim('Bool');
const TIMESTAMP = prim('Timestamp'), JSON_VALUE = prim('JSONValue'), NEVER = prim('Never'), DATA = prim('Data'), NO_VALUE = prim('NoValue');

/** Every struct, enum and union that will be written. */
const topNodes = [];
const namedNodes = new Map(); // schema id -> node
const namedFile = new Map(); // schema id -> contract file that exports it
// An unnamed shape is one Swift type where the contract uses the very same schema again (a shared const), and where
// two fields of the same name have the same shape (Session.repeat and the body of setRepeat).
const bySchema = new WeakMap();
const bySig = new Map();
const roots = []; // [type, 'in' | 'out']: what routes and the socket send and receive
let currentFile = null;

function newNode(kind, name, owner, where, doc) {
  const node = { kind, name, owner, where, doc, file: owner ? owner.file : currentFile, children: [], modes: new Set(), pipeDir: null };
  if (owner) {
    if (owner.children.some((c) => c.name === name)) {
      const other = `${name}Element`;
      if (owner.children.some((c) => c.name === other)) fail(where, `two different nested types would both be called ${qname(owner)}.${name}`);
      node.name = other;
    }
    owner.children.push(node);
  } else topNodes.push(node);
  node.provisional = qname(node);
  return node;
}
const qname = (node) => (node.owner ? `${qname(node.owner)}.${node.name}` : node.name);

function namedNode(s, id, ctx) {
  const have = namedNodes.get(id);
  if (have) return have;
  const d = def(s);
  if (!['object', 'enum', 'union'].includes(d.type)) fail(`schema ${id}`, `a named schema of zod type "${d.type}" is not handled (only objects, enums and unions are)`);
  const before = currentFile;
  currentFile = namedFile.get(id) ?? currentFile;
  // Named schemas are built without knowing whether they are sent or received.
  const node = build(s, { owner: null, name: TOP_RENAMES[id] ?? id, where: `schema ${id}`, dir: null, register: (n) => namedNodes.set(id, n) });
  node.schemaId = id;
  currentFile = before;
  return node;
}

/**
 * The Swift type of a schema. ctx: owner (the type an unnamed shape is nested
 * in, or null), hint (what to call it), where (for messages), dir ('in' for
 * what the client sends, 'out' for what it gets, null when not known), top
 * (a route's own params/query/body/response: gets its own name, always).
 */
function typeOf(s, ctx) {
  const d = def(s);
  const id = meta(s).id;
  if (id) return { k: 'node', node: namedNode(s, id, ctx) };
  if (isTimestamp(s)) return TIMESTAMP;
  switch (d.type) {
    case 'string': return STRING;
    case 'number': return isInt(s) ? INT : DOUBLE;
    case 'boolean': return BOOL;
    case 'unknown': case 'any': return JSON_VALUE;
    case 'never': return NEVER;
    case 'literal': return literalType(d, ctx.where);
    case 'array': return { k: 'array', of: typeOf(d.element, { ...ctx, top: false, hint: ctx.top ? `${ctx.hint}Item` : singular(ctx.hint), where: `${ctx.where}[]` }) };
    case 'record': {
      if (def(d.keyType).type !== 'string') fail(ctx.where, `a record keyed by zod type "${def(d.keyType).type}" is not handled (only string keys are)`);
      return { k: 'dict', of: typeOf(d.valueType, { ...ctx, top: false, hint: ctx.top ? `${ctx.hint}Value` : singular(ctx.hint), where: `${ctx.where}{}` }) };
    }
    case 'optional': case 'nullable': return { k: 'opt', of: stripOpt(typeOf(d.innerType, ctx)) };
    case 'pipe': {
      // What crosses the wire: the input side of a pipe when sending, the output side when receiving.
      if (!ctx.dir) fail(ctx.where, 'a pipe/transform inside a named schema is not handled (it is not known whether it is sent or received)');
      if (ctx.owner) {
        if (ctx.owner.pipeDir && ctx.owner.pipeDir !== ctx.dir) fail(ctx.where, 'a pipe/transform in a shape that is both sent and received is not handled');
        ctx.owner.pipeDir = ctx.dir;
      }
      return typeOf(ctx.dir === 'in' ? d.in : d.out, ctx);
    }
    case 'object': case 'enum': case 'union': {
      if (ctx.top) return { k: 'node', node: build(s, { owner: null, name: ctx.hint, where: ctx.where, dir: ctx.dir }) };
      const sig = `${ctx.hint} ${rawSig(s)}`;
      const have = bySchema.get(s) ?? bySig.get(sig);
      if (have) return { k: 'node', node: have };
      const register = (n) => {
        bySchema.set(s, n);
        bySig.set(sig, n);
      };
      return { k: 'node', node: build(s, { owner: ctx.owner, name: ctx.hint, where: ctx.where, dir: ctx.dir, register }) };
    }
    default:
      return fail(ctx.where, `zod type "${d.type}" is not handled`);
  }
}
const stripOpt = (ref) => (ref.k === 'opt' ? ref.of : ref);

function literalType(d, where) {
  if (d.values.length !== 1) fail(where, 'a literal with several values is not handled');
  const v = d.values[0];
  if (typeof v === 'string') return STRING;
  if (typeof v === 'boolean') return BOOL;
  if (typeof v === 'number') return Number.isInteger(v) ? INT : DOUBLE;
  return fail(where, `a literal of ${JSON.stringify(v)} is not handled`);
}

function build(s, ctx) {
  const d = def(s);
  const doc = meta(s).description;
  if (d.type === 'enum') {
    const node = newNode('enum', ctx.name, ctx.owner, ctx.where, doc);
    node.sig = rawSig(s);
    ctx.register?.(node);
    node.values = Object.values(d.entries);
    if (node.values.some((v) => typeof v !== 'string')) fail(ctx.where, 'an enum with values that are not strings is not handled');
    node.cases = node.values.map((v) => ({ name: camel(v, ctx.where), value: v }));
    checkCases(node, ctx.where);
    return node;
  }
  if (d.type === 'object') {
    const node = newNode('struct', ctx.name, ctx.owner, ctx.where, doc);
    node.sig = rawSig(s);
    ctx.register?.(node);
    node.fields = fieldsOf(s, node, ctx, []);
    return node;
  }
  if (d.type === 'union') return buildUnion(s, ctx, doc);
  return fail(ctx.where, `zod type "${d.type}" cannot be a Swift type of its own`);
}

function checkCases(node, where) {
  const seen = new Set();
  for (const c of node.cases) {
    if (c.name === 'unknown') fail(where, 'a case called "unknown" collides with the fallback case for values a newer server sends');
    if (seen.has(c.name)) fail(where, `two cases would both be called "${c.name}"`);
    seen.add(c.name);
  }
}

/** The fields of an object, minus `skip`. `self` (optional) makes arrays of an unrolled recursion point back at the union. */
function fieldsOf(s, node, ctx, skip, self) {
  const d = def(s);
  if (d.catchall && !['never', 'undefined'].includes(def(d.catchall).type)) fail(ctx.where, 'an object that keeps unknown keys (catchall / loose) is not handled');
  const fields = [];
  for (const [key, fs] of Object.entries(d.shape)) {
    if (skip.includes(key)) continue;
    const where = `${ctx.where}.${key}`;
    const u = unwrap(fs, where);
    const name = camel(key, where);
    if (FORBIDDEN_PROPERTIES.has(name)) fail(where, `a field called "${key}" collides with a Swift member`);
    if (fields.some((f) => f.name === name)) fail(where, `two fields would both be called "${name}"`);
    const field = { key, name, optional: u.optional, nullable: u.nullable, hasDefault: u.hasDefault, defaultValue: u.defaultValue, doc: u.doc, where };
    const bd = def(u.base);
    if (bd.type === 'literal' && !meta(u.base).id) field.literal = bd.values[0];
    if (self && bd.type === 'array' && self.isUnrolled(bd.element)) field.type = { k: 'array', of: { k: 'node', node: self.node } };
    else field.type = typeOf(u.base, { owner: node, hint: pascal(key, where), where, dir: ctx.dir, top: false });
    if (field.hasDefault && field.nullable) fail(where, 'a default on a nullable field is not handled');
    fields.push(field);
  }
  return fields;
}

// --- unions ----------------------------------------------------------------

/** Options with nested unnamed unions spread out. */
function flatOptions(s) {
  const d = def(s);
  if (d.type === 'union' && !meta(s).id) return d.options.flatMap(flatOptions);
  return [s];
}
/** The values an object option has for the tag field, or null. */
function tagValues(option, tag) {
  const d = def(option);
  if (d.type === 'union') {
    const all = d.options.map((o) => tagValues(o, tag));
    return all.every(Boolean) ? all.flat() : null;
  }
  if (d.type !== 'object') return null;
  const f = d.shape[tag];
  if (!f) return null;
  const fd = def(f);
  if (fd.type === 'literal' && fd.values.every((v) => typeof v === 'string')) return [...fd.values];
  if (fd.type === 'enum' && Object.values(fd.entries).every((v) => typeof v === 'string')) return Object.values(fd.entries);
  return null;
}
/** The field that tells the options apart: the declared discriminator, or one every option has with values of its own. */
function findTag(s, options) {
  const candidates = def(s).discriminator ? [def(s).discriminator] : (() => {
    const first = options.find((o) => def(o).type === 'object');
    return first ? Object.keys(def(first).shape) : [];
  })();
  for (const tag of candidates) {
    const all = options.map((o) => tagValues(o, tag));
    if (!all.every(Boolean)) continue;
    const flat = all.flat();
    if (new Set(flat).size === flat.length) return tag;
  }
  return null;
}

function buildUnion(s, ctx, doc) {
  const options = def(s).options.flatMap(flatOptions);
  const kinds = options.map((o) => def(o).type);
  const node = newNode('union', ctx.name, ctx.owner, ctx.where, doc);
  node.sig = rawSig(s);
  ctx.register?.(node);
  node.cases = [];
  if (kinds.every((k) => ['string', 'number', 'boolean', 'literal', 'array'].includes(k))) {
    node.style = 'plain';
    for (const o of options) {
      const d = def(o);
      const where = `${ctx.where}|${d.type}`;
      if (d.type === 'literal') {
        if (d.values.length !== 1 || typeof d.values[0] !== 'string') fail(where, 'only string literals are handled in a union of plain values');
        node.cases.push({ name: camel(d.values[0], where), literal: d.values[0], doc: meta(o).description });
      } else {
        const type = typeOf(o, { owner: node, hint: 'Value', where, dir: ctx.dir, top: false });
        const name = type === STRING ? 'string' : type === BOOL ? 'bool' : type === INT ? 'int' : type === DOUBLE ? 'number'
          : type.k === 'array' && type.of === STRING ? 'strings' : type.k === 'array' ? 'array' : fail(where, 'not handled in a union of plain values');
        node.cases.push({ name, type, doc: meta(o).description });
      }
    }
    checkCases(node, ctx.where);
    return node;
  }
  if (!kinds.every((k) => k === 'object' || k === 'union')) fail(ctx.where, `a union of ${[...new Set(kinds)].join(', ')} is not handled`);

  const tag = findTag(s, options);
  if (tag) {
    node.style = 'tagged';
    node.tag = tag;
    // Folders in folders are written out level by level in the contract. In Swift the level below is the same type again.
    const sameTag = (x, y) => {
      const vx = tagValues(x, tag), vy = tagValues(y, tag);
      return Boolean(vx && vy) && vx.join('\n') === vy.join('\n');
    };
    const memo = new Map();
    /** Every option of `element` is one of this union's options again (arrays of a further level allowed). */
    const repeats = (element) => {
      if (memo.has(element)) return memo.get(element);
      memo.set(element, false);
      const ed = def(element);
      const result = !meta(element).id && (ed.type === 'object' || ed.type === 'union') && flatOptions(element).every((e) => {
        const o = options.find((candidate) => sameTag(e, candidate));
        return Boolean(o) && sameShape(e, o);
      });
      memo.set(element, result);
      return result;
    };
    const sameShape = (x, y) => {
      if (x === y) return true;
      if (def(x).type !== 'object' || def(y).type !== 'object') return false;
      const kx = Object.keys(def(x).shape), ky = Object.keys(def(y).shape);
      if (kx.join('\n') !== ky.join('\n')) return false;
      return kx.every((k) => {
        const fx = def(x).shape[k], fy = def(y).shape[k];
        if (fx === fy || rawSig(fx) === rawSig(fy)) return true;
        return def(fx).type === 'array' && def(fy).type === 'array' && repeats(def(fx).element);
      });
    };
    /** For the option `holder`: is this array element the union itself, one level down? It must hold `holder` again. */
    const selfFor = (holder) => ({
      node,
      isUnrolled: (element) => !meta(element).id && flatOptions(element).some((e) => sameTag(e, holder)) && repeats(element),
    });
    for (const o of options) {
      const values = tagValues(o, tag);
      const od = def(o);
      if (od.type === 'union') {
        // A named union inside this one keeps its own type: case taskSetting(TaskSetting).
        const inner = { k: 'node', node: namedNode(o, meta(o).id, ctx) };
        if (inner.node.tag !== tag) fail(ctx.where, `the union ${meta(o).id} inside it is told apart by "${inner.node.tag}", not "${tag}"`);
        node.cases.push({ name: lowerFirst(inner.node.name), values, payload: { kind: 'union', type: inner }, doc: meta(o).description });
        continue;
      }
      const where = `${ctx.where}|${values[0]}`;
      const rest = Object.keys(od.shape).filter((k) => k !== tag);
      let payload;
      if (rest.length === 0) payload = { kind: 'none' };
      else if (rest.length === 1) payload = { kind: 'field', field: fieldsOf(o, node, { ...ctx, where }, [tag], selfFor(o))[0] };
      else {
        const struct = newNode('struct', pascal(values[0], where), node, where, undefined);
        struct.payloadOf = node;
        struct.fields = fieldsOf(o, struct, { ...ctx, where }, [tag], selfFor(o));
        payload = { kind: 'struct', node: struct };
      }
      for (const value of values) node.cases.push({ name: camel(value, where), values: [value], payload, doc: meta(o).description });
    }
    checkCases(node, ctx.where);
    return node;
  }

  if (!kinds.every((k) => k === 'object')) fail(ctx.where, 'a union of unions without a common field to tell them apart is not handled');
  // Objects told apart by a key only one of them has: { at } | { afterCurrent: true }.
  node.style = 'keyed';
  for (const o of options) {
    const shape = def(o).shape;
    const own = Object.keys(shape).find((k) => !['optional', 'default'].includes(def(shape[k]).type) && options.every((other) => other === o || !(k in def(other).shape)));
    if (!own) fail(ctx.where, 'a union of objects with neither a discriminator nor a key of their own is not handled');
    const where = `${ctx.where}|${own}`;
    const constants = Object.entries(shape).filter(([, f]) => def(f).type === 'literal').map(([key, f]) => ({ key, name: camel(key, where), value: def(f).values[0] }));
    const rest = Object.keys(shape).filter((k) => !constants.some((c) => c.key === k));
    let payload;
    if (rest.length === 0) payload = { kind: 'none' };
    else if (rest.length === 1) payload = { kind: 'field', field: fieldsOf(o, node, { ...ctx, where }, constants.map((c) => c.key))[0] };
    else {
      const struct = newNode('struct', pascal(own, where), node, where, undefined);
      struct.payloadOf = node;
      struct.fields = fieldsOf(o, struct, { ...ctx, where }, constants.map((c) => c.key));
      payload = { kind: 'struct', node: struct };
    }
    node.cases.push({ name: camel(own, where), key: own, constants, payload, doc: meta(o).description });
  }
  checkCases(node, ctx.where);
  return node;
}

// --- after building: names and directions ----------------------------------

function refsOf(node) {
  const out = [];
  for (const f of node.fields ?? []) out.push(f.type);
  for (const c of node.cases ?? []) {
    if (c.type) out.push(c.type);
    if (c.payload?.kind === 'field') out.push(c.payload.field.type);
    if (c.payload?.kind === 'struct') out.push({ k: 'node', node: c.payload.node });
    if (c.payload?.kind === 'union') out.push(c.payload.type);
  }
  return out;
}
function mark(ref, mode) {
  if (ref.k === 'array' || ref.k === 'dict' || ref.k === 'opt') return mark(ref.of, mode);
  if (ref.k !== 'node') return;
  const node = resolve(ref.node);
  if (node.modes.has(mode)) return;
  if (node.pipeDir && node.pipeDir !== mode) fail(node.where, 'holds a pipe/transform and is both sent and received: not handled');
  node.modes.add(mode);
  for (const r of refsOf(node)) mark(r, mode);
}

/** The type a node was merged into (HOIST), or itself. */
const resolve = (node) => (node.same ? resolve(node.same) : node);

function everyNode() {
  const out = [];
  const visit = (n) => { out.push(n); n.children.forEach(visit); };
  topNodes.forEach(visit);
  return out;
}

function settleNames() {
  // Unnamed shapes that were given a name of their own.
  const pending = new Map(Object.entries(HOIST));
  const hoisted = new Map();
  for (const node of everyNode()) {
    const to = pending.get(node.provisional);
    if (!to) continue;
    pending.delete(node.provisional);
    const first = hoisted.get(to);
    const siblings = node.owner ? node.owner.children : topNodes;
    if (first) {
      if (first.sig !== node.sig) fail('generate.mjs HOIST', `"${node.provisional}" and "${first.provisional}" are both to be ${to} but are not the same shape`);
      siblings.splice(siblings.indexOf(node), 1);
      node.same = first;
      continue;
    }
    hoisted.set(to, node);
    node.name = to;
    if (!node.owner) continue;
    let top = node.owner;
    while (top.owner) top = top.owner;
    siblings.splice(siblings.indexOf(node), 1);
    node.owner = null;
    topNodes.splice(topNodes.indexOf(top) + 1, 0, node);
  }
  for (const [from] of pending) fail('generate.mjs HOIST', `"${from}" is no longer a type the contract produces: remove or correct that entry`);

  const top = new Map();
  for (const node of topNodes) {
    if (FORBIDDEN_TOP.has(node.name)) fail(node.where, `would become a Swift type called ${node.name}, which hides an existing one: add it to TOP_RENAMES in generate.mjs`);
    if (top.has(node.name)) fail(node.where, `would be called ${node.name}, the same as ${top.get(node.name).where}`);
    top.set(node.name, node);
  }
  // A nested type may not hide a top-level one: inside Session, "Device" must keep meaning the top-level Device.
  for (const node of everyNode()) {
    if (!node.owner) continue;
    if (!top.has(node.name) && !FORBIDDEN_NESTED.has(node.name)) continue;
    const renamed = node.payloadOf ? `${node.name}${node.owner.name}` : `${node.owner.name}${node.name}`;
    if (top.has(renamed) || FORBIDDEN_NESTED.has(renamed) || node.owner.children.some((c) => c.name === renamed)) fail(node.where, `no free name for the nested type ${qname(node)}`);
    node.name = renamed;
  }
}

// --- writing Swift ---------------------------------------------------------

/** How a type is written from inside `scope`. */
function swift(ref, scope) {
  switch (ref.k) {
    case 'prim': return ref.swift;
    case 'array': return `[${swift(ref.of, scope)}]`;
    case 'dict': return `[String: ${swift(ref.of, scope)}]`;
    case 'opt': return `${swift(ref.of, scope)}?`;
    case 'node': {
      const node = resolve(ref.node);
      return node.owner && node.owner === scope ? node.name : qname(node);
    }
    default: throw new Error('unreachable');
  }
}

function swiftLiteral(value, ref) {
  if (ref === STRING && typeof value === 'string') return swiftString(value);
  if (ref === BOOL && typeof value === 'boolean') return String(value);
  if ((ref === INT || ref === DOUBLE || ref === TIMESTAMP) && typeof value === 'number') return String(value);
  if (ref.k === 'node' && ref.node.kind === 'enum' && typeof value === 'string') {
    const c = resolve(ref.node).cases.find((x) => x.value === value);
    return c ? `.${ident(c.name)}` : null;
  }
  if (ref.k === 'array' && Array.isArray(value) && value.length === 0) return '[]';
  return null;
}

/** What a field is in Swift, given whether its type is sent ('in'), received ('out') or both. */
function shapeOf(field, owner, scope) {
  const sent = owner.modes.has('in'), received = owner.modes.has('out');
  const T = swift(field.type, scope);
  const notes = [];
  // The server takes whole milliseconds only, and a Double can hold a fraction.
  const round = sent && field.type === TIMESTAMP;
  if (sent && field.type !== TIMESTAMP && holdsTimestamp(field.type)) fail(field.where, 'a list or record of timestamps in something the client sends is not handled (they must be rounded)');
  const out = { T, notes, round };
  if (field.literal !== undefined) {
    const lit = swiftLiteral(field.literal, field.type);
    notes.push(`Always ${JSON.stringify(field.literal)}.`);
    if (field.optional || field.nullable) return { ...out, type: `${T}?`, how: 'optional', initDefault: 'nil' };
    return { ...out, type: T, how: 'required', initDefault: lit };
  }
  if (field.hasDefault) {
    notes.push(`Default: ${JSON.stringify(field.defaultValue)}.`);
    // Only ever sent: leave it out and the server fills it in.
    if (!received) return { ...out, type: `${T}?`, how: 'optional', initDefault: 'nil' };
    const lit = swiftLiteral(field.defaultValue, field.type);
    return lit ? { ...out, type: T, how: 'defaulted', initDefault: lit, fallback: lit } : { ...out, type: T, how: 'required' };
  }
  if (field.optional && field.nullable && sent) {
    notes.push('Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.');
    return { ...out, type: `${T}??`, how: 'double', initDefault: 'nil' };
  }
  if (field.optional) return { ...out, type: `${T}?`, how: 'optional', initDefault: 'nil' };
  if (field.nullable) return { ...out, type: `${T}?`, how: sent ? 'nullable' : 'optional' };
  return { ...out, type: T, how: 'required' };
}

const holdsTimestamp = (ref) => ref === TIMESTAMP || ((ref.k === 'array' || ref.k === 'dict' || ref.k === 'opt') && holdsTimestamp(ref.of));
const keyRef = (field) => `.${ident(field.name)}`;
function decodeExpr(field, shape) {
  const key = `forKey: ${keyRef(field)}`;
  switch (shape.how) {
    case 'required': return `try c.decode(${shape.T}.self, ${key})`;
    case 'optional': case 'nullable': return `try c.decodeIfPresent(${shape.T}.self, ${key})`;
    case 'defaulted': return `try c.decodeIfPresent(${shape.T}.self, ${key}) ?? ${shape.fallback}`;
    case 'double': return `c.contains(${keyRef(field)}) ? .some(try c.decodeIfPresent(${shape.T}.self, ${key})) : nil`;
    default: throw new Error('unreachable');
  }
}
function encodeStmt(field, shape, value) {
  const key = `forKey: ${keyRef(field)}`;
  const r = shape.round ? '.rounded()' : '';
  switch (shape.how) {
    case 'required': case 'defaulted': return `try c.encode(${value}${r}, ${key})`;
    case 'nullable': return `try c.encode(${value}${r && `?${r}`}, ${key})`;
    case 'optional': return `try c.encodeIfPresent(${value}${r && `?${r}`}, ${key})`;
    case 'double': return `if let present = ${value} { try c.encode(present${r && `?${r}`}, ${key}) }`;
    default: throw new Error('unreachable');
  }
}
function codingKeys(entries, indent) {
  const seen = new Map();
  for (const e of entries) seen.set(e.name, e.key);
  const parts = [...seen].map(([name, key]) => (name === key ? ident(name) : `${ident(name)} = ${swiftString(key)}`));
  return `${indent}private enum CodingKeys: String, CodingKey { case ${parts.join(', ')} }`;
}

function emitNode(node, indent) {
  if (node.kind === 'enum') return emitEnum(node, indent);
  if (node.kind === 'struct') return emitStruct(node, indent);
  return emitUnion(node, indent);
}
function emitChildren(node, indent) {
  const out = [];
  for (const child of node.children) out.push('', ...emitNode(child, indent));
  return out;
}

function emitEnum(node, indent) {
  const i1 = `${indent}    `, i2 = `${i1}    `;
  const out = [...docLines(node.doc, indent), `${indent}public enum ${node.name}: OpenStringEnum {`];
  for (const c of node.cases) out.push(`${i1}case ${ident(c.name)}`);
  out.push(`${i1}/// A value this version of the app does not know, as the server sent it.`, `${i1}case unknown(String)`, '');
  out.push(`${i1}public static let allCases: [${node.name}] = [${node.cases.map((c) => `.${ident(c.name)}`).join(', ')}]`, '');
  out.push(`${i1}public init(rawValue: String) {`, `${i2}switch rawValue {`);
  for (const c of node.cases) out.push(`${i2}case ${swiftString(c.value)}: self = .${ident(c.name)}`);
  out.push(`${i2}default: self = .unknown(rawValue)`, `${i2}}`, `${i1}}`, '');
  out.push(`${i1}public var rawValue: String {`, `${i2}switch self {`);
  for (const c of node.cases) out.push(`${i2}case .${ident(c.name)}: ${swiftString(c.value)}`);
  out.push(`${i2}case .unknown(let value): value`, `${i2}}`, `${i1}}`, `${indent}}`);
  return out;
}

function emitStruct(node, indent) {
  const i1 = `${indent}    `, i2 = `${i1}    `;
  const shapes = node.fields.map((f) => shapeOf(f, node, node));
  const identifiable = node.fields.some((f, n) => f.key === 'id' && f.type === STRING && shapes[n].how === 'required');
  const out = [...docLines(node.doc, indent), `${indent}public struct ${node.name}: Codable, Sendable, Hashable${identifiable ? ', Identifiable' : ''} {`];
  node.fields.forEach((f, n) => {
    out.push(...docLines([f.doc, ...shapes[n].notes].filter(Boolean).join('\n'), i1));
    out.push(`${i1}public var ${ident(f.name)}: ${shapes[n].type}`);
  });
  const params = node.fields.map((f, n) => `${ident(f.name)}: ${shapes[n].type}${shapes[n].initDefault ? ` = ${shapes[n].initDefault}` : ''}`);
  if (node.fields.length) out.push('');
  if (params.length === 0) out.push(`${i1}public init() {}`);
  else {
    const oneLine = `${i1}public init(${params.join(', ')}) {`;
    if (oneLine.length <= 120) out.push(oneLine);
    else out.push(`${i1}public init(`, ...params.map((p, n) => `${i2}${p}${n < params.length - 1 ? ',' : ''}`), `${i1}) {`);
    for (const f of node.fields) out.push(`${i2}self.${ident(f.name)} = ${ident(f.name)}`);
    out.push(`${i1}}`);
  }
  const customDecode = shapes.some((s) => s.how === 'double' || s.how === 'defaulted');
  const customEncode = shapes.some((s) => s.how === 'double' || s.how === 'nullable' || s.round);
  if (customDecode || customEncode || node.fields.some((f) => f.name !== f.key)) out.push('', codingKeys(node.fields, i1));
  if (customDecode) {
    out.push('', `${i1}public init(from decoder: Decoder) throws {`, `${i2}let c = try decoder.container(keyedBy: CodingKeys.self)`);
    node.fields.forEach((f, n) => out.push(`${i2}self.${ident(f.name)} = ${decodeExpr(f, shapes[n])}`));
    out.push(`${i1}}`);
  }
  if (customEncode) {
    out.push('', `${i1}public func encode(to encoder: Encoder) throws {`, `${i2}var c = encoder.container(keyedBy: CodingKeys.self)`);
    node.fields.forEach((f, n) => out.push(`${i2}${encodeStmt(f, shapes[n], `self.${ident(f.name)}`)}`));
    out.push(`${i1}}`);
  }
  out.push(...emitChildren(node, i1), `${indent}}`);
  return out;
}

/** `case name(label: Type)` for a case with one field; the label is left out when it only repeats the case name. */
function payloadDecl(c, node) {
  const p = c.payload;
  if (!p || p.kind === 'none') return { decl: '', label: '' };
  if (p.kind === 'struct') return { decl: `(${swift({ k: 'node', node: p.node }, node)})`, label: '' };
  if (p.kind === 'union') return { decl: `(${swift(p.type, node)})`, label: '' };
  const shape = shapeOf(p.field, node, node);
  const label = p.field.name === c.name ? '' : `${ident(p.field.name)}: `;
  return { decl: `(${label}${shape.type})`, label, shape };
}

function emitUnion(node, indent) {
  const i1 = `${indent}    `, i2 = `${i1}    `, i3 = `${i2}    `;
  const received = node.modes.has('out');
  const out = [...docLines(node.doc, indent), `${indent}public enum ${node.name}: Codable, Sendable, Hashable {`];
  const decls = node.cases.map((c) => (node.style === 'plain' ? null : payloadDecl(c, node)));
  node.cases.forEach((c, n) => {
    const fieldDoc = c.payload?.kind === 'field' ? [c.payload.field.doc, ...decls[n].shape.notes] : [];
    out.push(...docLines([c.doc, ...fieldDoc].filter(Boolean).join('\n'), i1));
    if (node.style === 'plain') out.push(`${i1}case ${ident(c.name)}${c.type ? `(${swift(c.type, node)})` : ''}`);
    else out.push(`${i1}case ${ident(c.name)}${decls[n].decl}`);
  });
  if (received) {
    out.push(node.style === 'tagged'
      ? `${i1}/// A kind this version of the app does not know: the value of \`${node.tag}\` as the server sent it.`
      : `${i1}/// A shape this version of the app does not know, as the server sent it.`);
    out.push(`${i1}case unknown(${node.style === 'tagged' ? 'String' : 'JSONValue'})`);
  }
  out.push('');

  if (node.style === 'plain') {
    const literals = node.cases.filter((c) => c.literal !== undefined);
    const typed = (name) => node.cases.find((c) => c.name === name && c.type);
    const steps = [];
    for (const name of ['bool', 'int', 'number']) if (typed(name)) steps.push([`let value = try? c.decode(${swift(typed(name).type, node)}.self)`, [`self = .${name}(value)`]]);
    if (typed('string') || literals.length) {
      const body = [];
      if (literals.length) {
        body.push('switch value {');
        for (const c of literals) body.push(`case ${swiftString(c.literal)}: self = .${ident(c.name)}`);
        body.push(typed('string') ? 'default: self = .string(value)' : received ? 'default: self = .unknown(.string(value))'
          : `default: throw DecodingError.dataCorruptedError(in: c, debugDescription: "Unknown ${node.name} \\(value)")`);
        body.push('}');
      } else body.push('self = .string(value)');
      steps.push(['let value = try? c.decode(String.self)', body]);
    }
    for (const c of node.cases) if (c.type && !['bool', 'int', 'number', 'string'].includes(c.name)) steps.push([`let value = try? c.decode(${swift(c.type, node)}.self)`, [`self = .${ident(c.name)}(value)`]]);
    out.push(`${i1}public init(from decoder: Decoder) throws {`, `${i2}let c = try decoder.singleValueContainer()`);
    steps.forEach(([test, body], n) => {
      out.push(`${i2}${n ? '} else ' : ''}if ${test} {`, ...body.map((line) => `${i3}${line}`));
    });
    out.push(`${i2}} else {`);
    out.push(received ? `${i3}self = .unknown(try c.decode(JSONValue.self))`
      : `${i3}throw DecodingError.dataCorruptedError(in: c, debugDescription: "Not a ${node.name}")`);
    out.push(`${i2}}`, `${i1}}`, '');
    out.push(`${i1}public func encode(to encoder: Encoder) throws {`, `${i2}var c = encoder.singleValueContainer()`, `${i2}switch self {`);
    for (const c of node.cases) out.push(c.type ? `${i2}case .${ident(c.name)}(let value): try c.encode(value)` : `${i2}case .${ident(c.name)}: try c.encode(${swiftString(c.literal)})`);
    if (received) out.push(`${i2}case .unknown(let value): try c.encode(value)`);
    out.push(`${i2}}`, `${i1}}`);
  } else {
    const tagged = node.style === 'tagged';
    const keys = [];
    if (tagged) keys.push({ name: camel(node.tag, node.where), key: node.tag });
    for (const c of node.cases) {
      if (!tagged) keys.push({ name: camel(c.key, node.where), key: c.key }, ...c.constants);
      if (c.payload.kind === 'field') keys.push(c.payload.field);
    }
    const tagKey = tagged ? `.${ident(camel(node.tag, node.where))}` : null;
    out.push(codingKeys(keys, i1), '');
    const make = (c, n, expr) => `self = .${ident(c.name)}${expr === null ? '' : `(${decls[n].label}${expr})`}`;
    const decodeCase = (c, n) => {
      const p = c.payload;
      if (p.kind === 'none') return make(c, n, null);
      if (p.kind === 'field') return make(c, n, decodeExpr(p.field, decls[n].shape));
      return make(c, n, `try ${swift(p.kind === 'struct' ? { k: 'node', node: p.node } : p.type, node)}(from: decoder)`);
    };
    out.push(`${i1}public init(from decoder: Decoder) throws {`, `${i2}let c = try decoder.container(keyedBy: CodingKeys.self)`);
    if (tagged) {
      out.push(`${i2}let tag = try c.decode(String.self, forKey: ${tagKey})`, `${i2}switch tag {`);
      node.cases.forEach((c, n) => out.push(`${i2}case ${c.values.map(swiftString).join(', ')}: ${decodeCase(c, n)}`));
      out.push(received ? `${i2}default: self = .unknown(tag)`
        : `${i2}default: throw DecodingError.dataCorruptedError(forKey: ${tagKey}, in: c, debugDescription: "Unknown ${node.tag} \\(tag)")`);
      out.push(`${i2}}`);
    } else {
      node.cases.forEach((c, n) => out.push(`${i2}${n ? '} else ' : ''}if c.contains(.${ident(camel(c.key, node.where))}) {`, `${i3}${decodeCase(c, n)}`));
      out.push(`${i2}} else {`);
      out.push(received ? `${i3}self = .unknown(try JSONValue(from: decoder))`
        : `${i3}throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not a ${node.name}"))`);
      out.push(`${i2}}`);
    }
    out.push(`${i1}}`, '');
    out.push(`${i1}public func encode(to encoder: Encoder) throws {`);
    const needsContainer = tagged || node.cases.some((c) => c.constants.length || c.payload.kind === 'field');
    if (needsContainer) out.push(`${i2}var c = encoder.container(keyedBy: CodingKeys.self)`);
    out.push(`${i2}switch self {`);
    node.cases.forEach((c, n) => {
      const p = c.payload;
      const stmts = [];
      if (tagged && p.kind !== 'union') stmts.push(`try c.encode(${swiftString(c.values[0])}, ${`forKey: ${tagKey}`})`);
      if (!tagged) for (const k of c.constants) stmts.push(`try c.encode(${typeof k.value === 'string' ? swiftString(k.value) : JSON.stringify(k.value)}, forKey: .${ident(k.name)})`);
      if (p.kind === 'field') stmts.push(encodeStmt(p.field, decls[n].shape, 'value'));
      if (p.kind === 'struct' || p.kind === 'union') stmts.push('try value.encode(to: encoder)');
      const bind = p.kind === 'none' ? '' : '(let value)';
      if (stmts.length <= 1) out.push(`${i2}case .${ident(c.name)}${bind}: ${stmts[0] ?? 'break'}`);
      else out.push(`${i2}case .${ident(c.name)}${bind}:`, ...stmts.map((s) => `${i3}${s}`));
    });
    if (received) out.push(tagged ? `${i2}case .unknown(let tag): try c.encode(tag, forKey: ${tagKey})` : `${i2}case .unknown(let value): try value.encode(to: encoder)`);
    out.push(`${i2}}`, `${i1}}`);
  }
  out.push(...emitChildren(node, i1), `${indent}}`);
  return out;
}

const SUPPORT = String.raw`// MARK: - Support

/// Milliseconds since 1970, UTC. A number on the wire and kept as one here.
/// The server takes whole milliseconds only: the generated types round a timestamp when they send one.
public typealias Timestamp = Double

/// Stands in for params, a query or a body that a route does not have.
public struct NoValue: Codable, Sendable, Hashable {
    public init() {}
}

/// Free-form JSON: what the contract leaves open (preferences, details of an audit event).
public enum JSONValue: Codable, Sendable, Hashable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let value = try? c.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? c.decode(Double.self) {
            self = .number(value)
        } else if let value = try? c.decode(String.self) {
            self = .string(value)
        } else if let value = try? c.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try c.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let value): try c.encode(value)
        case .number(let value): try c.encode(value)
        case .string(let value): try c.encode(value)
        case .array(let value): try c.encode(value)
        case .object(let value): try c.encode(value)
        }
    }

    /// As it is written in a path or a query: text as it is, whole numbers without ".0". Nil for null, lists and objects.
    public var plainText: String? {
        switch self {
        case .string(let value): value
        case .bool(let value): value ? "true" : "false"
        case .number(let value): value == value.rounded() && abs(value) < 1e15 ? String(Int64(value)) : String(value)
        case .null, .array, .object: nil
        }
    }
}

extension JSONValue: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral,
    ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral {
    public init(nilLiteral: ()) { self = .null }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(stringLiteral value: String) { self = .string(value) }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last })) }
}

/// A set of words from the contract ("off", "all", "one") that a newer server may add to.
/// A word this file does not know decodes as ` + '`.unknown(word)`' + String.raw` instead of failing; ` + '`allCases`' + String.raw` holds the known ones.
public protocol OpenStringEnum: RawRepresentable, Codable, Sendable, Hashable, CaseIterable where RawValue == String {
    init(rawValue: String)
}

extension OpenStringEnum {
    public init(from decoder: Decoder) throws {
        self.init(rawValue: try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

public enum HTTPMethod: String, Sendable, Hashable {
    case get = "GET"
    case post = "POST"
    case put = "PUT"
    case patch = "PATCH"
    case delete = "DELETE"
}

/// Who may call a route.
public enum RouteAccess: String, Sendable, Hashable {
    /// No sign-in.
    case ` + '`public`' + String.raw`
    /// Any signed-in account.
    case user
    /// Admins only.
    case admin
}

public enum RouteError: Error, Sendable, Hashable {
    /// The params have no (or an empty) value for a ` + '`:name`' + String.raw` in the path.
    case missingPathParameter(route: String, name: String)
    /// A query value that is not text, a number, a boolean or a list of those.
    case unsupportedQueryValue(route: String, name: String)
}

/// One route of the API: what to call and the types that go in and come out.
/// ` + '`NoValue`' + String.raw` stands for params, query or body the route does not have; ` + '`Data`' + String.raw` for a
/// body or an answer that is a file (see ` + '`consumes`' + String.raw` and ` + '`produces`' + String.raw`).
public struct Route<Params: Encodable & Sendable, Query: Encodable & Sendable, Body: Encodable & Sendable, Response: Decodable & Sendable>: Sendable {
    /// The route's name in the contract.
    public let id: String
    public let method: HTTPMethod
    /// The path under ` + '`Routes.apiPrefix`' + String.raw`, with ` + '`:name`' + String.raw` where a parameter goes.
    public let path: String
    public let access: RouteAccess
    /// A media address: besides the Authorization header it takes a stream ticket in the query ("?t=...").
    public let ticket: Bool
    /// Still allowed while the account must change its password.
    public let allowedDuringPasswordChange: Bool
    /// What this route changes for the account ("likes", "playlists", ...): the topic of the socket's "change" message.
    public let changes: String?
    /// Set when the body is a file, not JSON: the kind of file ("image/*").
    public let consumes: String?
    /// Set when the answer is a file, not JSON: the kind of file ("audio/*").
    public let produces: String?

    public init(
        id: String,
        method: HTTPMethod,
        path: String,
        access: RouteAccess,
        ticket: Bool = false,
        allowedDuringPasswordChange: Bool = false,
        changes: String? = nil,
        consumes: String? = nil,
        produces: String? = nil
    ) {
        self.id = id
        self.method = method
        self.path = path
        self.access = access
        self.ticket = ticket
        self.allowedDuringPasswordChange = allowedDuringPasswordChange
        self.changes = changes
        self.consumes = consumes
        self.produces = produces
    }

    /// The whole path, ` + '`Routes.apiPrefix`' + String.raw` included, with each ` + '`:name`' + String.raw` filled in from ` + '`params`' + String.raw`.
    /// Already percent-encoded: give it to ` + '`URLComponents.percentEncodedPath`' + String.raw`.
    public func resolvedPath(_ params: Params) throws -> String {
        let values = try ContractEncoding.fields(of: params)
        var out = Routes.apiPrefix
        var rest = Substring(path)
        while let colon = rest.firstIndex(of: ":") {
            out += rest[..<colon]
            let after = rest[rest.index(after: colon)...]
            let name = after.prefix { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
            guard !name.isEmpty, let text = values[String(name)]?.plainText, !text.isEmpty else {
                throw RouteError.missingPathParameter(route: id, name: String(name))
            }
            out += ContractEncoding.escape(text)
            rest = after.dropFirst(name.count)
        }
        out += rest
        return out
    }

    /// The query as items, sorted by name. Nil values are left out; a list gives one item per element.
    /// Mind that ` + '`URLComponents.queryItems`' + String.raw` leaves "+" as it is, which the server reads as a space:
    /// ` + '`percentEncodedQuery(_:)`' + String.raw` does not have that problem.
    public func queryItems(_ query: Query) throws -> [URLQueryItem] {
        let values = try ContractEncoding.fields(of: query)
        var items: [URLQueryItem] = []
        for name in values.keys.sorted() {
            guard let value = values[name] else { continue }
            switch value {
            case .null:
                continue
            case .array(let list):
                for element in list {
                    guard let text = element.plainText else { throw RouteError.unsupportedQueryValue(route: id, name: name) }
                    items.append(URLQueryItem(name: name, value: text))
                }
            default:
                guard let text = value.plainText else { throw RouteError.unsupportedQueryValue(route: id, name: name) }
                items.append(URLQueryItem(name: name, value: text))
            }
        }
        return items
    }

    /// The query as "a=1&b=two", percent-encoded, for ` + '`URLComponents.percentEncodedQuery`' + String.raw`. Nil when there is nothing to send.
    public func percentEncodedQuery(_ query: Query) throws -> String? {
        let items = try queryItems(query)
        if items.isEmpty { return nil }
        return items.map { "\(ContractEncoding.escape($0.name))=\(ContractEncoding.escape($0.value ?? ""))" }.joined(separator: "&")
    }
}

extension Route where Params == NoValue {
    /// The whole path of a route without parameters, ` + '`Routes.apiPrefix`' + String.raw` included.
    public func resolvedPath() throws -> String {
        try resolvedPath(NoValue())
    }
}

extension Route where Query == NoValue {
    /// A route without a query has no items.
    public func queryItems() -> [URLQueryItem] {
        []
    }
}

public enum ContractEncoding {
    /// The top-level fields of params or a query, as they would be sent.
    public static func fields<T: Encodable>(of value: T) throws -> [String: JSONValue] {
        let json = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
        if case .object(let fields) = json { return fields }
        return [:]
    }

    /// Percent-encodes everything but letters, digits and "-._~", so the result is safe as one path segment or one query value.
    public static func escape(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? text
    }

    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
}`;

// --- main ------------------------------------------------------------------

async function generate() {
  const contract = await loadContract();
  Timestamp = contract.timestamp;

  for (const file of contract.files) for (const { schema } of file.schemas) {
    const id = meta(schema).id;
    if (id && !namedFile.has(id)) namedFile.set(id, file.name);
  }
  // Named schemas first, so that an unnamed shape inside one belongs to it and not to the first route that uses it.
  for (const file of contract.files) {
    currentFile = file.name;
    for (const { schema } of file.schemas) {
      const id = meta(schema).id;
      if (id) namedNode(schema, id, {});
    }
  }
  const routes = [];
  const routeIds = new Set();
  for (const file of contract.files) {
    currentFile = file.name;
    for (const { key, route: r } of file.routes) {
      const where = `route ${r.id}`;
      if (routeIds.has(r.id)) fail(where, 'two routes with this id');
      routeIds.add(r.id);
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method)) fail(where, `method ${r.method} is not handled`);
      if (!['public', 'user', 'admin'].includes(r.access)) fail(where, `access "${r.access}" is not handled`);
      const base = pascal(r.id, where);
      const part = (name, schema, dir, binary) => {
        if (binary) return DATA;
        if (!schema) return NO_VALUE;
        const ref = typeOf(schema, { owner: null, hint: `${base}${name}`, where: `${where} ${name.toLowerCase()}`, dir, top: true });
        roots.push([ref, dir]);
        return ref;
      };
      if (r.consumes && r.body) fail(where, 'has both a file body (consumes) and a body schema');
      const entry = {
        key, route: r, file: file.name,
        params: part('Params', r.params, 'in', false),
        query: part('Query', r.query, 'in', false),
        body: part('Body', r.body, 'in', Boolean(r.consumes)),
        response: part('Response', r.response, 'out', Boolean(r.produces)),
      };
      for (const name of ['params', 'query']) {
        const ref = entry[name];
        if (ref !== NO_VALUE && !(ref.k === 'node' && ref.node.kind === 'struct')) fail(`${where} ${name}`, 'must be an object');
      }
      const names = [...r.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
      const have = entry.params === NO_VALUE ? [] : entry.params.node.fields.map((f) => f.key);
      for (const name of names) if (!have.includes(name)) fail(where, `the path has :${name} but the params do not`);
      routes.push(entry);
    }
  }
  // The socket: one union is only sent, the other only received.
  const socketFile = contract.files.find((f) => f.name === SOCKET.file);
  if (!readFileSync(join(contractDir, SOCKET.file), 'utf8').includes(`GET ${contract.prefix}${SOCKET.path},`)) {
    fail(SOCKET.file, `the socket is no longer described as "GET ${contract.prefix}${SOCKET.path}": set SOCKET.path to where it lives now`);
  }
  for (const [dir, exportName] of [['in', SOCKET.client], ['out', SOCKET.server]]) {
    const schema = socketFile?.exports[exportName];
    const id = schema && meta(schema).id;
    if (!id || namedNodes.get(id)?.style !== 'tagged') fail(`${SOCKET.file} ${exportName}`, 'the socket message union was not found as a named discriminated union');
    roots.push([{ k: 'node', node: namedNodes.get(id) }, dir]);
  }

  settleNames();
  for (const [ref, dir] of roots) mark(ref, dir);
  // Named schemas nothing refers to (ApiError): usable both ways.
  for (const node of namedNodes.values()) if (node.modes.size === 0) for (const dir of ['in', 'out']) mark({ k: 'node', node }, dir);

  const out = [];
  const allNodes = everyNode();
  const count = (kind) => allNodes.filter((n) => n.kind === kind).length;
  out.push(
    '// Contract.swift',
    '//',
    '// GENERATED from packages/contract/src by ios/tools/generate.mjs. DO NOT EDIT.',
    '// Regenerate:  npm run ios:contract            (from the repository root)',
    '// Check:       node ios/tools/generate.mjs --check   (fails when this file is stale)',
    '//',
    `// Contract: @slopify/contract ${contract.version}, API prefix ${contract.prefix}. The contract carries no API version number`,
    '// of its own; GET /capabilities answers with the running server\'s `apiVersion`.',
    `// ${routes.length} routes, ${allNodes.length} types (${count('struct')} structs, ${count('enum')} string enums, ${count('union')} unions).`,
    '//',
    '// How the contract is read:',
    '// - A schema with a name in the contract keeps it (Track, Session). What a route takes and answers is named',
    '//   after the route\'s id: GetAlbumParams, SearchQuery, LoginBody, GetHomeResponse; the elements of a list that',
    '//   is answered directly are ...ResponseItem. Unnamed shapes inside a type are nested in it and named after',
    '//   their field (Track.Gain, Session.Repeat; one element of `options` is Option). The same unnamed shape is',
    '//   one Swift type wherever it turns up: the first place owns it.',
    '// - Optional or nullable fields are Swift optionals and decode from a missing key and from null alike.',
    '//   Where a request tells the two apart the field is a double optional: nil leaves it out, .some(nil) sends null.',
    '//   A nullable field that a request must carry is sent as null when nil.',
    '// - A field with a default is optional in what is only sent (leave it out and the server fills it in) and',
    '//   always there in what is received.',
    '// - String enums take values this file does not know: they decode as `.unknown(value)` (see OpenStringEnum).',
    '//   Unions told apart by a field (`type`, `kind`, `mode`) that the app receives have `.unknown(tag)` likewise.',
    '// - Timestamps stay numbers: `Timestamp` is a Double of milliseconds since 1970, rounded to whole ones when sent.',
    '// - `Routes.x` are the contract\'s `routes.x`. Routes whose answer or body is a file use `Data`.',
    '',
    'import Foundation',
    '',
    ...SUPPORT.split('\n'),
    '',
    '/// Every route of the API, under the names the contract gives them.',
    'public enum Routes {',
    '    /// What every path starts with.',
    `    public static let apiPrefix = ${swiftString(contract.prefix)}`,
    '    /// The live connection (a WebSocket), under `apiPrefix`. Signed in by the Authorization header.',
    `    public static let sessionSocketPath = ${swiftString(SOCKET.path)}`,
    '}',
  );

  for (const file of contract.files) {
    const nodes = topNodes.filter((n) => n.file === file.name);
    const fileRoutes = routes.filter((r) => r.file === file.name);
    if (nodes.length === 0 && fileRoutes.length === 0) continue;
    out.push('', `// MARK: - ${file.name}`);
    for (const node of nodes) out.push('', ...emitNode(node, ''));
    if (fileRoutes.length) {
      out.push('', 'extension Routes {');
      fileRoutes.forEach(({ key, route: r, params, query, body, response }, n) => {
        if (n) out.push('');
        const notes = [`\`${r.method} ${r.path}\`, ${r.access === 'public' ? 'no sign-in' : r.access === 'admin' ? 'admins only' : 'signed in'}`];
        out.push(...docLines(`${r.summary}\n\n${notes.join('')}`, '    '));
        const args = [`id: ${swiftString(r.id)}`, `method: .${r.method.toLowerCase()}`, `path: ${swiftString(r.path)}`, `access: .${ident(r.access)}`];
        if (r.ticket) args.push('ticket: true');
        if (r.allowedDuringPasswordChange) args.push('allowedDuringPasswordChange: true');
        if (r.changes) args.push(`changes: ${swiftString(r.changes)}`);
        if (r.consumes) args.push(`consumes: ${swiftString(r.consumes)}`);
        if (r.produces) args.push(`produces: ${swiftString(r.produces)}`);
        out.push(`    public static let ${ident(camel(key, `routes.${key}`))} = Route<${[params, query, body, response].map((ref) => swift(ref, null)).join(', ')}>(`);
        out.push(`        ${args.join(', ')})`);
      });
      out.push('}');
    }
  }
  const keys = new Set();
  for (const { key } of routes) {
    const name = camel(key, `routes.${key}`);
    if (name === 'apiPrefix' || keys.has(name)) fail(`routes.${key}`, `two members of Routes would both be called ${name}`);
    keys.add(name);
  }
  return { text: `${out.join('\n')}\n`, routes: routes.length, types: allNodes.length };
}

try {
  const { text, routes, types } = await generate();
  const rel = 'ios/Generated/Contract.swift';
  if (process.argv.includes('--check')) {
    const current = existsSync(outFile) ? readFileSync(outFile, 'utf8') : null;
    if (current !== text) {
      console.error(`${rel} is ${current === null ? 'missing' : 'stale'}: run \`npm run ios:contract\` and commit the result.`);
      process.exit(1);
    }
    console.log(`${rel} is up to date (${routes} routes, ${types} types).`);
  } else {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, text);
    console.log(`Wrote ${rel}: ${routes} routes, ${types} types.`);
  }
} catch (error) {
  if (!(error instanceof GenError)) throw error;
  console.error(`ios/tools/generate.mjs: cannot turn the contract into Swift.\n  ${error.message}`);
  process.exit(1);
}
