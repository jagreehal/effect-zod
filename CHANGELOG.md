# effect-zod

## 0.1.0

### Minor Changes

- d175243: Convert schemas between Effect v4 and Zod v4 with `toZod` and `toEffect`. Types, checks, transformations, defaults, messages and recursive schemas carry over in both directions. Use `ZodOverride` and `EffectOverride` to supply your own schema for any node.
