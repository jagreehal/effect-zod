import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as z from "zod"
import {
  EffectOverride,
  toEffect,
  toZod,
  UnsupportedSchemaError
} from "../src/index.ts"
import { assertEquivalent } from "./differential.ts"

// z.catch under another name: lint reads `.catch(` as a promise chain.
const { catch: withCatch } = z

import { fixtures as effectFixtures } from "./toZod.test.ts"

interface Category {
  name: string
  children: Array<Category>
}

const Category: z.ZodType<Category> = z.object({
  name: z.string(),
  children: z.array(z.lazy(() => Category))
})

export const zodFixtures = {
  refinedEnumKeys: z.partialRecord(
    z.enum(["a", "b"]).refine((k) => k !== "b"),
    z.number()
  ),
  refinedEnumKeysExhaustive: z.record(
    z.enum(["a", "b"]).refine((k) => k !== "b"),
    z.number()
  ),
  intersectionOverwrite: z.intersection(
    z.object({ x: z.string() }).overwrite(({ x }) => ({ x: x.trim() })),
    z.object({ y: z.number() })
  ),
  intersectionOwnFields: z.intersection(
    z.object({ x: z.string() }).refine((v) => !("y" in v)),
    z.object({ y: z.number() })
  ),
  emptyObject: z.object({}),
  partialEnumRecord: z.partialRecord(z.enum(["x", "y"]), z.number()),
  catchFallback: withCatch(z.string().min(2), ""),
  catchCodec: withCatch(
    z.codec(z.string(), z.number(), {
      decode: Number,
      encode: String
    }),
    0
  ),
  strictWithFields: z.strictObject({ x: z.string(), y: z.number().optional() }),
  symbolKeyRecord: z.record(z.symbol(), z.number()),
  nullableDefault: z.object({ x: z.string().default("ok").nullable() }),
  optionalDefault: z.object({ x: z.string().default("ok").optional() }),
  chainedOverwrites: z.string().overwrite((s) => s + "a").overwrite((s) =>
    s + "b"
  ),
  trimMin: z.string().trim().min(3),
  transformThenRefine: z.number().transform((n) => n + 1).refine((n) => n > 2),
  numberKeyRecord: z.record(z.number(), z.string()),
  optionalNullable: z.object({ x: z.string().optional().nullable() }),
  appendOverwrite: z.string().overwrite((s) => s + "!"),
  intersectionRefined: z.intersection(
    z.object({ a: z.string() }).refine((o) => o.a.length > 1),
    z.object({ b: z.number() })
  ),
  optionalRefined: z.object({
    a: z.string().optional().refine((v) => v !== "bad")
  }),
  recordKeys: z.record(z.string().min(2), z.number()),
  refineThenTrim: z.string().refine((s) => s.endsWith(" ")).trim(),
  fieldDefaultUnchecked: z.object({ n: z.number().min(5).default(1) }),
  defaultUnchecked: z.number().min(5).default(1),
  string: z.string(),
  number: z.number(),
  int: z.int(),
  int32: z.int32(),
  bigint: z.bigint().gt(-5n).lte(5n),
  boolean: z.boolean(),
  null: z.null(),
  nan: z.nan(),
  literal: z.literal(["a", 1]),
  nullLiteral: z.literal(null),
  nullishLiteral: z.literal(["a", null, undefined]),
  enum: z.enum(["a", "b"]),
  template: z.templateLiteral(["user-", z.number()]),
  lengths: z.string().min(2).max(5),
  exactLength: z.string().length(3),
  regex: z.string().regex(/^[a-z]+$/),
  email: z.email(),
  uuid: z.uuid(),
  url: z.url(),
  lowercase: z.string().lowercase(),
  prefixes: z.string().startsWith("a").endsWith("z").includes("m"),
  trimmed: z.string().trim().min(1),
  numberRange: z.number().gte(0).lt(10).multipleOf(2),
  date: z.date().min(new Date(0)),
  refine: z.string().refine((s) => s.length % 2 === 0, "even length"),
  object: z.object({
    a: z.string(),
    b: z.number().optional(),
    c: z.boolean().exactOptional()
  }),
  strict: z.strictObject({ a: z.string() }),
  loose: z.looseObject({ a: z.string() }),
  catchall: z.object({ a: z.string() }).catchall(z.number()),
  record: z.record(z.string(), z.number()),
  enumRecord: z.record(z.enum(["a", "b"]), z.number()),
  partialRecord: z.partialRecord(z.enum(["a", "b"]), z.number()),
  array: z.array(z.string()).min(1),
  tuple: z.tuple([z.string(), z.number().optional()]),
  tupleRest: z.tuple([z.string()], z.boolean()),
  union: z.union([z.string(), z.number()]),
  discriminated: z.discriminatedUnion("t", [
    z.object({ t: z.literal("a"), a: z.string() }),
    z.object({ t: z.literal("b"), b: z.number() })
  ]),
  xor: z.xor([z.string(), z.string().min(3)]),
  intersection: z.intersection(
    z.object({ a: z.string() }),
    z.object({ b: z.number() })
  ),
  nullish: z.string().nullish(),
  set: z.set(z.number()).min(1),
  map: z.map(z.string(), z.number()),
  defaulted: z.object({ n: z.number().default(7) }),
  prefaulted: z.object({ n: z.string().transform(Number).prefault("5") }),
  standaloneDefault: z.string().default("x"),
  catch: withCatch(z.number(), 0),
  codec: z.codec(z.string(), z.number(), { decode: Number, encode: String }),
  isoDate: z.codec(z.iso.datetime(), z.date(), {
    decode: (s) => new Date(s),
    encode: (d) => d.toISOString()
  }),
  oneWay: z.string().transform((s) => s.length),
  pipe: z.string().pipe(z.email()),
  custom: z.instanceof(Date),
  recursive: Category,
  readonly: z.object({ a: z.string() }).readonly()
} satisfies Record<string, z.ZodType>

