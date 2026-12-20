---
name: effect-zod
description: Convert schemas between Effect v4 Schema and Zod v4 with the effect-zod package. Use when a library needs a Zod schema and the project has an Effect one (or the reverse), or when code duplicates a schema in both libraries.
---

# effect-zod

## Decide whether to convert

1. If the consuming library accepts Standard Schema, pass the original schema. Zod schemas implement it; for Effect use `Schema.toStandardSchemaV1(schema)`.
2. Convert when the library needs the other kind of schema: it reads `.shape`, calls `z.toJSONSchema`, or composes Effect structs.
3. Keep one source schema. Delete a hand-written duplicate once its callers use the converted one.

## Convert

```ts
import { Schema } from "effect"
import { toEffect, toZod } from "effect-zod"
import * as z from "zod"

const ZodUser = toZod(Schema.Struct({ name: Schema.String }))
const Order = toEffect(z.object({ id: z.uuid() }))

export const Signup = ZodUser.extend({ email: z.email() })
export const Paid = Schema.Struct({ ...Order.fields, paidBy: Schema.String })
```

- Convert at module scope, so an unsupported schema throws at startup and recursive schemas are converted once.
- A struct becomes a `ZodObject` (`.shape`, `.extend`, `.omit`). A plain Zod object becomes a `Schema.Struct` (`.fields`).
- Transformations become codecs: use `z.encode` or `Schema.encodeSync` for the reverse direction. A Zod `.transform` decodes only; write a `z.codec` if you need to encode.
- Compose first and refine last: Zod's `.omit` and `.pick` throw on an object that has refinements.

## Handle UnsupportedSchemaError

Read `error.path` to find the node, then pick one:

- Rewrite the node with a supported schema. [Conversion rules](https://github.com/jagreehal/effect-zod/blob/main/docs/conversion-rules.md) lists what throws.
- Supply the schema: `Schema.String.annotate({ [ZodOverride]: z.email() })` or `z.string().meta({ [EffectOverride]: Schema.NonEmptyString })`.

Don't replace the node with `z.any()` or `Schema.Unknown`, which removes its validation.

## Get checks into JSON Schema

Use built-in checks rather than custom filters. For string lengths in Effect, use `Schema.isMinCodePoints` and `Schema.isMaxCodePoints`, which match how Zod counts.
