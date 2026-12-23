import assert from "node:assert/strict";
import { describe, test } from "node:test";
import language from "@konomanoasa/tree-sitter-zsh";
import Parser from "tree-sitter";
import { grammars } from "../scripts/tree-sitter.js";
import { sourceNodes } from "./support/cst.js";
import { createParser } from "./support/parser.js";
import {
  nestedForSubstitutions,
  representativeSource,
  scalingWorkloads,
} from "./support/workloads.js";

for (const language of grammars) {
  describe(language.name, () => {
    const { parse, parseSummary, valid } = createParser(language);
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

    test("bracket members and character class symbols have the same boundaries in case and ERE", () => {
      const bracket = "[ab[:alpha:]]";
      for (const source of [
        `case x in ${bracket}) : ;; esac\n`,
        `[[ x =~ ${bracket} ]]\n`,
      ]) {
        const start = source.indexOf(bracket);
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              (n, i) =>
                n.start >= start &&
                n.end <= start + bracket.length &&
                !(nodes[i + 1]?.depth > n.depth),
            )
            .map((n) => n.text),
          ["[", "a", "b", "[", ":", "alpha", ":", "]", "]"],
          source,
        );
      }
    });

    test("unquoted comment markers delimit optional text at newline and EOF", () => {
      const source = "#\nprint '#' #abc";
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes.filter((n) => n.type === "comment_text").map((n) => n.text),
        ["abc"],
      );
      assert.deepEqual(
        nodes.filter((n) => n.type === '"#"').map((n) => n.start),
        [0, 12],
      );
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

    test("regex repetitions and bracket elements retain Unicode code point boundaries", () => {
      for (const { source, types, expected } of [
        {
          source: "[[ x =~ é+𠀀{2} ]]\n",
          types: ["ere_expression", "ordinary_character", "ere_dupl_symbol"],
          expected: [
            ["ere_expression", 8, 11, "é+"],
            ["ordinary_character", 8, 10, "é"],
            ["ere_dupl_symbol", 10, 11, "+"],
            ["ere_expression", 11, 18, "𠀀{2}"],
            ["ordinary_character", 11, 15, "𠀀"],
            ["ere_dupl_symbol", 15, 18, "{2}"],
          ],
        },
        {
          source: "[[ x =~ [é𠀀] ]]\n",
          types: ["collating_element_single"],
          expected: [
            ["collating_element_single", 9, 11, "é"],
            ["collating_element_single", 11, 15, "𠀀"],
          ],
        },
        {
          source: "[[ x =~ [é-ê] ]]\n",
          types: ["range_expression", "collating_element_single"],
          expected: [
            ["range_expression", 9, 14, "é-ê"],
            ["collating_element_single", 9, 11, "é"],
            ["collating_element_single", 12, 14, "ê"],
          ],
        },
        {
          source: "[[ x =~ [[.é.]] ]]\n",
          types: ["collating_symbol", "collating_element_single"],
          expected: [
            ["collating_symbol", 9, 15, "[.é.]"],
            ["collating_element_single", 11, 13, "é"],
          ],
        },
      ]) {
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) => types.includes(type))
            .map(({ type, start, end, text }) => [type, start, end, text]),
          expected,
          source,
        );
      }
    });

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

    test("representative native source parses through EOF", () => {
      parseSummary(representativeSource);
    });

    for (const { name, units, source } of scalingWorkloads) {
      test(`large ${name} parses through EOF`, () => {
        parseSummary(source(units));
      });
    }

    test("shell commands preserve pattern syntax and substitution flags apply locally", () => {
      for (const setting of [
        "setopt extendedglob",
        "unsetopt extendedglob",
        "emulate zsh",
        "set -f",
        "set +f",
        "setopt noglob",
        "unsetopt noglob",
      ]) {
        const output = valid(`${setting}\nprint a#\n`);
        assert.doesNotMatch(output, /extended_pattern/);
      }
      assert.doesNotMatch(valid("noglob print a#\n"), /extended_pattern/);
      for (const quote of ["", '"']) {
        const output = valid(
          `print ${quote}\${(*)x/a#/_}${quote} \${x/a#/_}\n`,
        );
        assert.equal((output.match(/extended_pattern/g) ?? []).length, 1);
      }
      const quoted = valid(`print "\${x#a*}" "\${x:-a*}"\n`);
      assert.equal((quoted.match(/pattern_star_source/g) ?? []).length, 1);
    });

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

