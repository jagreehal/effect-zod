import type { SchemaIssue } from "effect"
import { Effect, Option, Schema, SchemaGetter } from "effect"
import * as z from "zod"
import type { Codec, Node, Path, Top } from "./bridge.ts"
import { codec, fieldsOf, fromZod, invalid, known } from "./bridge.ts"
import {
  delegated,
  effectAsZod,
  overrideOf,
  runnable,
  withoutChecks,
  withOverrides
} from "./effectOverride.ts"
import { checkName } from "./propertyNames.ts"
import type { ToEffect } from "./types.ts"
import { UnsupportedSchemaError } from "./UnsupportedSchemaError.ts"
import { checksOf, withChecks } from "./zodChecks.ts"
import {
  messageOf,
  missingMessage,
  saying,
  typeMessage
} from "./zodMessages.ts"

/**
 * Converts a Zod schema (Classic or Mini) into a native Effect Schema with the
 * same decoding behaviour. Codecs keep both directions; a one-way
 * `.transform` can decode but not encode, as in Zod.
 *
 * @throws UnsupportedSchemaError when a node can't be converted without
 * weakening validation.
 */
export function toEffect<T extends Node>(schema: T): ToEffect<T> {
  // SAFETY: the walker preserves Zod's input and output types node by node; the differential tests check it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- erased per-node types can't be re-derived
  return walk(schema, []) as ToEffect<T>
}

const cache = new WeakMap<Node, Top>()

// Nodes being converted right now: meeting one again means the schema is recursive through a getter.
const active = new Set<Node>()

function walk(node: Node, path: Path): Top {
  const cached = cache.get(node)

  if (cached !== undefined) {
    return cached
  }

  if (active.has(node)) {
    return Schema.suspend((): Codec => codec(walk(node, path)))
  }

  active.add(node)

  try {
    const result = annotate(convert(node, path), node)
    cache.set(node, result)

    return result
  } finally {
    active.delete(node)
  }
}

function convert(node: Node, path: Path): Top {
  const override = overrideOf(node)

  if (override !== undefined) {
    return override
  }

  const schema = base(node, path).annotate(saying(typeMessage(node)))

  return withChecks(isCoerced(node) ? coerced(schema, node) : schema, node)
}

// Zod's union error replaces whatever its members report.
function sayingAlways(schema: Top, message: string | undefined): Top {
  return message === undefined
    ? schema
    : codec(schema).pipe(
      Schema.catchDecoding(() => Effect.fail(invalid(undefined, message)))
    )
}

// A field whose key must be present, with Zod's message for when it isn't.
function required(schema: Top, node: Node): Top {
  const message = missingMessage(node)

  return message === undefined
    ? schema
    : schema.pipe(Schema.annotateKey({ messageMissingKey: message }))
}

function isCoerced(node: Node): boolean {
  const { def } = node._zod

  return "coerce" in def && def.coerce === true
}

// Zod coerces, then Effect's own schema holds the result, so later checks stay native.
function coerced(schema: Top, node: Node): Top {
  const zodNode = withoutChecks(node)

  return Schema.Unknown.pipe(Schema.decodeTo(codec(schema), {
    decode: SchemaGetter.transformEffect((u) => fromZod(zodNode, u)),
    encode: SchemaGetter.passthrough()
  }))
}

function annotate(schema: Top, node: Node): Top {
  const { title, description } = z.globalRegistry.get(node) ?? {}
  const titled = title === undefined ? schema : schema.annotate({ title })

  return description === undefined ? titled : titled.annotate({ description })
}

