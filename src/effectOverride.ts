import { Schema } from "effect"
import * as z from "zod"
import type { Node, Path, Top } from "./bridge.ts"
import { codec, effectCodec, fieldsOf, known, viaZod } from "./bridge.ts"
import { UnsupportedSchemaError } from "./UnsupportedSchemaError.ts"

/**
 * Metadata key for a hand-written Effect schema to use instead of deriving one:
 * `z.string().meta({ [EffectOverride]: Schema.NonEmptyString })`.
 */
export const EffectOverride = "effect-zod/EffectOverride"

export function overrideOf(node: Node): Top | undefined {
  const override = z.globalRegistry.get(node)?.[EffectOverride]

  return Schema.isSchema(override) ? override : undefined
}

// Zod runs the whole node, minus its own checks (withChecks runs those).
export function delegated(node: Node, path: Path, reason: string): Top {
  return viaZod(runnable(node, path, reason))
}

// A node Zod can run by itself. An EffectOverride left inside would go unused, so that throws.
export function runnable(node: Node, path: Path, reason: string): Node {
  if (overrideWithin(node, new Set())) {
    throw new UnsupportedSchemaError(path, reason)
  }

  return withoutChecks(node)
}

export function withoutChecks(node: Node): Node {
  return z.core.util.clone(node, { ...node._zod.def, checks: [] })
}

// An object whose overridden fields run their Effect override.
export function withOverrides(member: Node): Node {
  if (!(member instanceof z.core.$ZodObject)) {
    return member
  }

  const def = member._zod.def
  const properties = fieldsOf(def)

  if (!Object.values(properties).some((n) => overrideOf(n) !== undefined)) {
    return member
  }

  const replaced = Object.fromEntries(
    Object.entries(properties).map(([key, n]) => [key, effectAsZod(n)])
  )

  return z.core.util.clone(member, { ...def, ["shape"]: replaced })
}

// A Zod node that runs a field's Effect override; any other field as it was.
export function effectAsZod(field: Node): Node {
  const override = overrideOf(field)

  if (override === undefined) {
    return field
  }

  const runner = z.codec(
    z.unknown(),
    z.unknown(),
    effectCodec(codec(override))
  )

  // Keep the field's key optionality; a present undefined still goes through the override.
  return field._zod.optin === undefined ? runner : z.exactOptional(runner)
}

function overrideWithin(node: Node, seen: Set<unknown>): boolean {
  if (seen.has(node)) {
    return false
  }

  seen.add(node)

  // A lazy schema keeps its body behind a getter, not in its def.
  if (
    node instanceof z.core.$ZodLazy &&
    childOverride(node._zod.def.getter(), seen)
  ) {
    return true
  }

  const def = known(node)._zod.def

  // Key by key, skipping defaultValue: it's a getter that runs the default.
  return Object.keys(def).some((key) =>
    key !== "defaultValue" && childOverride(ownValue(def, key), seen)
  )
}

// An own property's value, running a getter (Zod defines object shapes lazily).
function ownValue(def: z.core.$ZodTypeDef, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(def, key)

  return descriptor?.get === undefined
    ? descriptor?.value
    : descriptor.get.call(def)
}

function childOverride(child: unknown, seen: Set<unknown>): boolean {
  if (child instanceof z.core.$ZodType) {
    return overrideOf(child) !== undefined || overrideWithin(child, seen)
  }

  if (Array.isArray(child)) {
    return child.some((c) => childOverride(c, seen))
  }

  return z.core.util.isPlainObject(child) &&
    Object.values(child).some((c) => childOverride(c, seen))
}
