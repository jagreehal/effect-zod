import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as z from "zod"
import { EffectOverride, toEffect, toZod, ZodOverride } from "../src/index.ts"
import { assertAgreesOn } from "./differential.ts"

const agreesOn = (zod: z.ZodType, inputs: ReadonlyArray<unknown>) =>
  assertAgreesOn(toEffect(zod), zod, inputs)

describe("toEffect keeps every refinement", () => {
  it("on intersection members", () => {
    const left = z.object({ a: z.string() }).refine(
      (o) => o.a.length > 1,
      "a too short"
    )

    agreesOn(z.intersection(left, z.object({ b: z.number() })), [
      { a: "x", b: 1 },
      { a: "xy", b: 1 }
    ])
  })

  it("on optional object fields", () => {
    const schema = z.object({
      a: z.string().optional().refine((v) => v !== "bad", "bad")
    })

    agreesOn(schema, [{ a: "bad" }, { a: "ok" }, {}, { a: undefined }])
  })

  it("on record keys", () => {
    agreesOn(z.record(z.string().min(2), z.number()), [
      { ab: 1 },
      { a: 1 },
      { a: 1, ab: 2 }
    ])
  })
})

describe("toEffect accepts what Zod accepts", () => {
  it("runs a refinement declared before .trim() on the untrimmed value", () => {
    const schema = z.string().refine(
      (s) => s.endsWith(" "),
      "needs a trailing space"
    ).trim()

    agreesOn(schema, [" a ", "a", "a "])
  })

  it("returns a field default without running the inner check", () => {
    agreesOn(z.object({ n: z.number().min(5).default(1) }), [
      {},
      { n: undefined },
      { n: 2 },
      { n: 7 }
    ])
    agreesOn(z.number().min(5).default(1), [undefined, 2, 7])
  })
})

describe("toZod keeps decoding defaults", () => {
  it("of null", () => {
    const schema = Schema.Struct({
      x: Schema.NullOr(Schema.String).pipe(
        Schema.withDecodingDefault(Effect.succeed(null))
      )
    })

    expect(Schema.decodeUnknownSync(schema)({})).toEqual({ x: null })
    expect(toZod(schema).parse({})).toEqual({ x: null })
  })
})

describe("conversion edge cases", () => {
  it("checks the output of a transform exactly once", () => {
    agreesOn(z.number().transform((n) => n + 1).refine((n) => n > 2), [1, 2])
  })

  it("checks the output of a codec exactly once", () => {
    const schema = z.codec(z.string(), z.string(), {
      decode: (s) => s + "x",
      encode: (s) => s.slice(0, -1)
    }).refine((s) => s.length !== 2)

    agreesOn(schema, ["a", "ab"])
  })

  it("rejects nonnumeric keys in a numeric Zod record", () => {
    agreesOn(z.record(z.number(), z.string()), [{ bad: "value" }])
  })

  it("allows a nullable optional field to be absent", () => {
    agreesOn(z.object({ x: z.string().optional().nullable() }), [
      { x: null },
      {}
    ])
  })

  it("applies a non-idempotent overwrite once during decoding", () => {
    agreesOn(z.string().overwrite((s) => s + "!"), ["a"])
  })

  it("applies trim during encoding", () => {
    const schema = z.string().trim()
    const input = " padded "

    expect(Schema.encodeUnknownSync(toEffect(schema))(input)).toBe(
      schema.encode(input)
    )
  })

  it("preserves Effect's handling of nonmatching record keys", () => {
    const schema = Schema.Record(
      Schema.TemplateLiteral(["x", Schema.String]),
      Schema.Number
    )

    assertAgreesOn(schema, toZod(schema), [{ x1: 1, bad: 2 }])
  })
})

