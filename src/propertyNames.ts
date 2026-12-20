import type { Node, Path } from "./bridge.ts"
import { UnsupportedSchemaError } from "./UnsupportedSchemaError.ts"

/**
 * Zod reads an absent `toString` from the prototype; Effect treats it as missing.
 * The two agree only when the property is required.
 */
export function checkName(key: string, value: Node, path: Path): void {
  if (key in Object.prototype && value._zod.optin !== undefined) {
    throw new UnsupportedSchemaError(
      [...path, key],
      "an optional property named after a built-in object member"
    )
  }
}
