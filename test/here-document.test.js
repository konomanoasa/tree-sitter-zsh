import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { grammars } from "../scripts/tree-sitter.js";
import { sourceNodes } from "./support/cst.js";
import { createCliParser } from "./support/parser.js";

for (const language of grammars) {
  describe(language.name, () => {
    const { parse, valid } = createCliParser(language);
    test("quoted heredoc inside a command substitution retains its own continuation policy", () => {
      const output = valid("print $(cat <<'E'\nbody\\\nE\n)\nprint after\n");
      assert.match(output, /1:0 +- +2:0 +quoted_here_document_text/);
      assert.match(output, /2:0 +- +3:0 +here_document_end/);
      assert.doesNotMatch(output, /line_continuation/);
    });

    test("heredoc text does not activate dollar single quoting", () => {
      const output = valid("cat <<E\n$'\\n' $value\nE\n");
      assert.doesNotMatch(output, /dollar_single_quoted/);
      assert.match(output, /1:0 +- +1:6 +here_document_text/);
      assert.match(output, /parameter_expansion/);
    });

    test("here-document modifiers keep newlines in each operand up to its separator", () => {
      for (const [body, pattern, replacement, tail] of [
        ["$x:s/a/b\nNEXT/TAIL\n", "a", "b\nNEXT", "TAIL\n"],
        ["$x:gs/a\\/\nb/c\nd/\n", "a\\/\nb", "c\nd", "\n"],
        ['$x:s"a\nb"r"\n', "a\nb", "r", "\n"],
        ["$x:s\np\nr\nTAIL\n", "p", "r", "TAIL\n"],
        ["$x:s/a/\n", "a", "\n", ""],
      ]) {
        const source = `cat <<E\n${body}E\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(
          nodes.find((n) => n.field === "pattern")?.text,
          pattern,
          source,
        );
        assert.equal(
          nodes.find((n) => n.field === "replacement")?.text,
          replacement,
          source,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "here_document_text")
            .map((n) => n.text),
          tail ? [tail] : [],
          source,
        );
        assert.equal(
          nodes.find((n) => n.type === "here_document_end")?.text,
          "E\n",
        );
        assert.equal(
          nodes.filter((n) => n.type === "simple_command").at(-1)?.text,
          "print AFTER",
        );
      }
    });

    test("omitting the final modifier separator includes the remaining body up to the terminator or EOF", () => {
      for (const [lastLine, end] of [
        ["NEXT\n", "\tE"],
        ["NEXT\n", ""],
        ["NEXT", ""],
      ]) {
        const source = `cat <<-E\n\t$x:s/a/r\n\t${lastLine}${end}`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(
          nodes.find((n) => n.field === "replacement")?.text,
          `r\n\t${lastLine}`,
        );
        assert.equal(
          nodes.find((n) => n.type === "here_document_end")?.text,
          end || undefined,
        );
      }
    });

    test("a missing pattern separator cannot take a slash from the next here-document", () => {
      const source = "cat <<A <<B\n$x:s/p\nA\nq/r/\nB\nprint AFTER\n";
      const result = parse(source);
      assert.ok(result.hasError);
      const nodes = sourceNodes(result.output, source);
      assert.deepEqual(
        nodes.filter((n) => n.type === "here_document_end").map((n) => n.text),
        ["A\n", "B\n"],
      );
      assert.equal(
        nodes.find((n) => n.type === "here_document_text")?.text,
        "q/r/\n",
      );
      assert.equal(
        nodes.filter((n) => n.type === "simple_command").at(-1)?.text,
        "print AFTER",
      );
    });

    test("here-document subscripts run across lines up to their closer", () => {
      for (const [body, subscripts, text] of [
        ["$x[1\n]\n", ["[1\n]"], ["\n"]],
        ["pre $x[1\n+ 2] post\n", ["[1\n+ 2]"], ["pre ", " post\n"]],
        ["$x[$y[1\n]]\n", ["[$y[1\n]]", "[1\n]"], ["\n"]],
        ["$x[(r)a\n] $x[2\n,3]:u\n", ["[(r)a\n]", "[2\n,3]"], [" ", "\n"]],
        ["$x[1\n]$x[2\n]\n", ["[1\n]", "[2\n]"], ["\n"]],
      ]) {
        const source = `cat <<E\n${body}E\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes.filter((n) => n.type === "array_subscript").map((n) => n.text),
          subscripts,
          source,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "here_document_text")
            .map((n) => n.text),
          text,
          source,
        );
        assert.equal(
          nodes.filter((n) => n.type === "simple_command").at(-1)?.text,
          "print AFTER",
        );
      }
      for (const body of [
        "$x[1\n",
        "$x[1\n] $y[2\n",
        "$x[9\n$y[2\n]\n",
        "$x[1\nE\n]\n",
        "$(print $x[1\n])\n",
      ]) {
        const source = `cat <<E\n${body}E\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        assert.equal(
          sourceNodes(result.output, source)
            .filter((n) => n.type === "simple_command")
            .at(-1)?.text,
          "print AFTER",
          source,
        );
      }
    });

    test("a slash inside a multiline command ends the outer here-document modifier and preserves the inner one", () => {
      const source =
        "cat <<E\n$x:s/a/$(print $y:s/p/q\nprint INNER)\nTAIL/.\nE\nprint AFTER\n";
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes.filter((n) => n.field === "replacement").map((n) => n.text),
        ["$(print $y:s/p/q\nprint INNER)", "q"],
      );
      assert.equal(
        nodes.find((n) => n.type === "here_document_text")?.text,
        "\nTAIL/.\n",
      );
      assert.deepEqual(
        nodes.filter((n) => n.type === "simple_command").map((n) => n.text),
        ["cat <<E", "print $y:s/p/q", "print INNER", "print AFTER"],
      );
    });

    test("heredoc suffixes preserve implicit quoting without adding quote nodes", () => {
      const output = valid("cat <<E\n$a[1 + 0]\n$x:s/a b/c/\n$a['$i']\nE\n");
      assert.match(output, /arithmetic_candidate_number/);
      assert.match(output, /parameter_modifier_text `a b`/);
      assert.match(output, /parameter: variable_name `i`/);
      assert.doesNotMatch(output, /single_quoted/);
    });

    test("escaped and quoted heredoc delimiter source preserves matching ranges", () => {
      for (const source of [
        "cat <<E\\ E\nbody\nE E\nprint after\n",
        'cat <<"E\\$X"\n$value\nE$X\nprint after\n',
      ]) {
        const output = valid(source);
        assert.match(output, /quoted_here_document_text/);
        assert.match(output, /2:0 +- +3:0 +here_document_end/);
        assert.equal((output.match(/simple_command/g) ?? []).length, 2);
      }
    });

    for (const [source, owner] of [
      ["time { cat <<E\nbody\nE\n}\nprint after\n", "time_command"],
      [
        'nocorrect builtin print "$(if ((1)) { cat <<E\ninside\nE\n};)"\nprint after\n',
        "command_substitution",
      ],
      ["coproc : <<E\nbody\nE\nprint after\n", "coproc_keyword"],
      [
        "function show { if ((1)) cat <<E\nbody\nE\n}\nshow\n",
        "function_definition",
      ],
      [
        "cat <<E | while read -r line; do print -r -- $line; done\nbody\nE\nprint after\n",
        "while_clause",
      ],
    ]) {
      test(`heredoc source stays inside its ${owner} context`, () => {
        const output = valid(source);
        assert.ok(output.includes(owner));
        assert.match(output, /2:0 +- +3:0 +here_document_end/);
      });
    }

    for (const [spelling, delimiter] of [
      ["\\E", "\u001b"],
      ["\\xC3\\xA9", "é"],
      ["\\xE2\\x82\\xAC", "€"],
      ["\\xF0\\x9F\\x98\\x80", "😀"],
      ["\\303\\251", "é"],
      ["\\400", "\0"],
      ["\\C-A", "\u0001"],
      ["\\CA", "\u0001"],
      ["\\M-C\\M-)", "é"],
      ["\\C-\\C-?", "\u007f"],
      ["\\x", "\0"],
      ["\\u", "\0"],
      ["\\c", "c"],
      ["\\q", "q"],
      ["\\u03A3", "Σ"],
      ["\\U0001F600", "😀"],
      ["é\\0\\u03A3", "é\0Σ"],
      ["\\C-", ""],
    ]) {
      test(`heredoc delimiter ${JSON.stringify(spelling)} matches decoded bytes and preserves the next command`, () => {
        const output = valid(
          `cat <<$'${spelling}'\nbody\n${delimiter}\nprint after\n`,
        );
        assert.match(output, /1:0 +- +2:0 +quoted_here_document_text/);
        assert.match(output, /2:0 +- +3:0 +here_document_end/);
        assert.match(output, /3:0 +- +3:5 +literal `print`/);
        assert.match(
          valid(`a[$(cat <<$'${spelling}'\nbody\n${delimiter}\n)]=x\n`),
          /assignment_word/,
        );
      });
    }

    test("heredoc delimiter matching follows process substitution boundaries", () => {
      for (const [delimiter, end, substitution] of [
        ...[
          "=(case x in x) : 'E';; esac)",
          "<((print '))'))",
          ">((print '))'))",
          "=((print '))'))",
        ].map((word) => [word, word, word]),
        ["pre=(: 'E')", "pre=(: E)", ""],
        ["pre<(: 'E')", "pre<(: 'E')", "<(: 'E')"],
        [`\${x:-<(: 'E')}`, `\${x:-<(: E)}`, ""],
      ]) {
        const document = `cat << ${delimiter}\n$value\n${end}\n`;
        for (const source of [
          `${document}print AFTER\n`,
          `a[$(${document})]=ok\nprint AFTER\n`,
        ]) {
          const nodes = sourceNodes(valid(source), source);
          const texts = (type) =>
            nodes.filter((node) => node.type === type).map((node) => node.text);
          assert.deepEqual(texts("here_document_end_text"), [end]);
          assert.deepEqual(
            texts("process_substitution"),
            substitution ? [substitution] : [],
          );
          assert.deepEqual(
            texts("parameter_expansion"),
            substitution ? ["$value"] : [],
          );
          assert.ok(texts("simple_command").includes("print AFTER"));
          if (source.startsWith("a["))
            assert.equal(texts("assignment_word").length, 1);
        }
      }
    });

    test("an unquoted heredoc delimiter retains its last backslash at the end of command source", () => {
      for (const [source, expectedEscape] of [
        ["cat << E\\", "\\"],
        ["cat << \\", "\\"],
        ["print `cat << E\\\\`", "\\\\"],
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "escaped_character")
            .map((n) => n.text),
          [expectedEscape],
        );
        assert.ok(nodes.some((n) => n.type === "io_here"));
        assert.ok(nodes.every((n) => n.type !== "here_document_sequence"));
      }
      assert.equal(parse("cat << 'E\\").status, 1);
    });

    test("the closing backquote ends an unfinished heredoc delimiter group", () => {
      const source = "print `cat << foo(a|b`TAIL";
      const nodes = sourceNodes(valid(source), source);
      assert.ok(
        nodes.some((n) => n.type === "here_end_group" && n.text === "(a|b"),
      );
      assert.equal(nodes.at(-1)?.text, "TAIL");
      assert.equal(parse("print `cat << foo('a`TAIL").status, 1);
    });

    test("case item parentheses in a heredoc delimiter preserve alternative boundaries", () => {
      for (const [items, alternatives] of [
        ["(a | 'b|c')", ["a ", " 'b|c'"]],
        ["(a|b))", ["(a|b)"]],
        ["y) :;; (())", ["y", "()"]],
        ["y) ;& ((a))", ["y", "(a)"]],
      ]) {
        const delimiter = `$(case x in ${items} :;; esac)`;
        const source = `cat << ${delimiter}\nbody\n${delimiter}\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "pattern_alternative")
            .map((n) => n.text),
          alternatives,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "here_document_end_text")
            .map((n) => n.text),
          [delimiter],
        );
      }
    });

    test("a heredoc body owns the backslash line that follows its declaration", () => {
      for (const { source, bodies, ends } of [
        {
          source: "cat <<'E'\n\\\nE\nprint after\n",
          bodies: ["\\\n"],
          ends: ["E\n"],
        },
        {
          source: "cat <<'E'\n\\\n\\\nx\nE\nprint after\n",
          bodies: ["\\\n\\\nx\n"],
          ends: ["E\n"],
        },
        {
          source: "cat <<A <<'B'\n\\\nA\n\\\nB\nprint after\n",
          bodies: ["\\\n"],
          ends: ["\\\nA\n", "B\n"],
        },
        {
          source: "cat <<'A' <<B\n\\\nA\n\\\nB\nprint after\n",
          bodies: ["\\\n"],
          ends: ["A\n", "\\\nB\n"],
        },
        {
          source: "print $(cat <<'E'\n\\\nE\n) after\n",
          bodies: ["\\\n"],
          ends: ["E\n"],
        },
        {
          source: "print `cat <<'E'\n\\\\\nE\n` after\n",
          bodies: ["\\\\\n"],
          ends: ["E\n"],
        },
        { source: "cat <<'E'\n\\", bodies: ["\\"], ends: [] },
        {
          source: "cat <<E\n\\\nx\nE\nprint after\n",
          bodies: ["x\n"],
          ends: ["E\n"],
        },
        {
          source: "cat <<E\nE\n\\\nprint after\n",
          bodies: [],
          ends: ["E\n"],
        },
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(({ type }) =>
              ["here_document_text", "quoted_here_document_text"].includes(
                type,
              ),
            )
            .map(({ text }) => text),
          bodies,
          source,
        );
        assert.deepEqual(
          nodes
            .filter(({ type }) => type === "here_document_end")
            .map(({ text }) => text),
          ends,
          source,
        );
        const sequence = nodes.find(
          ({ type }) => type === "here_document_sequence",
        );
        assert.ok(sequence, source);
        const documents = nodes.filter(({ type }) => type === "here_document");
        assert.equal(documents[0].start, sequence.start + 1, source);
        assert.equal(documents.at(-1)?.end, sequence.end, source);
      }
    });

    test("a tab-stripped heredoc keeps the tabs of a line joined by a continuation", () => {
      for (const { source, ends } of [
        { source: "cat <<-E\n\\\n\tE\n\tE\nprint after\n", ends: ["\tE\n"] },
        { source: "cat <<-E\n\t\\\n\tE\n\tE\nprint after\n", ends: ["\tE\n"] },
        { source: "cat <<-E\n\tx\\\n\tE\n\tE\nprint after\n", ends: ["\tE\n"] },
        {
          source: "cat <<-E\n\\\\\\\n\tE\n\tE\nprint after\n",
          ends: ["\tE\n"],
        },
        { source: "cat <<-E\n\\\n\tE\nprint after\n", ends: [] },
        { source: "cat <<-E\n\\\n\n\tE\nprint after\n", ends: ["\tE\n"] },
        { source: "cat <<-E\n\t\\\nE\nprint after\n", ends: ["\t\\\nE\n"] },
        { source: "cat <<-E\n\\\\\n\tE\nprint after\n", ends: ["\tE\n"] },
        { source: "cat <<-'E'\nx\\\n\tE\nprint after\n", ends: ["\tE\n"] },
        {
          source: "print `cat <<-E\n\\\\\n\tE\n\tE\n` after\n",
          ends: ["\tE\n"],
        },
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(({ type }) => type === "here_document_end")
            .map(({ text }) => text),
          ends,
          source,
        );
        assert.equal(
          nodes.some(
            ({ type, text }) =>
              type === "simple_command" && text === "print after",
          ),
          ends.length > 0 && !source.startsWith("print"),
          source,
        );
      }
      const joined = "cat <<-E\n$(print a\\\n\tb) $x\\\n\t[1]\n\tE\n";
      const nodes = sourceNodes(valid(joined), joined);
      assert.equal(nodes.filter(({ field }) => field === "argument").length, 2);
      assert.ok(nodes.every(({ type }) => type !== "subscript"));
    });

    test("heredocs ending at a backquote preserve assignment and arithmetic lookahead", () => {
      for (const [body, terminators] of [
        ["cat <<E\n2\nE", ["E"]],
        ["cat <<E\n2", []],
        ["cat <<A <<-'B'\n1\nA\n2\n\tB", ["A", "B"]],
      ]) {
        const substitution = `\`${body}\``;
        for (const [expression, owner] of [
          [`items[${substitution}]=ok`, "assignment_word"],
          [`$((1+${substitution}))`, "arithmetic_expansion"],
        ]) {
          const source = `${expression}\nprint AFTER\n`;
          const nodes = sourceNodes(valid(source), source);
          assert.deepEqual(
            nodes.filter(({ type }) => type === owner).map(({ text }) => text),
            [expression],
          );
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "here_document_end_text")
              .map(({ text }) => text),
            terminators,
          );
        }
      }
    });

    test("undecodable heredoc delimiter source is rejected in each quoting context", () => {
      for (const bytes of [
        [0xff],
        [0xc3],
        [0xc0, 0xaf],
        [0xc0, 0x80],
        [0xed, 0xa0, 0x80],
        [0xf4, 0x90, 0x80, 0x80],
      ]) {
        for (const [open, close] of [
          ["", ""],
          ["'", "'"],
          ["$'", "'"],
        ]) {
          const source = Buffer.concat([
            Buffer.from(`cat <<${open}`),
            Buffer.from(bytes),
            Buffer.from(`${close}\nbody\n`),
          ]);
          const result = parse(source);
          assert.equal(result.status, 1, result.output);
          assert.equal(result.hasError, true, result.output);
          assert.equal(
            sourceNodes(result.output, source)[0].end,
            source.length,
          );
        }
      }
    });

    test("an unquoted Unicode heredoc delimiter preserves escaped terminator text", () => {
      const output = valid("cat <<é\n\\é\né\nprint after\n");
      assert.match(output, /1:0 +- +1:3 +here_document_escape/);
      assert.match(output, /2:0 +- +3:0 +here_document_end/);
      assert.match(output, /3:0 +- +3:5 +literal `print`/);
    });

    test("case pattern edits preserve matching heredoc delimiters and the following command", () => {
      for (const [before, after] of [
        ["a(x)", "a()"],
        ["{a,b}", "{a|b}"],
        ["a|esacx", "a|esac"],
      ]) {
        const delimiter = (pattern) => `$(case x in ${pattern}) :;; esac)`;
        const document = (pattern) =>
          `cat <<${delimiter(pattern)}\nBODY\n${delimiter(pattern)}\nprint AFTER\n`;
        const source = document(before);
        const changed = document(after);
        const edits = [source.lastIndexOf(before), source.indexOf(before)].map(
          (byte) => ({ byte, deleteBytes: before.length, insert: after }),
        );
        const output = valid(changed);
        assert.match(output, /here_document_end_text/);
        assert.match(output, /literal `AFTER`/);
        assert.equal(valid(source, edits), output);
      }
    });

    test("heredoc delimiter edits preserve crossing brace and parameter boundaries", () => {
      const source = `cat <<\${x:s/a{}/b/}\nbody\n\${x:s/a{}/b/}\nprint after\n`;
      const changed = source.replaceAll("a{}/b/", "a{/b}/");
      const declaration = source.indexOf("a{}/b/");
      const terminator = source.lastIndexOf("a{}/b/");
      const edits = [declaration, terminator].map((byte) => ({
        byte,
        deleteBytes: 6,
        insert: "a{/b}/",
      }));
      assert.equal(valid(source, edits), valid(changed));
      const repairs = edits.map((edit) => ({ ...edit, insert: "a{}/b/" }));
      assert.equal(valid(changed, repairs), valid(source));
      assert.equal(valid(source, [...edits, ...repairs]), valid(source));
      assert.equal(
        parse(`cat <<\${x:s/a{/b/}\nbody\n\${x:s/a{/b/}\n`).hasError,
        true,
      );
    });

    test("heredoc body insertion and removal preserve substitution and outer document ownership", () => {
      for (const { source, newlineError = true } of [
        { source: 'print "$(cat <<E)"\nprint AFTER\n' },
        { source: "print `cat <<E`\nprint AFTER\n", newlineError: false },
        { source: "cat <(cat <<E)\nprint AFTER\n" },
        { source: ": >(cat <<E)\nprint AFTER\n" },
        { source: "cat =(cat <<E)\nprint AFTER\n" },
        { source: ': <<OUT "$(cat <<E)"\nbody\nOUT\nprint AFTER\n' },
        { source: 'print "$(print "$(cat <<E)")"\nprint AFTER\n' },
        { source: "cat <<OUT\n$(cat <<E)\nOUT\nprint AFTER\n" },
      ]) {
        const byte = source.indexOf("<<E") + 3;
        const body = "\ninner\nE\n";
        const changed = source.slice(0, byte) + body + source.slice(byte);
        const insert = { byte, deleteBytes: 0, insert: body };
        const remove = { byte, deleteBytes: body.length, insert: "" };
        const fresh = valid(source);
        assert.equal(valid(source, [insert]), valid(changed));
        assert.equal(valid(changed, [remove]), fresh);
        assert.equal(valid(source, [insert, remove]), fresh);
        const incomplete = `${source.slice(0, byte)}\n${source.slice(byte)}`;
        assert.equal(
          parse(source, [{ byte, deleteBytes: 0, insert: "\n" }]).hasError,
          newlineError,
        );
        assert.equal(
          valid(incomplete, [{ byte, deleteBytes: 1, insert: "" }]),
          fresh,
        );
      }
    });

    test("square delimiter continuations preserve source ranges while joining the matching value", () => {
      const tree = valid("cat <<$[a\\\nb]\nbody\n$[ab]\nprint after\n");
      assert.match(tree, /0:9 +- +0:10 +line_continuation/);
      assert.match(tree, /3:0 +- +3:5 +here_document_end_text/);
      assert.match(tree, /literal `after`/);
    });

    test("reference quote edits preserve heredoc delimiter matching and change body quoting", () => {
      for (const { before, after, end, offset, insert } of [
        {
          before: `\${x}`,
          after: `\${""x}`,
          end: `\${x}`,
          offset: 2,
          insert: '""',
        },
        {
          before: `\${\${x}}`,
          after: `\${""\${x}}`,
          end: `\${\${x}}`,
          offset: 2,
          insert: '""',
        },
        {
          before: `\${"\${x}"}`,
          after: `\${"\${x}"""}`,
          end: `\${\${x}}`,
          offset: 8,
          insert: '""',
        },
      ]) {
        const tail = `\n$VALUE\n${end}\nprint AFTER\n`;
        const source = `cat <<${before}${tail}`;
        const changed = `cat <<${after}${tail}`;
        const edit = { byte: 6 + offset, deleteBytes: 0, insert };
        const undo = {
          byte: edit.byte,
          deleteBytes: insert.length,
          insert: "",
        };
        const output = valid(changed);
        assert.match(output, /here_document_end_text/);
        assert.match(output, /quoted_here_document_text/);
        assert.match(output, /literal `AFTER`/);
        assert.equal(
          valid(source).includes("quoted_here_document_text"),
          before.includes('"'),
        );
        assert.equal(valid(source, [edit]), output);
        assert.equal(valid(changed, [undo]), valid(source));
      }
    });

    test("switching a heredoc delimiter to a here string rechecks quoted reference syntax", () => {
      for (const reference of [
        `\${"$x"}`,
        `\${"x"}`,
        `\${"\${x}text"}`,
        `\${"\${x}\${x}"}`,
        `\${"$[1+2]"}`,
      ]) {
        const source = `cat <<${reference}\n`;
        const changed = `cat <<<${reference}\n`;
        const edit = { byte: 6, deleteBytes: 0, insert: "<" };
        const undo = { byte: 6, deleteBytes: 1, insert: "" };
        assert.equal(parse(changed).hasError, true, changed);
        assert.equal(parse(source, [edit]).hasError, true, changed);
        assert.equal(valid(changed, [undo]), valid(source));
        assert.equal(valid(source, [edit, undo]), valid(source));
      }
    });

    test("redirect edits distinguish unevaluated delimiter parameters from here string expansions", () => {
      for (const parameter of [
        `\${a.b}`,
        `\${é}`,
        `\${(j)x}`,
        `\${a:bad}`,
        `\${(_:x:)x}`,
        `\${(g:x:)x}`,
        `\${(Z:x:)x}`,
        `\${x:G}`,
      ]) {
        for (const word of [parameter, `$(print ${parameter})`]) {
          const source = `cat <<${word}\n`;
          const changed = `cat <<<${word}\n`;
          const edit = { byte: 6, deleteBytes: 0, insert: "<" };
          const undo = { byte: 6, deleteBytes: 1, insert: "" };
          assert.equal(parse(changed).hasError, true, changed);
          assert.equal(parse(source, [edit]).hasError, true, changed);
          assert.equal(valid(changed, [undo]), valid(source), source);
          assert.equal(valid(source, [edit, undo]), valid(source), source);
        }
      }
    });

    test("delimiter edits preserve nonexpanding groups, matching ends, and following commands", () => {
      for (const { before, endBefore, after, endAfter } of [
        {
          before: "a( )",
          endBefore: "a( )",
          after: "a() { :; }",
          endAfter: "a",
        },
        {
          before: '"a()"',
          endBefore: "a()",
          after: "a()x",
          endAfter: "a",
        },
        {
          before: `\${a.b}`,
          endBefore: `\${a.b}`,
          after: `\${é}`,
          endAfter: `\${é}`,
        },
        {
          before: `\${é}`,
          endBefore: `\${é}`,
          after: `\${(bad)a}`,
          endAfter: `\${(bad)a}`,
        },
        {
          before: `\${(bad)a}`,
          endBefore: `\${(bad)a}`,
          after: "$((1+))",
          endAfter: "$((1+))",
        },
        {
          before: "$((1+))",
          endBefore: "$((1+))",
          after: "$[1+]",
          endAfter: "$[1+]",
        },
        {
          before: `\${"a.b"}`,
          endBefore: `\${a.b}`,
          after: `"\${'é'}"`,
          endAfter: `\${'é'}`,
        },
        {
          before: `"\${x:-\\q}"`,
          endBefore: `\${x:-\\q}`,
          after: "$['x']",
          endAfter: "$['x']",
        },
        {
          before: `$(print \${a.b})`,
          endBefore: `$(print \${a.b})`,
          after: `$(print \${é})`,
          endAfter: `$(print \${é})`,
        },
        {
          before: `$([[ x =~ \${a.b} ]])`,
          endBefore: `$([[ x =~ \${a.b} ]])`,
          after: `$([[ x =~ \${é} ]])`,
          endAfter: `$([[ x =~ \${é} ]])`,
        },
        {
          before: `$(x[\${a.b}]=y)`,
          endBefore: `$(x[\${a.b}]=y)`,
          after: `$(x[\${é}]=y)`,
          endAfter: `$(x[\${é}]=y)`,
        },
        {
          before: `$(x[a[\${a.b}]]=y)`,
          endBefore: `$(x[a[\${a.b}]]=y)`,
          after: `$(x[a[\${é}]]=y)`,
          endAfter: `$(x[a[\${é}]]=y)`,
        },
        {
          before: `$(a=([\${a.b}]=value))`,
          endBefore: `$(a=([\${a.b}]=value))`,
          after: `$(a=([\${é}]=value))`,
          endAfter: `$(a=([\${é}]=value))`,
        },
        {
          before: `$( (( \${a.b} )) )`,
          endBefore: `$( (( \${a.b} )) )`,
          after: `$( (( \${é} )) )`,
          endAfter: `$( (( \${é} )) )`,
        },
        {
          before: `'\${a.b}'`,
          endBefore: `\${a.b}`,
          after: `\${a.b}`,
          endAfter: `\${a.b}`,
        },
      ]) {
        for (const [prefix, suffix] of [
          ["", ""],
          ["print $(\n", ")\n"],
          ["cat <<$(\n", ")\n"],
        ]) {
          const declaration = `${prefix}cat <<`;
          const body = "\nBODY\n";
          const tail = `\nprint AFTER\n${suffix}`;
          const source = declaration + before + body + endBefore + tail;
          const changed = declaration + after + body + endAfter + tail;
          const edits = [
            {
              byte: Buffer.byteLength(declaration + before + body),
              deleteBytes: Buffer.byteLength(endBefore),
              insert: endAfter,
            },
            {
              byte: Buffer.byteLength(declaration),
              deleteBytes: Buffer.byteLength(before),
              insert: after,
            },
          ];
          const undo = [
            {
              byte: Buffer.byteLength(declaration + after + body),
              deleteBytes: Buffer.byteLength(endAfter),
              insert: endBefore,
            },
            {
              byte: Buffer.byteLength(declaration),
              deleteBytes: Buffer.byteLength(after),
              insert: before,
            },
          ];
          const expected = valid(changed);
          const nodes = sourceNodes(expected, changed);
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "here_document_end_text")
              .map(({ text }) => text),
            [endAfter],
            changed,
          );
          assert.ok(
            nodes.some(
              ({ type, text }) =>
                type === "simple_command" && text === "print AFTER",
            ),
            changed,
          );
          assert.equal(
            nodes.some(({ type }) => type === "parameter_expansion"),
            false,
            changed,
          );
          assert.equal(valid(source, edits), expected, changed);
          assert.equal(valid(changed, undo), valid(source), source);
          assert.equal(
            valid(source, [...edits, ...undo]),
            valid(source),
            source,
          );
        }
      }
    });

    test("delimiter command edits still reject incomplete pipelines and redirects", () => {
      for (const [before, after] of [
        [`$(print \${a.b})`, "$(a|)"],
        [`\${x:-$(print é)}`, `\${x:-$(echo >)}`],
      ]) {
        const source = `cat <<${before}\n`;
        const changed = `cat <<${after}\n`;
        const edit = {
          byte: 6,
          deleteBytes: Buffer.byteLength(before),
          insert: after,
        };
        const undo = {
          byte: 6,
          deleteBytes: Buffer.byteLength(after),
          insert: before,
        };
        assert.equal(parse(changed).hasError, true, changed);
        assert.equal(parse(source, [edit]).hasError, true, changed);
        assert.equal(valid(changed, [undo]), valid(source), source);
      }
    });

    test("editing escaped delimiter bytes switches between EOF body and a matching terminator", () => {
      for (const { initial, repaired, terminator } of [
        { initial: "$'\\xFF'", repaired: "$'\\xC3\\xBF'", terminator: "ÿ" },
        { initial: "$'\\377'", repaired: "$'\\303\\277'", terminator: "ÿ" },
        { initial: "$'\\xC3'", repaired: "$'\\xC3'$'\\277'", terminator: "ÿ" },
        { initial: "$'\\C-é'", repaired: "$'\\cé'", terminator: "cé" },
      ]) {
        const tail = `\nbody\n${terminator}\nprint AFTER\n`;
        const before = `cat <<${initial}${tail}`;
        const after = `cat <<${repaired}${tail}`;
        const beforeTree = valid(before);
        const afterTree = valid(after);
        assert.match(beforeTree, /1:0 +- +4:0 +quoted_here_document_text/);
        assert.doesNotMatch(beforeTree, /here_document_end|literal `print`/);
        assert.match(afterTree, /1:0 +- +2:0 +quoted_here_document_text/);
        assert.match(afterTree, /2:0 +- +3:0 +here_document_end/);
        assert.ok(
          afterTree.includes(`here_document_end_text \`${terminator}\``),
        );
        assert.match(afterTree, /3:0 +- +3:5 +literal `print`/);
        const repair = {
          byte: 6,
          deleteBytes: Buffer.byteLength(initial),
          insert: repaired,
        };
        const restore = {
          byte: 6,
          deleteBytes: Buffer.byteLength(repaired),
          insert: initial,
        };
        assert.equal(valid(before, [repair]), afterTree);
        assert.equal(valid(after, [restore]), beforeTree);
        assert.equal(valid(before, [repair, restore]), beforeTree);
      }
    });

    test("delimiter command edits share lexical boundaries with ordinary command source", () => {
      for (const condition of [
        "[[ x ]]",
        "((1))",
        "{ :; }",
        "(:)",
        "case x in x) :;; esac",
        "{ :; } always { :; }",
        "f() [[ x ]]",
        "() [[ x ]]",
        "function () [[ x ]] a",
        "repeat 1 [[ x ]]",
        "for x (a) [[ x ]]",
        "v=x",
        ">out",
        "[[ x ]] >out",
        '[[ x == "a)" ]]',
        "[[ x # ) (\n ]]",
        "[[ x =~ <(case x in x) print ]];; esac) ]]",
        "[[ x =~ (<(case x in x) :;; y) print ]];; esac)) ]]",
        "[[ x =~ =(case x in x) print ]];; esac) ]]",
        "[[ x =~ <(cat <<E\n]]\nE\n) ]]",
      ]) {
        const command = `if ${condition} then case x in x) :;; esac; fi`;
        const before = `print "$(${command})"\n`;
        const delimiter = `cat <<$(${command})\nBODY\n`;
        valid(before);
        assert.equal(
          valid(before, [
            { byte: 0, deleteBytes: 7, insert: "cat <<" },
            { byte: before.length - 3, deleteBytes: 1, insert: "" },
            { byte: before.length - 2, deleteBytes: 0, insert: "BODY\n" },
          ]),
          valid(delimiter),
        );
        const byte = delimiter.indexOf(" then");
        const separated = `${delimiter.slice(0, byte)};${delimiter.slice(byte)}`;
        assert.equal(
          valid(separated, [{ byte, deleteBytes: 1, insert: "" }]),
          valid(delimiter),
        );
      }
    });

    test("pending heredoc edits in delimiter command source preserve the matching value", () => {
      const source = "cat <<$(cat <<E)\nbody\n$(cat <<E)\nprint AFTER\n";
      const changed = source.replaceAll("<<E)", "<<E <<F)");
      const positions = [
        source.indexOf("<<E") + 3,
        source.lastIndexOf("<<E") + 3,
      ];
      const inserts = positions.toReversed().map((byte) => ({
        byte,
        deleteBytes: 0,
        insert: " <<F",
      }));
      const removals = positions.map((byte) => ({
        byte,
        deleteBytes: 4,
        insert: "",
      }));
      assert.equal(valid(source, inserts), valid(changed));
      assert.equal(valid(changed, removals), valid(source));
      assert.equal(valid(source, [...inserts, ...removals]), valid(source));
    });

    test("heredoc expression delimiters preserve their quoting and continuation boundaries after insertion", () => {
      for (const { delimiter, end, quoted, terminated = true } of [
        {
          delimiter: '"$(print "E F")"',
          end: '$(print "E F")',
          quoted: true,
        },
        {
          delimiter: '$(print "E")',
          end: '$(print "E")',
          quoted: false,
        },
        {
          delimiter: `\${x:-"E"}`,
          end: `\${x:-E}`,
          quoted: true,
        },
        {
          delimiter: "$[a\\\nb]",
          end: "$[ab]",
          quoted: false,
        },
        {
          delimiter: "$(print a\\\nb)",
          end: "$(print ab)",
          quoted: false,
          terminated: false,
        },
        {
          delimiter: "`E`",
          end: "`E`",
          quoted: false,
        },
        {
          delimiter: "`E\\`X`",
          end: "`E`X`",
          quoted: true,
        },
      ]) {
        const source = `cat <<${delimiter}\n$value\n${end}\nprint after\n`;
        const tree = valid(source);
        assert.equal(
          tree.includes("here_document_end_text"),
          terminated,
          source,
        );
        assert.equal(/literal `after`/.test(tree), terminated, source);
        assert.equal(
          tree.includes("quoted_here_document_text"),
          quoted,
          source,
        );
        assert.equal(
          valid("", [{ byte: 0, deleteBytes: 0, insert: source }]),
          tree,
        );
      }
    });

    test("removing case pattern parentheses preserves both heredoc delimiter occurrences", () => {
      const before =
        "cat <<$(case x in (x) :;; esac)\nbody\n$(case x in (x) :;; esac)\nprint after\n";
      const after =
        "cat <<$(case x in x) :;; esac)\nbody\n$(case x in x) :;; esac)\nprint after\n";
      assert.equal(
        valid(before, [
          { byte: before.lastIndexOf("(x)"), deleteBytes: 1, insert: "" },
          { byte: before.indexOf("(x)"), deleteBytes: 1, insert: "" },
        ]),
        valid(after),
      );
    });

    test("editing a delimiter substitution preserves the document boundary", () => {
      for (const { before, byte, deleteBytes, insert, after } of [
        {
          before: "cat <<$(print X\n)\n$foo\n",
          byte: 15,
          deleteBytes: 0,
          insert: " # ) '\n# (",
          after: "cat <<$(print X # ) '\n# (\n)\n$foo\n",
        },
        {
          before: "cat <<$(cat <<'E'\nx\nE\n)\n$foo\n",
          byte: 18,
          deleteBytes: 1,
          insert: ")",
          after: "cat <<$(cat <<'E'\n)\nE\n)\n$foo\n",
        },
        {
          before: "cat <<$(print E)\nbody\n$(print E)\nprint after\n",
          byte: 15,
          deleteBytes: 0,
          insert: "\\\n",
          after: "cat <<$(print E\\\n)\nbody\n$(print E)\nprint after\n",
        },
      ]) {
        assert.equal(
          valid(before, [{ byte, deleteBytes, insert }]),
          valid(after),
        );
        assert.equal(
          valid(after, [
            {
              byte,
              deleteBytes: insert.length,
              insert: before.slice(byte, byte + deleteBytes),
            },
          ]),
          valid(before),
        );
      }
    });

    test("a newline after a pending heredoc comment starts the documents", () => {
      const header = "cat <<A <<B # trailing\\";
      const bodies = "\nfirst\nA\nsecond\nB\nprint AFTER\n";
      const without = valid(header);
      assert.doesNotMatch(without, /here_document_sequence/);
      assert.match(without, /comment_text/);
      const withBodies = valid(header + bodies);
      assert.equal(
        (withBodies.match(/here_document_end_text/g) ?? []).length,
        2,
      );
      const append = { byte: header.length, deleteBytes: 0, insert: bodies };
      const remove = {
        byte: header.length,
        deleteBytes: bodies.length,
        insert: "",
      };
      assert.equal(valid(header, [append]), withBodies);
      assert.equal(valid(header, [append, remove]), without);
    });

    test("declaring a heredoc before a multi-line condition moves its body into the condition", () => {
      const plain = "cat && [[ -n\nb\nX\n a ]]\n";
      const declared = "cat <<X && [[ -n\nb\nX\n a ]]\n";
      const operands = (tree) => (tree.match(/operand: word/g) ?? []).length;
      const fresh = valid(declared);
      assert.match(fresh, /here_document_sequence/);
      assert.equal(operands(fresh), 1);
      assert.doesNotMatch(valid(plain), /here_document_sequence/);
      assert.equal(operands(valid(plain)), 3);
      const add = { byte: 4, deleteBytes: 0, insert: "<<X " };
      const remove = { byte: 4, deleteBytes: 4, insert: "" };
      assert.equal(valid(plain, [add]), fresh);
      assert.equal(valid(declared, [remove]), valid(plain));
      assert.equal(valid(plain, [add, remove]), valid(plain));
    });

    test("joining a quoted heredoc prefix preserves the matching delimiter", () => {
      assert.equal(
        valid('cat <<"$\\\n("E")"\nbody\n$("E")\nprint AFTER\n', [
          { byte: 8, deleteBytes: 2, insert: "" },
        ]),
        valid('cat <<"$("E")"\nbody\n$("E")\nprint AFTER\n'),
      );
    });

    test("changing a heredoc terminator reparses the following command", () => {
      const before = "cat <<E\nbody\nE\nprint after\n";
      const after = "cat <<END\nbody\nEND\nprint after\n";
      assert.equal(
        valid(before, [
          { byte: 6, deleteBytes: 1, insert: "END" },
          { byte: 15, deleteBytes: 1, insert: "END" },
        ]),
        valid(after),
      );
    });

    for (const [before, after] of [
      [
        "print `cat <<E\nbody\nE`\nprint after\n",
        "print `cat <<E\nbody\nE\n`\nprint after\n",
      ],
      [
        "print \"`cat <<-'E'\n\tbody\n\tE`\"\nprint after\n",
        "print \"`cat <<-'E'\n\tbody\n\tE\n`\"\nprint after\n",
      ],
      [
        "print `print \\`cat <<E\nbody\nE\\``\nprint after\n",
        "print `print \\`cat <<E\nbody\nE\n\\``\nprint after\n",
      ],
    ]) {
      test(`editing the newline before a closing backquote matches fresh parsing in ${JSON.stringify(before)}`, () => {
        const byte = before.lastIndexOf("E") + 1;
        const insert = { byte, deleteBytes: 0, insert: "\n" };
        const remove = { byte, deleteBytes: 1, insert: "" };
        const initial = valid(before);
        assert.equal(valid(before, [insert]), valid(after));
        assert.equal(valid(after, [remove]), initial);
        assert.equal(valid(before, [insert, remove]), initial);
      });
    }

    test("enabling heredoc tab stripping also normalizes the quoted delimiter", () => {
      assert.equal(
        valid("cat <<$'\\tE'\nbody\nE\nprint after\n", [
          { byte: 6, deleteBytes: 0, insert: "-" },
        ]),
        valid("cat <<-$'\\tE'\nbody\nE\nprint after\n"),
      );
    });

    test("editing inside nested heredoc input restores outer scanner state", () => {
      const source = "cat <<OUT\n$(cat <<IN\ninner\nIN\n)\nOUT\nprint after\n";
      const replacement = "changed";
      assert.equal(
        valid(source, [{ byte: 21, deleteBytes: 5, insert: replacement }]),
        valid("cat <<OUT\n$(cat <<IN\nchanged\nIN\n)\nOUT\nprint after\n"),
      );
    });

    test("editing escaped heredoc bytes changes the terminator and preserves following commands", () => {
      assert.equal(
        valid("cat <<$'\\x41'\nbody\nA\nprint after\n", [
          { byte: 19, deleteBytes: 1, insert: "é" },
          { byte: 8, deleteBytes: 4, insert: "\\xC3\\xA9" },
        ]),
        valid("cat <<$'\\xC3\\xA9'\nbody\né\nprint after\n"),
      );
    });
  });
}
