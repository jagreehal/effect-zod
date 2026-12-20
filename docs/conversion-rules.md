# Conversion rules

effect-zod converts a schema node to the other library's equivalent. For a node with no equivalent, it runs the source library inside the converted schema, or throws `UnsupportedSchemaError` with the path.

The parts that run the source library validate and transform as usual. They don't appear in the other library's JSON Schema output.

## Numbers

- `Schema.Number` becomes `z.number()`, which rejects `NaN` and `±Infinity`. `Schema.Finite` matches it in both libraries.
- Zod's `z.number()` becomes `Schema.Finite`.
- `multipleOf` runs the library you wrote it in, since the two handle floating-point remainders differently.

## Strings

- Zod counts string length in code points, and so do Effect's `isMinCodePoints` and `isMaxCodePoints`. Use those if you want the limits in Zod's JSON Schema. Effect's `isMinLength` counts UTF-16 units, so effect-zod runs Effect's check for it.
- `.trim()`, `.toLowerCase()`, `.overwrite()` and `z.url()` change the value. effect-zod runs that schema's checks and changes as one step, in Zod's order, when you decode and when you encode.
- `z.coerce.*` coerces when you decode.

## Messages

- Messages and refinement paths carry over in both directions.
- Effect has one fixed message per type. If you give Zod an error function, effect-zod calls it with a sample wrong value and with a missing value while it converts, and uses those two messages.

## Objects and records

- Zod drops an own `__proto__` key and Effect keeps it.
- `Schema.Struct({})` accepts any value except `null` and `undefined`, so it becomes a refined `z.unknown()`. `z.object({})` drops extra keys, so it becomes a codec.
- Effect drops record keys that fail the key schema; Zod rejects the input. The converted schema follows the library you started from.
- Effect runs structs that have an index signature, and records with a transformed key, a numeric key, a key with a custom filter or several key types.
- Zod runs loose records, and records whose keys are coerced or are enums with checks.
- Zod runs an intersection whose members have refinements. Two plain objects merge into one struct.
- Zod freezes `.readonly()` output. The Effect schema marks it read-only in the types.

## Defaults

- A dynamic default stays dynamic.
- To find an Effect decoding default, `toZod` runs it once while it converts.

## Overrides

- `ZodOverride` on an Effect schema, and `EffectOverride` in a Zod schema's metadata, replace the conversion of that node.
- Where one library runs a whole subtree, put the override on a direct field (or the inner schema of `.catch()`). effect-zod throws for an override it can't reach.
- A `ZodOverride` on a record key restricts which keys may appear. It throws on a record that Effect runs.

## Schemas that throw

From Zod:

- `z.promise()`, `z.function()` and `z.success()`
- a record whose key is a number literal
- an intersection of anything but two plain objects, or of objects that share a key

From Effect:

- symbol or number property keys, and a property named `__proto__`
- array elements after a rest element
- `withDecodingDefaultKey`, because Zod's `.default` also replaces an explicit `undefined`

From either, an optional property named after a built-in object member, such as `toString`.