function base(node: Node, path: Path): Top {
  const n = known(node)
  const def = n._zod.def

  switch (def.type) {
    case "string":
      return Schema.String
    case "number":
      // Zod's number rejects NaN and ±Infinity: Effect's Finite does the same.
      return Schema.Finite
    case "boolean":
      return Schema.Boolean
    case "bigint":
      return Schema.BigInt
    case "symbol":
      return Schema.Symbol
    case "null":
      return Schema.Null
    case "undefined":
      return Schema.Undefined
    case "void":
      return Schema.Void
    case "never":
      return Schema.Never
    case "any":
      return Schema.Any
    case "unknown":
      return Schema.Unknown
    case "nan":
      return Schema.Number.annotate(saying(typeMessage(node))).check(
        Schema.makeFilter((u: number) => Number.isNaN(u), { expected: "NaN" })
      )
    case "date":
      return Schema.Date
    case "file":
      return Schema.File
    case "literal":
    case "enum":
      return literals(finiteValues(node) ?? [])
    case "template_literal":
      return templateLiteral(node, path)
    case "array":
      return Schema.Array(walk(def.element, [...path, "*"]))
    case "tuple":
      return tuple(def.items, def.rest, path)
    case "object":
      return object({
        properties: fieldsOf(def),
        catchall: def.catchall,
        message: typeMessage(node)
      }, path)
    case "record":
      return plainObjectsOnly(record(node, def, path), typeMessage(node))
    case "map":
      return Schema.ReadonlyMap(
        walk(def.keyType, path),
        walk(def.valueType, path)
      )
    case "set":
      return Schema.ReadonlySet(walk(def.valueType, path))
    case "union":
      return sayingAlways(
        union(def.options, def.inclusive === false, path),
        typeMessage(node)
      )
    case "intersection":
      return intersection(node, def, path)
    case "optional":
      return standaloneOptional(node, def.innerType, path)
    case "nullable":
      // Null first, as in Zod: an inner schema that takes anything must not see it.
      return firstOr(Schema.Null, walk(def.innerType, path))
    case "default":
      return withDefault(walk(def.innerType, path), () => def.defaultValue)
    case "prefault":
      return withPrefault(walk(def.innerType, path), () => def.defaultValue)
    case "nonoptional":
      return walk(def.innerType, path).check(
        Schema.makeFilter((u) => u !== undefined, { expected: "a value" })
      )
    case "readonly":
      // Zod also freezes the output; Effect's types are already readonly.
      return walk(def.innerType, path)
    case "lazy":
      return Schema.suspend((): Codec => codec(walk(def.getter(), path)))
    case "pipe":
      return pipe(def, path)
    case "transform":
      return oneWay(Schema.Unknown, Schema.Unknown, node)
    case "catch":
      return withCatch(node, def.innerType, path)
    case "custom":
      // The node is its own check: withChecks runs it, with its message.
      return Schema.Unknown
    // Covers types that other Zod versions in the peer range have.
    default:
      throw new UnsupportedSchemaError(path, `z.${def.type}()`)
  }
}

// `isPartial` isn't on every Zod version's record def type; read it defensively.
function isPartial(def: z.core.$ZodRecordDef): boolean {
  return "partial" in def && def.partial
}

function literals(values: ReadonlyArray<z.core.util.Literal>): Top {
  const [only, ...rest] = values.map((value) => {
    if (value === null) {
      return Schema.Null
    }

    return value === undefined ? Schema.Undefined : Schema.Literal(value)
  })

  if (only === undefined) {
    return Schema.Never
  }

  return rest.length === 0 ? only : Schema.Union([only, ...rest])
}

// Zod compiles a template literal to one regex; reuse it so both agree exactly.
function templateLiteral(node: Node, path: Path): Top {
  const pattern = node._zod.pattern

  if (pattern === undefined) {
    throw new UnsupportedSchemaError(
      path,
      "a template literal without a pattern"
    )
  }

  return Schema.String.annotate(saying(typeMessage(node))).check(
    Schema.isPattern(pattern)
  )
}

function tuple(items: ReadonlyArray<Node>, rest: Node | null, path: Path): Top {
  const elements = items.map((item, i) => element(item, [...path, i]))
  const fixed = Schema.Tuple(elements)

  return rest === null
    ? fixed
    : Schema.TupleWithRest(fixed, [walk(rest, [...path, "*"])])
}

