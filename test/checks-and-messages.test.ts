import { Effect, Exit, Schema, SchemaGetter } from "effect"
import { describe, expect, it } from "vitest"
import * as z from "zod"
import {
  EffectOverride,
  toEffect,
  toZod,
  UnsupportedSchemaError,
  ZodOverride
} from "../src/index.ts"
import { assertAgreesOn, assertEquivalent } from "./differential.ts"

const effectIssues = (
  schema: Schema.Codec<unknown, unknown>,
  input: Schema.Json
) => {
  const result = Schema.toStandardSchemaV1(schema)["~standard"].validate(input)

  return "issues" in result ? result.issues : []
}

const date = (n: number) => new Date(n)

describe("recursion through getters", () => {
  const Node = z.object({
    v: z.string(),
    get next() {
      return Node.optional()
    },
    get kids() {
      return z.array(Node).default([])
    }
  })

  const Parent = z.object({
    get child() {
      return Child.nullable().default(null)
    }
  })

  const Child = z.object({
    n: z.number(),
    get parent() {
      return Parent.optional()
    }
  })

  const inputs = [
    { v: "a" },
    { v: "a", next: { v: "b", next: { v: "c" } } },
    { v: "a", next: { v: 1 } },
    { v: "a", kids: [{ v: "b", kids: [{ v: 2 }] }] }
  ]

  it("converts a self-recursive object", () => {
    assertAgreesOn(toEffect(Node), Node, inputs)
    assertAgreesOn(toEffect(Node), toZod(toEffect(Node)), inputs)
  })

  it("converts mutually recursive objects", () => {
    assertAgreesOn(toEffect(Parent), Parent, [
      {},
      { child: null },
      { child: { n: 1, parent: { child: { n: 2 } } } },
      { child: { n: 1, parent: { child: { n: "2" } } } }
    ])
  })

  it("converts again after a failed conversion", () => {
    const bad = z.object({
      get self() {
        return bad.optional()
      },
      p: z.promise(z.string())
    })

    expect(() => toEffect(bad)).toThrow("p: z.promise()")
    expect(() => toEffect(bad)).toThrow("p: z.promise()")
  })
})

describe("coercion", () => {
  const inputs = [
    undefined,
    null,
    "",
    "5",
    "x",
    0,
    5,
    5n,
    true,
    "2020-01-01",
    new Date(0),
    Symbol("s"),
    [],
    {}
  ]

  const coerced = {
    string: z.coerce.string(),
    number: z.coerce.number(),
    boolean: z.coerce.boolean(),
    bigint: z.coerce.bigint(),
    date: z.coerce.date()
  }

  it.each(Object.entries(coerced))("z.coerce.%s", (_, schema) => {
    assertEquivalent(toEffect(schema), schema)

    const wrapped = [
      schema,
      schema.optional(),
      schema.nullable(),
      schema.nullish(),
      z.union([z.null(), schema])
    ]

    for (const s of wrapped) {
      assertAgreesOn(toEffect(s), s, inputs)
      const field = z.object({ a: s })

      assertAgreesOn(toEffect(field), field, [
        {},
        ...inputs.map((a) => ({ a }))
      ])
      const pair = z.tuple([z.string(), s])
      assertAgreesOn(toEffect(pair), pair, [
        ["x"],
        ...inputs.map((a) => ["x", a])
      ])
    }
  })

  it("runs checks on the coerced value and keeps them native", () => {
    const schema = z.object({
      page: z.coerce.number().int().min(1).default(1),
      name: z.coerce.string().min(2).default("none"),
      size: z.coerce.number().max(9).prefault("7")
    })

    assertAgreesOn(toEffect(schema), schema, [
      {},
      { page: "3", name: 12, size: "8" },
      { page: "0" },
      { name: 1 },
      { size: "10" },
      { page: undefined, name: undefined, size: undefined }
    ])
  })

  it("coerces record keys", () => {
    const schema = z.record(z.coerce.number(), z.string())

    assertAgreesOn(toEffect(schema), schema, [{ "01": "a" }, { x: "a" }])
  })
})

describe("wrappers around a schema that takes anything", () => {
  it("shows null and undefined to the wrapper first", () => {
    const anything = z.unknown().transform(String)

    for (const s of [anything.nullable(), anything.optional()]) {
      assertAgreesOn(toEffect(s), s, [null, undefined, 1])
    }
  })
})