describe("record keys and wrapped schemas", () => {
  it("preserves valid symbol keys in a Zod record", () => {
    const schema = z.record(z.symbol(), z.number())
    const key = Symbol("key")
    const input = { [key]: 1 }

    expect(schema.parse(input)[key]).toBe(1)
    expect(Schema.decodeUnknownSync(toEffect(schema))(input)[key]).toBe(1)
  })

  it("rejects symbol keys in a string-keyed Zod record", () => {
    agreesOn(z.record(z.string(), z.number()), [{ [Symbol("key")]: 1 }])
  })

  it("drops nonmatching Effect record keys during encoding", () => {
    const schema = Schema.Record(
      Schema.TemplateLiteral(["x", Schema.String]),
      Schema.Number
    )

    const input = { x1: 1, bad: 2 }

    expect(toZod(schema).encode(input)).toEqual(
      Schema.encodeUnknownSync(schema)(input)
    )
  })

  it("uses a field default through a nullable wrapper", () => {
    agreesOn(z.object({ x: z.string().default("ok").nullable() }), [{}])
  })

  it("uses an inner default when an optional field is absent", () => {
    agreesOn(z.object({ x: z.string().default("ok").optional() }), [{}])
  })
})

describe("overwrite encoding order", () => {
  it("encodes chained overwrites in declaration order", () => {
    const schema = z.string().overwrite((s) => s + "a").overwrite((s) =>
      s + "b"
    )

    expect(Schema.encodeUnknownSync(toEffect(schema))("x")).toBe(
      schema.encode("x")
    )
  })

  it("checks the overwritten value during encoding", () => {
    const schema = z.string().trim().min(3)

    expect(schema.safeEncode(" ab ").success).toBe(false)
    expect(Schema.encodeUnknownExit(toEffect(schema))(" ab ")._tag).toBe(
      "Failure"
    )
  })
})

describe("object and record boundary cases", () => {
  it("accepts the declared keys of an enum record", () => {
    agreesOn(z.record(z.enum(["a", "b"]), z.number()), [{ a: 1, b: 2 }])
  })

  it("ignores symbol keys in a strict Zod object", () => {
    const input = { x: "ok", [Symbol("extra")]: 1 }

    agreesOn(z.strictObject({ x: z.string() }), [input])
  })

  it("validates symbol entries of an Effect struct with a string index", () => {
    const schema = Schema.StructWithRest(Schema.Struct({ x: Schema.String }), [
      Schema.Record(Schema.String, Schema.Number)
    ])

    const input = { x: "ok", [Symbol("extra")]: "invalid" }

    assertAgreesOn(schema, toZod(schema), [input])
  })

  it("preserves matching keys in a template-literal and symbol record", () => {
    const schema = Schema.Record(
      Schema.Union([
        Schema.TemplateLiteral(["x", Schema.String]),
        Schema.Symbol
      ]),
      Schema.Number
    )

    const input = { bad: 1, x1: 2, [Symbol("key")]: 3 }

    assertAgreesOn(schema, toZod(schema), [input])
  })

  it("preserves non-nullish inputs to an empty Effect struct", () => {
    const schema = Schema.Struct({})

    assertAgreesOn(schema, toZod(schema), [[], 1])
  })
})

describe("catch fallbacks and field overrides", () => {
  it("returns a catch fallback without applying the inner check again", () => {
    const schema = z.string().min(2).catch("")

    agreesOn(schema, ["a"])
  })

  it("uses the inner codec when encoding a catch schema", () => {
    const schema = z.codec(z.string(), z.number(), {
      decode: Number,
      encode: String
    }).catch(0)

    expect(Schema.encodeUnknownSync(toEffect(schema))(42)).toBe(
      schema.encode(42)
    )
  })

  it("honors an Effect override on an optional field", () => {
    const field = z.string().optional().meta({
      [EffectOverride]: Schema.Literal("allowed")
    })

    const schema = toEffect(z.object({ x: field }))

    expect(Schema.decodeUnknownExit(schema)({ x: "blocked" })._tag).toBe(
      "Failure"
    )
  })
})

describe("validation at object boundaries", () => {
  it("checks each Zod intersection member against its own parsed fields", () => {
    const left = z.object({ x: z.string() }).refine((value) => "y" in value)
    const schema = z.intersection(left, z.object({ y: z.number() }))

    agreesOn(schema, [{ x: "ok", y: 1 }])
  })

  it("rejects nonobjects when converting an empty Zod object", () => {
    agreesOn(z.object({}), [{}, [], 1])
  })

  it("checks the original declared value against the Effect index signature", () => {
    const schema = Schema.StructWithRest(
      Schema.Struct({ x: Schema.NumberFromString }),
      [Schema.Record(Schema.String, Schema.Number)]
    )

    assertAgreesOn(schema, toZod(schema), [{ x: "12", extra: 15 }])
  })

  it("drops symbol keys when converting a plain string-keyed Effect record", () => {
    const schema = Schema.Record(Schema.String, Schema.Number)
    const input = { x: 1, [Symbol("extra")]: 2 }

    assertAgreesOn(schema, toZod(schema), [input])
  })

  it("rejects symbol keys in a partial enum-keyed Zod record", () => {
    agreesOn(z.partialRecord(z.enum(["x"]), z.number()), [{
      [Symbol("extra")]: 1
    }])
  })
})

