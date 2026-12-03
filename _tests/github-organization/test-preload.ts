import { mock } from "bun:test";

mock.module("@pulumi/pulumi", () => ({
  output: (value: unknown) => value,
  Output: {
    isInstance: () => false,
    create: (value: unknown) => value,
  },
  interpolate: (strings: TemplateStringsArray, ...values: unknown[]) =>
    String.raw({ raw: strings }, ...values),
  all: (values: unknown[]) => values,
  concat: (...values: unknown[]) => values.join(""),
  secret: (value: unknown) => value,
  Config: class {
    get(_key: string) { return ""; }
    requireSecret(_key: string) { return ""; }
  },
  runtime: {
    registerStackTransformation: () => {},
    setConfig: () => {},
    allConfig: () => ({}),
  },
  automation: {},
}));