test("isolated UTF-16 surrogates trigger recovery while U+FFFD is ordinary text", () => {
  const parser = new Parser();
  parser.setLanguage(language);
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
  const parser = new Parser();
  parser.setLanguage(language);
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

test("only ERE brackets group collating symbols and equivalence classes", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const mixed = parser.parse("print [[=a=][.b.]]\n").rootNode;
  assert.equal(mixed.hasError, false);
  assert.deepEqual(
    mixed.descendantsOfType("pattern_bracket_source").map(leaves),
    [
      ["[", "[", "=", "a", "=", "]"],
      ["[", ".", "b", ".", "]"],
    ],
  );
  for (const marker of [".", "="]) {
    const pattern = `[[${marker}ch${marker}]]`;
    for (const source of [
      `print ${pattern}\n`,
      `case x in ${pattern}) :;; esac\n`,
      `[[ x = ${pattern} ]]\n`,
      `print \${x#${pattern}}\n`,
    ]) {
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      const [bracket] = root.descendantsOfType("pattern_bracket_source");
      assert.deepEqual(
        leaves(bracket),
        ["[", "[", marker, "c", "h", marker, "]"],
        source,
      );
      assert.equal(bracket.nextSibling?.text, "]", source);
    }
    const source = `[[ x =~ ${pattern} ]]\n`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("bracket_expression").map(leaves),
      [["[", "[", marker, "ch", marker, "]", "]"]],
      source,
    );
  }
});

test("substitution modifiers separate each reference only in the replacement", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  for (const [word, pattern, ...replacement] of [
    ['"$x:s/oak/a&b/"', "oak", "a", "&", "b"],
    [`"\${x:gs|a&b|a&&b|}"`, "a&b", "a", "&", "&", "b"],
    ['"$x:s/oak/a\\&b&c/"', "oak", "a", "\\&", "b", "&", "c"],
    ['"$x:s&oak&ab&"', "oak", "ab"],
    [`\${x:s/oak/'a&b'/}`, "oak", "'", "a", "&", "b", "'"],
    [`\${x:s/oak/"a&b"/}`, "oak", '"', "a", "&", "b", '"'],
    [`\${x:s/oak/$'a&b'/}`, "oak", "$", "'", "a", "&", "b", "'"],
    ['*(:s/oak/"a&b"/)', "oak", '"', "a", "&", "b", '"'],
    [`"\${x/oak/a&b}"`, "oak", "a&b"],
  ]) {
    const root = parser.parse(`print ${word}\n`).rootNode;
    assert.equal(root.hasError, false, word);
    const [operation] = root.descendantsOfType([
      "glob_modifier",
      "parameter_modifier",
      "parameter_replacement",
    ]);
    assert.deepEqual(
      leaves(operation.childForFieldName("pattern")),
      [pattern],
      word,
    );
    const target = operation.childForFieldName("replacement");
    assert.deepEqual(leaves(target), replacement, word);
    assert.deepEqual(
      root
        .descendantsOfType("modifier_replacement_reference")
        .map((node) => node.text),
      replacement.filter((part) => part === "&"),
      word,
    );
  }
});

test("a modifier reference keeps its range next to UTF-16 buffer boundaries", () => {
  const parser = new Parser();
  parser.setLanguage(language);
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

test("arithmetic numbers and character escapes expose their separators and values", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  for (const [input, parts] of Object.entries({
    "12_345": ["12", "_", "345"],
    "1_2.3_4e-5_6": [
      "1",
      "_",
      "2",
      ".",
      "3",
      "_",
      "4",
      "e",
      "-",
      "5",
      "_",
      "6",
    ],
    ".5_0e+2": [".", "5", "_", "0", "e", "+", "2"],
    "0xAB_CD": ["0x", "AB", "_", "CD"],
    "16#FF_FF": ["16#", "FF", "_", "FF"],
    "##\\M-$x": ["##", "\\M-", "$", "x"],
    "##^$x": ["##", "^", "$", "x"],
    "[#16] 42": ["[", "#", "16", "]", "42"],
    "[##16_4] 1": ["[", "#", "#", "16", "_", "4", "]", "1"],
    "[2]101": ["[", "2", "]", "101"],
    "##\\u0041": ["##", "\\u", "0041"],
    "##\\M-\\C-x": ["##", "\\M-", "\\C-", "x"],
    "##\\M-^A": ["##", "\\M-", "^", "A"],
    "##\\123": ["##", "\\", "123"],
    "##😀": ["##", "😀"],
  })) {
    const root = parser.parse(`print $(( ${input} ))\n`).rootNode;
    assert.equal(root.hasError, false, input);
    assert.deepEqual(leaves(root).slice(4, -2), parts, input);
  }
});

test("signed brace sequence operands keep signs apart from digits without splitting ordinary alternatives", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const root = parser.parse(
    "print {-01..+3..-2} {a..z..-2} {-1,+2}\n",
  ).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(root.descendantsOfType("brace_expansion").map(leaves), [
    ["{", "-", "01", "..", "+", "3", "..", "-", "2", "}"],
    ["{", "a", "..", "z", "..", "-", "2", "}"],
    ["{", "-1", ",", "+2", "}"],
  ]);
});

test("filename expansions and subscript numbers keep their internal boundaries", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const root = parser.parse("print ~user/bin =cat $a[1_000]\n").rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType([
        "tilde_expansion",
        "equals_expansion",
        "arithmetic_candidate_number",
      ])
      .map(leaves),
    [
      ["~", "user"],
      ["=", "cat"],
      ["1", "_", "000"],
    ],
  );
});

function leaves(node) {
  return node.childCount ? node.children.flatMap(leaves) : [node.text];
}
