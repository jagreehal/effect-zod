import autoAntiSlop from "auto-anti-slop"
import { defineConfig } from "oxlint"

export default defineConfig({
  ...autoAntiSlop,
  ignorePatterns: [...autoAntiSlop.ignorePatterns, "dist/**", ".reference/**"],
  overrides: [
    ...autoAntiSlop.overrides,
    {
      files: ["test/**"],
      rules: {
        "vitest/expect-expect": ["error", {
          assertFunctionNames: [
            "expect",
            "expectTypeOf",
            "assertEquivalent",
            "assertAgreesOn",
            "agreesOn"
          ]
        }]
      }
    },
    // The converters are the parsing boundary: values pass through schemas they build, so they're unknown by design.
    {
      files: ["src/**"],
      rules: {
        "anti-slop/no-unknown-parameters": "off",
        "anti-slop/no-unknown-returns": "off"
      }
    },
    // The differential harness feeds fast-check's arbitrary values to both libraries: unknown input is its job.
    {
      files: ["test/differential.ts"],
      rules: {
        "anti-slop/no-unknown-parameters": "off",
        "anti-slop/no-unknown-returns": "off",
        "anti-slop/no-unsafe-dictionary-type": "off",
        "anti-slop/no-object-parameters": "off"
      }
    }
  ]
})