describe("intersection output and record inputs", () => {
  it("keeps the output of an intersection member's overwrite", () => {
    const left = z.object({ x: z.string() }).overwrite(({ x }) => ({
      x: x.trim()
    }))

    agreesOn(z.intersection(left, z.object({ y: z.number() })), [
      { x: " padded ", y: 1 }
    ])
  })

  it("evaluates a refined intersection member's default once", () => {
    let calls = 0

    const left = z.object({
      x: z.string().default(() => String(++calls))
    }).refine(({ x }) => x === "1")

    const schema = z.intersection(left, z.object({ y: z.number() }))

    expect(Schema.decodeUnknownSync(toEffect(schema))({ y: 1 })).toEqual({
      x: "1",
      y: 1
    })
    expect(calls).toBe(1)
  })

  it("validates declared values on the decoded side of an index signature", () => {
    const schema = Schema.StructWithRest(
      Schema.Struct({ x: Schema.NumberFromString }),
      [Schema.Record(Schema.String, Schema.Number)]
    )

    const value = { x: 12, extra: 15 }

    expect(toZod(schema).encode(value)).toEqual(
      Schema.encodeUnknownSync(schema)(value)
    )
  })

  it("rejects Date instances in a converted Zod record", () => {
    agreesOn(z.record(z.string(), z.number()), [new Date(0)])
  })

  it("accepts Date instances in a converted Effect record", () => {
    const schema = Schema.Record(Schema.String, Schema.Number)

    assertAgreesOn(schema, toZod(schema), [new Date(0)])
  })
})

describe("index signature checks and conversion overrides", () => {
  it("rejects an invalid declared value during Effect struct encoding", () => {
    const schema = Schema.StructWithRest(
      Schema.Struct({ x: Schema.String }),
      [Schema.Record(Schema.String, Schema.Number)]
    )

    const converted: z.ZodType = toZod(schema)
    const value = { x: "12", extra: 15 }

    expect(Schema.encodeUnknownExit(schema)(value)._tag).toBe("Failure")
    expect(converted.safeEncode(value).success).toBe(false)
  })

  it("runs index value refinements after decoding a declared value", () => {
    const schema = Schema.StructWithRest(
      Schema.Struct({ x: Schema.String }),
      [
        Schema.Record(
          Schema.String,
          Schema.NumberFromString.check(Schema.isGreaterThan(20))
        )
      ]
    )

    assertAgreesOn(schema, toZod(schema), [{ x: "12", extra: "30" }])
  })

  it("honors refinements on enum keys in Zod records", () => {
    const keys = z.enum(["a", "b"]).refine((key) => key !== "b")

    agreesOn(z.record(keys, z.number()), [{ a: 1, b: 2 }])
  })

  it("honors a field override inside a refined Zod intersection", () => {
    const x = z.string().meta({ [EffectOverride]: Schema.Literal("allowed") })
    const left = z.object({ x }).refine(({ x }) => x.length > 0)
    const schema = z.intersection(left, z.object({ y: z.number() }))

    expect(
      Schema.decodeUnknownExit(toEffect(schema))({ x: "blocked", y: 1 })._tag
    )
      .toBe("Failure")
  })

  it("fails loudly on an override nested deeper in a refined intersection", () => {
    const x = z.string().meta({ [EffectOverride]: Schema.Literal("allowed") })
    const left = z.object({ inner: z.object({ x }) }).refine(() => true)

    expect(() => toEffect(z.intersection(left, z.object({ y: z.number() }))))
      .toThrow("an EffectOverride nested inside a refined intersection member")
  })
})

