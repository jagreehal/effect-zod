import { Schema } from "effect"
import * as z from "zod"
import type { Node, Top } from "./bridge.ts"

// The message z.string("...") gives for a wrong type. Effect's is fixed, so
// one that depends on the value is worked out here, from a sample wrong value.
export function typeMessage(node: Node): string | undefined {
  // z.null() takes null, so it needs another sample.
  return messageFor(node, null) ?? messageFor(node, Symbol("sample"))
}

function messageFor(
  node: Node,
  sample: null | undefined | symbol
): string | undefined {
  const { def } = node._zod

  if (def.error === undefined) {
    return undefined
  }

  let message: string | undefined

  // SAFETY: Zod calls a schema's error map with that schema's own issues, which is all this passes on.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Zod types the map by its issue, erased on Node
  const map = def.error as z.core.$ZodErrorMap

  const probe = z.core.util.clone(node, {
    ...def,
    checks: [],
    error: (issue: z.core.$ZodRawIssue) => {
      const result = map(issue)
      message = result instanceof Object ? result.message : result ?? undefined

      return message
    }
  })

  try {
    // Reading the issues is what makes Zod ask for their messages.
    return z.safeParse(probe, sample).error?.issues.length === undefined
      ? undefined
      : message
  } catch {
    // The user's function, or an async check, can't take the sample: keep Effect's message.
    return undefined
  }
}

// These wrappers report a missing key as their inner schema does.
export function missingMessage(node: Node): string | undefined {
  const { def } = node._zod

  return "innerType" in def && def.innerType instanceof z.core.$ZodType
    ? missingMessage(def.innerType)
    : messageFor(node, undefined)
}

export const saying = (
  message: string | undefined
): { readonly message?: string } => message === undefined ? {} : { message }

export function messageOf(schema: Top): string | undefined {
  const message = schema.ast.annotations?.message

  return Schema.is(Schema.String)(message) ? message : undefined
}
