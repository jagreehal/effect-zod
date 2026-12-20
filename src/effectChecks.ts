import {
  Option,
  Schema,
  SchemaAST as AST,
  SchemaIssue,
  SchemaRepresentation as R
} from "effect"
import * as z from "zod"
import { describeIssue } from "./bridge.ts"

export function flatten(checks: AST.Checks): Array<AST.Filter<unknown>> {
  return checks.flatMap((c): Array<AST.Filter<unknown>> => {
    if (c._tag === "Filter") {
      return [c]
    }

    // As in Effect, a group's message replaces its members'.
    const message = c.annotations?.message

    return message === undefined
      ? flatten(c.checks)
      : flatten(c.checks).map((f) => f.annotate({ message }))
  })
}

// Native Zod checks show up in z.toJSONSchema; anything else runs the Effect
// filter itself, so validation is never weaker.
export function applyChecks(schema: z.ZodType, ast: AST.AST): z.ZodType {
  if (ast.checks === undefined) {
    return schema
  }

  const native: Array<Check> = []
  const fallback: Array<AST.Filter<unknown>> = []

  for (const filter of flatten(ast.checks)) {
    const checks = nativeCheck(filter, ast)

    if (Option.isSome(checks)) {
      native.push(...checks.value)
    } else {
      fallback.push(filter)
    }
  }

  const checked = native.reduce<z.ZodType>(
    (s, c) => s.check(asCheckFor(c)),
    schema
  )

  if (fallback.length === 0) {
    return checked
  }

  return checked.superRefine((value, ctx) => {
    for (const filter of fallback) {
      const issue = filter.run(value, ast, {})

      if (issue !== undefined) {
        for (const { path, message } of describeIssue(
          new SchemaIssue.Filter(filter, issue)
        )) {
          ctx.addIssue({ code: "custom", message, path })
        }
      }
    }
  })
}

// SAFETY: Effect only attaches these check ids to nodes of the kind the Zod check inspects.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- that invariant isn't expressible in Zod's types
const asCheckFor = (check: Check) => check as z.core.$ZodCheck<unknown>

type Check = z.core.$ZodCheck<never>

type Bound = number | bigint | Date

interface Between {
  readonly minimum: Bound
  readonly maximum: Bound
  readonly exclusiveMinimum?: boolean | undefined
  readonly exclusiveMaximum?: boolean | undefined
}

const between = (p: Between): ReadonlyArray<Check> => [
  p.exclusiveMinimum === true ? z.gt(p.minimum) : z.gte(p.minimum),
  p.exclusiveMaximum === true ? z.lt(p.maximum) : z.lte(p.maximum)
]

const rule = <P>(
  reviver: R.FilterReviver<P>,
  make: (payload: P) => ReadonlyArray<Check>
) =>
  [
    reviver.id,
    (payload: Schema.Json) =>
      Option.map(
        // Payloads are stored as JSON: a bigint or Date bound is a string there.
        Schema.decodeUnknownOption(Schema.toCodecJson(reviver.payloadSchema))(
          payload
        ),
        make
      )
  ] as const

const nativeChecks = new Map([
  rule(R.isGreaterThanReviver, (p) => [z.gt(p.exclusiveMinimum)]),
  rule(R.isGreaterThanOrEqualToReviver, (p) => [z.gte(p.minimum)]),
  rule(R.isLessThanReviver, (p) => [z.lt(p.exclusiveMaximum)]),
  rule(R.isLessThanOrEqualToReviver, (p) => [z.lte(p.maximum)]),
  rule(R.isBetweenReviver, between),
  rule(R.isGreaterThanBigIntReviver, (p) => [z.gt(p.exclusiveMinimum)]),
  rule(R.isGreaterThanOrEqualToBigIntReviver, (p) => [z.gte(p.minimum)]),
  rule(R.isLessThanBigIntReviver, (p) => [z.lt(p.exclusiveMaximum)]),
  rule(R.isLessThanOrEqualToBigIntReviver, (p) => [z.lte(p.maximum)]),
  rule(R.isBetweenBigIntReviver, between),
  rule(R.isGreaterThanDateReviver, (p) => [z.gt(p.exclusiveMinimum)]),
  rule(R.isGreaterThanOrEqualToDateReviver, (p) => [z.gte(p.minimum)]),
  rule(R.isLessThanDateReviver, (p) => [z.lt(p.exclusiveMaximum)]),
  rule(R.isLessThanOrEqualToDateReviver, (p) => [z.lte(p.maximum)]),
  rule(R.isBetweenDateReviver, between),
  // Zod counts string length in code points, so only Effect's code-point checks map natively on strings.
  rule(R.isMinCodePointsReviver, (p) => [z.minLength(p.minCodePoints)]),
  rule(R.isMaxCodePointsReviver, (p) => [z.maxLength(p.maxCodePoints)]),
  rule(
    R.isBetweenCodePointsReviver,
    (p) => [z.minLength(p.minimum), z.maxLength(p.maximum)]
  ),
  rule(R.isMinLengthReviver, (p) => [z.minLength(p.minLength)]),
  rule(R.isMaxLengthReviver, (p) => [z.maxLength(p.maxLength)]),
  rule(R.isMinSizeReviver, (p) => [z.minSize(p.minSize)]),
  rule(R.isMaxSizeReviver, (p) => [z.maxSize(p.maxSize)]),
  rule(R.isPatternReviver, (p) => [z.regex(new RegExp(p.source, p.flags))]),
  rule(R.isStartingWithReviver, (p) => [z.startsWith(p.startsWith)]),
  rule(R.isEndingWithReviver, (p) => [z.endsWith(p.endsWith)]),
  rule(R.isIncludingReviver, (p) => [z.includes(p.includes)])
])

// Effect's length checks count UTF-16 units; on strings Zod counts code points, so those run Effect's own filter.
const utf16Lengths = new Set([
  R.isMinLengthReviver.id,
  R.isMaxLengthReviver.id,
  R.isBetweenLengthReviver.id
])

function nativeCheck(
  filter: AST.Filter<unknown>,
  ast: AST.AST
): Option.Option<ReadonlyArray<Check>> {
  const representation = filter.annotations?.representation

  if (
    representation === undefined ||
    (AST.isString(ast) && utf16Lengths.has(representation.id))
  ) {
    return Option.none()
  }

  return Option.map(
    nativeChecks.get(representation.id)?.(representation.payload) ??
      Option.none(),
    (checks) => withMessage(checks, filter.annotations?.message)
  )
}

function withMessage(
  checks: ReadonlyArray<Check>,
  message: unknown
): ReadonlyArray<Check> {
  if (Schema.is(Schema.String)(message)) {
    for (const check of checks) {
      // Each rule builds fresh checks, so these are ours to change.
      check._zod.def.error = () => message
    }
  }

  return checks
}
