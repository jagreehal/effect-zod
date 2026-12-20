import type { SchemaAST as AST, SchemaIssue } from "effect"
import { Effect, Option, Schema, SchemaGetter } from "effect"
import * as z from "zod"
import type { Node, Top } from "./bridge.ts"
import { codec, fromZod } from "./bridge.ts"

type Check = z.core.$ZodCheck<never>

const MAX_SAFE = Number.MAX_SAFE_INTEGER

// Zod formats that run more than their regex; everything else is its pattern.
const notJustAPattern = new Set([
  "ipv6",
  "cidrv6",
  "base64",
  "base64url",
  "credit_card",
  "iban",
  "jwt",
  "custom"
])

type EffectCheck = AST.Check<never>

// A check that replaces the value: an overwrite, or z.url(), which trims or normalises.
type Rewrite = {
  readonly rewrite: (
    value: unknown
  ) => Effect.Effect<unknown, SchemaIssue.Issue>
}

type Mapped = ReadonlyArray<EffectCheck> | "zod" | Rewrite

const comparisons = {
  number: {
    gt: (n: number) => Schema.isGreaterThan(n),
    gte: (n: number) => Schema.isGreaterThanOrEqualTo(n),
    lt: (n: number) => Schema.isLessThan(n),
    lte: (n: number) => Schema.isLessThanOrEqualTo(n)
  },
  bigint: {
    gt: (n: bigint) => Schema.isGreaterThanBigInt(n),
    gte: (n: bigint) => Schema.isGreaterThanOrEqualToBigInt(n),
    lt: (n: bigint) => Schema.isLessThanBigInt(n),
    lte: (n: bigint) => Schema.isLessThanOrEqualToBigInt(n)
  },
  date: {
    gt: (d: Date) => Schema.isGreaterThanDate(d),
    gte: (d: Date) => Schema.isGreaterThanOrEqualToDate(d),
    lt: (d: Date) => Schema.isLessThanDate(d),
    lte: (d: Date) => Schema.isLessThanOrEqualToDate(d)
  }
}

const isNumber = Schema.is(Schema.Number)
const isBigInt = Schema.is(Schema.BigInt)
const isDate = Schema.is(Schema.Date)

function compare(
  value: z.core.util.Numeric,
  op: "gt" | "gte" | "lt" | "lte"
): Mapped {
  if (isNumber(value)) {
    return [comparisons.number[op](value)]
  }

  if (isBigInt(value)) {
    return [comparisons.bigint[op](value)]
  }

  return isDate(value) ? [comparisons.date[op](value)] : "zod"
}

const numberFormats: Partial<
  Record<z.core.$ZodNumberFormats, ReadonlyArray<EffectCheck>>
> = {
  safeint: [
    Schema.isInt(),
    Schema.isBetween({ minimum: -MAX_SAFE, maximum: MAX_SAFE })
  ],
  int32: [Schema.isInt32()],
  uint32: [Schema.isUint32()]
}

// Zod counts string length in Unicode code points; Effect's isMinLength counts UTF-16 units.
function lengthChecks(
  kind: string,
  min: number | undefined,
  max: number | undefined
): Mapped {
  const strings = kind === "string"

  if (min !== undefined && max !== undefined) {
    return [
      strings
        ? Schema.isBetweenCodePoints(min, max)
        : Schema.isBetweenLength(min, max)
    ]
  }

  if (min !== undefined) {
    return [strings ? Schema.isMinCodePoints(min) : Schema.isMinLength(min)]
  }

  return max === undefined
    ? []
    : [strings ? Schema.isMaxCodePoints(max) : Schema.isMaxLength(max)]
}

function mapCheck(check: Check, node: Node): Mapped {
  const kind = node._zod.def.type
  // SAFETY: every Zod check is one of $ZodChecks; switching on def.check narrows it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Zod's public $ZodCheck doesn't expose the union
  const def = (check as z.core.$ZodChecks)._zod.def

  switch (def.check) {
    case "greater_than":
      return compare(def.value, def.inclusive ? "gte" : "gt")
    case "less_than":
      return compare(def.value, def.inclusive ? "lte" : "lt")
    case "number_format":
      return numberFormats[def.format] ?? "zod"
    case "min_length":
      return lengthChecks(kind, def.minimum, undefined)
    case "max_length":
      return lengthChecks(kind, undefined, def.maximum)
    case "length_equals":
      return lengthChecks(kind, def.length, def.length)
    case "min_size":
      return [Schema.isMinSize(def.minimum)]
    case "max_size":
      return [Schema.isMaxSize(def.maximum)]
    case "size_equals":
      return [Schema.isBetweenSize(def.size, def.size)]
    case "string_format":
      return def.format === "url"
        ? { rewrite: (value) => fromZod(alone(check, node), value) }
        : stringFormat(def)
    case "overwrite":
      // SAFETY: Zod only attaches an overwrite to a node of its input type, the type of this value.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Zod types tx by that node, erased here
      return { rewrite: (value) => Effect.sync(() => def.tx(value as never)) }
    default:
      return "zod"
  }
}

