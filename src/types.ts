import type { Schema } from "effect"
import type * as z from "zod"

/** The Zod schema `toZod` returns: a `ZodObject` for a Struct (so `.extend` and `.shape` work), else a `ZodType`. */
export type ToZod<S extends Schema.Top> = S extends Schema.Struct<infer F> ?
  [keyof F] extends [never] ? z.ZodType<S["Type"], S["Encoded"]> :
  z.ZodObject<{ -readonly [K in keyof F]: ToZodField<F[K]> }, z.core.$strip>
  : z.ZodType<S["Type"], S["Encoded"]>

type ToZodField<S> = S extends
  Schema.withDecodingDefault<infer I extends Schema.Top, infer _> ?
  z.ZodDefault<ToZod<Schema.toType<I>>>
  : S extends
    Schema.withDecodingDefaultType<infer I extends Schema.Top, infer _> ?
    z.ZodDefault<ToZod<Schema.toType<I>>>
  : S extends Schema.optionalKey<infer I extends Schema.Top> ?
    z.ZodExactOptional<ToZod<I>>
  : S extends Schema.Top ? ToZod<S>
  : never

/** The Effect schema `toEffect` returns: a `Struct` for a plain object (so `.fields` works), else a `Codec`. */
export type ToEffect<T extends z.core.$ZodType> = T extends
  z.ZodObject<infer Properties, z.core.$strip> ?
  [keyof Properties] extends [never] ? Schema.Codec<z.output<T>, z.input<T>> :
  ConvertedStruct<Properties>
  : Schema.Codec<z.output<T>, z.input<T>>

/** A Struct that needs no services: stated, since a recursive schema can't infer it from its own fields. */
export interface ConvertedStruct<Properties> extends
  Schema.Struct<
    { readonly [K in keyof Properties]: ToEffectField<Properties[K]> }
  >
{
  readonly DecodingServices: never
  readonly EncodingServices: never
}

type ToEffectField<T> = T extends
  z.ZodExactOptional<infer I extends z.core.$ZodType> ?
  Schema.optionalKey<ToEffect<I>>
  : T extends z.ZodOptional<infer I extends z.core.$ZodType> ?
    Schema.optional<ToEffect<I>>
  : T extends z.ZodDefault<infer I extends z.core.$ZodType> ?
    Schema.withDecodingDefaultType<ToEffect<I>>
  : T extends z.core.$ZodType ? ToEffect<T>
  : never
