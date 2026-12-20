import {
  Option,
  Schema,
  SchemaAST as AST,
  SchemaRepresentation as R
} from "effect"
import * as z from "zod"
import type { Path } from "./bridge.ts"
import { effectCodec, fromExit } from "./bridge.ts"
import { applyChecks, flatten } from "./effectChecks.ts"
import { checkName } from "./propertyNames.ts"
import type { ToZod } from "./types.ts"
import { UnsupportedSchemaError } from "./UnsupportedSchemaError.ts"
import { withZodOverrides, zodOverrideOf } from "./zodOverride.ts"

type Zod = z.ZodType

/**
 * Converts an Effect Schema into a native Zod schema with the same decoding
 * behaviour. Transformations become `z.codec`s that run Effect's own parser,
 * so `z.encode` works too.
 *
 * Known differences: Zod's number rejects NaN and ±Infinity (JSON can't carry
 * them), and Zod drops an own `__proto__` key.
 *
 * @throws UnsupportedSchemaError when a node can't be converted without
 * weakening validation.
 */
export function toZod<S extends Schema.Top>(schema: S): ToZod<S> {
  // SAFETY: walk builds a ZodObject for every Struct and keeps Type/Encoded per node; the type tests check it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- erased per-node types can't be re-derived
  return walk(schema.ast, []) as ToZod<S>
}

// AST nodes are immutable and shared, so one Zod schema per node keeps
// recursive and repeated schemas cheap and reference-stable.
const cache = new WeakMap<AST.AST, Zod>()

function walk(ast: AST.AST, path: Path): Zod {
  const cached = cache.get(ast)

  if (cached !== undefined) {
    return cached
  }

  const result = annotate(convert(ast, path), ast)
  cache.set(ast, result)

  return result
}

function convert(ast: AST.AST, path: Path): Zod {
  const override = zodOverrideOf(ast)

  if (override !== undefined) {
    return override
  }

  if (ast.encoding !== undefined) {
    return codec(ast, path)
  }

  return applyChecks(withTypeMessage(base(ast, path), ast), ast)
}

const text = (u: unknown) => (Schema.is(Schema.String)(u) ? u : undefined)

const typeIssues = new Set([
  "invalid_type",
  "invalid_value",
  "invalid_union",
  "custom"
])

// Effect's message annotation covers the type; Zod's error also covers checks, so leave those be.
function withTypeMessage(schema: Zod, ast: AST.AST): Zod {
  const message = text(ast.annotations?.message)
  const missing = text(ast.context?.annotations?.messageMissingKey) ?? message

  if (missing === undefined) {
    return schema
  }

  const error: z.core.$ZodErrorMap = (issue) => {
    if (!typeIssues.has(issue.code) && !AST.isTemplateLiteral(ast)) {
      return undefined
    }

    return issue.input === undefined ? missing : message
  }

  return z.core.util.clone(schema, { ...schema.def, error })
}

function annotate(schema: Zod, ast: AST.AST): Zod {
  const meta: z.core.GlobalMeta = {}
  const title = AST.resolveTitle(ast)
  const description = AST.resolveDescription(ast)

  if (title !== undefined) {
    meta.title = title
  }

  if (description !== undefined) {
    meta.description = description
  }

  return Object.keys(meta).length === 0 ? schema : schema.meta(meta)
}

const codecOf = (ast: AST.AST) =>
  Schema.make<Schema.Codec<unknown, unknown>>(ast)

// A node with an encoding decodes from its encoded side to its type side. Zod
// validates both ends; Effect's parser does the transformation, so Class
// construction and custom getters behave exactly as in Effect.
function codec(ast: AST.AST, path: Path): Zod {
  return z.codec(
    walk(AST.toEncoded(ast), path),
    walk(AST.toType(ast), path),
    effectCodec(codecOf(ast))
  )
}

// Runs Effect both ways for a shape Zod has no equivalent of: exact, but opaque to JSON Schema.
function viaEffect(ast: AST.AST): Zod {
  return z.codec(z.unknown(), z.unknown(), effectCodec(codecOf(ast)))
}

