/** Thrown when a schema can't be converted without weakening validation. */
export class UnsupportedSchemaError extends Error {
  override readonly name = "UnsupportedSchemaError"
  readonly path: ReadonlyArray<PropertyKey>
  readonly reason: string

  constructor(path: ReadonlyArray<PropertyKey>, reason: string) {
    super(
      `${path.length === 0 ? "<root>" : path.map(String).join(".")}: ${reason}`
    )
    this.path = path
    this.reason = reason
  }
}
