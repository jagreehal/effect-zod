import { Cause, Effect, Exit, Schema, SchemaGetter, SchemaIssue } from "effect"
import * as z from "zod"

export type Top = Schema.Top

export type Codec = Schema.Codec<unknown, unknown>

export type Path = ReadonlyArray<PropertyKey>

export type Node = z.core.$ZodType

// Effect's Codec, for APIs that need one; every walked schema is service-free.
export function codec(schema: Top): Codec {
  // SAFETY: walk only builds schemas from service-free parts, so decoding and encoding need no services.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Top erases that
  return schema as Codec
}

// SAFETY: every Zod type is one of $ZodTypes; switching on def.type narrows it.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Zod's public $ZodType doesn't expose the union
export const known = (node: Node): z.core.$ZodTypes => node as z.core.$ZodTypes

export function fieldsOf(
  def: z.core.$ZodObjectDef
): Readonly<Record<string, Node>> {
  return def["shape"]
}

// Runs a Zod schema both ways: exact, but opaque to JSON Schema.
export function viaZod(node: Node): Top {
  return Schema.Unknown.pipe(Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.transformEffect((u) => fromZod(node, u)),
    encode: SchemaGetter.transformEffect((v) =>
      Effect.try({
        try: () => z.safeEncode(node, v),
        catch: (e) => invalid(v, String(e))
      }).pipe(Effect.flatMap((result) =>
        result.success
          ? Effect.succeed(result.data)
          : Effect.fail(zodIssue(result.error, v))
      ))
    )
  }))
}

export function fromZod<T extends Node>(
  node: T,
  input: z.input<T>
): Effect.Effect<z.output<T>, SchemaIssue.Issue> {
  return Effect.suspend(() => {
    const result = z.safeParse(node, input)

    return result.success
      ? Effect.succeed(result.data)
      : Effect.fail(zodIssue(result.error, input))
  })
}

// Zod's issues as Effect's, keeping each message and path.
export function zodIssue(
  error: z.core.$ZodError,
  input: unknown
): SchemaIssue.Issue {
  const [first, ...rest] = error.issues.map(({ path, message }) =>
    path.length === 0
      ? invalid(input, message)
      : new SchemaIssue.Pointer(path, invalid(input, message))
  )

  if (first === undefined) {
    return invalid(input, error.message)
  }

  return rest.length === 0
    ? first
    : new SchemaIssue.Composite(Schema.Unknown.ast, [first, ...rest], input)
}

export function invalid(input: unknown, message: string): SchemaIssue.Issue {
  return new SchemaIssue.InvalidValue({ message }, input)
}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1()

/** An Effect issue as messages with paths, the form Zod reports. */
export function describeIssue(
  issue: SchemaIssue.Issue
): ReadonlyArray<{ message: string; path: Array<PropertyKey> }> {
  return formatIssue(issue).issues.map(({ message, path = [] }) => ({
    message,
    path: path.map((p) => (p instanceof Object ? p.key : p))
  }))
}

type Run = (value: unknown, ctx: z.core.ParsePayload<unknown>) => unknown

type EffectCodec = { readonly decode: Run; readonly encode: Run }

/** The `decode` and `encode` of a `z.codec` that runs an Effect schema. */
export function effectCodec(schema: Codec): EffectCodec {
  const decode = Schema.decodeUnknownExit(schema)
  const encode = Schema.encodeUnknownExit(schema)

  return {
    decode: (value, ctx) => fromExit(decode(value), ctx),
    encode: (value, ctx) => fromExit(encode(value), ctx)
  }
}

export function fromExit<A, I>(
  exit: Exit.Exit<A, Schema.SchemaError>,
  ctx: z.core.ParsePayload<I>
): A | typeof z.NEVER {
  if (Exit.isSuccess(exit)) {
    return exit.value
  }

  const error = Cause.squash(exit.cause)

  const issues = error instanceof Schema.SchemaError
    ? describeIssue(error.issue)
    : [{ message: String(error), path: [] }]

  for (const issue of issues) {
    ctx.issues.push({ ...issue, code: "custom", input: ctx.value })
  }

  return z.NEVER
}
