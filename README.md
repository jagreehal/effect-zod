# effect-zod

Convert schemas between [Effect](https://effect.website) v4 and [Zod](https://zod.dev) v4, in both directions. Write a schema once, then hand it to a library that speaks the other one.

```sh
npm install effect-zod effect zod
```

```ts
import { Schema } from "effect"
import { toEffect, toZod } from "effect-zod"
import * as z from "zod"

// Effect to Zod: a ZodObject, so .extend, .pick and .shape work
const User = Schema.Struct({ name: Schema.NonEmptyString, age: Schema.Int })
const Signup = toZod(User).extend({ email: z.email() })

Signup.parse({ name: "Ada", age: 36, email: "ada@example.com" }).name // => "Ada"

// Zod to Effect: a Struct, so .fields works
const Order = toEffect(z.object({ id: z.uuid(), total: z.number().min(0) }))
const Paid = Schema.Struct({ ...Order.fields, paidBy: Schema.String })

Schema.is(Paid)({ id: "nope", total: 5, paidBy: "Ada" }) // => false
```

You need Node 24, Effect 4.2 or later and Zod 4.6 or later. Zod Classic and Zod Mini both work.

## Why use it

Your domain is written in Effect Schema and the MCP SDK wants a Zod shape. Or your API contracts are in Zod and you are building an Effect service. You could write each schema twice and keep the copies in step by hand. With effect-zod you keep one.

- **Types carry over.** `z.infer` and `z.input` match Effect's `Type` and `Encoded`, and the reverse.
- **Checks carry over.** Lengths, ranges and patterns become the other library's own checks, so they appear in its JSON Schema. Your custom refinements run too.
- **Transformations work both ways.** Decode a string to a `Date` and encode it back, from either library.
- **Messages and paths carry over.** Your forms show the messages you wrote, next to the right field.
- **You hear about a schema it can't convert.** You get an `UnsupportedSchemaError` with the path, at conversion time.

Does your library accept [Standard Schema](https://standardschema.dev)? Effect and Zod both implement it, so pass your schema straight in. Reach for effect-zod when the library needs a Zod or Effect schema: it reads `.shape`, calls `z.toJSONSchema`, or composes Effect structs.

## Use Effect schemas with Zod libraries

### Define an MCP tool

The [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) takes Zod for a tool's input. Pass it your Effect schema:

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { Schema } from "effect"
import { toZod } from "effect-zod"

const Search = Schema.Struct({
  query: Schema.NonEmptyString.annotate({ description: "What to look for" }),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
})

const server = new McpServer({ name: "shop", version: "1.0.0" })

server.registerTool(
  "search",
  { description: "Search products", inputSchema: toZod(Search).shape },
  ({ query, limit }) => ({
    content: [{ type: "text", text: `${limit} results for ${query}` }]
  })
)
```

### Generate JSON Schema with Zod

Titles, descriptions and built-in checks come through:

```ts
import { Schema } from "effect"
import { toZod } from "effect-zod"
import * as z from "zod"

const Product = Schema.Struct({
  sku: Schema.String.check(Schema.isPattern(/^[A-Z]{3}-\d+$/)),
  price: Schema.Finite.check(Schema.isGreaterThan(0))
}).annotate({ title: "Product" })

const json = z.toJSONSchema(toZod(Product))

json.title // => "Product"
json.properties?.["price"] // => { type: "number", exclusiveMinimum: 0 }
```

### Derive create and update schemas

```ts
import { Schema } from "effect"
import { toZod } from "effect-zod"

const Article = toZod(Schema.Struct({
  id: Schema.String,
  title: Schema.NonEmptyString,
  body: Schema.String
}))

const CreateArticle = Article.omit({ id: true })
const UpdateArticle = CreateArticle.partial()

UpdateArticle.parse({ title: "Hello" }) // => { title: "Hello" }
UpdateArticle.safeParse({ title: "" }).success // => false
```

### Decode and encode

An Effect transformation becomes a `z.codec`, so `z.encode` takes you back to the wire format:

```ts
import { Schema } from "effect"
import { toZod } from "effect-zod"
import * as z from "zod"

const Event = toZod(Schema.Struct({
  name: Schema.String,
  seats: Schema.NumberFromString
}))

Event.parse({ name: "Launch", seats: "40" }) // => { name: "Launch", seats: 40 }
z.encode(Event, { name: "Launch", seats: 40 }) // => { name: "Launch", seats: "40" }
```

### Parse into a class

```ts
import { Schema } from "effect"
import { toZod } from "effect-zod"

class Person extends Schema.Class<Person>("Person")({
  first: Schema.String,
  last: Schema.String
}) {
  get fullName() {
    return `${this.first} ${this.last}`
  }
}

const ada = toZod(Person).parse({ first: "Ada", last: "Lovelace" })

ada instanceof Person // => true
ada.fullName // => "Ada Lovelace"
```

### Keep brands

```ts
import { Schema } from "effect"
import { toZod } from "effect-zod"

const UserId = Schema.String.pipe(Schema.brand("UserId"))
type UserId = typeof UserId.Type

const id: UserId = toZod(UserId).parse("u_1")

id // => "u_1"
```

## Use Zod schemas in Effect

### Decode in a pipeline

Failures arrive as Effect's typed `SchemaError`, so you handle them like the rest of your errors:

```ts
import { Effect, Schema } from "effect"
import { toEffect } from "effect-zod"
import * as z from "zod"

const Payment = toEffect(z.object({
  amount: z.number().positive("Enter an amount above zero"),
  currency: z.enum(["GBP", "USD"])
}))

const charge = (input: unknown) =>
  Schema.decodeUnknownEffect(Payment)(input).pipe(
    Effect.map(({ amount, currency }) => `Charged ${amount} ${currency}`),
    Effect.catchTag("SchemaError", () => Effect.succeed("Declined"))
  )

Effect.runSync(charge({ amount: 10, currency: "GBP" })) // => "Charged 10 GBP"
Effect.runSync(charge({ amount: 0, currency: "GBP" })) // => "Declined"
```

### Describe an HTTP API

Use your Zod contracts as the payload and response of an `HttpApi` endpoint:

```ts
import { toEffect } from "effect-zod"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import * as z from "zod"

const NewUser = z.object({ email: z.email() })
const User = NewUser.extend({ id: z.string() })

export const users = HttpApiGroup.make("users").add(
  HttpApiEndpoint.post("create", "/users", {
    payload: toEffect(NewUser),
    success: toEffect(User)
  })
)
```

### Read environment variables

Zod's coercion and defaults work as they do in Zod:

```ts
import { Schema } from "effect"
import { toEffect } from "effect-zod"
import * as z from "zod"

const Env = toEffect(z.object({
  PORT: z.coerce.number().int().default(3000),
  LOG_LEVEL: z.enum(["debug", "info"]).default("info")
}))

Schema.decodeUnknownSync(Env)({ PORT: "8080" }) // => { PORT: 8080, LOG_LEVEL: "info" }
```

### Generate test data from a Zod schema

Effect's `Arbitrary` reads the converted schema, checks included:

```ts
import { Arbitrary, Effect, Schema } from "effect"
import { toEffect } from "effect-zod"
import * as z from "zod"

const Player = toEffect(z.object({
  name: z.string().min(1).max(20),
  score: z.int().min(0).max(100)
}))

const players = Effect.runSync(
  Arbitrary.sampleEffect(Arbitrary.schema(Player), { count: 5, seed: 1 })
)

players.length // => 5
players.every(Schema.is(Player)) // => true
```

### Keep a Zod codec's two directions

```ts
import { Schema } from "effect"
import { toEffect } from "effect-zod"
import * as z from "zod"

const Tags = toEffect(z.codec(z.string(), z.array(z.string()), {
  decode: (csv) => csv.split(","),
  encode: (tags) => tags.join(",")
}))

Schema.decodeUnknownSync(Tags)("red,blue") // => ["red", "blue"]
Schema.encodeSync(Tags)(["red", "blue"]) // => "red,blue"
```

## More recipes

### Cross-field rules, with messages and paths

```ts
import { Schema } from "effect"
import { toEffect } from "effect-zod"
import * as z from "zod"

const Password = z.object({ password: z.string(), confirm: z.string() })
  .refine((o) => o.password === o.confirm, {
    message: "Passwords must match",
    path: ["confirm"]
  })

const result = Schema.toStandardSchemaV1(toEffect(Password))["~standard"]
  .validate({ password: "a", confirm: "b" })

result // => { issues: [{ message: "Passwords must match", path: ["confirm"] }] }
```

### Discriminated unions

```ts
import { Schema } from "effect"
import { toZod } from "effect-zod"

const Shape = toZod(Schema.Union([
  Schema.Struct({ kind: Schema.Literal("circle"), radius: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal("square"), side: Schema.Finite })
]))

Shape.parse({ kind: "circle", radius: 2 }) // => { kind: "circle", radius: 2 }
Shape.safeParse({ kind: "circle", side: 2 }).success // => false
```

### Recursive schemas

```ts
import { Schema } from "effect"
import { toEffect } from "effect-zod"
import * as z from "zod"

const Folder = z.object({
  name: z.string(),
  get children() {
    return z.array(Folder)
  }
})

const isFolder = Schema.is(toEffect(Folder))

isFolder({ name: "src", children: [{ name: "lib", children: [] }] }) // => true
isFolder({ name: "src", children: [{ name: "lib" }] }) // => false
```

### Choose the schema yourself

Annotate a node to supply the other library's schema for it:

```ts
import { Schema } from "effect"
import { EffectOverride, toEffect, toZod, ZodOverride } from "effect-zod"
import * as z from "zod"

const Email = Schema.String.annotate({ [ZodOverride]: z.email() })

toZod(Email).safeParse("ada").success // => false

const Name = z.string().meta({ [EffectOverride]: Schema.NonEmptyString })

Schema.is(toEffect(Name))("") // => false
```

### Handle a schema it can't convert

Convert at module scope and you find out at startup. The error names the path:

```ts
import { toEffect, UnsupportedSchemaError } from "effect-zod"
import * as z from "zod"

try {
  toEffect(z.object({ job: z.promise(z.string()) }))
} catch (error) {
  error instanceof UnsupportedSchemaError && error.path // => ["job"]
}
```

## What converts

|                                                | Effect to Zod               | Zod to Effect                         |
| ---------------------------------------------- | --------------------------- | ------------------------------------- |
| Primitives, literals, enums, template literals | yes                         | yes                                   |
| Objects, records, arrays, tuples, unions       | yes                         | yes                                   |
| `optionalKey` and `optional`                   | `exactOptional`, `optional` | `optionalKey`, `optional`             |
| Length, range, pattern and size checks         | Zod checks                  | Effect checks                         |
| Custom refinements                             | run your Effect filter      | run your Zod check                    |
| Recursive schemas                              | `z.lazy`                    | `Schema.suspend`                      |
| Transformations and classes                    | `z.codec`                   | `decodeTo`; `.transform` decodes only |
| Defaults                                       | `.default`                  | `withDecodingDefault`                 |
| Date, URL, File, Map, Set                      | yes                         | yes                                   |
| Option and other declarations                  | Effect validates            |                                       |
| `z.custom`, `z.instanceof`, `.catch`           |                             | Zod validates                         |

[Conversion rules](https://github.com/jagreehal/effect-zod/blob/main/docs/conversion-rules.md) covers the edges: numbers, string lengths, records, intersections and the schemas you'll get an `UnsupportedSchemaError` for.

## Use it with a coding agent

Install the [effect-zod skill](https://github.com/jagreehal/effect-zod/blob/main/skills/effect-zod/SKILL.md) with [skills.sh](https://skills.sh). It teaches your agent when to convert, how to compose the result and how to handle errors:

```sh
npx skills add jagreehal/effect-zod
```

## Licence

MIT