describe("delegated checks and enum keys", () => {
  it("applies an intersection-level overwrite once", () => {
    const left = z.object({ x: z.string() }).refine(({ x }) => x.length > 0)

    const schema = z.intersection(left, z.object({ y: z.number() })).overwrite(
      (value) => ({ ...value, x: value.x + "!" })
    )

    agreesOn(schema, [{ x: "a", y: 1 }])
  })

  it("runs enum-key refinements at parse time", () => {
    let enabled = true

    const schema = z.record(
      z.enum(["a", "b"]).refine(() => enabled),
      z.number()
    )

    const converted = toEffect(schema)

    enabled = false

    assertAgreesOn(converted, schema, [{ a: 1, b: 2 }])
  })

  it("uses the overwritten enum keys in the decoded record", () => {
    const keys = z.enum(["a", "b"]).overwrite((key) => key === "a" ? "b" : "a")

    agreesOn(z.record(keys, z.number()), [{ a: 1, b: 2 }])
  })

  it("honors a Zod override on a declared field with an index signature", () => {
    const x = Schema.String.annotate({ [ZodOverride]: z.literal("allowed") })

    const schema = Schema.StructWithRest(Schema.Struct({ x }), [
      Schema.Record(Schema.String, Schema.String)
    ])

    expect(toZod(schema).safeParse({ x: "blocked" }).success).toBe(false)
  })

  it("fails loudly on a Zod override nested below a declared field", () => {
    const x = Schema.String.annotate({ [ZodOverride]: z.literal("allowed") })

    const schema = Schema.StructWithRest(
      Schema.Struct({ inner: Schema.Struct({ x }) }),
      [Schema.Record(Schema.String, Schema.Unknown)]
    )

    expect(() => toZod(schema)).toThrow(
      "a ZodOverride nested inside a struct with an index signature"
    )
  })
})

describe("checks and overrides across delegation", () => {
  it("applies an overwrite on a catch schema once", () => {
    const schema = z.string().min(2).catch("fallback").overwrite(
      (value) => value + "!"
    )

    agreesOn(schema, ["valid", "x"])
  })

  it("honors a Zod override on an index signature's value", () => {
    const value = Schema.String.annotate({
      [ZodOverride]: z.literal("allowed")
    })

    const schema = Schema.StructWithRest(
      Schema.Struct({ id: Schema.String }),
      [Schema.Record(Schema.String, value)]
    )

    expect(toZod(schema).safeParse({ id: "allowed", extra: "blocked" }).success)
      .toBe(false)
  })

  it("checks explicit undefined against an optional intersection field override", () => {
    const x = z.string().optional().meta({
      [EffectOverride]: Schema.Literal("allowed")
    })

    const left = z.object({ x }).refine(({ x }) => x !== "invalid")
    const schema = z.intersection(left, z.object({ y: z.number() }))
    const decode = Schema.decodeUnknownExit(toEffect(schema))

    expect(decode({ y: 1 })._tag).toBe("Success")
    expect(decode({ x: undefined, y: 1 })._tag).toBe("Failure")
  })
})

describe("catch overrides and optional record values", () => {
  it("uses the catch fallback when the inner Effect override rejects", () => {
    const inner = z.string().meta({
      [EffectOverride]: Schema.Literal("allowed")
    })

    const decode = Schema.decodeUnknownSync(toEffect(inner.catch("fallback")))

    expect(decode("allowed")).toBe("allowed")
    expect(decode("blocked")).toBe("fallback")
  })

  it("accepts missing optional values in an exhaustive Zod record", () => {
    const schema = z.record(z.enum(["a", "b"]), z.string().optional())

    agreesOn(schema, [{}, { a: "present" }])
  })
})

describe("record key overrides", () => {
  it("honors a Zod override on an Effect record key", () => {
    const key = Schema.String.annotate({ [ZodOverride]: z.literal("allowed") })
    const converted: z.ZodType = toZod(Schema.Record(key, Schema.Number))

    expect(converted.safeParse({ blocked: 1 }).success).toBe(false)
    expect(converted.safeParse({ allowed: 1 }).success).toBe(true)
  })
})