function base(ast: AST.AST, path: Path): Zod {
  switch (ast._tag) {
    case "String":
      return z.string()
    case "Number":
      // Stricter than Effect: rejects NaN and ±Infinity, which JSON can't carry. Exact would break z.toJSONSchema.
      return z.number()
    case "Boolean":
      return z.boolean()
    case "BigInt":
      return z.bigint()
    case "Symbol":
      return z.symbol()
    case "Null":
      return z.null()
    case "Undefined":
      return z.undefined()
    case "Void":
      return z.void()
    case "Never":
      return z.never()
    case "Unknown":
      return z.unknown()
    case "Any":
      return z.any()
    case "Literal":
      return z.literal(ast.literal)
    case "Enum":
      return z.enum(Object.fromEntries(ast.enums))
    case "TemplateLiteral":
      return templateLiteral(ast)
    case "Arrays":
      return arrays(ast, path)
    case "Objects":
      return objects(ast, path)
    case "Union":
      return union(ast, path)
    case "Suspend":
      return z.lazy(() => walk(ast.thunk(), path))
    case "Declaration":
      return declaration(ast, path)
    case "UniqueSymbol":
    case "ObjectKeyword":
      return byEffect(ast)
    // Covers nodes that later Effect versions in the peer range add.
    default:
      throw new UnsupportedSchemaError(path, "an unknown schema node")
  }
}

// The pattern Effect emits for JSON Schema, so both accept the same strings ("1e+308" included).
function templateLiteral(ast: AST.TemplateLiteral): Zod {
  const { schema } = Schema.toJsonSchemaDocument(codecOf(ast))

  return Schema.is(Schema.String)(schema.pattern)
    ? z.string().regex(new RegExp(schema.pattern))
    : byEffect(ast)
}

// Validates with Effect itself: exact, but opaque to JSON Schema.
function byEffect(ast: AST.AST): Zod {
  const is = Schema.is(codecOf(ast))

  return z.custom((value) => is(value))
}

// Effect keeps optionality on the node's context. optionalKey means a missing
// key only (exactOptional); optional's type is already `T | undefined`, so
// exactOptional of it is Zod's optional.
function optionality(ast: AST.AST, schema: Zod): Zod {
  return ast.context?.isOptional === true ? z.exactOptional(schema) : schema
}

function nonEmpty(items: ReadonlyArray<Zod>, path: Path): [Zod, ...Array<Zod>] {
  const [first, ...rest] = items

  if (first === undefined) {
    throw new UnsupportedSchemaError(path, "an empty member list")
  }

  return [first, ...rest]
}

function arrays(ast: AST.Arrays, path: Path): Zod {
  const [rest, ...post] = ast.rest

  if (post.length > 0) {
    throw new UnsupportedSchemaError(
      path,
      "array elements after a rest element"
    )
  }

  const restSchema = rest === undefined ? undefined : walk(rest, [...path, "*"])

  if (ast.elements.length === 0) {
    return restSchema === undefined
      ? z.tuple([])
      : z.array(restSchema)
  }

  const items = nonEmpty(
    ast.elements.map((element, i) =>
      optionality(element, walk(element, [...path, i]))
    ),
    path
  )

  return restSchema === undefined ? z.tuple(items) : z.tuple(items, restSchema)
}

function objects(ast: AST.Objects, path: Path): Zod {
  const properties: Record<string, Zod> = {}
  const [index, ...more] = ast.indexSignatures

  for (const ps of ast.propertySignatures) {
    if (!Schema.is(Schema.String)(ps.name)) {
      throw new UnsupportedSchemaError(path, "symbol or number property keys")
    }

    properties[ps.name] = property(ps, [...path, ps.name])
  }

  if (index === undefined) {
    // Effect's empty struct accepts any value but null and undefined, unchanged.
    return ast.propertySignatures.length === 0
      ? z.unknown().refine(
        (v) => v !== null && v !== undefined,
        "Expected a value"
      )
      : plainObject(ast, properties, path)
  }

  if (ast.propertySignatures.length === 0) {
    // Effect picks the keys and Zod checks the values only when nothing can
    // collide or reorder: one signature whose key Effect neither transforms nor normalises.
    return more.length === 0 && index.parameter.encoding === undefined &&
        !AST.isNumber(index.parameter) && !hasCustomFilter(index.parameter)
      ? records(index, path)
      : effectRecord(ast, path)
  }

  // Effect checks its index signature against declared keys too, on both sides
  // of any transformation, so Effect runs it.
  return viaEffect(withZodOverrides(ast, path))
}