// Zod's affix checks carry their argument next to the format name.
const Affix = Schema.Union([
  Schema.Struct({
    format: Schema.Literal("starts_with"),
    prefix: Schema.String
  }),
  Schema.Struct({ format: Schema.Literal("ends_with"), suffix: Schema.String }),
  Schema.Struct({
    format: Schema.Literal("includes"),
    includes: Schema.String,
    position: Schema.optionalKey(Schema.Undefined)
  })
])

function affix(
  def: z.core.$ZodCheckStringFormatDef
): Option.Option<EffectCheck> {
  return Option.map(Schema.decodeUnknownOption(Affix)(def), (a) => {
    switch (a.format) {
      case "starts_with":
        return Schema.isStartingWith(a.prefix)
      case "ends_with":
        return Schema.isEndingWith(a.suffix)
      case "includes":
        return Schema.isIncluding(a.includes)
    }
  })
}

function stringFormat(def: z.core.$ZodCheckStringFormatDef): Mapped {
  const known = affix(def)

  if (Option.isSome(known)) {
    return [known.value]
  }

  return notJustAPattern.has(def.format) || def.pattern === undefined
    ? "zod"
    : [Schema.isPattern(def.pattern)]
}

// A Zod type node can itself be a check (z.int(), z.email()), ahead of def.checks.
export function checksOf(node: Node): ReadonlyArray<Check> {
  const own = node instanceof z.core.$ZodCheck && "check" in node._zod.def
    ? [node]
    : []

  return [...own, ...(node._zod.def.checks ?? [])]
}

export function withChecks(schema: Top, node: Node): Top {
  const steps = checksOf(node).map((check) => {
    const mapped = mapCheck(check, node)

    // Run only this check, in Zod's order, on the value Zod would show it.
    if (mapped === "zod") {
      return [zodFilter(check, node)]
    }

    const custom = check._zod.def.error ?? node._zod.def.error

    return "rewrite" in mapped || custom === undefined
      ? mapped
      : mapped.map((native) => withZodMessage(native, check, node))
  })

  if (!steps.some((step) => "rewrite" in step)) {
    return applyPending(
      schema,
      steps.flatMap((step) => ("rewrite" in step ? [] : step))
    )
  }

  // Zod runs checks and overwrites as one list, in order, in both directions
  // (z.encode trims too). Effect would reverse them on encode, so run the list as one step.
  const target = Schema.toType(codec(schema))

  const run = (value: unknown) =>
    steps.reduce<Effect.Effect<unknown, SchemaIssue.Issue>>(
      (acc, step) =>
        Effect.flatMap(
          acc,
          (
            v
          ) => ("rewrite" in step
            ? step.rewrite(v)
            : checked(target, step, v))
        ),
      Effect.succeed(value)
    )

  const step = SchemaGetter.transformEffect(run)

  return schema.pipe(
    Schema.decodeTo(codec(target), { decode: step, encode: step })
  )
}

// Zod's own issues, keeping each message and path (z.refine takes a path).
function zodVerdict(
  node: Node,
  value: unknown
): true | ReadonlyArray<Schema.FilterIssue> {
  const result = z.safeParse(node, value)

  return result.success ||
    result.error.issues.map(({ path, message }) =>
      path.length === 0 ? message : { path, issue: message }
    )
}

function applyPending(schema: Top, checks: ReadonlyArray<EffectCheck>): Top {
  const [first, ...rest] = checks.map((c) => asCheckFor(c))

  return first === undefined ? schema : schema.check(first, ...rest)
}

// SAFETY: each check was chosen for the Zod node's kind, which is the kind of the Effect schema it lands on.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- that pairing isn't expressible in Effect's check types
const asCheckFor = (check: EffectCheck) => check as AST.Check<unknown>

function checked(
  target: Top,
  checks: ReadonlyArray<EffectCheck>,
  value: unknown
) {
  return Schema.decodeUnknownEffect(codec(applyPending(target, checks)))(value)
    .pipe(
      Effect.mapError((e) => e.issue)
    )
}

// A schema that runs only this check. The node's error applies to checks without their own, as in Zod.
const alone = (check: Check, { _zod: { def } }: Node) =>
  z.any().clone({ ...def, type: "any", checks: [check] })

function zodFilter(check: Check, node: Node): EffectCheck {
  const only = alone(check, node)

  return Schema.makeFilter((value) => zodVerdict(only, value))
}

// The native check (so still in JSON Schema), failing with Zod's custom message.
function withZodMessage(
  native: EffectCheck,
  check: Check,
  node: Node
): EffectCheck {
  if (native._tag === "FilterGroup") {
    const [first, ...rest] = native.checks

    return Schema.makeFilterGroup([
      withZodMessage(first, check, node),
      ...rest.map((c) => withZodMessage(c, check, node))
    ], native.annotations)
  }

  const only = alone(check, node)

  return Schema.makeFilter((value: never, ast, options) => {
    if (native.run(value, ast, options) === undefined) {
      return true
    }

    const verdict = zodVerdict(only, value)

    return verdict === true ? false : verdict
  }, native.annotations)
}