describe("toEffect: Zod and Effect agree", () => {
  it.each(Object.entries(zodFixtures))(
    "%s",
    (_, schema) => assertEquivalent(toEffect(schema), schema)
  )
})

describe("round trips", () => {
  it.each(Object.entries(zodFixtures))(
    "zod → effect → zod: %s",
    (_, schema) => assertEquivalent(toEffect(schema), toZod(toEffect(schema)))
  )
  it.each(Object.entries(effectFixtures))(
    "effect → zod → effect: %s",
    (_, schema) => assertEquivalent(schema, toZod(toEffect(toZod(schema))))
  )
})

describe("toEffect", () => {
  it("keeps native checks, visible in Effect's JSON Schema", () => {
    expect(Schema.toJsonSchemaDocument(toEffect(z.string().min(2))).schema)
      .toMatchObject({ type: "string", minLength: 2 })
    // The pattern is a native Effect check too.
    const [pattern] = toEffect(z.string().regex(/^a/)).ast.checks ?? []
    expect(pattern?.annotations?.representation).toEqual({
      id: "effect/schema/isPattern",
      payload: { source: "^a", flags: "" }
    })
  })

  it("keeps a dynamic default dynamic", () => {
    let n = 0
    const schema = toEffect(z.object({ n: z.number().default(() => ++n) }))
    expect(Schema.decodeUnknownSync(schema)({})).toEqual({ n: 1 })
    expect(Schema.decodeUnknownSync(schema)({})).toEqual({ n: 2 })
  })

  it("encodes a codec and refuses to encode a one-way transform", () => {
    expect(Schema.encodeUnknownSync(toEffect(zodFixtures.codec))(42)).toBe("42")
    expect(() => Schema.encodeUnknownSync(toEffect(zodFixtures.oneWay))(3))
      .toThrow("a one-way Zod transform can't encode")
  })

  it("uses an override", () => {
    const schema = toEffect(
      z.string().meta({ [EffectOverride]: Schema.NonEmptyString })
    )

    expect(Schema.is(schema)("")).toBe(false)
  })

  it("carries title and description", () => {
    const schema = toEffect(
      z.string().meta({ title: "Name", description: "A name" })
    )

    expect(schema.ast.annotations).toMatchObject({
      title: "Name",
      description: "A name"
    })
  })

  it("fails loudly with a path", () => {
    const schema = z.object({ outer: z.object({ p: z.promise(z.string()) }) })
    expect(() => toEffect(schema)).toThrow(UnsupportedSchemaError)
    expect(() => toEffect(schema)).toThrow("outer.p: z.promise()")
  })
})