function element(node: Node, path: Path): Top {
  const def = known(node)._zod.def

  if (def.type !== "optional") {
    return walk(node, path)
  }

  // An override replaces the value schema; the key stays optional.
  if (overrideOf(node) !== undefined) {
    return Schema.optionalKey(walk(node, path))
  }

  const inner = walk(def.innerType, path)

  // The optional node's own checks (z.string().optional().refine(...)) see undefined too.
  return node instanceof z.core.$ZodExactOptional
    ? Schema.optionalKey(withChecks(inner, node))
    : Schema.optionalKey(withChecks(orUndefined(inner, def.innerType), node))
}

// Zod's optional passes undefined through unseen, unless the inner schema has its own answer for it (a default).
function orUndefined(inner: Top, innerNode: Node): Top {
  return innerNode._zod.optin === undefined
    ? undefinedOr(inner)
    : Schema.UndefinedOr(inner).annotate(saying(messageOf(inner)))
}

// Undefined first: an inner schema that takes anything (a coercion) must not see it.
function undefinedOr(inner: Top): Top {
  return firstOr(Schema.Undefined, inner)
}

// The union answers a wrong type with the inner schema's message, as Zod's wrappers do.
function firstOr(first: Top, inner: Top): Top {
  return Schema.Union([first, inner]).annotate(saying(messageOf(inner)))
}

// How Zod treats an absent key: required (no optin), left out unchecked
// (optional in and out), or decoded as undefined (a default, maybe wrapped).
function field(node: Node, path: Path): Top {
  const def = known(node)._zod.def
  const { optin, optout } = node._zod

  // An override replaces the value schema; Zod still decides if the key may be absent.
  if (overrideOf(node) !== undefined) {
    return optin === undefined
      ? walk(node, path)
      : Schema.optionalKey(walk(node, path))
  }

  if (def.type === "default") {
    const inner = walk(def.innerType, path)

    return encodeMissing(withChecks(
      defaulted(
        Schema.optionalKey(undefinedOr(inner)),
        inner,
        () => def.defaultValue
      ),
      node
    ))
  }

  if (def.type === "prefault") {
    return encodeMissing(withChecks(
      walk(def.innerType, path).pipe(
        Schema.withDecodingDefault(Effect.sync(() => def.defaultValue))
      ),
      node
    ))
  }

  if (optin === undefined) {
    return required(walk(node, path), node)
  }

  if (optin === "optional" && optout === "optional") {
    return def.type === "optional"
      ? element(node, path)
      : Schema.optionalKey(walk(node, path))
  }

  return encodeMissing(
    walk(node, path).pipe(
      Schema.withDecodingDefault(Effect.succeed(undefined))
    )
  )
}

// Zod encodes a missing key's undefined through the field schema too, so a
// default or prefault whose inner schema rejects undefined fails.
function encodeMissing(schema: Top): Top {
  return schema.pipe(Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.passthrough(),
    encode: SchemaGetter.transformOptional((o: Option.Option<unknown>) =>
      Option.some(Option.getOrUndefined(o))
    )
  }))
}

function object(
  { properties, catchall, message }: {
    readonly properties: Readonly<Record<string, Node>>
    readonly catchall: Node | undefined
    readonly message: string | undefined
  },
  path: Path
): Top {
  const fields: Record<string, Top> = {}

  for (const [key, value] of Object.entries(properties)) {
    checkName(key, value, path)
    fields[key] = field(value, [...path, key])
  }

  const objectOnly = Schema.makeFilter((v) =>
    z.core.util.isObject(v) || (message ?? "Expected an object")
  )

  // Effect's empty struct returns its input as is; Zod's empty object keeps no keys.
  if (Object.keys(fields).length === 0 && catchall === undefined) {
    return Schema.Struct({}).check(objectOnly).pipe(
      Schema.decodeTo(Schema.Struct({}), {
        decode: SchemaGetter.transform(() => ({})),
        encode: SchemaGetter.passthrough()
      })
    )
  }

  const struct = Schema.Struct(fields).annotate(saying(message))

  const withRest = catchall === undefined
    ? struct
    : Schema.StructWithRest(struct, [
      undeclared(
        Object.keys(fields),
        // A strict object's error covers its extra keys too.
        catchall._zod.def.type === "never"
          ? Schema.Never.annotate(saying(message))
          : walk(catchall, [...path, "*"])
      )
    ])

  // Zod accepts only non-array objects; an Effect struct takes any non-nullish value.
  return withRest.check(objectOnly)
}

