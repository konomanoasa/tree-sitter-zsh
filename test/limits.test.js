import { describe, test } from "node:test";
import { grammars } from "../scripts/tree-sitter.js";
import { createCliParser } from "./support/parser.js";
import {
  nestedForSubstitutions,
  scalingWorkloads,
} from "./support/workloads.js";

for (const language of grammars) {
  describe(language.name, () => {
    const { parseSummary } = createCliParser(language);

    for (const { name, units, source } of scalingWorkloads) {
      test(`large ${name} parses through EOF`, () => {
        parseSummary(source(units));
      });
    }

    const substitutionDepth = 256;
    const forSubstitutionDepth = 512;
    const arithmeticDepth = 2048;
    const failingArithmeticDepth = 32;
    const failingSubscriptDepth = 32;
    const delimiterBytes = 4096;
    const pendingDocumentCount = 128;
    const invalidCloserCount = 512;

    const limitWorkloads = [
      {
        name: "deep substitutions",
        source: `print ${"$(print ".repeat(substitutionDepth)}x${")".repeat(substitutionDepth)}\n`,
      },
      {
        name: "deep for substitutions",
        source: nestedForSubstitutions(forSubstitutionDepth),
      },
      {
        name: "deep arithmetic lookahead",
        source: `print ${"$((".repeat(arithmeticDepth)}1${"))".repeat(arithmeticDepth)}\n`,
      },
      {
        name: "failing nested arithmetic candidates",
        source: `x=${"$((".repeat(failingArithmeticDepth)}$[[((1)(r))${"))".repeat(failingArithmeticDepth)}\n`,
      },
      {
        name: "failing nested subscript assignment candidates",
        source: `print ${"$(x[".repeat(failingSubscriptDepth)}y${"]y)".repeat(failingSubscriptDepth)}\n`,
      },
      {
        name: "large delimiter metadata",
        source: `cat <<${"E".repeat(delimiterBytes)}\nbody\n`,
      },
      {
        name: "many pending documents",
        source: `cat ${Array.from({ length: pendingDocumentCount }, (_, i) => `<<E${i}`).join(" ")}\n${Array.from({ length: pendingDocumentCount }, (_, i) => `body\nE${i}\n`).join("")}`,
      },
      {
        name: "repeated invalid closers",
        source: ")\n".repeat(invalidCloserCount),
      },
    ];

    for (const { name, source } of limitWorkloads) {
      test(`limit input completes: ${name}`, () => parseSummary(source, false));
    }
  });
}