function plainObject(
  ast: AST.Objects,
  properties: Record<string, Zod>,
  path: Path
): Zod {
  // Zod skips a declared "__proto__", so the field would go unchecked.
  if (ast.propertySignatures.some((ps) => ps.name === "__proto__")) {
    throw new UnsupportedSchemaError(path, "a property named __proto__")
  }

  for (const [key, value] of Object.entries(properties)) {
    checkName(key, value, path)
  }

  return z.object(properties)
}

// Effect runs a key's filters between the values' filters, and a custom filter
// can tell. A ZodOverride on the key replaces them, so it doesn't count.
function hasCustomFilter(key: AST.AST): boolean {
  return key.checks !== undefined &&
    zodOverrideOf(key) === undefined &&
    flatten(key.checks).some((f) => f.annotations?.representation === undefined)
}

const anyRecord = z.record(z.union([z.string(), z.symbol()]), z.unknown())

// Effect drops keys its key schema rejects, where Zod rejects the input; so
// Effect picks the keys before Zod checks the values. Only for one signature
// with an untransformed, non-numeric key, so no two keys can collide.
function records(signature: AST.IndexSignature, path: Path): Zod {
  const { parameter } = signature
  const value = walk(signature.type, [...path, "*"])
  // Still fails loudly on a key Zod can't express.
  recordKey(walk(parameter, path), path)

  // A record of any key decodes and encodes nothing but its keys; it needs no services.
  const keyed = Schema.make<Schema.Codec<z.output<typeof anyRecord>>>(
    Schema.Record(Schema.make<Schema.Record.Key>(parameter), Schema.Unknown).ast
  )

  const decodeKeys = Schema.decodeUnknownExit(keyed)
  const encodeKeys = Schema.encodeUnknownExit(keyed)

  // Effect already checked the keys; a key override only restricts them, so the record stays partial.
  const outKey = recordKey(outputKey(parameter), path)

  // Effect decides which inputs are records (any non-array object: a Date is {}).
  const withValues = z.codec(z.unknown(), z.partialRecord(outKey, value), {
    decode: (input, ctx) => fromExit(decodeKeys(input), ctx),
    encode: (output) => output
  })

  // Encoding drops the keys Effect would before Zod encodes their values.
  return z.codec(withValues, z.unknown(), {
    decode: (output) => output,
    encode: (output, ctx) => fromExit(encodeKeys(output), ctx)
  })
}

// Effect transforms or normalises keys (" x " to "x", "01" to "1") and settles
// the collisions, signature by signature, in its own order, so Effect runs it.
function effectRecord(ast: AST.Objects, path: Path): Zod {
  if (
    ast.indexSignatures.some((s) => zodOverrideOf(s.parameter) !== undefined)
  ) {
    throw new UnsupportedSchemaError(
      path,
      "a ZodOverride on the key of a record Effect runs itself"
    )
  }

  return viaEffect(withZodOverrides(ast, path))
}

// A key's ZodOverride still decides which keys Zod accepts.
function outputKey(parameter: AST.AST): Zod {
  const override = zodOverrideOf(parameter)

  if (override !== undefined) {
    return override
  }

  return AST.isSymbol(parameter) ? z.symbol() : z.string()
}

const recordKeyTypes = new Set([
  "string",
  "number",
  "symbol",
  "literal",
  "enum",
  "template_literal",
  "union",
  "pipe"
])