describe("custom messages and paths", () => {
  it.each([
    ["min", z.string().min(5, "custom"), "a"],
    ["regex", z.string().regex(/^x/, "custom"), "a"],
    ["email", z.email("custom"), "a"],
    ["url", z.url("custom"), "a"],
    ["url next to another check", z.url("custom").min(1), "a"],
    ["int32", z.int32("custom"), 1.5],
    ["computed", z.number().gt(5, { error: () => "custom" }), 1]
  ])("keeps a Zod check's message: %s", (_, schema, input) => {
    expect(effectIssues(toEffect(schema), input)).toEqual([
      { path: [], message: "custom" }
    ])
  })

  it.each<[string, z.ZodType, Schema.Json]>([
    ["string", z.string("custom"), 1],
    ["on a check without its own", z.string("custom").min(5), "a"],
    ["on a refinement", z.string("custom").refine(() => false), "a"],
    ["null", z.null("custom"), 1],
    ["enum", z.enum(["a", "b"], "custom"), "c"],
    ["template literal", z.templateLiteral(["a"], "custom"), 1],
    ["coerced", z.coerce.number("custom"), "x"],
    ["nullable", z.string("custom").nullable(), 1],
    ["optional", z.string("custom").optional(), 1],
    ["array", z.array(z.string(), "custom"), 1],
    ["record", z.record(z.string(), z.string(), "custom"), 1],
    ["object", z.object({ a: z.string() }, "custom"), "x"],
    ["object given null", z.object({ a: z.string() }, "custom"), null],
    ["instanceof", z.instanceof(Date, { error: "custom" }), 1],
    ["custom", z.custom(() => false, "custom"), 1],
    [
      "union",
      z.union([z.object({ t: z.string() }), z.number()], "custom"),
      { t: 1 }
    ]
  ])("keeps a Zod schema's message: %s", (_, schema, input) => {
    expect(schema.safeParse(input).error?.issues).toMatchObject([
      { path: [], message: "custom" }
    ])
    expect(effectIssues(toEffect(schema), input)).toEqual([
      { path: [], message: "custom" }
    ])
    assertEquivalent(toEffect(schema), schema)
    assertEquivalent(toEffect(schema), toZod(toEffect(schema)))
  })

  it("keeps a strict object's message for extra keys", () => {
    const schema = z.strictObject({ a: z.string() }, "custom")

    expect(effectIssues(toEffect(schema), { a: "x", b: 1 })).toMatchObject([
      { message: "custom" }
    ])
  })

  it("tells a missing key from a wrong type", () => {
    const name = z.string({
      error: ({ input }) => (input === undefined ? "Required" : "Not a string")
    })

    const schema = z.object({ a: name, b: name.nullable() })

    expect(effectIssues(toEffect(schema), {})).toEqual([
      { path: ["a"], message: "Required" },
      { path: ["b"], message: "Required" }
    ])
    expect(effectIssues(toEffect(schema), { a: "x" })).toEqual([
      { path: ["b"], message: "Required" }
    ])
    expect(effectIssues(toEffect(schema), { a: 1, b: 1 })).toEqual([
      { path: ["a"], message: "Not a string" },
      { path: ["b"], message: "Not a string" }
    ])
  })

  it("converts a schema whose error function can't take a sample", () => {
    const schema = z.string({
      error: () => {
        throw new Error("unexpected")
      }
    })

    expect(Schema.is(toEffect(schema))("a")).toBe(true)
  })

  it("keeps Effect's type and missing-key messages", () => {
    const schema = Schema.Struct({
      a: Schema.String.annotate({ message: "Not a string" }).pipe(
        Schema.annotateKey({ messageMissingKey: "Required" })
      )
    })

    const message = (input: Schema.Json) =>
      toZod(schema).safeParse(input).error?.issues.map((i) => i.message)

    expect(message({})).toEqual(["Required"])
    expect(message({ a: 1 })).toEqual(["Not a string"])
  })

  it("leaves Effect's check messages out of a type message", () => {
    const schema = Schema.String.annotate({ message: "Not a string" })
      .check(Schema.isMinCodePoints(5))

    const [issue] = toZod(schema).safeParse("a").error?.issues ?? []

    expect(issue?.message).not.toBe("Not a string")
  })

  it("keeps a check with a message in Effect's JSON Schema", () => {
    expect(
      Schema.toJsonSchemaDocument(toEffect(z.string().min(2, "custom"))).schema
    ).toMatchObject({ type: "string", minLength: 2 })
  })

  it("keeps a Zod refinement's path", () => {
    const schema = z.object({ a: z.string(), b: z.string() }).refine(
      (o) => o.a === o.b,
      { path: ["b"], error: "mismatch" }
    )

    expect(effectIssues(toEffect(schema), { a: "1", b: "2" })).toEqual([
      { path: ["b"], message: "mismatch" }
    ])
  })

  it.each([
    [
      "pattern",
      Schema.String.check(Schema.isPattern(/^x/, {
        message: "custom"
      })),
      "a"
    ],
    ["group", Schema.Number.check(Schema.isInt32({ message: "custom" })), 2e10],
    ["filter", Schema.String.check(Schema.makeFilter(() => "custom")), "a"]
  ])("keeps an Effect check's message: %s", (_, schema, input) => {
    expect(toZod(schema).safeParse(input).error?.issues).toMatchObject([
      { path: [], message: "custom" }
    ])
  })

  it("keeps an Effect filter's path", () => {
    const schema = Schema.Struct({
      o: Schema.Struct({ a: Schema.String }).check(
        Schema.makeFilter(() => ({ path: ["a"], issue: "bad" }))
      )
    })

    expect(toZod(schema).safeParse({ o: { a: "x" } }).error?.issues)
      .toMatchObject([{ path: ["o", "a"], message: "bad" }])
  })
})

