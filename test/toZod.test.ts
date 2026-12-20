import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as z from "zod"
import { toZod, UnsupportedSchemaError, ZodOverride } from "../src/index.ts"
import { assertEquivalent } from "./differential.ts"

interface Tree {
  readonly value: number
  readonly children: ReadonlyArray<Tree>
}

const Tree: Schema.Codec<Tree> = Schema.Struct({
  value: Schema.Number,
  children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree))
})

class Person extends Schema.Class<Person>("Person")({ name: Schema.String }) {}

export const fixtures = {
  stringRecord: Schema.Record(Schema.String, Schema.Number),
  restOverCodecField: Schema.StructWithRest(
    Schema.Struct({ x: Schema.NumberFromString }),
    [Schema.Record(Schema.String, Schema.Union([Schema.Number, Schema.String]))]
  ),
  emptyStruct: Schema.Struct({}),
  templateOrSymbolKeys: Schema.Record(
    Schema.Union([Schema.TemplateLiteral(["x", Schema.String]), Schema.Symbol]),
    Schema.Number
  ),
  templateKeyRecord: Schema.Record(
    Schema.TemplateLiteral(["x", Schema.String]),
    Schema.Number
  ),
  numberKeyRecord: Schema.Record(Schema.Number, Schema.String),
  nullDefault: Schema.Struct({
    x: Schema.NullOr(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed(null))
    )
  }),
  string: Schema.String,
  number: Schema.Number,
  boolean: Schema.Boolean,
  bigint: Schema.BigInt,
  null: Schema.Null,
  literal: Schema.Literal("a"),
  literals: Schema.Literals(["a", "b", 1]),
  enum: Schema.Enum({ A: "a", B: 1 }),
  template: Schema.TemplateLiteral(["user-", Schema.Number]),
  checkedString: Schema.String.check(
    Schema.isMinLength(2),
    Schema.isMaxLength(5),
    Schema.isPattern(/^[a-z]+$/)
  ),
  startsWith: Schema.String.check(Schema.isStartingWith("a")),
  endsWith: Schema.String.check(Schema.isEndingWith("z")),
  includes: Schema.String.check(Schema.isIncluding("m")),
  checkedNumber: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 10, exclusiveMaximum: true }),
    Schema.isMultipleOf(2)
  ),
  int32: Schema.Number.check(Schema.isInt32()),
  finite: Schema.Finite,
  bigintRange: Schema.BigInt.check(
    Schema.isBetweenBigInt({ minimum: -5n, maximum: 5n })
  ),
  customFilter: Schema.String.check(
    Schema.makeFilter((s) => s.length % 2 === 0)
  ),
  trimmed: Schema.String.check(Schema.isTrimmed()),
  struct: Schema.Struct({
    a: Schema.String,
    b: Schema.optional(Schema.Number),
    c: Schema.optionalKey(Schema.Boolean)
  }),
  record: Schema.Record(Schema.String, Schema.Number),
  structWithRest: Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
    Schema.Record(Schema.String, Schema.String)
  ]),
  array: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  tuple: Schema.Tuple([Schema.String, Schema.optionalKey(Schema.Number)]),
  tupleWithRest: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
    Schema.Boolean
  ]),
  union: Schema.Union([Schema.String, Schema.Number]),
  tagged: Schema.Union([
    Schema.Struct({ _tag: Schema.Literal("A"), a: Schema.String }),
    Schema.Struct({ _tag: Schema.Literal("B"), b: Schema.Number })
  ]),
  nullable: Schema.NullOr(Schema.String),
  date: Schema.Date,
  map: Schema.ReadonlyMap(Schema.String, Schema.Number),
  set: Schema.ReadonlySet(Schema.Number),
  option: Schema.Option(Schema.String),
  recursive: Tree,
  numberFromString: Schema.NumberFromString,
  nestedCodec: Schema.Struct({ n: Schema.NumberFromString, d: Schema.Date }),
  utf16Length: Schema.String.check(
    Schema.isMinLength(2),
    Schema.isMaxLength(3)
  ),
  codePoints: Schema.String.check(Schema.isBetweenCodePoints(1, 2)),
  multipleOf: Schema.Number.check(Schema.isMultipleOf(0.5)),
  fieldDefault: Schema.Struct({
    n: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(7)))
  }),
  withDefault: Schema.Struct({
    n: Schema.optional(Schema.Number).pipe(
      Schema.withDecodingDefault(Effect.succeed(7))
    )
  }),
  class: Person
} satisfies Record<string, Schema.Codec<unknown, unknown>>

describe("toZod: Effect and Zod agree", () => {
  it.each(Object.entries(fixtures))(
    "%s",
    (_, schema) => assertEquivalent(schema, toZod(schema))
  )
})

describe("toZod", () => {
  it("emits native Zod checks, visible in JSON Schema", () => {
    const json = z.toJSONSchema(
      toZod(
        Schema.String.check(Schema.isMinCodePoints(2), Schema.isPattern(/^a/))
      )
    )

    expect(json).toMatchObject({ type: "string", minLength: 2, pattern: "^a" })
  })

  it("keeps optional and optionalKey distinct", () => {
    const zod = toZod(
      Schema.Struct({
        a: Schema.optional(Schema.String),
        b: Schema.optionalKey(Schema.String)
      })
    )

    expect(zod.safeParse({ a: undefined }).success).toBe(true)
    expect(zod.safeParse({ b: undefined }).success).toBe(false)
  })

  it("returns a schema usable as a real Zod object", () => {
    const zod = toZod(Schema.Struct({ name: Schema.String }))
    expect(zod).toBeInstanceOf(z.ZodObject)
  })

  it("uses an override annotation", () => {
    const zod = toZod(Schema.String.annotate({ [ZodOverride]: z.email() }))
    expect(zod.safeParse("x").success).toBe(false)
    expect(zod.safeParse("a@b.co").success).toBe(true)
  })

  it("carries description and title", () => {
    const zod = toZod(
      Schema.String.annotate({ title: "Name", description: "A name" })
    )

    expect(zod.meta()).toMatchObject({ title: "Name", description: "A name" })
  })

  it("applies a decoding default for a missing key and for undefined", () => {
    let n = 0

    const zod = toZod(
      Schema.Struct({
        n: Schema.optional(Schema.Number).pipe(
          Schema.withDecodingDefault(Effect.sync(() => ++n))
        )
      })
    )

    const first = n
    expect(zod.parse({})).toEqual({ n: first + 1 })
    expect(zod.parse({})).toEqual({ n: first + 2 })
    expect(zod.parse({ n: undefined })).toEqual({ n: first + 3 })
  })

  it("fails loudly with a path", () => {
    const schema = Schema.Struct({
      outer: Schema.Struct({ [Symbol.for("k")]: Schema.String })
    })

    expect(() => toZod(schema)).toThrow(UnsupportedSchemaError)
    expect(() => toZod(schema)).toThrow("outer: symbol or number property keys")
  })
})