// Effect checks a rest record against declared keys too; Zod's catchall covers only the others.
function undeclared(declared: ReadonlyArray<string>, value: Top) {
  const keys = new Set(declared)

  return Schema.Record(
    Schema.String.check(Schema.makeFilter((k: string) => !keys.has(k))),
    value
  )
}

// The values of an enum or literal schema; undefined for an open key type.
function finiteValues(
  node: Node
): ReadonlyArray<z.core.util.Literal> | undefined {
  const def = known(node)._zod.def

  if (def.type === "enum") {
    return z.core.util.getEnumValues(def.entries)
  }

  return def.type === "literal" ? def.values : undefined
}

// Zod records take plain objects only; Effect's take any non-array object
// (a Date decodes to {}), so check the raw input first.
function plainObjectsOnly(schema: Top, message: string | undefined): Top {
  return Schema.Unknown.check(
    Schema.makeFilter((v) =>
      z.core.util.isPlainObject(v) || (message ?? "Expected a plain object")
    )
  ).pipe(Schema.decodeTo(codec(schema)))
}

function record(node: Node, def: z.core.$ZodRecordDef, path: Path): Top {
  const { keyType, valueType } = def
  const values = finiteValues(keyType)

  // A loose record passes nonmatching keys through, which no Effect record does.
  if ("mode" in def && def.mode === "loose") {
    return delegated(node, path, "an EffectOverride inside a loose record")
  }

  if (isCoerced(keyType)) {
    return delegated(
      node,
      path,
      "an EffectOverride inside a record with coerced keys"
    )
  }

  // Zod runs a checked enum key at parse time and keys the output by its result.
  if (values !== undefined && checksOf(keyType).length > 0) {
    return delegated(
      node,
      path,
      "an EffectOverride inside a record with checked enum keys"
    )
  }

  if (values !== undefined) {
    return finiteRecord(def, values, path)
  }

  const key = recordKey(walk(keyType, path), path)
  const typed = Schema.Record(key, walk(valueType, [...path, "*"]))

  // Effect drops a key its key schema rejects; Zod rejects the input. Check keys first.
  const keysValid =
    key.ast._tag === "String" || key.ast._tag === "TemplateLiteral"
      ? Schema.isPropertyNames(codec(key))
      : Schema.isPropertyNames(
        Schema.Union([Schema.String, Schema.Symbol]).check(
          Schema.makeFilter((k: PropertyKey) => zodAcceptsKey(keyType, k))
        )
      )

  // Symbol keys too: Zod checks them, and a symbol-keyed record keeps them.
  return Schema.Record(
    Schema.Union([Schema.String, Schema.Symbol]),
    Schema.Unknown
  ).check(keysValid).pipe(
    Schema.decodeTo(codec(typed))
  )
}

// Finite keys: Zod requires each key (unless partial) and rejects others.
function finiteRecord(
  def: z.core.$ZodRecordDef,
  values: ReadonlyArray<unknown>,
  path: Path
): Top {
  const partial = isPartial(def)
  const value = walk(def.valueType, [...path, "*"])
  const fields: Record<string, Top> = {}

  for (const key of values) {
    if (!Schema.is(Schema.String)(key)) {
      throw new UnsupportedSchemaError(path, "a non-string record key")
    }

    fields[key] = partial ? Schema.optionalKey(value) : value
  }

  // A partial record checks every own key, symbols too; an exhaustive one ignores symbols.
  const struct = Schema.StructWithRest(Schema.Struct(fields), [
    undeclared(Object.keys(fields), Schema.Never),
    ...(partial ? [Schema.Record(Schema.Symbol, Schema.Never)] : [])
  ])

  return partial ? struct : withMissingKeys(struct, Object.keys(fields))
}

