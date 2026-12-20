import { Effect, Schema } from "effect"
import { describe, expect, expectTypeOf, it } from "vitest"
import * as z from "zod"
import { toEffect, toZod } from "../src/index.ts"

// Effect's struct types are readonly and Zod's aren't: each library's own convention.
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

describe("toZod types", () => {
  const User = Schema.Struct({
    id: Schema.String.pipe(Schema.brand("UserId")),
    name: Schema.String,
    age: Schema.optional(Schema.Number),
    nick: Schema.optionalKey(Schema.String),
    role: Schema.Literals(["admin", "user"]).pipe(
      Schema.withDecodingDefault(Effect.succeed("user" as const))
    ),
    joined: Schema.Date,
    count: Schema.NumberFromString
  })

  const ZodUser = toZod(User)

  it("infers the same types as Effect", () => {
    expectTypeOf<z.output<typeof ZodUser>>().toEqualTypeOf<
      Mutable<(typeof User)["Type"]>
    >()
    expectTypeOf<z.input<typeof ZodUser>>().toEqualTypeOf<
      Mutable<(typeof User)["Encoded"]>
    >()
  })

  it("returns a ZodObject that composes natively", () => {
    const Extended = ZodUser.extend({ email: z.email() }).pick({
      name: true,
      email: true
    })

    expectTypeOf<z.output<typeof Extended>>().toEqualTypeOf<
      { name: string; email: string }
    >()
    expect(Extended.parse({ name: "a", email: "a@b.co", extra: 1 })).toEqual({
      name: "a",
      email: "a@b.co"
    })
    expect(Object.keys(ZodUser.shape)).toEqual([
      "id",
      "name",
      "age",
      "nick",
      "role",
      "joined",
      "count"
    ])
  })

  it("types other schemas by Type and Encoded", () => {
    expectTypeOf(toZod(Schema.NumberFromString)).toEqualTypeOf<
      z.ZodType<number, string>
    >()
  })
})

describe("toEffect types", () => {
  const ZodUser = z.object({
    name: z.string(),
    age: z.number().optional(),
    nick: z.string().exactOptional(),
    role: z.enum(["admin", "user"]).default("user"),
    count: z.codec(z.string(), z.number(), { decode: Number, encode: String })
  })

  const User = toEffect(ZodUser)

  it("infers the same types as Zod", () => {
    expectTypeOf<Mutable<(typeof User)["Type"]>>().toEqualTypeOf<
      z.output<typeof ZodUser>
    >()
    expectTypeOf<Mutable<(typeof User)["Encoded"]>>().toEqualTypeOf<
      z.input<typeof ZodUser>
    >()
  })

  it("returns a Struct whose fields compose natively", () => {
    const Extended = Schema.Struct({ ...User.fields, email: Schema.String })
    expectTypeOf<(typeof Extended)["Type"]["email"]>().toEqualTypeOf<string>()
    expect(
      Schema.decodeUnknownSync(Extended)({ name: "a", count: "2", email: "e" })
    ).toEqual({ name: "a", role: "user", count: 2, email: "e" })
  })

  it("types a schema that is recursive through a getter", () => {
    const Tree = z.object({
      v: z.string(),
      get next() {
        return Tree.optional()
      }
    })

    const decoded = Schema.decodeUnknownSync(toEffect(Tree))({
      v: "a",
      next: { v: "b" }
    })

    expectTypeOf(decoded.next?.next?.v).toEqualTypeOf<string | undefined>()
    expect(decoded.next?.v).toBe("b")
  })
})
