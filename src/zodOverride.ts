import { Schema, SchemaAST as AST } from "effect"
import * as z from "zod"
import type { Path } from "./bridge.ts"
import { viaZod } from "./bridge.ts"
import { UnsupportedSchemaError } from "./UnsupportedSchemaError.ts"

/**
 * Annotation key for a hand-written Zod schema to use instead of deriving one:
 * `Schema.String.annotate({ [ZodOverride]: z.email() })`.
 */
export const ZodOverride = "effect-zod/ZodOverride"

export function zodOverrideOf(ast: AST.AST): z.ZodType | undefined {
  const override = ast.annotations?.[ZodOverride]

  return override instanceof z.ZodType ? override : undefined
}

// Inside viaEffect a ZodOverride on a declared field or an index value runs as Zod.
export function withZodOverrides(ast: AST.Objects, path: Path): AST.Objects {
  const fields = ast.propertySignatures.map((ps) => {
    const type = zodOverridden(ps.type, [...path, ps.name])

    if (type === ps.type) {
      return ps
    }

    // Keep the field's key optionality.
    return new AST.PropertySignature(
      ps.name,
      ps.type.context?.isOptional === true
        ? Schema.optionalKey(Schema.make(type)).ast
        : type
    )
  })

  const indexes = ast.indexSignatures.map((is) => {
    const type = zodOverridden(is.type, [...path, "*"])

    return type === is.type ? is : new AST.IndexSignature(is.parameter, type)
  })

  return new AST.Objects(
    fields,
    indexes,
    ast.annotations,
    ast.checks,
    undefined,
    ast.context
  )
}

// The node itself, or one running its ZodOverride; an override deeper down can't be reached.
function zodOverridden(ast: AST.AST, path: Path): AST.AST {
  const override = zodOverrideOf(ast)

  if (override !== undefined) {
    return viaZod(override).ast
  }

  if (zodOverrideWithin(ast, new Set())) {
    throw new UnsupportedSchemaError(
      path,
      "a ZodOverride nested inside a struct with an index signature"
    )
  }

  return ast
}

function zodOverrideWithin(ast: AST.AST, seen: Set<AST.AST>): boolean {
  if (seen.has(ast)) {
    return false
  }

  seen.add(ast)

  return children(ast).some((child) =>
    zodOverrideOf(child) !== undefined ||
    zodOverrideWithin(child, seen)
  )
}

function children(ast: AST.AST): ReadonlyArray<AST.AST> {
  const links = (ast.encoding ?? []).map((link) => link.to)

  switch (ast._tag) {
    case "Objects":
      return [
        ...links,
        ...ast.propertySignatures.map((ps) => ps.type),
        ...ast.indexSignatures.flatMap((is) => [is.parameter, is.type])
      ]
    case "Arrays":
      return [...links, ...ast.elements, ...ast.rest]
    case "Union":
      return [...links, ...ast.types]
    case "Declaration":
      return [...links, ...ast.typeParameters]
    case "Suspend":
      return [...links, ast.thunk()]
    default:
      return links
  }
}
