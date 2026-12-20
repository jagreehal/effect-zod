import { Arbitrary, Effect, Exit, Schema } from "effect"
import * as fc from "fast-check"
import { expect } from "vitest"
import type * as z from "zod"
import { ZodError } from "zod"

// Effect's Arbitrary can't always generate for a filter it doesn't know (e.g. one that runs Zod);
// those schemas still get the fast-check inputs below.
const sample = <A>(
  schema: Schema.Codec<A, unknown>,
  count: number
): ReadonlyArray<A> => {
  try {
    return Effect.runSync(
      Arbitrary.sampleEffect(Arbitrary.schema(schema), { count, seed: 42 })
        .pipe(Effect.orElseSucceed(() => []))
    )
  } catch {
    return []
  }
}

// z.safeEncode throws, rather than failing, on a one-way transform.
const safeEncode = (
  zod: z.ZodType,
  value: unknown
): z.ZodSafeParseResult<unknown> => {
  try {
    return zod.safeEncode(value)
  } catch (error) {
    return {
      success: false,
      error: new ZodError([{
        code: "custom",
        message: String(error),
        path: [],
        input: value
      }])
    }
  }
}

const isNumber = Schema.is(Schema.Number)

const isPlainObject = (u: unknown): u is Record<string, unknown> =>
  u instanceof Object && Object.getPrototypeOf(u) === Object.prototype

const children = (u: object): ReadonlyArray<unknown> => {
  if (u instanceof Map) {
    return [...u.keys(), ...u.values()]
  }

  if (u instanceof Set) {
    return [...u]
  }

  return Object.values(u)
}

// Documented difference: z.number() rejects NaN and ±Infinity, Effect's Number accepts them.
const hasNonFinite = (u: unknown, seen = new Set<unknown>()): boolean => {
  if (isNumber(u)) {
    return !Number.isFinite(u)
  }

  if (!(u instanceof Object) || seen.has(u)) {
    return false
  }

  seen.add(u)

  return children(u).some((v) => hasNonFinite(v, seen))
}

// Documented difference: Zod drops an own "__proto__" key (prototype-pollution guard), Effect keeps it.
const withoutProto = (u: unknown): unknown => {
  if (Array.isArray(u)) {
    return u.map((v) => withoutProto(v))
  }

  if (!isPlainObject(u)) {
    return u
  }

  return Object.fromEntries(
    Object.entries(u).filter(([k]) => k !== "__proto__").map((
      [k, v]
    ) => [k, withoutProto(v)])
  )
}

const hasOwnProto = (u: unknown): boolean =>
  u instanceof Object &&
  (Object.hasOwn(u, "__proto__") || children(u).some((v) => hasOwnProto(v)))

const agree = (
  effect: Exit.Exit<unknown, unknown>,
  zod: z.ZodSafeParseResult<unknown>,
  input: unknown
): void => {
  const effectAccepts = Exit.isSuccess(effect)

  if (
    effectAccepts && !zod.success &&
    (hasNonFinite(input) || hasNonFinite(effect.value))
  ) {
    return
  }

  // Same difference: Zod skips an own "__proto__" key, Effect validates it, so only Effect may reject.
  if (!effectAccepts && zod.success && hasOwnProto(input)) {
    return
  }

  expect({ input, accepted: zod.success }).toEqual({
    input,
    accepted: effectAccepts
  })

  if (effectAccepts && zod.success) {
    expect(withoutProto(zod.data)).toEqual(withoutProto(effect.value))
  }
}

/**
 * The central invariant: for any input, Effect and Zod accept the same values
 * and decode them to equal outputs; for any valid value, they encode equally.
 */
export const assertEquivalent = (
  codec: Schema.Codec<unknown, unknown>,
  zod: z.ZodType
): void => {
  const decode = (input: unknown) =>
    agree(Schema.decodeUnknownExit(codec)(input), zod.safeParse(input), input)

  for (const input of sample(Schema.toEncoded(codec), 60)) {
    decode(input)
  }

  for (const value of sample(Schema.toType(codec), 60)) {
    agree(Schema.encodeUnknownExit(codec)(value), safeEncode(zod, value), value)
  }

  fc.assert(fc.property(fc.anything(), decode), { numRuns: 300, seed: 42 })
}

/** The same invariant on hand-picked inputs, for cases random inputs rarely hit. */
export const assertAgreesOn = (
  codec: Schema.Codec<unknown, unknown>,
  zod: z.ZodType,
  inputs: ReadonlyArray<unknown>
): void => {
  for (const input of inputs) {
    agree(Schema.decodeUnknownExit(codec)(input), zod.safeParse(input), input)
  }
}
