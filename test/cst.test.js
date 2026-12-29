import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { grammars } from "../scripts/tree-sitter.js";
import { sourceNodes } from "./support/cst.js";
import { createCliParser } from "./support/parser.js";
import { representativeSource } from "./support/workloads.js";

for (const language of grammars) {
  describe(language.name, () => {
    const { parseSummary, valid } = createCliParser(language);

    test("CST inspection preserves fields and byte ranges for non-ASCII source", () => {
      const source = "echo 雪\n";
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes
          .filter((node) => node.type === "word")
          .map(({ field, start, end, text, recovery }) => ({
            field,
            start,
            end,
            text,
            recovery,
          })),
        [
          { field: "name", start: 0, end: 4, text: "echo", recovery: false },
          { field: "argument", start: 5, end: 8, text: "雪", recovery: false },
        ],
      );
    });

    test("representative native source parses through EOF", () => {
      parseSummary(representativeSource);
    });
  });
}