it("reports where a transformed Effect schema failed", () => {
  const schema = Schema.Struct({
    user: Schema.Struct({ age: Schema.String }).pipe(
      Schema.decodeTo(
        Schema.Struct({
          age: Schema.Finite.check(
            Schema.isGreaterThan(17, { message: "Adults only" })
          )
        }),
        {
          decode: SchemaGetter.transform(({ age }) => ({ age: Number(age) })),
          encode: SchemaGetter.transform(({ age }) => ({ age: String(age) }))
        }
      )
    )
  })

  expect(toZod(schema).safeParse({ user: { age: "9" } }).error?.issues)
    .toMatchObject([{ path: ["user", "age"], message: "Adults only" }])
})

it("reports where a delegated Zod schema failed", () => {
  const schema = z.looseRecord(z.string(), z.number("not a number"))

  expect(effectIssues(toEffect(schema), { a: "x", b: "y" })).toEqual([
    { path: ["a"], message: "not a number" },
    { path: ["b"], message: "not a number" }
  ])
})

describe("z.url() output", () => {
  const inputs = [" http://a.b ", "HTTP://A.b/x/../y", "nope", "http://a.b"]

  it.each([
    ["trims", z.url()],
    ["normalises", z.url({ normalize: true })],
    ["before later checks", z.url().max(10)],
    ["as a field", z.string().refine((s) => s !== "").pipe(z.url())]
  ])("%s", (_, schema) => {
    assertAgreesOn(toEffect(schema), schema, inputs)

    for (const input of inputs) {
      const encoded = Schema.encodeUnknownExit(toEffect(schema))(input)
      const expected = schema.safeEncode(input)

      expect(Exit.isSuccess(encoded) ? encoded.value : undefined)
        .toBe(expected.data)
    }
  })

  it("as a record key", () => {
    const schema = z.record(z.url(), z.number())

    assertAgreesOn(toEffect(schema), schema, inputs.map((k) => ({ [k]: 1 })))
  })
})

it("rejects undefined for a nonoptional schema", () => {
  const schema = z.string().optional().nonoptional()

  assertAgreesOn(toEffect(schema), schema, ["a", undefined])
})

it("decodes a standalone prefault like any other input", () => {
  const schema = z.string().trim().prefault(" x ")

  assertAgreesOn(toEffect(schema), schema, [undefined, " y ", 1])
})

it("keeps an overridden required field required", () => {
  const schema = toEffect(z.object({
    a: z.string().meta({ [EffectOverride]: Schema.NonEmptyString })
  }))

  expect([{}, { a: "" }, { a: "x" }].map((v) => Schema.is(schema)(v)))
    .toEqual([false, false, true])
})