describe("record encoding and key cardinality", () => {
  it("encodes missing optional values as explicit undefined in an exhaustive record", () => {
    const schema: z.ZodType = z.record(
      z.enum(["a", "b"]),
      z.string().optional()
    )

    expect(Schema.encodeUnknownSync(toEffect(schema))({})).toStrictEqual(
      schema.encode({})
    )
  })

  it("rejects missing defaulted values when encoding an exhaustive Zod record", () => {
    const schema: z.ZodType = z.record(
      z.enum(["a", "b"]),
      z.string().default("fallback")
    )

    expect(schema.safeEncode({}).success).toBe(false)
    expect(Schema.encodeUnknownExit(toEffect(schema))({})._tag).toBe("Failure")
  })

  it("discards nonmatching Effect record keys before encoding their values", () => {
    const schema = Schema.Record(
      Schema.TemplateLiteral(["x", Schema.String]),
      Schema.Number
    )

    const value = { x1: 1, bad: "ignored" }

    expect(toZod(schema).encode(value)).toEqual(
      Schema.encodeUnknownSync(schema)(value)
    )
  })

  it("keeps an open record empty when its key has a literal override", () => {
    const key = Schema.String.annotate({ [ZodOverride]: z.literal("allowed") })
    const schema = Schema.Record(key, Schema.Number)

    expect(toZod(schema).parse({})).toEqual({})
  })
})

describe("validation before key normalization and encoding", () => {
  const NumericRecord = Schema.Record(Schema.Number, Schema.String)
  const collision = { "1": 42, "01": "valid" }

  it("validates both values when numeric record keys collide during decoding", () => {
    assertAgreesOn(NumericRecord, toZod(NumericRecord), [collision])
  })

  it("validates both values when numeric record keys collide during encoding", () => {
    const converted: z.ZodType = toZod(NumericRecord)

    expect(Schema.encodeUnknownExit(NumericRecord)(collision)._tag).toBe(
      "Failure"
    )
    expect(converted.safeEncode(collision).success).toBe(false)
  })

  it("rejects a missing defaulted object field during encoding", () => {
    const schema: z.ZodType = z.object({ x: z.string().default("fallback") })

    expect(schema.safeEncode({}).success).toBe(false)
    expect(Schema.encodeUnknownExit(toEffect(schema))({})._tag).toBe("Failure")
  })

  it("still encodes a missing defaulted field whose inner schema takes undefined", () => {
    const schema: z.ZodType = z.object({
      x: z.string().optional().default("fallback")
    })

    expect(schema.safeEncode({}).success).toBe(true)
    expect(Schema.encodeUnknownExit(toEffect(schema))({})._tag).toBe("Success")
  })
})

describe("overrides behind lazy schemas", () => {
  it("fails loudly on an EffectOverride inside z.lazy in a refined intersection", () => {
    const x = z.string().meta({ [EffectOverride]: Schema.Literal("allowed") })

    const left = z.object({ inner: z.lazy(() => z.object({ x })) }).refine(
      () => true
    )

    expect(() => toEffect(z.intersection(left, z.object({ y: z.number() }))))
      .toThrow("an EffectOverride nested inside a refined intersection member")
  })

  it("fails loudly on a ZodOverride inside Schema.suspend with an index signature", () => {
    const x = Schema.String.annotate({ [ZodOverride]: z.literal("allowed") })
    const inner = Schema.suspend(() => Schema.Struct({ x }))

    const schema = Schema.StructWithRest(Schema.Struct({ inner }), [
      Schema.Record(Schema.String, Schema.Unknown)
    ])

    expect(() => toZod(schema)).toThrow(
      "a ZodOverride nested inside a struct with an index signature"
    )
  })
})

describe("record key collisions and missing fields on encode", () => {
  it("ignores non-enumerable keys when checking numeric collisions", () => {
    const schema = Schema.Record(Schema.Number, Schema.String)

    const input = Object.defineProperty({ "01": "valid" }, "1", {
      value: 42,
      enumerable: false
    })

    assertAgreesOn(schema, toZod(schema), [input])
  })

  it("checks each colliding record value only once", () => {
    let checks = 0

    const value = Schema.String.check(Schema.makeFilter(() => {
      checks += 1

      return true
    }))

    const schema = Schema.Record(Schema.Number, value)
    const converted = toZod(schema)

    expect(converted.parse({ "1": "first", "01": "last" })).toEqual({
      "1": "last"
    })
    expect(checks).toBe(2)
  })

  it("rejects missing prefaulted object fields on encode", () => {
    const schema: z.ZodType = z.object({ x: z.string().prefault("fallback") })

    expect(schema.safeEncode({}).success).toBe(false)
    expect(Schema.encodeUnknownExit(toEffect(schema))({})._tag).toBe("Failure")
  })

  it("rejects a missing defaulted field wrapped in nullable on encode", () => {
    const schema: z.ZodType = z.object({
      x: z.string().default("fallback").nullable()
    })

    expect(schema.safeEncode({}).success).toBe(false)
    expect(Schema.encodeUnknownExit(toEffect(schema))({})._tag).toBe("Failure")
  })
})