// An exhaustive Zod record runs the value schema on a missing key's undefined,
// in both directions, and keeps the key.
function withMissingKeys(struct: Top, keys: ReadonlyArray<string>): Top {
  const fill = SchemaGetter.transform((value: unknown) =>
    z.core.util.isPlainObject(value)
      ? { ...Object.fromEntries(keys.map((k) => [k, undefined])), ...value }
      : value
  )

  return Schema.Unknown.pipe(
    Schema.decodeTo(codec(struct), {
      decode: fill,
      encode: SchemaGetter.passthrough()
    }),
    Schema.decodeTo(Schema.Unknown, {
      decode: SchemaGetter.passthrough(),
      encode: fill
    })
  )
}

// Zod's rule for a record key: the key itself, or failing that a numeric key as a number.
function zodAcceptsKey(keyType: Node, key: PropertyKey): boolean {
  return key === "__proto__" || z.safeParse(keyType, key).success ||
    (Schema.is(Schema.String)(key) && z.core.regexes.number.test(key) &&
      z.safeParse(keyType, Number(key)).success)
}

function recordKey(schema: Top, path: Path): Schema.Record.Key {
  if (!isRecordKey(schema)) {
    throw new UnsupportedSchemaError(
      path,
      "a record key that isn't string-like"
    )
  }

  return schema
}

const recordKeyTags = new Set([
  "String",
  "Number",
  "Symbol",
  "TemplateLiteral",
  "Literal",
  "Union"
])

function isRecordKey(schema: Top): schema is Top & Schema.Record.Key {
  return recordKeyTags.has(schema.ast._tag)
}

function union(
  options: ReadonlyArray<Node>,
  exclusive: boolean,
  path: Path
): Top {
  const members = options.map((o) => walk(o, path))
  const [only, ...rest] = members

  if (only === undefined) {
    return Schema.Never
  }

  if (rest.length === 0) {
    return only
  }

  return Schema.Union(members, { mode: exclusive ? "oneOf" : "anyOf" })
}

// Effect has no general intersection; two plain objects merge into one.
function intersection(
  node: Node,
  { left, right }: z.core.$ZodIntersectionDef,
  path: Path
): Top {
  const l = known(left)._zod.def
  const r = known(right)._zod.def

  if (
    l.type !== "object" || r.type !== "object" || l.catchall !== undefined ||
    r.catchall !== undefined
  ) {
    throw new UnsupportedSchemaError(
      path,
      "an intersection of anything but two plain objects"
    )
  }

  const [lFields, rFields] = [fieldsOf(l), fieldsOf(r)]
  const overlap = Object.keys(lFields).filter((k) => Object.hasOwn(rFields, k))

  if (overlap.length > 0) {
    throw new UnsupportedSchemaError(
      path,
      `an intersection with overlapping keys: ${overlap.join(", ")}`
    )
  }

  // A member's own checks and overwrites see only its own parsed fields, and
  // its output is what Zod merges, so a refined member means Zod runs the whole thing.
  if (checksOf(left).length === 0 && checksOf(right).length === 0) {
    return object({
      properties: { ...lFields, ...rFields },
      catchall: undefined,
      message: undefined
    }, path)
  }

  const refined = {
    ...node._zod.def,
    left: withOverrides(left),
    right: withOverrides(right)
  }

  return delegated(
    z.core.util.clone(node, refined),
    path,
    "an EffectOverride nested inside a refined intersection member"
  )
}

function standaloneOptional(node: Node, inner: Node, path: Path): Top {
  const schema = walk(inner, path)

  // Outside an object, exactOptional can't be missing, so it's just the inner schema.
  return node instanceof z.core.$ZodExactOptional
    ? schema
    : orUndefined(schema, inner)
}

