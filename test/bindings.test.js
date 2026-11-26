import assert from "node:assert/strict";
import { test } from "node:test";
import zsh from "@konomanoasa/tree-sitter-zsh";
import Parser from "tree-sitter";

test("Node.js parses here-documents with the scanner and exposes node metadata and highlights", () => {
  const parser = new Parser();
  parser.setLanguage(zsh);
  const source = "# sample\ncat <<E\n$expanded\nE\n";
  const tree = parser.parse(source);
  assert.equal(tree.rootNode.type, "program");
  assert.equal(tree.rootNode.hasError, false);
  assert.equal(tree.rootNode.text, source);
  assert.ok(
    zsh.nodeTypeInfo.some((node) => node.type === "program" && node.named),
  );
  const query = new Parser.Query(zsh, zsh.HIGHLIGHTS_QUERY);
  assert.deepEqual(
    query
      .captures(tree.rootNode)
      .filter(({ name }) => name === "comment")
      .map(({ name, node }) => [name, node.text]),
    [["comment", "# sample"]],
  );
});