it("passes nonmatching keys of a loose record through", () => {
  for (const key of [z.string().regex(/^a/), z.enum(["a", "b"])]) {
    const schema = z.looseRecord(key, z.number())

    assertAgreesOn(toEffect(schema), schema, [
      { a: 1, b: 2, c: "x" },
      { a: "q", b: 1 },
      { a: 1 }
    ])
  }
})

it("merges an intersection whose keys only look inherited", () => {
  const schema = z.intersection(
    z.object({ toString: z.string() }),
    z.object({ b: z.number() })
  )

  assertAgreesOn(toEffect(schema), schema, [{ toString: "a", b: 1 }])
})

describe("comparison bounds", () => {
  const bounds = [4, 5, 6, 7, 8]
  const options = [{}, { exclusiveMinimum: true }, { exclusiveMaximum: true }]

  it.each([
    [
      "number",
      [
        Schema.isGreaterThan(5),
        Schema.isGreaterThanOrEqualTo(5),
        Schema.isLessThan(5),
        Schema.isLessThanOrEqualTo(5),
        ...options.map((o) =>
          Schema.isBetween({ minimum: 5, maximum: 7, ...o })
        )
      ].map((c) => Schema.Number.check(c)),
      bounds
    ],
    [
      "bigint",
      [
        Schema.isGreaterThanBigInt(5n),
        Schema.isGreaterThanOrEqualToBigInt(5n),
        Schema.isLessThanBigInt(5n),
        Schema.isLessThanOrEqualToBigInt(5n),
        ...options.map((o) =>
          Schema.isBetweenBigInt({ minimum: 5n, maximum: 7n, ...o })
        )
      ].map((c) => Schema.BigInt.check(c)),
      [4n, 5n, 6n, 7n, 8n]
    ],
    [
      "date",
      [
        Schema.isGreaterThanDate(date(5)),
        Schema.isGreaterThanOrEqualToDate(date(5)),
        Schema.isLessThanDate(date(5)),
        Schema.isLessThanOrEqualToDate(date(5)),
        ...options.map((o) =>
          Schema.isBetweenDate({ minimum: date(5), maximum: date(7), ...o })
        )
      ].map((c) => Schema.Date.check(c)),
      bounds.map((n) => date(n))
    ]
  ])("Effect to Zod: %s", (_, schemas, inputs) => {
    for (const schema of schemas) {
      assertAgreesOn(schema, toZod(schema), inputs)
    }
  })

  it.each([
    ["number", [
      z.number().gt(5),
      z.number().gte(5),
      z.number().lt(5),
      z.number().lte(5)
    ], bounds],
    [
      "bigint",
      [
        z.bigint().gt(5n),
        z.bigint().gte(5n),
        z.bigint().lt(5n),
        z.bigint().lte(5n)
      ],
      [4n, 5n, 6n, 7n, 8n]
    ],
    [
      "date",
      [z.date().min(date(5)), z.date().max(date(5))],
      bounds.map((n) => date(n))
    ]
  ])("Zod to Effect: %s", (_, schemas, inputs) => {
    for (const schema of schemas) {
      assertAgreesOn(toEffect(schema), schema, inputs)
    }
  })
})