function recordKey(schema: Zod, path: Path): z.core.$ZodRecordKey {
  if (!isRecordKey(schema)) {
    throw new UnsupportedSchemaError(path, `a ${schema.def.type} record key`)
  }

  return schema
}

function isRecordKey(schema: Zod): schema is Zod & z.core.$ZodRecordKey {
  return recordKeyTypes.has(schema.def.type)
}

// Zod never runs a property's schema for a missing key, so a decoding default
// (Schema.withDecodingDefault) moves to `.default`, behind a getter so dynamic
// defaults stay dynamic. Detecting one means decoding `{}` once, here.
function property(ps: AST.PropertySignature, path: Path): Zod {
  // A field's input optionality lives on its encoded side (withDecodingDefault puts it there).
  const optionalInput = ps.type.context?.isOptional === true ||
    AST.toEncoded(ps.type).context?.isOptional === true

  const schema = optionalInput
    ? z.exactOptional(walk(ps.type, path))
    : walk(ps.type, path)

  if (!optionalInput || ps.type.encoding === undefined) {
    return schema
  }

  // The same property under a fixed key, so the decoded result is typed.
  const single = Schema.make<
    Schema.Codec<{ readonly value?: unknown }, unknown>
  >(
    new AST.Objects([new AST.PropertySignature("value", ps.type)], [])
  )

  // Present-with-any-value (null included) means Effect decoded a default.
  const decodeMissing = () =>
    Option.flatMap(
      Schema.decodeUnknownOption(single)({}),
      (decoded) =>
        "value" in decoded ? Option.some(decoded.value) : Option.none()
    )

  if (Option.isNone(decodeMissing())) {
    return schema
  }

  // Zod's .default also fires for an explicit undefined: only exact when Effect accepts one too.
  if (Option.isNone(Schema.decodeUnknownOption(single)({ value: undefined }))) {
    throw new UnsupportedSchemaError(
      path,
      "a default for a missing key that rejects an explicit undefined"
    )
  }

  return walk(ps.type, path).default(() =>
    Option.getOrUndefined(decodeMissing())
  )
}

function union(ast: AST.Union, path: Path): Zod {
  const literals = ast.types.flatMap((
    t
  ) => (AST.isLiteral(t) && t.checks === undefined &&
      t.annotations === undefined
    ? [t.literal]
    : [])
  )

  if (literals.length > 0 && literals.length === ast.types.length) {
    return z.literal(literals)
  }

  const members = ast.types.map((t) => walk(t, path))
  const [only, ...others] = members

  if (only === undefined) {
    return z.never()
  }

  if (others.length === 0) {
    return only
  }

  return ast.options?.mode === "oneOf" ? z.xor(members) : z.union(members)
}

const RepresentationId = Schema.Struct({ id: Schema.String })

type DeclarationRule = (ast: AST.Declaration, path: Path) => Zod

const declarations = new Map<string, DeclarationRule>([
  [R.DateReviver.id, () => z.date()],
  [R.URLReviver.id, () => z.instanceof(URL)],
  [R.Uint8ArrayReviver.id, () => z.instanceof(Uint8Array)],
  [R.FileReviver.id, () => z.file()],
  [
    R.ReadonlyMapReviver.id,
    (ast, path) =>
      z.map(walk(param(ast, 0, path), path), walk(param(ast, 1, path), path))
  ],
  [
    R.ReadonlySetReviver.id,
    (ast, path) => z.set(walk(param(ast, 0, path), path))
  ]
])

function param(ast: AST.Declaration, i: number, path: Path): AST.AST {
  const p = ast.typeParameters[i]

  if (p === undefined) {
    throw new UnsupportedSchemaError(
      path,
      `a declaration without type parameter ${i}`
    )
  }

  return p
}

function declaration(ast: AST.Declaration, path: Path): Zod {
  const id = Schema.decodeUnknownOption(RepresentationId)(
    ast.annotations?.representation
  )

  const known = Option.flatMapNullishOr(id, ({ id }) => declarations.get(id))

  return Option.isSome(known) ? known.value(ast, path) : byEffect(ast)
}
