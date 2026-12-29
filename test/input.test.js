import assert from "node:assert/strict";
import { describe, test } from "node:test";
import language from "@konomanoasa/tree-sitter-zsh";
import { grammars } from "../scripts/tree-sitter.js";
import { sourceNodes } from "./support/cst.js";
import { createCliParser, createParser } from "./support/parser.js";

for (const language of grammars) {
  describe(language.name, () => {
    const { parse, valid } = createCliParser(language);
    test("invalid UTF-8 triggers recovery at token boundaries and inside tokens", () => {
      for (const [prefix, suffix] of [
        ["", ""],
        [": a", "b\n"],
        [": 'a", "b'\n"],
        [': "a', 'b"\n'],
        [": \\", "\n"],
        ["# a", "b\n"],
        ["cat <<E\na", "b\nE\n"],
      ]) {
        const bytes = Buffer.concat([
          Buffer.from(prefix),
          Buffer.from([0xff]),
          Buffer.from(suffix),
        ]);
        const result = parse(bytes);
        assert.equal(result.status, 1, result.output);
      }
    });

    test("NUL inside quotes and heredoc bodies preserves the following source", () => {
      for (const source of [
        "print 'a\0b' tail\n",
        "cat <<E\na\0b\nE\nprint tail\n",
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.ok(nodes.some(({ text }) => text.includes("a\0b")));
        assert.ok(
          nodes.some(({ type, text }) => type === "literal" && text === "tail"),
        );
      }
    });

    test("only a BOM at source byte zero is excluded", () => {
      const source = "\uFEFFprint \uFEFFword\n";
      const nodes = sourceNodes(valid(source), source);
      assert.equal(nodes[0].start, 3);
      assert.ok(
        nodes.some(
          ({ type, start, text }) =>
            type === "literal" && start === 9 && text === "\uFEFFword",
        ),
      );
    });

    test("non-ASCII argument ranges use source bytes", () => {
      const output = valid("print 日本語\n");
      assert.match(output, /0:6 +- +0:15 +literal/);
    });

    test("unquoted NUL is retained inside words, lookahead boundaries and delimiters", () => {
      for (const { source, expected } of [
        { source: "print a\0b", expected: /0:6 +- +0:9 +literal `a\\0b`/ },
        { source: "print \0", expected: /0:6 +- +0:7 +literal `\\0`/ },
        { source: "if\0 x\n", expected: /0:0 +- +0:3 +literal `if\\0`/ },
        { source: "print }\0\n", expected: /0:6 +- +0:8 +literal `}\\0`/ },
        {
          source: "print [a\0b]\n",
          expected: /0:8 +- +0:9 +pattern_bracket_text `\\0`/,
        },
        {
          source: "[[ x =~ a\0b ]]\n",
          expected: /0:9 +- +0:10 +ordinary_character `\\0`/,
        },
        {
          source: "cat <<\0\nbody\n\0\nprint after\n",
          expected: /2:0 +- +2:1 +here_document_end_text `\\0`/,
        },
        {
          source: "cat <<E\0F\nbody\nE\0F",
          expected: /2:0 +- +2:3 +here_document_end_text `E\\0F`/,
        },
        {
          source: "print $x[$(case \0x in a) :;; esac)]\n",
          expected: /0:16 +- +0:18 +literal `\\0x`/,
        },
        {
          source: "print *(e\0true\0)\n",
          expected: /0:14 +- +0:15 +glob_argument_delimiter `\\0`/,
        },
        {
          source: "print *(:s\0a\0b\0)\n",
          expected: /0:14 +- +0:15 +modifier_separator `\\0`/,
        },
        {
          source: "print *(:W:\0a:u)\n",
          expected: /0:11 +- +0:13 +flag_argument_text `\\0a`/,
        },
      ]) {
        assert.match(valid(source), expected);
      }
    });
  });
}

test("isolated UTF-16 surrogates trigger recovery while U+FFFD is ordinary text", () => {
  const parser = createParser(language);
  for (const [value, hasError] of [
    ["\ud800", true],
    ["\udfff", true],
    ["\ufffd", false],
  ]) {
    const source = `echo "a${value}b"\n`;
    assert.equal(
      parser.parse(source).rootNode.hasError,
      hasError,
      JSON.stringify(source),
    );
  }
});

test("UTF-16 buffer boundaries preserve the source text of each leaf", () => {
  const parser = createParser(language);
  for (const [source, expected] of [
    ["[[ x =~ a😀b ]]\n", "😀"],
    ['echo "a😀b"\n', "a😀b"],
  ]) {
    const index = source.search(/[\ud800-\udbff]/);
    for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantForIndex(index).text, expected, source);
    }
  }
});

test("a modifier reference keeps its range next to UTF-16 buffer boundaries", () => {
  const parser = createParser(language);
  const source = 'print "$x:s/oak/😀&😁/"\n';
  const start = source.indexOf("😀");
  for (const bufferSize of [2, start + 2, start + 5, 1024]) {
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    const [modifier] = root.descendantsOfType("parameter_modifier");
    const target = modifier.childForFieldName("replacement");
    assert.ok(target);
    assert.deepEqual(
      target.children.map((child) => [
        child.type,
        child.startIndex - start,
        child.endIndex - start,
      ]),
      [
        ["parameter_modifier_text", 0, 2],
        ["modifier_replacement_reference", 2, 3],
        ["parameter_modifier_text", 3, 5],
      ],
    );
  }
});