describe("record collision checks preserve key and value semantics", () => {
  it("reads enumerable accessor values when numeric keys collide", () => {
    const schema = Schema.Record(Schema.Number, Schema.String)

    const input = Object.defineProperty({ "01": "last" }, "1", {
      get: () => "first",
      enumerable: true
    })

    assertAgreesOn(schema, toZod(schema), [input])
  })

  it("does not rerun key refinements when looking for collisions", () => {
    let checks = 0

    const key = Schema.String.check(Schema.makeFilter(() => {
      checks += 1

      return true
    }))

    const schema = Schema.Record(key, Schema.String)
    const input = { x: "valid" }

    const expected = Schema.decodeUnknownSync(schema)(input)
    const expectedChecks = checks

    checks = 0

    expect(toZod(schema).parse(input)).toEqual(expected)
    expect(checks).toBe(expectedChecks)
  })
})

describe("Effect record processing order", () => {
  const mixedKeys = Schema.Record(
    Schema.Union([Schema.Number, Schema.String]),
    Schema.String
  )

  const aliases = { "1": "first", "01": "last", x: "other" }

  it("preserves index signature precedence when decoding mixed keys", () => {
    assertAgreesOn(mixedKeys, toZod(mixedKeys), [aliases])
  })

  it("preserves index signature precedence when encoding mixed keys", () => {
    expect(toZod(mixedKeys).encode(aliases)).toEqual(
      Schema.encodeUnknownSync(mixedKeys)(aliases)
    )
  })

  it("runs value refinements in source order when keys collide", () => {
    const checked: Array<string> = []

    const value = Schema.String.check(Schema.makeFilter((entry) => {
      checked.push(entry)

      return true
    }))

    const schema = Schema.Record(Schema.Number, value)
    const converted = toZod(schema)
    const input = { "1": "first", "2": "second", "01": "last" }

    const expected = Schema.decodeUnknownSync(schema)(input)
    const sourceOrder = checked.splice(0)

    expect(converted.parse(input)).toEqual(expected)
    expect(checked).toEqual(sourceOrder)
  })
})

describe("records Effect runs itself", () => {
  it("fails loudly on a Zod override on a numeric record key", () => {
    const key = Schema.Number.annotate({ [ZodOverride]: z.literal(1) })

    expect(() => toZod(Schema.Record(key, Schema.String))).toThrow(
      "a ZodOverride on the key of a record Effect runs itself"
    )
  })
})

describe("Effect records with transformed or mixed key types", () => {
  it("validates values overwritten by a trimmed key during decoding", () => {
    const schema = Schema.Record(Schema.Trim, Schema.String)

    assertAgreesOn(schema, toZod(schema), [{ x: 42, " x ": "valid" }])
  })

  it("preserves validation order when symbol keys precede string keys", () => {
    const checked: Array<string> = []

    const value = Schema.String.check(Schema.makeFilter((entry) => {
      checked.push(entry)

      return true
    }))

    const schema = Schema.Record(
      Schema.Union([Schema.Symbol, Schema.String]),
      value
    )

    const input = { x: "string", [Symbol("key")]: "symbol" }

    const expected = Schema.decodeUnknownSync(schema)(input)
    const sourceOrder = checked.splice(0)

    expect(toZod(schema).parse(input)).toEqual(expected)
    expect(checked).toEqual(sourceOrder)
  })
})

it("preserves the order of record key and value refinements", () => {
  let seenFirst = false

  const key = Schema.String.check(
    Schema.makeFilter((key) => key === "a" || !seenFirst)
  )

  const value = Schema.String.check(Schema.makeFilter((value) => {
    seenFirst = value === "first"

    return true
  }))

  const schema = Schema.Record(key, value)
  const input = { a: "first", b: "second" }

  expect(Schema.decodeUnknownExit(schema)(input)._tag).toBe("Failure")

  seenFirst = false

  expect(toZod(schema).safeParse(input).success).toBe(false)
})
