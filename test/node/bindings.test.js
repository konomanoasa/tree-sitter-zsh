import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-zsh";
import Parser from "tree-sitter";

test("Node.js parses here-documents with the scanner and exposes node metadata and highlights", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = "# sample\ncat <<E\n$expanded\nE\n";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "program");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.ok(
    language.nodeTypeInfo.some((node) => node.type === "program" && node.named),
  );
  const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  assert.deepEqual(
    query
      .captures(root)
      .filter(({ name }) => name === "comment")
      .map(({ name, node }) => [name, node.text]),
    [
      ["comment", "#"],
      ["comment", " sample"],
    ],
  );
});