// Zod's default replaces undefined (or a missing key) with an output value as
// is: neither decoded nor checked by the inner schema. So the decoded side is
// Unknown; encoding still goes through the inner schema.
function defaulted(from: Top, inner: Top, value: () => unknown): Top {
  const innerTakes = Schema.is(Schema.toType(codec(inner)))

  return from.pipe(Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.withDefault(Effect.sync(value)),
    // Zod encodes through the inner schema alone, on undefined for a missing
    // key too, so either only works if the inner schema takes undefined.
    encode: SchemaGetter.transformOptionalEffect((o) =>
      Option.getOrUndefined(o) === undefined && !innerTakes(undefined)
        ? Effect.fail(invalid(undefined, "a default can't encode undefined"))
        : Effect.succeed(o)
    )
  }))
}

function withDefault(inner: Top, value: () => unknown): Top {
  return defaulted(undefinedOr(inner), inner, value)
}

// Zod's prefault replaces undefined with an input value, then decodes it.
function withPrefault(inner: Top, value: () => unknown): Top {
  return Schema.UndefinedOr(Schema.toEncoded(codec(inner))).pipe(
    Schema.decodeTo(codec(inner), {
      decode: SchemaGetter.transform((u) => (u === undefined ? value() : u)),
      encode: SchemaGetter.passthrough()
    })
  )
}

function pipe(def: z.core.$ZodPipeDef, path: Path): Top {
  const { in: inNode, out: outNode } = def
  const from = walk(inNode, path)

  const { transform, reverseTransform } = def

  if (transform !== undefined && reverseTransform !== undefined) {
    return twoWay(from, walk(outNode, path), { transform, reverseTransform })
  }

  if (known(outNode)._zod.def.type === "transform") {
    return oneWay(from, Schema.Unknown, outNode)
  }

  // A plain pipe validates with `in`, then with `out`.
  return from.pipe(Schema.decodeTo(codec(walk(outNode, path))))
}

type ZodTransform<I, O> = (input: I, payload: z.core.ParsePayload<I>) => O

function runTransform<I, O>(
  f: ZodTransform<I, O>,
  input: I
): Effect.Effect<O, SchemaIssue.Issue> {
  return Effect.suspend(() => {
    const payload: z.core.ParsePayload<I> = { value: input, issues: [] }
    const output = f(input, payload)

    if (output instanceof Promise) {
      return Effect.fail(
        invalid(input, "an async Zod transform can't run in a sync decode")
      )
    }

    const [first] = payload.issues

    return first === undefined
      ? Effect.succeed(output)
      : Effect.fail(invalid(input, first.message ?? "Invalid input"))
  })
}

function twoWay(
  from: Top,
  to: Top,
  { transform, reverseTransform }: Required<
    Pick<z.core.$ZodPipeDef, "transform" | "reverseTransform">
  >
): Top {
  return from.pipe(Schema.decodeTo(codec(to), {
    decode: SchemaGetter.transformEffect((u) => runTransform(transform, u)),
    encode: SchemaGetter.transformEffect((u) =>
      runTransform(reverseTransform, u)
    )
  }))
}

// A one-way Zod transform decodes but can't encode, in Zod and here.
function oneWay(from: Top, to: Top, transformNode: Node): Top {
  return codec(from).pipe(Schema.decodeTo(codec(to), {
    decode: SchemaGetter.transformEffect((u) => fromZod(transformNode, u)),
    encode: SchemaGetter.forbidden(() => "a one-way Zod transform can't encode")
  }))
}

// Zod's catch returns its fallback unchecked, so the decoded side is Unknown;
// encoding goes through the inner schema, as in Zod.
function withCatch(node: Node, innerType: Node, path: Path): Top {
  const inner = walk(innerType, path)

  // An inner EffectOverride still decides what falls back.
  const overridden = { ...node._zod.def, innerType: effectAsZod(innerType) }

  const zodNode = runnable(
    z.core.util.clone(node, overridden),
    path,
    "an EffectOverride nested inside a .catch() schema"
  )

  return Schema.Unknown.pipe(Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.transformEffect((u) => fromZod(zodNode, u)),
    encode: SchemaGetter.transformEffect((v) =>
      Schema.encodeUnknownEffect(codec(inner))(v).pipe(
        Effect.mapError((e) => e.issue)
      )
    )
  }))
}