describe("built-in Effect checks become native Zod checks", () => {
  const { String: Str, Number: Num, BigInt: Big, Date: Day } = Schema
  const list = Schema.Array(Str)
  const set = Schema.ReadonlySet(Str)

  it.each<[string, Schema.Codec<unknown, unknown>, unknown]>([
    ["greater than", Num.check(Schema.isGreaterThan(5)), 5],
    ["at least", Num.check(Schema.isGreaterThanOrEqualTo(5)), 4],
    ["less than", Num.check(Schema.isLessThan(5)), 5],
    ["at most", Num.check(Schema.isLessThanOrEqualTo(5)), 6],
    ["between", Num.check(Schema.isBetween({ minimum: 1, maximum: 5 })), 6],
    ["bigint greater than", Big.check(Schema.isGreaterThanBigInt(5n)), 5n],
    ["bigint at least", Big.check(Schema.isGreaterThanOrEqualToBigInt(5n)), 4n],
    ["bigint less than", Big.check(Schema.isLessThanBigInt(5n)), 5n],
    ["bigint at most", Big.check(Schema.isLessThanOrEqualToBigInt(5n)), 6n],
    [
      "bigint between",
      Big.check(Schema.isBetweenBigInt({ minimum: 1n, maximum: 5n })),
      6n
    ],
    [
      "date greater than",
      Day.check(Schema.isGreaterThanDate(date(5))),
      date(5)
    ],
    [
      "date at least",
      Day.check(Schema.isGreaterThanOrEqualToDate(date(5))),
      date(4)
    ],
    ["date less than", Day.check(Schema.isLessThanDate(date(5))), date(5)],
    [
      "date at most",
      Day.check(Schema.isLessThanOrEqualToDate(date(5))),
      date(6)
    ],
    [
      "date between",
      Day.check(Schema.isBetweenDate({ minimum: date(1), maximum: date(5) })),
      date(6)
    ],
    ["min code points", Str.check(Schema.isMinCodePoints(2)), "a"],
    ["max code points", Str.check(Schema.isMaxCodePoints(2)), "abc"],
    ["min length", list.check(Schema.isMinLength(1)), []],
    ["max length", list.check(Schema.isMaxLength(1)), ["a", "b"]],
    ["min size", set.check(Schema.isMinSize(1)), new Set()],
    ["max size", set.check(Schema.isMaxSize(1)), new Set(["a", "b"])],
    ["pattern", Str.check(Schema.isPattern(/^x/)), "a"],
    ["starting with", Str.check(Schema.isStartingWith("x")), "a"],
    ["ending with", Str.check(Schema.isEndingWith("x")), "a"],
    ["including", Str.check(Schema.isIncluding("x")), "a"]
  ])("%s", (_, schema, rejected) => {
    const codes = toZod(schema).safeParse(rejected).error?.issues
      .map((issue) => issue.code)

    expect(codes).toHaveLength(1)
    expect(codes).not.toContain("custom")
  })
})

it("runs formats that are more than a pattern", () => {
  const cases: ReadonlyArray<[z.ZodType, ReadonlyArray<string>]> = [
    [z.ipv6(), ["::1", "1:2:3:4:5:6:7:8:9", "g"]],
    [z.cidrv6(), ["::/0", "::/129", "::"]],
    [z.base64(), ["YQ==", "YQ=", "@"]],
    [z.creditCard(), ["4242424242424242", "4242424242424241"]],
    [z.iban(), ["GB82WEST12345698765432", "GB83WEST12345698765432"]],
    [z.base64url(), ["YQ", "YQ==", "Y"]],
    [z.jwt(), ["a.b.c", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.x"]]
  ]

  for (const [schema, inputs] of cases) {
    assertAgreesOn(toEffect(schema), schema, inputs)
  }
})

it("keeps an overridden optional tuple element optional", () => {
  const item = z.string().optional().meta({
    [EffectOverride]: Schema.NonEmptyString
  })

  const accepts = Schema.is(toEffect(z.tuple([item])))

  expect([["a"], [], [""]].map((input) => accepts(input)))
    .toEqual([true, true, false])
})

it("keeps an overridden optional field optional beside an index signature", () => {
  const ok = Schema.String.annotate({ [ZodOverride]: z.literal("ok") })

  const schema = toZod(Schema.StructWithRest(
    Schema.Struct({ a: Schema.optionalKey(ok), b: ok }),
    [Schema.Record(Schema.String, Schema.String)]
  ))

  expect(
    [{ b: "ok" }, { a: "ok", b: "ok" }, { a: "no", b: "ok" }, { a: "ok" }]
      .map((input) => schema.safeParse(input).success)
  ).toEqual([true, true, false, false])
})

it("checks either refined side of an intersection", () => {
  const refined = z.object({ x: z.string() }).refine(({ x }) => x !== "bad")
  const plain = z.object({ y: z.number() })
  const inputs = [{ x: "bad", y: 1 }, { x: "good", y: 1 }]

  for (
    const schema of [
      z.intersection(refined, plain),
      z.intersection(plain, refined)
    ]
  ) {
    assertAgreesOn(toEffect(schema), schema, inputs)
  }
})

it("runs a recursive schema inside a delegated record", () => {
  const Tree = z.object({
    name: z.string(),
    get children() {
      return z.array(Tree)
    }
  })

  const schema = z.looseRecord(z.string(), Tree)

  assertAgreesOn(toEffect(schema), schema, [
    { a: { name: "x", children: [] } },
    { a: { name: 1, children: [] } }
  ])
})

it("runs a recursive schema beside an index signature", () => {
  interface Tree {
    readonly name: string
    readonly children: ReadonlyArray<Tree>
  }

  const Tree: Schema.Codec<Tree> = Schema.Struct({
    name: Schema.String,
    children: Schema.Array(Schema.suspend(() => Tree))
  })

  const schema = Schema.StructWithRest(Schema.Struct({ root: Tree }), [
    Schema.Record(Schema.String, Tree)
  ])

  assertAgreesOn(schema, toZod(schema), [
    { root: { name: "x", children: [] } },
    { root: { name: 1, children: [] } }
  ])
})

it("keeps annotations, checks and overrides on literals in a union", () => {
  const b = Schema.Literal("b")
  const described = Schema.Literal("a").annotate({ description: "first" })
  const refused = Schema.Literal("a").check(Schema.makeFilter(() => false))

  expect(z.toJSONSchema(toZod(Schema.Union([described, b])))).toMatchObject({
    anyOf: [{ const: "a", description: "first" }, { const: "b" }]
  })
  expect(z.toJSONSchema(toZod(Schema.Union([described, described]))))
    .toMatchObject({ anyOf: [{ description: "first" }, {}] })

  for (const other of [b, refused]) {
    expect(toZod(Schema.Union([refused, other])).safeParse("a").success)
      .toBe(false)
  }
})

describe("fails loudly", () => {
  const overridden = z.string().meta({ [EffectOverride]: Schema.String })

  it.each<[string, () => z.ZodType | Schema.Top]>([
    [
      "a default for a missing key that rejects an explicit undefined",
      () =>
        toZod(Schema.Struct({
          a: Schema.String.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed("x"))
          )
        }))
    ],
    [
      "an optional property named after a built-in object member",
      () => toEffect(z.object({ toString: z.string().optional() }))
    ],
    [
      "an optional property named after a built-in object member",
      () =>
        toZod(Schema.Struct({ toString: Schema.optionalKey(Schema.String) }))
    ],
    [
      "a property named __proto__",
      () => toZod(Schema.Struct({ ["__proto__"]: Schema.String }))
    ],
    [
      "array elements after a rest element",
      () =>
        toZod(Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
          Schema.Number,
          Schema.String
        ]))
    ],
    [
      "symbol or number property keys",
      () => toZod(Schema.Struct({ [Symbol.iterator]: Schema.String }))
    ],
    [
      "anything but two plain objects",
      () => toEffect(z.intersection(z.string(), z.object({ a: z.string() })))
    ],
    [
      "anything but two plain objects",
      () => toEffect(z.intersection(z.object({ a: z.string() }), z.string()))
    ],
    ["anything but two plain objects", () =>
      toEffect(z.intersection(
        z.looseObject({ a: z.string() }),
        z.object({ b: z.string() })
      ))],
    ["overlapping keys: a", () =>
      toEffect(z.intersection(
        z.object({ a: z.string() }),
        z.object({ a: z.string() })
      ))],
    [
      "a record key that isn't string-like",
      () =>
        toEffect(z.record(
          z.string().meta({ [EffectOverride]: Schema.Boolean }),
          z.string()
        ))
    ],
    [
      "a boolean record key",
      () =>
        toZod(Schema.Record(
          Schema.String.annotate({ [ZodOverride]: z.boolean() }),
          Schema.String
        ))
    ],
    [
      "a non-string record key",
      () => toEffect(z.record(z.literal([1, 2]), z.string()))
    ],
    [
      "an EffectOverride inside a record with checked enum keys",
      () =>
        toEffect(z.record(
          z.enum(["a"]).refine(() => true),
          overridden
        ))
    ],
    [
      "an EffectOverride inside a loose record",
      () => toEffect(z.looseRecord(z.string(), overridden))
    ],
    [
      "an EffectOverride nested inside a .catch() schema",
      () => toEffect(z.array(overridden).catch([]))
    ]
  ])("on %s", (reason, convert) => {
    expect(convert).toThrow(UnsupportedSchemaError)
    expect(convert).toThrow(reason)
  })
})
