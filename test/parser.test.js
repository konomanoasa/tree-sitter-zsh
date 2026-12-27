import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { grammars } from "../scripts/tree-sitter.js";
import { sourceNodes } from "./support/cst.js";
import { createParser } from "./support/parser.js";

for (const language of grammars) {
  describe(language.name, () => {
    const { parse, valid } = createParser(language);
    test("C locale identifier boundaries preserve adjacent UTF-8 source", () => {
      const names = new Set([
        "name",
        "variable_name",
        "arithmetic_variable",
        "arithmetic_candidate_variable",
        "arithmetic_function_name",
        "glob_argument_text",
      ]);
      for (const { source, expected } of [
        {
          source: "ascii_9=日本語\n",
          expected: [["variable_name", "ascii_9"]],
        },
        {
          source: "typeset ascii_9=(日本語 é)\n",
          expected: [["variable_name", "ascii_9"]],
        },
        {
          source: "alpha[١]+=x\n",
          expected: [["variable_name", "alpha"]],
        },
        {
          source: `print $ascii_9日本語 \${ascii_9} $+ascii_9日本語 $#ascii_9日本語 $ascii_9[١]:h\n`,
          expected: Array.from({ length: 5 }, () => [
            "variable_name",
            "ascii_9",
          ]),
        },
        {
          source: "for ascii_9 in 日本語; do :; done\n",
          expected: [["name", "ascii_9"]],
        },
        { source: ": {fd_9}>日本語\n", expected: [["variable_name", "fd_9"]] },
        {
          source: "((ascii_9 + 日本語 + ١))\n",
          expected: [["arithmetic_variable", "ascii_9"]],
        },
        {
          source: "((func_9(日本語)))\n",
          expected: [["arithmetic_function_name", "func_9"]],
        },
        {
          source: "array=([日本語]=x)\n",
          expected: [["variable_name", "array"]],
        },
        {
          source: "n\\\name_9=é; print $n\\\name_9日本語\n",
          expected: [
            ["variable_name", "n\\\name_9"],
            ["variable_name", "n\\\name_9"],
          ],
        },
      ]) {
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) => names.has(type))
            .map(({ type, text }) => [type, text]),
          expected,
          source,
        );
      }
    });

    test("unfinished decimal exponents stop before arithmetic layout", () => {
      const source = "print $((1e + 2)) $((1E- 3)) $((1e-3))\n";
      const numbers = sourceNodes(valid(source), source)
        .filter(({ type }) => type === "arithmetic_number")
        .map(({ text }) => text);
      assert.deepEqual(numbers, ["1e", "2", "1E-", "3", "1e-3"]);
    });

    test("non-ASCII source does not become a C locale variable name", () => {
      for (const name of [
        "é",
        "日本語",
        "α",
        "١",
        "𠀀9",
        "aé9",
        "a\u0301",
        "😀",
      ]) {
        for (const prefix of ["", "typeset "]) {
          const assignment = `${prefix}${name}=7\n`;
          assert.doesNotMatch(valid(assignment), /assignment_word/, assignment);
        }
        const reference = parse(`print \${${name}}\n`);
        assert.ok(reference.hasError, reference.output);
        const loop = parse(`for ${name} in a; do :; done\n`);
        assert.ok(loop.hasError, loop.output);
      }
      const source = "print $日本語 $aé9 $a\u0301 $😀\n";
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter(({ type }) => type === "variable_name")
          .map(({ text }) => text),
        ["a", "a"],
      );
      assert.doesNotMatch(valid(": {日本語}>out\n"), /io_variable/);
      assert.match(
        valid("日本語() { print 日本語; }\n"),
        /function_definition/,
      );
    });

    test("non-ASCII source does not extend keywords numeric tokens or ERE class names", () => {
      const source = "print $((0xé + 16#α + [16]日本語))\n";
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter(({ type }) => type === "arithmetic_number")
          .map(({ text }) => text),
        ["0x", "16#", "[16]"],
      );
      assert.doesNotMatch(valid("[[ x =~ [[:é:]] ]]\n"), /class_name/);
      assert.doesNotMatch(valid("print $(ũŦ x)\n"), /if_clause|if_keyword/);
    });

    test("exec option and operand fields follow the quoted option value", () => {
      for (const [words, options, operands, command] of [
        ["$'-a' marker print", ["$'-a'"], ["marker"], "print"],
        ["-l$'\\x61' marker print", ["-l$'\\x61'"], ["marker"], "print"],
        ['"-\\a" marker print', ['"-\\a"'], [], "marker"],
        ["'-\\\na' marker print", ["'-\\\na'"], [], "marker"],
        ["$'--' -a marker print", ["$'--'"], [], "-a"],
      ]) {
        const source = `exec ${words}\n`;
        const fields = sourceNodes(valid(source), source).filter(
          ({ type }) => type === "word",
        );
        for (const [name, expected] of [
          ["option", options],
          ["operand", operands],
          ["name", [command]],
        ]) {
          assert.deepEqual(
            fields
              .filter(({ field }) => field === name)
              .map(({ text }) => text),
            expected,
            source,
          );
        }
      }
    });

    test("exec operands retain word source and keep the following command name", () => {
      for (const { source, expected } of [
        { source: "exec -a <(:) print x\n", expected: /process_substitution/ },
        { source: "exec -a (a) print x\n", expected: /glob_qualifier/ },
        {
          source: "exec -a <1-2> print x\n",
          expected: /pattern_numeric_range_source/,
        },
        {
          source: "exec -a {fd}>/dev/null name print x\n",
          expected: /io_variable/,
        },
        {
          source: "exec <<E -a name print x\nbody\nE\n",
          expected: /here_document/,
        },
      ]) {
        const output = valid(source);
        assert.match(output, /operand: word/);
        assert.match(output, /name: word\n[^\n]+literal `print`/);
        assert.match(output, expected);
      }
    });

    test("descriptor spellings before patterns and process substitutions stay in words", () => {
      for (const { source, expected } of [
        { source: "print 12<1-2>\n", expected: /pattern_numeric_range_source/ },
        { source: "print 2<->\n", expected: /pattern_numeric_range_source/ },
        {
          source: "print {fd}<1-2>\n",
          expected: /pattern_numeric_range_source/,
        },
        { source: "print 2<(print x)\n", expected: /process_substitution/ },
        { source: "print 2>(:)\n", expected: /process_substitution/ },
        { source: "print {fd}<(print x)\n", expected: /process_substitution/ },
        { source: "print {fd}>(:)\n", expected: /process_substitution/ },
        {
          source: "function f 2<(:) { :; }\n",
          expected: /process_substitution/,
        },
      ]) {
        const output = valid(source);
        assert.match(output, expected);
        assert.doesNotMatch(output, /io_number|io_variable|io_file/);
      }
    });

    test("only a single adjacent digit is a redirection descriptor", () => {
      const output = valid("print 12<file 2>file 3\\\n&>out {fd}\\\n<in\n");
      assert.match(output, /argument: word\n[^\n]+literal `12`/);
      assert.match(output, /argument: word\n[^\n]+literal `3`/);
      assert.match(output, /io_variable/);
      assert.match(output, /io_number `2`/);
      assert.equal((output.match(/io_number/g) ?? []).length, 1);
    });

    test("a descriptor precedes redirection operators that begin with an ampersand", () => {
      for (const operator of ["&>", "&>>", "&>|", "&>!", "&>>|", "&>>!"]) {
        for (const source of [
          `print 2${operator}file\n`,
          `{ :; } 2${operator}file\n`,
          `if :; then :; fi 2${operator}file\n`,
        ]) {
          const output = valid(source);
          assert.match(output, /io_number `2`/, source);
          assert.ok(
            output.includes(`redirect_operator \`${operator}\``),
            source,
          );
          assert.doesNotMatch(output, /argument: word/, source);
        }
        const variable = valid(`print {fd}${operator}file\n`);
        assert.match(variable, /io_variable/);
        assert.doesNotMatch(variable, /argument: word/);
        for (const word of ["12", "x2", "2 ", '"2"']) {
          const output = valid(`print ${word}${operator}file\n`);
          assert.equal((output.match(/argument: word/g) ?? []).length, 1, word);
          assert.doesNotMatch(output, /io_number/, word);
        }
        assert.equal(parse(`{ :; } 12${operator}file\n`).hasError, true);
        assert.equal(parse(`{ :; } {fd}${operator}file\n`).hasError, true);
      }
      const background = valid("print 2& print 2&& print 2&| print 2&!\n");
      assert.doesNotMatch(background, /io_number|io_file/);
    });

    test("a numeric redirect target ends before the next redirect operator", () => {
      const output = valid("exec -a x<12>print x\n");
      assert.match(output, /filename: word\n[^\n]+literal `12`/);
      assert.equal((output.match(/io_file/g) ?? []).length, 2);
    });

    test("case delimiters inside substitutions do not close surrounding arithmetic", () => {
      for (const { source, expected } of [
        {
          source: "(($(case x in x) print 1;; esac)))\n",
          expected: /arithmetic_command/,
        },
        {
          source: "print $(($(case in in x) print 1;; esac)))\n",
          expected: /arithmetic_expansion/,
        },
        {
          source: "for (($(case x in (x)) print 1;; esac);0;)) do :; done\n",
          expected: /arithmetic_for_clause/,
        },
      ]) {
        const output = valid(source);
        assert.match(output, expected);
        assert.equal((output.match(/command_substitution/g) ?? []).length, 1);
        assert.equal((output.match(/case_clause/g) ?? []).length, 1);
      }
    });

    for (const source of [
      "a[']']=x\n",
      'a["]"]=x\n',
      "a[\\]]=x\n",
      "a[$(print -r -- ']')]=x\n",
      "a[\"$(print -r -- ']')\"]=x\n",
      "a[$(print x # comment\\\n)]=y\n",
      "a[`print x # comment`]=y\n",
      `a[\${:-"]"}]=x\n`,
      "a[$((1+1))]=x\n",
      "a[$[1 + 0]]=x\n",
      "a[$((case + 1))]=x\n",
      'a[$(case x in x) print -r -- "]";; esac)]=x\n',
      'a[$(case x in (x)) print -r -- "]";; esac)]=x\n',
      'a[$(case x in (x)() print "]";; esac)]=x\n',
      'a[$(case x { x) print "]" })]=x\n',
      'a[$(case x in x) case y in y) print "]";; esac;; esac)]=x\n',
      'a[$(f() { case x in x) print "]";; esac; }; f)]=x\n',
      'a[$(cat <(case x in x) print "]";; esac))]=x\n',
      "a[$(cat <<E\n)]\nE\n)]=x\n",
      "a[$(case x in x) cat <<E\n)]\nE\n;; esac)]=x\n",
      "a[$(case x in x) cat <<E;; esac\n)]\nE\n)]=x\n",
      "a[$(cat <<A <<B\n)]\nA\n)]\nB\n)]=x\n",
      "a[$(cat <<-E\n\t)]\n\tE\n)]=x\n",
      "a[$(cat <<'E'\n)]\\\nE\n)]=x\n",
      'a[`print "]"`]=x\n',
      "a[\"`print ']'`\"]=x\n",
      "a[$'\\x5d']=x\n",
    ]) {
      test(`assignment owns a protected closing bracket in ${JSON.stringify(source)}`, () => {
        const output = valid(source);
        assert.equal((output.match(/assignment_word/g) ?? []).length, 1);
        assert.match(output, /subscript: array_subscript/);
        assert.match(output, /value: assignment_value/);
      });
    }

    for (const source of [
      "a=([a]=b)\n",
      "a=([a[b]=x)\n",
      'a=(["a]b"]=x)\n',
      "a=([$(print -r -- ']')]=x)\n",
      "a=([(r)x]=y)\n",
      "a=([(a b)]=x)\n",
      "a=([a\\ b]=x)\n",
      "a=([a\\]=b]=x)\n",
    ]) {
      test(`array key remains simple source in ${JSON.stringify(source)}`, () => {
        const output = valid(source);
        assert.equal(
          (output.match(/array_element_assignment/g) ?? []).length,
          1,
        );
        assert.match(output, /key: array_element_key/);
        assert.doesNotMatch(output, /array_subscript|subscript_flags/);
      });
    }

    for (const source of [
      "a=([a]b]=x)\n",
      "a=([a[1]]=x)\n",
      "a=([a b]=x)\n",
      "a=([(a]b)]=x)\n",
    ]) {
      test(`ordinary array word is not an element assignment in ${JSON.stringify(source)}`, () => {
        assert.doesNotMatch(valid(source), /array_element_assignment/);
      });
    }

    test("positional assignment preserves its target without accepting digit-prefixed variable names", () => {
      for (const prefix of ["", "typeset "]) {
        for (const assignment of ["12=twelve", "1+=v", "1=(v)"]) {
          assert.match(
            valid(`${prefix}${assignment}\n`),
            /name: positional_parameter/,
          );
        }
        for (const word of ["1abc=x", "12[1]+=v", "1[1]=(v)", "1\\\n2[1]=v"]) {
          const output = valid(`${prefix}${word}\n`);
          assert.match(output, prefix ? /argument: word/ : /name: word/);
          assert.doesNotMatch(output, /assignment_word|positional_parameter/);
        }
      }
      for (const source of [
        "print $2[3,5]\n",
        "print $~2[3,5]\n",
        'print "$=2[3,5]"\n',
        "print $^2[\n",
        "print $~#2[\n",
        "print $+2\\\n[3,5]\n",
        "print $~02[\n",
        "[[ a =~ ($~2[) ]]\n",
        "x[$(print $~2[)]=1\n",
      ]) {
        assert.doesNotMatch(valid(source), /parameter_suffix_source/, source);
      }
      assert.match(valid("print $~0[1]\n"), /array_subscript/);
      assert.equal(parse("print $~0[\n").hasError, true);
      const modified = valid("print $1:h\n");
      assert.match(modified, /parameter_suffix_source/);
      assert.match(modified, /modifier_name `h`/);
      assert.doesNotMatch(
        valid("print $1[2,3]:h\n"),
        /parameter_suffix_source/,
      );
    });

    test("numeric loop names preserve source and reject mixed digit prefixes across command sources", () => {
      for (const [prefix, suffix] of [
        ["", "\nprint AFTER\n"],
        ["f() { ", "; }\n"],
        ['print "$(', ')"\n'],
        ["a[$(", ")]=x\n"],
        ["cat <<$(", ")\nBODY\n"],
      ]) {
        for (const [keyword, body] of [
          ["for", "do :; done"],
          ["foreach", ":; end"],
          ["select", ":"],
        ]) {
          for (const name of ["0", "00", "01", "12", "1\\\n2", "a9", "_9"]) {
            const source = `${prefix}${keyword} ${name} in a; ${body}${suffix}`;
            const output = valid(source);
            assert.deepEqual(
              sourceNodes(output, source)
                .filter(({ type }) => type === "name")
                .map(({ field, text }) => [field, text]),
              [["name", name]],
              source,
            );
            assert.doesNotMatch(
              output,
              /positional_parameter|arithmetic_number/,
            );
          }
          for (const name of [
            "1a",
            "1_",
            "1\\\na",
            "-1",
            "1.0",
            '"1"',
            "\\1",
            "١",
          ]) {
            const source = `${prefix}${keyword} ${name} in a; ${body}${suffix}`;
            assert.equal(parse(source).hasError, true, source);
          }
        }
      }
    });

    test("a descriptor digit is neither a loop name nor a repeat count", () => {
      for (const operator of [">", ">>", "<", ">&", "&>", "<<<"]) {
        for (const keyword of ["for", "select", "repeat"]) {
          const source = `${keyword} 2${operator}f :\nprint after\n`;
          assert.equal(parse(source).hasError, true, source);
        }
      }
      for (const { source, expected } of [
        { source: "for 12>f\n", expected: ["name", "12"] },
        { source: "for 2 >f\n", expected: ["name", "2"] },
        { source: "select 12>f\n", expected: ["name", "12"] },
        { source: "select 2\\\n<f\n", expected: ["name", "2"] },
        { source: "repeat 12>f :\n", expected: ["count", "12"] },
        { source: "repeat 2 >f :\n", expected: ["count", "2"] },
        { source: "repeat 2\\\n>f :\n", expected: ["count", "2\\\n"] },
        { source: "repeat 2<(:) :\n", expected: ["count", "2<(:)"] },
      ]) {
        const output = valid(source);
        assert.deepEqual(
          sourceNodes(output, source)
            .filter(({ type, field }) => type === "name" || field === "count")
            .map(({ field, text }) => [field, text]),
          [expected],
          source,
        );
        assert.doesNotMatch(output, /io_number/, source);
      }
    });

    test("a keyword function header opens its brace body only at a whole word", () => {
      for (const { source, names, body } of [
        { source: "function {} { : }\n", names: ["{}"], body: "brace_group" },
        {
          source: "function f {} g () { : }\n",
          names: ["f", "{}", "g"],
          body: "brace_group",
        },
        {
          source: "function f {}\nprint after\n",
          names: ["f", "{}"],
          body: "sublist",
        },
        {
          source: "function f {\\\n} { : }\n",
          names: ["f", "{\\\n}"],
          body: "brace_group",
        },
        {
          source: "function f {(a)} {<1-2>} { : }\n",
          names: ["f", "{(a)}", "{<1-2>}"],
          body: "brace_group",
        },
        {
          source: "function f { }\nprint after\n",
          names: ["f"],
          body: "brace_group",
        },
        {
          source: "function f () {}\nprint after\n",
          names: ["f"],
          body: "brace_group",
        },
        {
          source: "function f; {}\nprint after\n",
          names: ["f"],
          body: "brace_group",
        },
        { source: "function f {;}\n", names: ["f"], body: "brace_group" },
        { source: "function f {<x}\n", names: ["f"], body: "brace_group" },
      ]) {
        const nodes = sourceNodes(valid(source), source);
        const first =
          nodes.findIndex(({ type }) => type === "function_definition") + 1;
        assert.ok(first > 0, source);
        const fields = nodes.filter(
          ({ depth, end }, index) =>
            index >= first &&
            depth === nodes[first].depth &&
            end <= nodes[first - 1].end,
        );
        assert.deepEqual(
          fields
            .filter(({ field }) => field === "name")
            .map(({ text }) => text),
          names,
          source,
        );
        assert.deepEqual(
          fields
            .filter(({ field }) => field === "body")
            .map(({ type }) => type),
          [body],
          source,
        );
      }
      for (const source of [
        "function f {}}\n",
        "function {}{ : }\n",
        "function f {(a) }\n",
      ])
        assert.equal(parse(source).hasError, true, source);
    });

    test("glob qualifier function names retain leading digits independently of variable names", () => {
      for (const flag of ["+", "o+", "O+"]) {
        const source = `print /dev/null(${flag}1f_2)\n`;
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) => type === "glob_argument_text")
            .map(({ text }) => text),
          ["1f_2"],
          source,
        );
      }
    });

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

    test("unbraced subscripts preserve shell word and pipeline boundaries", () => {
      for (const { source, words } of [
        { source: "print $a[1 + 0]\n", words: ["print", "$a[1", "+", "0]"] },
        {
          source: "print $a[1|print next]\n",
          words: ["print", "$a[1", "print", "next]"],
        },
        { source: 'print "$a[1" "]"\n', words: ["print", '"$a[1"', '"]"'] },
      ]) {
        const result = parse(source);
        assert.ok(result.hasError, source);
        const nodes = sourceNodes(result.output, source);
        assert.deepEqual(
          nodes.filter(({ type }) => type === "word").map(({ text }) => text),
          words,
          source,
        );
        assert.equal(
          nodes.find(({ type }) => type === "array_subscript")?.text,
          "[1",
          source,
        );
      }
      assert.match(valid('print "$a[1 + 0]"\n'), /array_subscript/);
      assert.match(valid(`print \${a[1 + 0]}\n`), /array_subscript/);
      assert.doesNotMatch(valid("a[1 + 0]=x\n"), /assignment_word/);
      assert.match(valid("a[(1 + 0)]=x\n"), /assignment_word/);
    });

    test("array parameter operators report the entire invalid right operand", () => {
      for (const [word, operator, operand] of [
        [`\${x:|y z}`, ":|", "y z"],
        [`\${x:*ys[1]}`, ":*", "ys[1]"],
        [`\${x:^$ys}`, ":^", "$ys"],
        [`\${x:^^\${ys}}`, ":^^", `\${ys}`],
        [`"\${x:|$(print '}')}"`, ":|", "$(print '}')"],
        [`\${(j:":)x:|b}"c}`, ":|", 'b}"c'],
        [`\${x:|a\\}b}`, ":|", "a\\}b"],
        [`\${x:|$($(}`, ":|", "$($("],
        [`\${x:|é}`, ":|", "é"],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        const nodes = sourceNodes(result.output, source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(
          values("parameter_value_operator"),
          [operator],
          source,
        );
        assert.deepEqual(values("ERROR"), [operand], source);
        assert.deepEqual(
          values("simple_command"),
          [`print ${word} NEXT`, "print AFTER"],
          source,
        );
      }
    });

    test("parenthesized numbers and sums at either subscript endpoint form arithmetic candidates", () => {
      const source = `print \${x[(2)]} \${x[(1+1)]} \${x[(2)+1]} \${x[1,(1+1)]} \${x[ (2)]}\n`;
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter(
            ({ type, field }) =>
              type === "subscript_flags" || field === "candidate",
          )
          .map(({ type, text }) => [type, text]),
        [
          ["parenthesized_arithmetic_candidate", "(2)"],
          ["parenthesized_arithmetic_candidate", "(1+1)"],
          ["arithmetic_candidate_binary_expression", "(2)+1"],
          ["subscript_range_candidate", "1,(1+1)"],
          ["arithmetic_candidate_number", "1"],
          ["parenthesized_arithmetic_candidate", "(1+1)"],
          ["parenthesized_arithmetic_candidate", "(2)"],
        ],
      );
    });

    test("an unknown subscript flag discards the whole flag list and its match mode", () => {
      for (const value of ["(rZ)foo", "(n+1)", "(s:,:Z)1", "(r1)"]) {
        const source = `print \${x[${value}]} NEXT\n`;
        const output = valid(source);
        assert.doesNotMatch(
          output,
          /subscript_flag|subscript_pattern_candidate/,
          source,
        );
        assert.match(output, /parenthesized_arithmetic_candidate/, source);
      }
    });

    test("backslash delimiters separate subscript flag arguments from the next flag", () => {
      for (const [name, text, next, value, candidate] of [
        ["s", "x", "w", "1", "arithmetic_candidate_number"],
        ["n", "2", "r", "a*", "subscript_pattern_candidate"],
        ["b", "2", "r", "a*", "subscript_pattern_candidate"],
      ]) {
        const argument = `\\${text}\\`;
        const flags = `(${name}${argument}${next})`;
        for (const word of [
          `\${x[${flags}${value}]}`,
          `"\${x[1,${flags}${value}]}"`,
          `$x[${flags}${value}]`,
        ]) {
          const source = `print ${word}\n`;
          const nodes = sourceNodes(valid(source), source);
          const values = (type) =>
            nodes.filter((node) => node.type === type).map((node) => node.text);
          assert.deepEqual(values("subscript_flags"), [flags], source);
          assert.deepEqual(values("subscript_flag_name"), [name, next], source);
          assert.deepEqual(values("flag_argument"), [argument], source);
          assert.deepEqual(
            values("flag_argument_delimiter"),
            ["\\", "\\"],
            source,
          );
          assert.deepEqual(values("flag_argument_text"), [text], source);
          assert.ok(
            nodes.some(
              (node) =>
                node.field === "candidate" &&
                node.type === candidate &&
                node.text === value,
            ),
            source,
          );
        }
      }
    });

    test("subscript flag delimiters distinguish literal backslashes from escapes", () => {
      for (const [flags, content, escapes, closer] of [
        ["s\\x\\)\\w", "x\\)", ["\\)"], "\\"],
        ["s\\x\\\\", "x", [], "\\\\"],
        ['s\\"\\w', '"', [], "\\"],
        ["s:\\)x\\):", "\\)x\\)", ["\\)", "\\)"], ":"],
      ]) {
        const source = `print \${x[(${flags})1]}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              ({ type }) =>
                type === "flag_argument_delimiter" ||
                type === "flag_argument_source" ||
                type === "escaped_character",
            )
            .map(({ text }) => text),
          [flags[1], content, ...escapes, closer],
          source,
        );
      }
      for (const word of [
        `\${x[(s\\)x\\))1]}`,
        `"\${x[(s\\(x\\))1]}"`,
        `"\${x[(s\\"x\\))1]}"`,
        `\${x[1,(s\\)x\\)s)1]}`,
        `\${x[(s\\)x\\)1]}`,
      ]) {
        assert.ok(parse(`print ${word}\n`).hasError, word);
      }
      for (const word of [
        "$x[(s\\)x\\))1]",
        `\${x[(s\\"x\\))1]}`,
        `\${x[(s\\x\\))1]}`,
        `\${x[(s\\)x\\w)1]}`,
      ]) {
        assert.doesNotMatch(valid(`print ${word}\n`), /subscript_flags/, word);
      }
    });

    test("an unescaped bracket in a subscript flag argument counts toward the brackets of the subscript", () => {
      for (const word of [
        `\${x[(s:(:)1]}`,
        `\${x[(s:(:)1)]}`,
        `\${x[(s:(:)(1)]}`,
        `\${x[(s:[:)1]}`,
        `\${x[(s:]:)1]}`,
        `\${x[(s]a]r)1]}`,
        `\${x[(s}a}r)1]}`,
        `\${x[2,(s:(:)1]}`,
        `"\${x[(s:(:)1]}"`,
        "$x[(s:(:)1]",
      ]) {
        assert.ok(parse(`print ${word}\n`).hasError, word);
      }
      for (const word of [
        `\${x[(s:[]:)1]}`,
        `\${x[(s:[:s:]:)1]}`,
        `\${x[(s:\\(:)1]}`,
        "$x[(s}a}r)1]",
      ]) {
        assert.match(valid(`print ${word}\n`), /subscript_flags/, word);
      }
      assert.doesNotMatch(valid("print $x[(s:(:)1)]\n"), /subscript_flags/);
    });

    test("a subscript flag list that leaves a parenthesis unpaired is an error only in a braced parameter", () => {
      for (const source of [
        "(( x[(s:(:)1)] ))\n",
        "print $(( x[(s:(:)1)] ))\n",
        "print $[ x[(s:(:)1)] ]\n",
        "(( x[(s\\)x\\))1] ))\n",
        "x[(s:(:)1)]=1\n",
        "typeset x[(s:(:)1)]=1\n",
        "x[(s\\)x\\))1]=1\n",
        `print \${x[x[(s:(:)1)]]}\n`,
      ]) {
        assert.doesNotMatch(valid(source), /subscript_flags/, source);
      }
      for (const source of [
        `(( \${x[(s:(:)1)]} ))\n`,
        "(( x[(s:(:)1] ))\n",
        "x[(s:(:)1]=1\n",
      ]) {
        assert.ok(parse(source).hasError, source);
      }
      for (const source of ["(( x[(s:a:)1] ))\n", "x[(s:\\(:)1]=1\n"]) {
        assert.match(valid(source), /subscript_flags/, source);
      }
    });

    test("editing the character after a subscript flag delimiter changes the matching backslash", () => {
      const source = `print \${x[(s\\x\\)\\w)1]}\n`;
      const changed = `print \${x[(s\\)\\)\\w)1]}\n`;
      const byte = source.indexOf("\\x") + 1;
      const edit = { byte, deleteBytes: 1, insert: ")" };
      const undo = { byte, deleteBytes: 1, insert: "x" };
      assert.ok(parse(changed).hasError, changed);
      assert.ok(parse(source, [edit]).hasError, changed);
      assert.equal(valid(changed, [undo]), valid(source), source);
    });

    test("an unbraced subscript can close in another part of the same word", () => {
      for (const argument of ['"$a[1""]"', '"$a[1"]', '$a[1"]"', "$a[1']'"]) {
        const source = `print ${argument}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(({ field }) => field === "argument")
            .map(({ text }) => text),
          [argument],
        );
        assert.ok(nodes.some(({ type }) => type === "array_subscript"));
      }
    });

    test("a process substitution after an unbraced subscript group stays in the same argument", () => {
      for (const [word, prefix, group, substitution] of [
        ["$x[a(b)<(c)]", "[a(b)", "(b)", "<(c)"],
        ["$x[(a)<(b)]", "[(a)", "(a)", "<(b)"],
        ["$x[a(b)>(c)]", "[a(b)", "(b)", ">(c)"],
        ["$x[(r)<1-3><(c)]", "[(r)<1-3>", "(r)", "<(c)"],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("array_subscript"), [prefix], source);
        assert.deepEqual(values("subscript_group"), [group], source);
        assert.deepEqual(
          values("process_substitution"),
          [substitution],
          source,
        );
        assert.deepEqual(
          nodes.filter((n) => n.field === "argument").map((n) => n.text),
          [word, "NEXT"],
          source,
        );
      }
      for (const source of [
        "print $x[a(b)<c] NEXT\n",
        "print $x[a(b)<(c) NEXT\n",
        "print $x[a(b)<\\\n(c)] NEXT\n",
        "print $x[(a)>\\\n(b)] NEXT\n",
        "print $x[(a)<(b] NEXT\n",
      ])
        assert.ok(parse(source).hasError, source);
    });

    test("quoted, braced and arithmetic subscripts keep the angle bracket after a group", () => {
      for (const source of [
        'print "$x[a(b)<(c)]"\n',
        `print \${x[a(b)<(c)]}\n`,
        "print $[$x[a(b)<(c)]]\n",
      ]) {
        const output = valid(source);
        assert.doesNotMatch(output, /process_substitution|io_file/, source);
        assert.deepEqual(
          sourceNodes(output, source)
            .filter((n) => n.type === "array_subscript")
            .map((n) => n.text),
          ["[a(b)<(c)]"],
          source,
        );
      }
    });

    test("subscript lookahead reads reserved words as case selectors", () => {
      for (const [body, selectors] of [
        ["case in in a) :;; esac", ["in"]],
        ["case if in a) :;; esac", ["if"]],
        ["case [[ in a) :;; esac", ["[["]],
        ["case esac { if) case for in a) :;; esac;; }", ["esac", "for"]],
      ]) {
        const command = `$(${body})`;
        const source = `print $x[${command}] NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("array_subscript"), [`[${command}]`], source);
        assert.deepEqual(values("command_substitution"), [command], source);
        assert.deepEqual(
          nodes.filter((n) => n.field === "word").map((n) => n.text),
          selectors,
          source,
        );
        assert.deepEqual(values("in_keyword"), ["in"], source);
      }
    });

    test("subscripts leave quoted delimiters and case patterns inside command substitutions", () => {
      for (const [body, type, expected] of [
        ['print ")"', "double_quote_text", ")"],
        ['print "("', "double_quote_text", "("],
        ['print "]"', "double_quote_text", "]"],
        ["case in in a) :;; esac", "pattern_list", "a)"],
      ]) {
        const command = `$(${body})`;
        const backquote = `\`${body}\``;
        for (const [word, kind, substitution] of [
          [`\${x[${command}]}`, "command_substitution", command],
          [`\${x[${backquote}]}`, "backquote_substitution", backquote],
          [`$x[${backquote}]`, "backquote_substitution", backquote],
        ]) {
          const source = `print ${word} NEXT\n`;
          const nodes = sourceNodes(valid(source), source);
          const values = (name) =>
            nodes.filter((n) => n.type === name).map((n) => n.text);
          assert.deepEqual(
            values("array_subscript"),
            [`[${substitution}]`],
            source,
          );
          assert.deepEqual(values(kind), [substitution], source);
          assert.deepEqual(values(type), [expected], source);
        }
      }
      for (const source of [
        `print \${x[$(print ")")}\n`,
        `print \${x[$(print ")")]\n`,
        'print $x[`print "]"`\n',
      ])
        assert.ok(parse(source).hasError, source);
    });

    test("subscript parentheses must pair across quoted text but not across nested substitutions", () => {
      for (const word of [
        '"$x[)]"',
        `\${y:-$x[a)b]}`,
        "$x[a')'b]",
        '$x[a"("b]',
        '$x[(a"b)c")]',
        '$x[(r)a")"b]',
        '$x[(re)a")"b]',
        '"$x[a)""]"',
        '"$x[a"")b]"',
        '"$x[a("b"c]"',
        '"$x[a"()"b]"',
        '$x[a($(print ")")b]',
      ]) {
        assert.ok(parse(`print ${word};\n`).hasError, word);
      }
      for (const word of [
        '"$x[c\\)d]"',
        "$x[a'\\)'b]",
        '$x[a"\\)"b]',
        "$x[a'('b')'c]",
        '$x[a$(print ")")b]',
        `$x[a\${y:-")"}b]`,
        '"$x[a("b")c]"',
        '"$x[a"("b)c]"',
        `\${y:-"$x[a"()"b]"}`,
      ]) {
        valid(`print ${word};\n`);
      }
    });

    test("a quoted parenthesis closes the subscript group without closing the surrounding word group", () => {
      for (const [word, group, text] of [
        ['$x[(a"b)c"]', "parenthesized_arithmetic_candidate_source", '(a"b)c"'],
        ['$x[a(b")"c]', "arithmetic_candidate_function_source", 'a(b")"'],
        ['$x[(r)a(b")"c]', "pattern_candidate_group_source", '(b")"'],
        ['$x[(re)a(b")"c]', "subscript_group", '(b")"'],
      ]) {
        const source = `print ${word} NEXT) LAST;\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(({ field }) => field === "argument")
            .map(({ text }) => text),
          [`${word} NEXT)`, "LAST"],
          source,
        );
        assert.equal(
          nodes.find(({ type }) => type === group)?.text,
          text,
          source,
        );
        assert.equal(
          nodes.find(({ type }) => type === "array_subscript")?.text,
          word.slice(2),
          source,
        );
      }
      const braced = `\${x[(a"b)c"]}`;
      const operand = `\${y:-$x[a"("b)c]}`;
      const source = `print ${braced} ${operand} NEXT;\n`;
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter(
            ({ type, field }) =>
              field === "argument" ||
              type === "double_quoted" ||
              type === "subscript_text",
          )
          .map(({ text }) => text),
        [braced, '"b)c"', operand, '"("', ")", "NEXT"],
      );
    });

    test("parameter references omit subscript source only when the brackets are empty", () => {
      for (const [prefix, suffix] of [
        ["$x", ""],
        [`\${x`, "}"],
        ['"$x', '"'],
        [`"\${x`, '}"'],
        ["$[ $x", " ]"],
        [`$[ \${x`, "} ]"],
        ["$(( $x", " ))"],
      ]) {
        for (const [subscript, expected] of [
          ["[]", []],
          ["[$k]", ["$k"]],
        ]) {
          const source = `print ${prefix}${subscript}${suffix}\n`;
          const nodes = sourceNodes(valid(source), source);
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "array_subscript")
              .map(({ text }) => text),
            [subscript],
            source,
          );
          assert.deepEqual(
            nodes
              .filter(
                ({ type, field }) =>
                  type === "subscript_source" && field === "source",
              )
              .map(({ text }) => text),
            expected,
            source,
          );
        }
      }
    });

    test("nested brackets in an unbraced subscript require a separate outer closer", () => {
      for (const subscript of [
        "[foo[bar]]",
        "[[:alpha:]]",
        "[(r)[[:alpha:]]]",
      ]) {
        const source = `print $x${subscript}`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(
          nodes.find(({ type }) => type === "array_subscript")?.text,
          subscript,
        );
        if (subscript.startsWith("[(r)"))
          assert.ok(
            nodes.some(
              ({ type }) => type === "pattern_candidate_character_class",
            ),
          );
        assert.ok(parse(source.slice(0, -1)).hasError, source);
      }
    });

    test("empty parentheses in an unbraced subscript end the word only outside a braced parameter", () => {
      for (const source of [
        `print \${y:-$x[f()]}\n`,
        `print \${y[$x[f()]]}\n`,
        `print \${y:+(a|$x[f()])}\n`,
        `print $z[\${y:+$x[f()]}]\n`,
        `print \${y/$x[f()]/b}\n`,
      ])
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(
              ({ type }) => type === "arithmetic_candidate_function_source",
            )
            .map(({ text }) => text),
          ["f()"],
          source,
        );
      for (const source of [
        "print $x[f()]\n",
        "z=$y[f()]\n",
        `print \${y:-$(print $x[f()])}\n`,
      ])
        assert.ok(parse(source).hasError, source);
    });

    test("an expansion after a nested bracket does not let its closer end the outer unbraced subscript", () => {
      for (const source of [
        'print "$x[x[$i]"\n',
        'print "$x[a[$i]b[$j]"\n',
        `print \${y:-$x[x[$i]}\n`,
      ])
        assert.ok(parse(source).hasError, source);
      for (const [source, subscript] of [
        ['print "$x[x[$i]]"\n', "[x[$i]]"],
        ['print "$x[x[$i]""]"\n', "[x[$i]"],
      ])
        assert.equal(
          sourceNodes(valid(source), source).find(
            ({ type }) => type === "array_subscript",
          )?.text,
          subscript,
          source,
        );
    });

    test("assignment subscript requirements do not apply to command arguments", () => {
      for (const word of ["x[]=v", "x[(]=v", "x[\\\n]+=v", "x[(a[1]]+=v"]) {
        for (const prefix of ["", "typeset "]) {
          const source = `${prefix}${word}\n`;
          assert.ok(parse(source).hasError, source);
        }
        assert.doesNotMatch(valid(`print ${word}\n`), /assignment_word/);
      }
      for (const subscript of [
        "[(a[1]=1)]",
        "[(r)(a|b)]",
        "[\\(]",
        "[$(print ']=')]",
      ]) {
        const source = `x${subscript}=v\n`;
        assert.equal(
          sourceNodes(valid(source), source).find(
            ({ field }) => field === "subscript",
          )?.text,
          subscript,
        );
      }
    });

    test("scalar assignments without a name cannot become command names or arguments", () => {
      for (const prefix of ["", "typeset "]) {
        for (const assignment of ["+=a", "[a]=b", "[a]+=b", "+="]) {
          const source = `${prefix}${assignment}\n`;
          const { hasError, output } = parse(source);
          assert.ok(hasError, source);
          assert.doesNotMatch(output, /\bword\b/, source);
        }
      }
    });

    test("array assignments require a name in assignment and declaration positions", () => {
      for (const head of [
        "+=",
        "[a]=",
        "[a]+=",
        "typeset +=",
        "typeset [a]=",
      ]) {
        assert.ok(parse(`${head}(`).hasError, head);
        const source = `${head}(one; two)\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        const nodes = sourceNodes(result.output, source);
        assert.equal(
          nodes.find(({ type }) => type === "array_assignment")?.text,
          "(one; two)",
          source,
        );
        assert.deepEqual(
          nodes.filter(({ type }) => type === "word").map(({ text }) => text),
          ["one", "two", "print", "AFTER"],
          source,
        );
      }
    });

    test("ordinary arguments allow assignment-like words without a name", () => {
      const output = valid(": +=a [a]=b [a]+=b +=(v) [a]=(v) =(print v)\n");
      assert.doesNotMatch(output, /assignment_word/);
      assert.match(output, /process_substitution/);
    });

    test("parentheses following an unquoted process ID retain their shell syntax", () => {
      for (const [prefix, parentheses] of [
        ["$$", "(case x in x) :;; esac)"],
        ["$#$", "()"],
        ["$^#$", "((1+2))"],
      ]) {
        const source = `print ${prefix}${parentheses}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(
          nodes.find(({ type }) => type === "parameter_expansion")?.text,
          prefix,
        );
        assert.equal(
          nodes.find(({ type }) => type === "parenthesized_command_source")
            ?.text,
          parentheses,
        );
        assert.ok(!nodes.some(({ type }) => type === "command_substitution"));
        assert.ok(parse(`print ${prefix}(|)\n`).hasError);
      }
      for (const source of ['print "$$(|)"\n', "cat <<E\n$$(|)\nE\n"])
        assert.doesNotMatch(
          valid(source),
          /parenthesized_command_source|command_substitution/,
        );
      assert.match(valid("print $+$(print x)\n"), /command_substitution/);
    });

    test("lookahead respects the source following a process ID in each quoting context", () => {
      for (const [source, expectedType, expectedText] of [
        ['print $a["$${"z]', "array_subscript", '["$${"z]'],
        ["print $(($${x)}))", "braced_word_source", "{x)}"],
        ["[[ x =~ [$${a b}] ]]", "bracket_expression", "[$${a b}]"],
        ["[[ x =~ [$$'a\\' b'] ]]", "bracket_expression", "[$$'a\\' b']"],
        [`print $x:s#$#\${y}#z#`, "parameter_modifier", `:s#$#\${y}#`],
        ["print $x:s/$${a/b}/z/", "parameter_modifier", ":s/$${a/b}/"],
        ["cat <<E\n$${ $#$'\nE\n", "here_document_text", "'\n"],
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.ok(
          nodes.some(
            ({ type, text }) => type === expectedType && text === expectedText,
          ),
          source,
        );
      }
    });

    test("a braced existence prefix requires a directly following name or positional parameter", () => {
      for (const body of [
        "+",
        "+#",
        "+?",
        "+*",
        "++x",
        "+^x",
        "+=x",
        "+#x",
        "+:-w",
        "+''x",
        `+\${x}`,
        "(f)+",
        "^+",
      ]) {
        assert.equal(parse(`print \${${body}}\n`).hasError, true, body);
        assert.equal(parse(`print "\${${body}}"\n`).hasError, true, body);
      }
      for (const { body, operators } of [
        { body: "+x", operators: 1 },
        { body: "+1", operators: 1 },
        { body: "+_", operators: 1 },
        { body: "^+x", operators: 2 },
        { body: "=+x", operators: 2 },
        { body: "(f)+x", operators: 1 },
        { body: "''+x", operators: 1 },
        { body: "+x[1]", operators: 1 },
        { body: "+x:-w", operators: 1 },
        { body: "^", operators: 1 },
        { body: "~~", operators: 1 },
      ]) {
        const output = valid(`print \${${body}}\n`);
        assert.equal(
          (output.match(/parameter_prefix_operator/g) ?? []).length,
          operators,
          body,
        );
      }
    });

    for (const source of [
      'print "$x:s/a/b"\n',
      'print "$x:s/a/b c"\n',
      'print "$x:s/a/(b"\n',
      "print \"$x:s/a/'$i'\"\n",
      "print $x:F(1 + 0)h\n",
      `print \${x:ffh} \${x:fF:2:h}\n`,
    ]) {
      test(`modifier source preserves its surrounding boundary in ${JSON.stringify(source)}`, () => {
        assert.match(valid(source), /parameter_modifier/);
      });
    }

    test("substitution modifiers keep interrupted reference text within each operand", () => {
      // A null list marks operands that hold more than one text node.
      for (const [expansion, tail, pattern, replacement, nested] of [
        ["$v:s/$a[/]/", "x/", "$a[", "]", []],
        ["$v:s/$0[/]/", "x/", "$0[", "]", []],
        ["$v:s/p/$#00[1", "", "p", "$#00[1", []],
        ["$v:s/$a:s!/!x!/", "x/", "$a:s!", "!x!", []],
        ["$v:s/p/$a[/", "]/", "p", "$a[", []],
        [`\${v:s/$a[/]/}`, "", "$a[", "]", []],
        ["$v:s/p/$a[1", "", "p", "$a[1", []],
        ["$v:s]$a[1]x]", "", "$a[1", "x", []],
        ["$v:s[$a[x[", "", "$a", "x", []],
        ["$v:sx$axBx", "", "$a", "B", []],
        ["$v:sa$#aRa", "", "$#", "R", []],
        ["$v:sa$+aRa", "", "$+", "R", []],
        ["$v:s/$a[1$b[2$c[/R/", "", "$a[1$b[2$c[", "R", []],
        ["$v:s/$a[1$b[2$c[3]/R/", "", "$a[1$b[2$c[3]", "R", null],
        ["$v:s/$a[1]:s!/x/", "", "$a[1]:s!", "x", null],
        ["$v:s/$a:s!p!$b[/]/", "x/", "$a:s!p!$b[", "]", null],
        ["$v:s/$a:s!p!r!/x/", "", "$a:s!p!r!", "x", null],
        ['$v:s/$a["\\/"]/x/', "", '$a["\\/"]', "x", null],
        [`\${v:s|"\${x/a/b}"|y|}`, "", `"\${x/a/b}"`, "y", null],
        [`$v:s/\${x:-a\\/b}/y/`, "", `\${x:-a\\/b}`, "y", []],
        ["$v:s/p/$a[1]/", "", "p", "$a[1]", ["$a[1]"]],
      ]) {
        const source = `print ${expansion}${tail}\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const fields = nodes.filter(
          ({ field }) => field === "pattern" || field === "replacement",
        );
        const operands = fields.filter(
          ({ depth }) => depth === fields[0].depth,
        );
        assert.deepEqual(
          operands.map(({ text }) => text),
          [pattern, replacement],
          source,
        );
        assert.deepEqual(
          nodes
            .filter(({ type }) => type === "parameter_expansion")
            .map(({ text }) => text),
          [expansion, ...(nested ?? [])],
          source,
        );
        if (nested && !nested.length) {
          for (const operand of operands) {
            const child = nodes[nodes.indexOf(operand) + 1];
            const type =
              operand.type === "parameter_word"
                ? "literal"
                : "parameter_modifier_text";
            assert.deepEqual(
              [child.type, child.text],
              [type, operand.text],
              source,
            );
          }
        }
        assert.equal(
          nodes.filter(({ type }) => type === "simple_command").at(-1).text,
          "print AFTER",
        );
        if (tail)
          assert.ok(
            nodes.some(({ type, text }) => type === "literal" && text === tail),
          );
      }
    });

    test("modifier separators cut quoted and braced source while the whole shell word stays intact", () => {
      for (const [word, pattern, replacement, tail] of [
        ["$x:s/$$'a/b'/Z/", "$$'a", "b'", "Z/"],
        ["$x:s/$${a/b c}/Z/", "$${a", "b c}", "Z/"],
        [`$x:s/"\${x/a/b}"/y/`, `"\${x`, "a", 'b}"/y/'],
        [`$x:s/a/\${x:-b/c d}/`, "a", `\${x:-b`, "c d}/"],
        [`\${x:gs/\${x:-\${x/a}}}`, `\${x:-\${x`, "a}}", ""],
        [`\${x:s/"\${x:-a'b/c}"}`, `"\${x:-a'b`, 'c}"', ""],
        [`$x:s/$#\${a/b/c d}/Z/`, "$#${a", "b", "c d}/Z/"],
        ["$x:s/'a// c'/Z/", "'a", "", " c'/Z/"],
        ['$x:s/a/"b/$r c"/', "a", '"b', '$r c"/'],
        ["$x:s:$'a:b':Z:", "$'a", "b'", "Z:"],
        ["$x:s1$'a\\x21b'1Z1", "$'a\\x2", "b'", "Z1"],
        ['$x:sX"$aXq"XZX', '"$a', 'q"', "ZX"],
        ["$x:s-$$'a-b'-Z-", "$$'a-b'", "Z", ""],
        ["$x:s/$$'a\\/b'/Z/", "$$'a\\/b'", "Z", ""],
        ["$x:s/$$'a\\\\/b'/Z/", "$$'a\\\\", "b'", "Z/"],
        ["$x:s/$$'a/\\\nb'/Z/", "$$'a", "\\\nb'", "Z/"],
        ["$x:s/$${$${'a/b'}}/Z/", "$${$${'a", "b'}}", "Z/"],
        ["$x:s/$${{a/b,c}}/Z/", "$${{a", "b,c}}", "Z/"],
        ["$x:s/(aa'foo/bar'ba)/Z/", "(aa'foo", "bar'ba)", "Z/"],
        ['$x:s/$a["/"]/x/', '$a["', '"]', "x/"],
        ['$x:s/"a/$(pwd)"/Z/', '"a', '$(pwd)"', "Z/"],
        [`$x:s/a\${y[1/2]}d/`, "a${y[1", "2]}d", ""],
        ['$x:s/a["b/c"]d/', 'a["b', 'c"]d', ""],
        ['$x:s/a[\0"b/c"]d/', 'a[\0"b', 'c"]d', ""],
        ["$x:s/a[$(b/c)]d/", "a[$(b/c)", "]d", ""],
        [`\${x:s/a[\${b/c}]d/}`, "a[${b", "c}]d", ""],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "word" && n.field === "argument")
            .map((n) => n.text),
          [word, "NEXT"],
          source,
        );
        const expansion = nodes.find((n) => n.type === "parameter_expansion");
        assert.equal(
          expansion?.text,
          word.slice(0, word.length - tail.length),
          source,
        );
        assert.equal(
          nodes.find((n) => n.field === "pattern")?.text,
          pattern,
          source,
        );
        assert.equal(
          nodes.find((n) => n.field === "replacement")?.text,
          replacement || undefined,
          source,
        );
        if (replacement.includes("$(pwd)"))
          assert.ok(
            nodes.some(
              (n) => n.type === "command_substitution" && n.text === "$(pwd)",
            ),
          );
      }
      for (const word of [
        "$x:s/'a/b/",
        "$x:s/$${a/b c/",
        "$x:s/$$'a/b\\'",
        `\${x:s/'a/b'/Z/}`,
        `\${x:s/a/\${x:-b/c}/}`,
      ])
        assert.ok(parse(`print ${word}`).hasError, word);
    });

    test("a quote left open by the last modifier separator cannot close outside a braced parameter", () => {
      for (const source of [
        `print \${x:gs/"a/b/}"\n`,
        `print \${x:s/'a/b/}'\n`,
        `print \${x:s/$'a/b/}'\n`,
        `(( \${x:gs/"a/b/} ))\n`,
      ])
        assert.equal(parse(source).hasError, true, source);
      for (const { source, quotes } of [
        { source: `print \${x:s/"a/b"/}\n`, quotes: ['"a', 'b"'] },
        { source: 'print $x:s/"a/b/ c"\n', quotes: ['"a', "b", ' c"'] },
      ])
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) => type === "double_quoted")
            .map(({ text }) => text),
          quotes,
          source,
        );
    });

    test("quote delimiters preserve modifier fields, shell quoting and the next argument", () => {
      for (const [word, pattern, replacement, quoted] of [
        ['$x:s"a"b""', "a", "b", ["a", '"']],
        ['$x:s"a b"r" tail $v"', "a b", "r", ["a b", ' tail $v"']],
        ["$x:s'$(print a |)'b", "$(print a |)", "b", ["$(print a |)"]],
        ["$x:s'a\\'b'c'", "a\\'b", "c", ["a\\'", "c"]],
        [`\${x:s"a\\"b"c}`, 'a\\"b', "c", ['a\\"b']],
        ['"$x:s"a"b c"', "a", "b c", ['"$x:s"a"b c"']],
        [`"\${x:s"a b"r}"`, "a b", "r", [`"\${x:s"a b"r}"`, "a b"]],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes.filter((n) => n.field === "argument").map((n) => n.text),
          [word, "NEXT"],
          source,
        );
        assert.equal(nodes.find((n) => n.field === "pattern")?.text, pattern);
        assert.equal(
          nodes.find((n) => n.field === "replacement")?.text,
          replacement,
        );
        assert.deepEqual(
          nodes
            .filter((n) => ["single_quoted", "double_quoted"].includes(n.type))
            .map((n) => n.text),
          quoted,
          source,
        );
      }
      for (const word of [
        '$x:s"a"b"',
        "$x:s'a'b'",
        "$x:s'a\\'b",
        '"$x:s"a b"r"',
        '$x:s"$(print a |)"r',
      ])
        assert.ok(parse(`print ${word}`).hasError, word);
    });

    test("a closing modifier separator can also begin the next quoted modifier", () => {
      for (const [word, modifiers] of [
        ['$x:s"a"b":h"', [':s"a"b"', ":h"]],
        ['"$x:s"a"b":h', [':s"a"b"', ":h"]],
        ["$x:s'a'b':s'b'c'Z\\\nr", [":s'a'b'", ":s'b'c'"]],
        [`$x:s'a'b':s"b"c"'`, [":s'a'b'", ':s"b"c"']],
        ["$x:s`a`b`:s`b`c`", [":s`a`b`", ":s`b`c`"]],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "parameter_modifier")
            .map((n) => n.text),
          modifiers,
          source,
        );
        assert.equal(
          nodes.some((n) => n.type === "line_continuation"),
          word.includes("\\\n"),
          source,
        );
      }
    });

    test("a quote spanning successive modifiers resumes in their operands and the word suffix", () => {
      for (const [word, modifiers, fragments] of [
        [
          `\${x:s/"a/b/:s/b/c"}`,
          [':s/"a/b/', ':s/b/c"'],
          ['"a', "b", "b", 'c"'],
        ],
        [
          `\${x:s/a/'b/:u:s#B#c'}`,
          [":s/a/'b/", ":u", ":s#B#c'"],
          ["'b", "B", "c'"],
        ],
        ['$x:s/"a/b/:uc"', [':s/"a/b/', ":u"], ['"a', "b", 'c"']],
        ["$x:s/$'a/b/:uc'", [":s/$'a/b/", ":u"], ["$'a", "b", "c'"]],
        ["$x:s/'a/b/:W: :uc'", [":s/'a/b/", ":W: :u"], ["'a", "b", " ", "c'"]],
        [
          `$x:s/"a/b/:W:\${v}:uc"`,
          [':s/"a/b/', `:W:\${v}:u`],
          ['"a', "b", `\${v}`, 'c"'],
        ],
        [`$x:s/"\${a/b/:uc}"`, [':s/"${a/b/', ":u"], ['"${a', "b", 'c}"']],
        ['$x:s/"a/b/:zc"', [':s/"a/b/'], ['"a', "b", ':zc"']],
        ['$x:s/"a/:uc"', [':s/"a/:uc"'], ['"a', ':uc"']],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "parameter_modifier")
            .map((n) => n.text),
          modifiers,
          source,
        );
        assert.deepEqual(
          nodes
            .filter((n) =>
              [
                "single_quoted",
                "double_quoted",
                "dollar_single_quoted",
              ].includes(n.type),
            )
            .map((n) => n.text),
          fragments,
          source,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "word" && n.field === "argument")
            .map((n) => n.text),
          [word, "NEXT"],
          source,
        );
      }
    });

    test("control arguments keep their delimiters, nested source, and following modifier in the same word", () => {
      for (const [word, argument, modifier, tail] of [
        ['"$x:F"$(print 2)"h"tail', '"$(print 2)"', ':F"$(print 2)"h', "tail"],
        ["[$x:F]2]h:u]", "]2]", ":F]2]h", "]"],
        ["[$x:F[2]h]", "[2]", ":F[2]h", "]"],
        ["[$x:F]1+(1)]htail", "]1+(1)]", ":F]1+(1)]h", "tail"],
        ["(($x:F)2)htail", ")2)", ":F)2)h", "tail"],
        ["{{$x:F}2}htail", "}2}", ":F}2}h", "tail"],
        ["[$x:W:a]b:u]", ":a]b:", ":W:a]b:u", "]"],
        ['$x:F" 2 "htail', '" 2 "', ':F" 2 "h', "tail"],
        ["$x:W' $n 'utail", "' $n '", ":W' $n 'u", "tail"],
        ['"$x:W:zz"a"zz:u"tail', ':zz"a"zz:', ':W:zz"a"zz:u', "tail"],
        ['"$x:W:zz"a:utail', ':zz"a:', ':W:zz"a:u', "tail"],
        [`\${u:-$x:F)2)h)}`, ")2)", ":F)2)h", ")"],
        [`\${x/$x:W)b)u/tail}`, ")b)", ":W)b)u", "tail"],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("flag_argument"), [argument], source);
        assert.deepEqual(
          values("flag_argument_delimiter"),
          [argument[0], argument.at(-1)],
          source,
        );
        assert.equal(values("parameter_modifier")[0], modifier, source);
        assert.deepEqual(values("literal").slice(-2), [tail, "NEXT"], source);
        if (word.includes("$(print"))
          assert.deepEqual(
            values("command_substitution"),
            ["$(print 2)"],
            source,
          );
        if (word.includes("' $n '"))
          assert.deepEqual(values("variable_name"), ["x"], source);
      }
    });

    test("parameter controls keep their own names and only explicit repeat counts have arguments", () => {
      for (const [modifier, names, expectedArguments] of [
        ["ga", ["g", "a"], []],
        ["gs/a/A/", ["g", "s"], []],
        ["gFh", ["g", "F", "h"], []],
        ["Fh", ["F", "h"], []],
        ["F&", ["F", "&"], []],
        ["Fa", ["F", "a"], []],
        ["Fh2ht", ["F", "t"], ["h2h"]],
        ["Fg2gh", ["F", "h"], ["g2g"]],
        ["Ff2fh", ["F", "h"], ["f2f"]],
        ["gF:2:h", ["g", "F", "h"], [":2:"]],
      ]) {
        for (const word of [`\${x:${modifier}}`, `"$x:${modifier}"`]) {
          const source = `print ${word} NEXT\n`;
          const nodes = sourceNodes(valid(source), source);
          const values = (type) =>
            nodes.filter((n) => n.type === type).map((n) => n.text);
          assert.deepEqual(values("modifier_name"), names, source);
          assert.deepEqual(values("flag_argument"), expectedArguments, source);
          assert.deepEqual(
            values("parameter_modifier"),
            [`:${modifier}`],
            source,
          );
        }
      }
      for (const modifier of ["g", "F", "gZ", "FZ", "F:2:"]) {
        const source = `print \${x:${modifier}}\n`;
        assert.ok(parse(source).hasError, source);
      }
    });

    test("repeat controls localize fixed arithmetic errors and preserve the next word and command", () => {
      for (const [word, error] of [
        ["$x:F:1+:h", "1+"],
        ['$x:s/"a/b/:F:1+:hc"', "1+"],
        [`\${x:F:1 ^= 5:h}`, "1 ^= 5"],
        [`\${x:F:1 ^^=:h}`, "1 ^^="],
        [`\${x:F:n[1)] +:h}`, "n[1)] +"],
        [`\${x:F;2(3);h}`, "2(3)"],
        [`\${x:F;1?2;h}`, "1?2"],
        [`\${x:F;[16]f;h}`, "[16]f"],
        [`\${x:F;[#];h}`, "[#]"],
        ["/bin/zsh(:F:1+:h)", "1+"],
        ["/bin/zsh(:F:'1+':h)", "'1+'"],
        ["/bin/zsh(:F:1+\\:h)", "1+\\"],
        [`\${x:F;[2]1_0;h}`, "[2]1_0"],
        [`$x:F:\${n:h}:u`, "${n"],
        ["$x:F:$(print :h):u", "$(print "],
        ["$x:F\\;2\\h", ";2"],
        [`\${u:-$x:F)1+)h}`, "1+"],
        ["$x:F:$'2':h", "$'2'"],
        [`"\${x:F:$'2':h}"`, "$'2'"],
        [`\${x:F:1$:h}`, "1$"],
        ["$x:F:\\$n:h", "\\$n"],
        ['"$x:F:2\\`:h"', "2\\`"],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        const nodes = sourceNodes(result.output, source);
        assert.deepEqual(
          nodes.filter((n) => n.type === "ERROR").map((n) => n.text),
          [error],
          source,
        );
        assert.equal(
          nodes.find((n) => n.type === "flag_argument")?.text.slice(1, -1),
          error,
          source,
        );
        assert.equal(
          nodes.filter((n) => n.type === "modifier_name").at(-1)?.text,
          "h",
          source,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "literal")
            .slice(-3)
            .map((n) => n.text),
          ["NEXT", "print", "AFTER"],
          source,
        );
      }
      for (const word of [
        `\${x:F;1?2:3;h}`,
        `\${x:F:1 ^^= 5:h}`,
        `\${x:F:n ^^= 5:h}`,
        `\${x:F:n[:h}`,
        `\${x:F:n[(1]:h}`,
        `\${x:F:n[1)]:h}`,
        `\${x:F:n[1]:h}`,
        `\${x:F:n[(1)]:h}`,
        "$x:F:(n+1):h",
        "$x:F:$n:h",
        "$x:F:1/0:h",
        `\${x:F;n[key];h}`,
        `\${x:F;[16]0f;h}`,
        "$x:F:#1:h",
        "$x:F:##^]:h",
        "/bin/zsh(:F:'2':h)",
        "/bin/zsh(:F:1\\:h)",
        "/bin/zsh(:F:$'2':h)",
        `\${x:F:1+$:h}`,
        "$x:F:1+\\$:h",
        `\${x#$x:F:$'2':h}`,
        "$x:W:1+:h",
      ])
        valid(`print ${word}\n`);
      assert.ok(parse("print $x:F:1+:").hasError);
      assert.ok(parse("print $x:F:1+:z").hasError);
    });

    test("repeat controls leave an expression unchecked when Zsh evaluates another source", () => {
      for (const word of [
        "$x:F:1<(:):h",
        "/bin/zsh(:F:1<(:):h)",
        "/bin/zsh(:F:'1:':h)",
        "/bin/zsh(:F'1+'h)",
        "/bin/zsh(:F\\;1\\h)",
      ])
        valid(`print ${word} NEXT\nprint AFTER\n`);
    });

    test("a backslash control delimiter keeps the character it escapes as argument text", () => {
      for (const [word, text] of [
        ["$x:W\\;\\h", ";"],
        ["$x:F\\ 2\\h", " 2"],
        ["$x:W\\|a\\h", "|a"],
        ["$x:W\\'\\h", "'"],
        [`\${x:W\\"\\h}`, '"'],
        [`\${x:W\\}\\h}`, "}"],
        [`\${x:W\\\\\\h}`, "\\"],
        ['"$x:W\\;\\h"', ";"],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("flag_argument"), [`\\${text}\\`], source);
        assert.deepEqual(values("flag_argument_text"), [text], source);
        assert.equal(values("modifier_name").at(-1), "h", source);
        assert.deepEqual(
          values("literal").slice(-3),
          ["NEXT", "print", "AFTER"],
          source,
        );
      }
      for (const word of ['"$x:W\\$\\h"', "$x:W\\;\\ h"])
        assert.doesNotMatch(valid(`print ${word}\n`), /modifier_control/, word);
      assert.ok(parse(`print "\${x:W\\$\\h}"\n`).hasError);
    });

    test("a separator control argument keeps a subscript cut by its delimiter as text", () => {
      for (const [word, text, literals] of [
        [`\${x:W:$n[1:h}`, "$n[1", ["NEXT", "print", "AFTER"]],
        ["$x:W.$n[1.h", "$n[1", ["NEXT", "print", "AFTER"]],
        ['"$x:W.$#n[$m[1.h"', "$#n[$m[1", ["NEXT", "print", "AFTER"]],
        [`\${x:W:$n["a":h}`, '$n["a"', ["NEXT", "print", "AFTER"]],
        ["$x:W:$n[1:h]", "$n[1", ["]", "NEXT", "print", "AFTER"]],
        ["$x:W=$n[1=h]", "$n[1", ["]", "NEXT", "print", "AFTER"]],
        [`"\${x:W*$n[1*h}"`, "$n[1", ["NEXT", "print", "AFTER"]],
        [`\${x:W[$n[1]h}`, "$n[1", ["NEXT", "print", "AFTER"]],
        ["$x:W{$n[1}h", "$n[1", ["NEXT", "print", "AFTER"]],
        ["$x:W=$n[a\\=b=h", "$n[a\\=b", ["NEXT", "print", "AFTER"]],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("flag_argument_text"), [text], source);
        assert.deepEqual(values("array_subscript"), [], source);
        assert.equal(values("modifier_name").at(-1), "h", source);
        assert.deepEqual(
          values("literal").slice(-literals.length),
          literals,
          source,
        );
      }
      for (const [word, subscript] of [
        [`\${x:W:$n[1]:h}`, "[1]"],
        ['$x:W=$n["a=b"]=h', '["a=b"]'],
      ]) {
        const closed = `print ${word}\n`;
        assert.deepEqual(
          sourceNodes(valid(closed), closed)
            .filter((n) => n.type === "array_subscript")
            .map((n) => n.text),
          [subscript],
          closed,
        );
      }
      for (const word of [
        `\${x:F:$n[1:h}`,
        "$x:F:$n[1:2]:h",
        `\${x:F[$n[1]]h}`,
        '"$x:F=$n[1=h"',
      ])
        assert.ok(parse(`print ${word}\n`).hasError, word);
    });

    test("a quoting character is no delimiter of a glob qualifier modifier", () => {
      for (const [word, names, quoted] of [
        ["*(:s\\;a\\;b\\;)", ["s"], ["\\;", "\\;", "\\;"]],
        ["*(:F\\;1\\;h)", ["F"], ["\\;", "\\;"]],
        ["*(:W\\a\\)ba\\h)", ["W"], ["\\a", "\\)", "\\h"]],
        ['*(:F";"1";"h)', ["F"], ['";"', '";"']],
        ["*(:s';'a';'b';')", ["s"], ["';'", "';'", "';'"]],
        ["*(:s$'\\x3a'a:b:)", ["s"], ["$'\\x3a'"]],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (...types) =>
          nodes.filter((n) => types.includes(n.type)).map((n) => n.text);
        assert.deepEqual(values("modifier_name"), names, source);
        assert.deepEqual(
          values(
            "escaped_character",
            "double_quoted",
            "single_quoted",
            "dollar_single_quoted",
          ),
          quoted,
          source,
        );
        assert.deepEqual(
          values("modifier_separator", "flag_argument"),
          [],
          source,
        );
        assert.deepEqual(
          values("literal").slice(-3),
          ["NEXT", "print", "AFTER"],
          source,
        );
      }
    });

    test("a backslash control delimiter of a quoted source keeps the characters a backslash quotes there and closes at a quoted backslash", () => {
      for (const [word, children] of [
        ['"$x:W\\a\\"b\\h"', ["\\", "a", '\\"', "b", "\\"]],
        ['"$x:W\\a\\$b\\h"', ["\\", "a", "\\$", "b", "\\"]],
        ['"$x:W\\a\\\\h"', ["\\", "a", "\\\\"]],
        [`"\${x:W\\a\\}b\\h}"`, ["\\", "a", "\\}", "b", "\\"]],
        [`"\${x:W\\a\\\\h}"`, ["\\", "a", "\\\\"]],
        ["$(( $x:W\\a\\)b\\h ))", ["\\", "a", "\\)", "b", "\\"]],
        [`$(( \${x:W\\a\\)b\\h} ))`, ["\\", "a", "\\)", "b", "\\"]],
        ["$[ $x:W\\a\\]b\\h ]", ["\\", "a", "\\]", "b", "\\"]],
        ["$[ $x:W\\a\\\\h ]", ["\\", "a", "\\\\"]],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(
          nodes
            .filter((n) =>
              [
                "flag_argument_delimiter",
                "flag_argument_text",
                "escaped_character",
              ].includes(n.type),
            )
            .map((n) => n.text),
          children,
          source,
        );
        assert.equal(values("modifier_name").at(-1), "h", source);
        assert.deepEqual(
          values("literal").slice(-3),
          ["NEXT", "print", "AFTER"],
          source,
        );
      }
      const document = 'cat <<E\n$x:W\\a\\\\h $x:W\\a\\"b\\h\nE\nprint AFTER\n';
      assert.deepEqual(
        sourceNodes(valid(document), document)
          .filter((n) => n.type === "flag_argument")
          .map((n) => n.text),
        ["\\a\\\\"],
        document,
      );
      for (const word of [
        '"$x:W\\a\\\\)\\h"',
        '"$x:W\\a\\)b\\h"',
        '$(( $x:W\\a\\"b\\h ))',
        "$(( $x:W\\a\\]b\\h ))",
      ])
        assert.doesNotMatch(valid(`print ${word}\n`), /modifier_control/, word);
      for (const word of ['"$x:F\\2\\\\h"', `"\${x:F\\2\\\\h}"`]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        const nodes = sourceNodes(result.output, source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("ERROR"), ["2"], source);
        assert.deepEqual(values("flag_argument"), ["\\2\\\\"], source);
        assert.equal(values("modifier_name").at(-1), "h", source);
        assert.deepEqual(
          values("literal").slice(-3),
          ["NEXT", "print", "AFTER"],
          source,
        );
      }
    });

    test("an unbraced control argument owns the process substitution that zsh runs in it", () => {
      for (const [word, argument, texts, processes] of [
        ["$x:W(<(print 2))h", "(<(print 2))", [], ["<(print 2)"]],
        ["$x:W(a<(print 2)b)h", "(a<(print 2)b)", ["a", "b"], ["<(print 2)"]],
        ["$x:F(<(print 2))h", "(<(print 2))", [], ["<(print 2)"]],
        ['"$x:W"<(print 2)"h"', '"<(print 2)"', [], ["<(print 2)"]],
        ["$x:W`<(print 2`h", "`<(print 2`", ["<(print 2"], []],
        [`\${u:-$x:W.<(print .h).u}`, ".<(print .", ["<(print "], []],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("flag_argument"), [argument], source);
        assert.deepEqual(values("flag_argument_text"), texts, source);
        assert.equal(values("modifier_name").at(-1), "h", source);
        assert.deepEqual(values("process_substitution"), processes, source);
        assert.deepEqual(
          values("literal").slice(-3),
          ["NEXT", "print", "AFTER"],
          source,
        );
      }
    });

    test("a control delimiter inside shell source closes the argument at its first occurrence", () => {
      for (const [
        word,
        argument,
        fragment,
        tailType,
        tail,
        variables,
        names,
      ] of [
        [`$x:W:\${n:h}:u`, ":${n:", "${n", "literal", "}:u", ["x"], ["W", "h"]],
        [
          `$x:W:\${n:h$n}:u`,
          ":${n:",
          "${n",
          "literal",
          "}:u",
          ["x", "n"],
          ["W", "h"],
        ],
        [
          "$x:W:é$(print :h λ$n):u",
          ":é$(print :",
          "$(print ",
          "literal",
          " λ$n):u",
          ["x"],
          ["W", "h"],
        ],
        [
          "$x:W:$((1:h$n)):u",
          ":$((1:",
          "$((1",
          "literal",
          ")):u",
          ["x", "n"],
          ["W", "h"],
        ],
        [
          '$x:W:a"b:h:u $n"tail',
          ':a"b:',
          '"b',
          "double_quoted",
          ' $n"',
          ["x", "n"],
          ["W", "h", "u"],
        ],
        [
          "$x:W:a'b:h $n'c",
          ":a'b:",
          "'b",
          "single_quoted",
          " $n'",
          ["x"],
          ["W", "h"],
        ],
        [
          "$x:W:a$'b:h\\n end'c",
          ":a$'b:",
          "$'b",
          "single_quote_content",
          "\\n end",
          ["x"],
          ["W", "h"],
        ],
        [
          '$x:W:"$(print :h $n)"tail',
          ':"$(print :',
          '"$(print ',
          "double_quoted",
          ' $n)"',
          ["x"],
          ["W", "h"],
        ],
        [
          '$x:F:"2:h"tail',
          ':"2:',
          '"2',
          "double_quoted",
          '"',
          ["x"],
          ["F", "h"],
        ],
        [
          `\${u:-$x:W:\${n:h$n}:u}`,
          ":${n:",
          "${n",
          "literal",
          "}:u",
          ["u", "x", "n"],
          ["W", "h"],
        ],
        [
          `\${x#$x:W:$(print :h $n):u}`,
          ":$(print :",
          "$(print ",
          "literal",
          " $n):u",
          ["x", "x"],
          ["W", "h"],
        ],
        [
          `"\${u:-$x:W:a"b:h $n"t}"`,
          ':a"b:',
          '"b',
          "double_quoted",
          ' $n"',
          ["u", "x", "n"],
          ["W", "h"],
        ],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const values = (type) =>
          nodes.filter((n) => n.type === type).map((n) => n.text);
        assert.deepEqual(values("flag_argument"), [argument], source);
        assert.ok(values("flag_argument_text").includes(fragment), source);
        assert.deepEqual(values("modifier_name"), names, source);
        assert.deepEqual(values("variable_name"), variables, source);
        assert.ok(values(tailType).includes(tail), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "word" && n.field === "argument")
            .map((n) => n.text),
          [word, "NEXT", "AFTER"],
          source,
        );
      }
      for (const [word, error] of [
        [`\${x:W:\${n:h}:u}`, "}:u"],
        [`\${x:W:$(print :h):u}`, "):u"],
        [`\${x:W:<(print :h):u}`, "):u"],
        [`"\${x:W:\${n:h}:u}"`, "}:u"],
        ["$x:W:`print :h`:u", "`print "],
      ]) {
        const source = `print ${word} NEXT\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        const nodes = sourceNodes(result.output, source);
        assert.deepEqual(
          nodes.filter((n) => n.type === "ERROR").map((n) => n.text),
          [error],
          source,
        );
        assert.equal(
          nodes.filter((n) => n.type === "simple_command").at(-1)?.text,
          "print AFTER",
          source,
        );
      }
    });

    test("incomplete control prefixes keep the original word boundaries", () => {
      for (const words of [
        ['"$x:F"', "2", '"h"'],
        ["[$x:F]2]z"],
        ["{$x:F}2}h"],
        ["$x:F[", "2", "]h"],
        ["$x:F:1+"],
        [`"$x:W'a"b'u'`],
        [`$x:W:\${n:-x}:u`],
      ]) {
        const source = `print ${words.join(" ")}`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.field === "argument" && n.type === "word")
            .map((n) => n.text),
          words,
          source,
        );
        assert.ok(
          nodes.every((n) => n.type !== "parameter_modifier"),
          source,
        );
      }
      assert.ok(parse('print "$x:F"2"h').hasError);
    });

    test("backquote modifier delimiters pair in the original word and keep raw pattern text", () => {
      for (const pattern of ["a |", "$(print a |)", "a\\`b"]) {
        const source = `print $x:s\`${pattern}\`r NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(nodes.find((n) => n.field === "pattern")?.text, pattern);
        assert.ok(
          nodes.some(
            (n) => n.type === "parameter_modifier_text" && n.text === pattern,
          ),
        );
        assert.ok(nodes.every((n) => n.type !== "command_substitution"));
      }
      for (const word of ["$x:s`a`b`", "$x:s`a`b``", "$x:s`a`b`:s`b`c"])
        assert.ok(parse(`print ${word}`).hasError, word);
    });

    test("a backslash modifier delimiter distinguishes a dangling escape from a continued newline", () => {
      for (const pattern of ["a\\b", " ", "\\a", "\\\\ a", "a\\\nb"]) {
        const source = `print $x:s\\${pattern}\\`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(nodes.find((n) => n.field === "pattern")?.text, pattern);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "modifier_separator")
            .map((n) => n.text),
          ["\\", "\\"],
        );
        assert.ok(nodes.every((n) => n.field !== "replacement"));
      }
      const nested = "print `print $x:s\\\\a\\\\b\\\\` NEXT\n";
      const nodes = sourceNodes(valid(nested), nested);
      assert.equal(nodes.find((n) => n.field === "pattern")?.text, "a\\\\b");
      assert.deepEqual(
        nodes.filter((n) => n.type === "modifier_separator").map((n) => n.text),
        ["\\\\", "\\\\"],
      );
      for (const ending of ["\\a\\b", "\\a\\b\\\n", "\\a\\b\\\\", "\\\\\\\\"])
        assert.ok(parse(`print $x:s${ending}`).hasError, ending);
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

    test("a substitution modifier keeps the entire nested command in the operand where it starts", () => {
      for (const [word, pattern, replacement] of [
        ['$x:s/"$(print a/b)"', '"$(print a/b)', '"'],
        ['$x:s/abc/"$(print a/b)"/', "abc", '"$(print a/b)'],
        ['$x:gs!"$(print a/b)"!Z!', '"$(print a/b)"', "Z"],
        [`\${x:s|"$(print a/b)"|Z|}`, '"$(print a/b)"', "Z"],
        [`\${x:gs/$(print a/b)tail/:h}`, "$(print a/b)", "tail"],
        [`\${x:s/\${y:-$(print a/b)}}`, `\${y:-$(print a/b)`, "}"],
        [`\${x:s)$(print a/b)tail}`, "$(print a/b)", "tail"],
        [`\${x:s)a)$(print a/b):h}`, "a", "$(print a/b)"],
        [`"\${x:s)$(print a/b))y)}"`, "$(print a/b)", "y"],
      ]) {
        const source = `print ${word} tail\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(nodes.find((n) => n.field === "pattern")?.text, pattern);
        assert.equal(
          nodes.find((n) => n.field === "replacement")?.text,
          replacement,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "command_substitution")
            .map((n) => n.text),
          ["$(print a/b)"],
        );
        assert.ok(
          nodes.some((n) => n.field === "argument" && n.text === "a/b"),
        );
      }
      const malformed = 'print $x:s/"$(print a/b |)"/Z/ tail\n';
      const nodes = sourceNodes(parse(malformed).output, malformed);
      assert.ok(
        nodes.some((n) => n.type === "command_substitution" && n.recovery),
        malformed,
      );
    });

    test("a substitution modifier counts its delimiters inside a backquote substitution", () => {
      for (const [word, pattern, replacement, separators, backquote] of [
        [`\${x:s/\`print a/b\`}`, "`print a/b`", undefined, 1, "a/b"],
        [`\${x:s/"\`print a/b\`"}`, '"`print a/b`', '"', 1, "a/b"],
        ["$x:s/`print a/b`/c/", "`print a/b`", undefined, 2, "a/b"],
        [`"\${x:s*\`print a*b\`}"`, "`print a*b`", undefined, 1, "a*b"],
        [`\${x:s*\`print a*b\`*c*}`, "`print a*b`", "c", 3, "a*b"],
        // Zsh does not run a pair that stays whole in the pattern.
        [`\${x:s/\`print a\\/b\`/c/}`, "`print a\\/b`", "c", 3],
      ]) {
        const source = `print ${word} tail\n`;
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
        assert.equal(
          nodes.filter((n) => n.type === "modifier_separator").length,
          separators,
          source,
        );
        assert.deepEqual(
          nodes
            .filter((n) => n.type === "backquote_substitution")
            .map((n) => n.text),
          backquote ? [`\`print ${backquote}\``] : [],
          source,
        );
      }
      for (const word of [
        `\${x:s/\`print a/b\`/c/}`,
        `\${x:s/a/\`print a/b\`/}`,
        "$x:s/a/`print a/b`",
        `"\${x:s*\`print a*b\`*c*}"`,
      ])
        assert.ok(parse(`print ${word}\n`).hasError, word);
    });

    test("a braced modifier resumes replacement references after a command pipeline", () => {
      for (const [word, pattern, replacement] of [
        [`\${x:s/"$(print a/b | cat)&"/}`, '"$(print a/b | cat)', '&"'],
        [`\${x:s/"$(print a\\/b | cat)"/&/}`, '"$(print a\\/b | cat)"', "&"],
        [`\${x:s|$(print a/b | cat)|&|}`, "$(print a/b | cat)", "&"],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              ({ field }) => field === "pattern" || field === "replacement",
            )
            .map(({ text }) => text),
          [pattern, replacement],
          source,
        );
        assert.deepEqual(
          nodes
            .filter(({ type }) => type === "modifier_replacement_reference")
            .map(({ text }) => text),
          ["&"],
          source,
        );
        assert.deepEqual(
          nodes.filter(({ field }) => field === "name").map(({ text }) => text),
          ["print", "s", "print", "cat"],
          source,
        );
      }
    });

    test("division can separate modifier operands while remaining an arithmetic operator", () => {
      for (const [word, pattern, replacement, separators, text] of [
        [`\${x:s/"$((1/2))"}`, '"$((1/2))', '"', "/"],
        [`\${x:s/"$[1/2]"}`, '"$[1/2]', '"', "/"],
        [`\${x:gs/$[1/2]tail/:u}`, "$[1/2]", "tail", "//"],
        [`\${x:s/\${y:-$((1/2))}}`, `\${y:-$((1/2))`, "}", "/"],
        // Zsh does not evaluate an expansion that stays whole in the pattern.
        [`\${x:s|"$[1/2]"|y|}`, '"$[1/2]"', "y", "|||", true],
        [`\${x:s]a]$[1/2]:h}`, "a", "$[1/2]", "]]"],
        [`\${x:s)$((1/2)))y)}`, "$((1/2))", "y", ")))", true],
        [`"\${x:s)$((1/2))}"`, "$((1/2))", undefined, ")"],
        ['$x:s/"$((1/2))"', '"$((1/2))', '"', "/"],
        ['$x:s/"$[1/2]"', '"$[1/2]', '"', "/"],
        [`$x:gs/\${y:-$[1/2]}`, `\${y:-$[1/2]`, "}", "/"],
      ]) {
        const source = `print ${word} NEXT\n`;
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
        assert.equal(
          nodes
            .filter((n) => n.type === "modifier_separator")
            .map((n) => n.text)
            .join(""),
          separators,
          source,
        );
        assert.deepEqual(
          nodes
            .filter(
              (n) =>
                n.type === "arithmetic_binary_expression" ||
                n.type === "arithmetic_operator",
            )
            .map((n) => n.text),
          text ? [] : ["1/2", "/"],
          source,
        );
      }
    });

    test("unbraced modifiers keep word text after the last separator outside the parameter", () => {
      for (const [expansion, tail, replacement] of [
        ['$x:s/"$((1/2))"/', "y/", '"'],
        ['$x:gs/"$[1/2]"/', "y/", '"'],
        ['$x:gs/"$(print a/b)"/', "y/", '"'],
        ["$x:s/$(print a/b/c)", ":u", undefined],
        ["$x:s/$((1/2/3))", "tail/", undefined],
        ["$x:s/z/$[1/2]", ":u", "$[1/2]"],
        ["$x:s/z/$(print a/b)", ":s/a/b/", "$(print a/b)"],
        ["$x:s/$[1/2]tail/:u", "END", "tail"],
        ["$x:s/$((1\\/2))/y/", "END", "y"],
      ]) {
        const source = `print ${expansion}${tail} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        const parameter = nodes.find((n) => n.type === "parameter_expansion");
        assert.equal(parameter?.text, expansion, source);
        assert.equal(
          nodes.find((n) => n.field === "replacement")?.text,
          replacement,
          source,
        );
        assert.ok(
          nodes.some(
            (n) =>
              n.type === "literal" &&
              n.depth === parameter?.depth &&
              n.text === tail,
          ),
          source,
        );
      }
    });

    test("an unbraced modifier can leave and reenter an enclosing double quote within the same word", () => {
      for (const [word, pattern, replacement, tail] of [
        ['"$x:s/"$(print a/b)""', '"$(print a/b)', '"', ""],
        ['"$x:gs/"$[1/2]"/y/"', '"$[1/2]', '"', "y/"],
        ['"$x:s/"$((1/2))"tail/:u"', '"$((1/2))', '"tail', ""],
        ['"$x:s/"a" b/c"', '"a" b', "c", ""],
        ['"$x:s/a/b"tail/end', "a", 'b"tail', "end"],
      ]) {
        const source = `print ${word} NEXT\n`;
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
        if (tail)
          assert.ok(
            nodes.some(
              (n) =>
                (n.type === "double_quote_text" || n.type === "literal") &&
                n.text === tail,
            ),
            source,
          );
      }
      for (const word of ['"$x:s/"a b/c""', '"$x:s/"$[1/2]"', '"$x:s/abc" /'])
        assert.ok(parse(`print ${word}\n`).hasError, word);
    });

    test("case parentheses keep the opening parenthesis of an inner parameter in its source", () => {
      for (const [pattern, node, content] of [
        ["$${(}", "braced_word_source", "{(}"],
        [`\${x:-(}`, "parameter_word", "("],
        ["$${x}", "braced_word_source", "{x}"],
        ["$${'('}", "braced_word_source", "{'('}"],
      ]) {
        const source = `case x in (${pattern}) :;; esac\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.equal(
          nodes.find((n) => n.type === "pattern_list")?.text,
          `(${pattern})`,
        );
        assert.ok(nodes.some((n) => n.type === node && n.text === content));
      }
    });

    test("completing and reopening a modifier operand's inner suffix matches a fresh parse", () => {
      for (const [fragment, closer] of [
        ["$a[1", "]"],
        ["$a:s!p", "!"],
        ["$a[1$b[2$c[3]", "]"],
      ]) {
        const prefix = "print $v:s/";
        const tail = "/b/\nprint AFTER\n";
        const cut = prefix + fragment + tail;
        const complete = prefix + fragment + closer + tail;
        const byte = Buffer.byteLength(prefix + fragment);
        assert.equal(
          valid(cut, [{ byte, deleteBytes: 0, insert: closer }]),
          valid(complete),
        );
        assert.equal(
          valid(complete, [{ byte, deleteBytes: 1, insert: "" }]),
          valid(cut),
        );
      }
    });

    test("unrecognized modifier prefixes preserve surrounding words and commands", () => {
      const words = valid("print $x:f a b\n");
      assert.equal((words.match(/argument: word/g) ?? []).length, 3);
      assert.doesNotMatch(words, /parameter_modifier/);
      assert.equal(
        (valid("print $x:F:2|print marker\n").match(/simple_command/g) ?? [])
          .length,
        2,
      );
      for (const source of [
        "print $x:s a b\n",
        "print $x:s/abc|print marker\n",
      ])
        assert.equal(parse(source).hasError, true);
    });

    test("heredoc suffixes preserve implicit quoting without adding quote nodes", () => {
      const output = valid("cat <<E\n$a[1 + 0]\n$x:s/a b/c/\n$a['$i']\nE\n");
      assert.match(output, /arithmetic_candidate_number/);
      assert.match(output, /parameter_modifier_text `a b`/);
      assert.match(output, /parameter: variable_name `i`/);
      assert.doesNotMatch(output, /single_quoted/);
    });

    test("an unclosed word parenthesis preserves newlines until EOF", () => {
      const output = valid("print [(]\nprint after\n");
      assert.equal((output.match(/simple_command/g) ?? []).length, 1);
      assert.match(output, /0:7 +- +2:0 +pattern_group_source/);
      assert.doesNotMatch(output, /pattern_bracket_source|"\)"/);
    });

    test("backquote EOF ends incomplete patterns and filename prefixes at their physical boundary", () => {
      for (const { source, expected } of [
        {
          source: "print `print (a` (.)\n",
          expected: /0:13 +- +0:15 +pattern_group_source/,
        },
        {
          source: "print `print {a,b`\n",
          expected: /0:13 +- +0:17 +brace_expansion/,
        },
        {
          source: "print `print =cat`\n",
          expected: /0:13 +- +0:17 +equals_expansion/,
        },
        {
          source: "print `print ~`\n",
          expected: /0:13 +- +0:14 +tilde_expansion/,
        },
        {
          source: "print `print *(.)`\n",
          expected: /0:14 +- +0:17 +glob_qualifier/,
        },
      ]) {
        assert.match(valid(source), expected);
      }
    });

    for (const source of [
      "print [(a b)]\n",
      "print [a$(print -r -- ']')b]\n",
      "print [a$(print x # comment\\\n)b]\n",
      'print [a"$(print -r -- "]")"b]\n',
      `print [a\${:-"]"}b]\n`,
      "print [a$'\\x5d'b]\n",
      "print [a$[1+0]b]\n",
      "print [a`print ']'`b]\n",
      `print \${x#[a|b]}\n`,
      "case a in ([a|b]) print yes;; esac\n",
    ]) {
      test(`pattern brackets preserve protected source in ${JSON.stringify(source)}`, () => {
        assert.match(valid(source), /pattern_bracket_source/);
      });
    }

    test("the first unquoted bracket cannot close across a word parenthesis", () => {
      const output = valid("print [(a]b)]\n");
      assert.doesNotMatch(output, /pattern_bracket_source/);
      assert.match(output, /0:7 +- +0:12 +pattern_group_source/);
      assert.match(output, /literal `a\]b`/);
    });

    test("only a closing brace at a word ending acts as a command delimiter", () => {
      const output = valid("print }a a}}b\n{ print a}\n");
      assert.match(output, /literal `}a`/);
      assert.match(output, /literal `a}}b`/);
      assert.match(output, /brace_group/);
    });

    test("parameter delimiters end incomplete pattern source without adding a close", () => {
      const output = valid(`print \${x#(a;b} \${x/(a/b)/c}\n`);
      assert.equal((output.match(/parameter_expansion/g) ?? []).length, 2);
      assert.match(output, /literal `a;b`/);
      assert.doesNotMatch(output, /"\)"/);
    });

    for (const source of [
      "print ~[$name]/file\n",
      'print ~["a]b"]/file\n',
      "print ~[a[b]/file\n",
      "print ~[(a b)]/file\n",
      "print ~[a$(print key)]\n",
      "print ~[a$(print x # comment\\\n)b]\n",
      "print ~[]\n",
    ]) {
      test(`dynamic directory source retains its lexical name in ${JSON.stringify(source)}`, () => {
        const output = valid(source);
        assert.match(output, /dynamic_directory_name/);
        assert.doesNotMatch(
          output,
          /pattern_bracket_source|array_subscript|subscript_flags/,
        );
      });
    }

    test("a dynamic directory candidate does not join shell words or crossing groups", () => {
      const words = valid("print ~[a b]/file\n");
      assert.equal((words.match(/argument: word/g) ?? []).length, 2);
      assert.doesNotMatch(words, /dynamic_directory_name/);
      const crossing = valid("print ~[(a]b)]/file\n");
      assert.match(crossing, /pattern_group_source/);
      assert.doesNotMatch(crossing, /dynamic_directory_name/);
      valid("print ~[unclosed\n");
    });

    test("dynamic directory names inherit the enclosing parameter operand boundary", () => {
      for (const source of [
        `print \${x:-~[a b]}\n`,
        `print \${x:-~[a|b]}\n`,
        `print \${x:s/a/~[a b]/}\n`,
      ]) {
        const output = valid(source);
        assert.match(output, /dynamic_directory_name/);
        assert.match(output, /directory_name_text `a[ |]b`/);
      }
      const ended = valid(`print \${x:-~[a} b]\n`);
      assert.doesNotMatch(ended, /dynamic_directory_name/);
      assert.equal((ended.match(/argument: word/g) ?? []).length, 2);
    });

    test("filename prefix source respects parameter and modifier delimiters", () => {
      const output = valid(`print \${x:-=cat} \${x:s/a/=cat/} =cat:s/cat/x/\n`);
      assert.equal((output.match(/equals_expansion/g) ?? []).length, 3);
      assert.equal((output.match(/prefix: literal `=`/g) ?? []).length, 3);
      assert.match(output, /name: literal `cat:s\/cat\/x\/`/);
      assert.match(output, /modifier_separator `\/`/);
    });

    test("filename prefix spelling does not hide wildcard or brace source", () => {
      const output = valid("print ~+* =ca?t {~,=cat} {~,/x}\n");
      assert.match(output, /pattern_star_source/);
      assert.match(output, /pattern_question_source/);
      assert.equal((output.match(/brace_separator/g) ?? []).length, 2);
    });

    test("filename eligibility that depends on preceding values stays unresolved", () => {
      for (const source of ['x=a":"~+\n', "x=$prefix~+\n", "x=a\\:~+\n"]) {
        const output = valid(source);
        assert.doesNotMatch(output, /tilde_expansion/);
        assert.doesNotMatch(output, /extended_pattern/);
      }
    });

    for (const source of [
      "print ~[$name:s/a/b]\n",
      "a=([$name:s/a/b]=x)\n",
      "print [$name:s/a/b]\n",
      "print ($name:s/a/b c)\n",
      "print $name:s/a/(b\n",
      "print $name:s/a/{b\n",
    ]) {
      test(`a suffix candidate preserves its containing delimiter in ${JSON.stringify(source)}`, () => {
        assert.match(valid(source), /parameter_suffix_source/);
      });
    }

    test("an unbraced modifier inside another parameter does not become a braced modifier", () => {
      const output = valid(`print \${x:-$y:h3}\n`);
      assert.doesNotMatch(output, /modifier_count/);
      assert.match(output, /literal `3`/);
    });

    test("the first source bracket retains a partial subscript candidate without sharing a closer", () => {
      const output = valid("print ~[$a[1]]\n");
      assert.match(output, /0:7 +- +0:13 +dynamic_directory_name/);
      assert.match(output, /0:10 +- +0:12 +array_subscript/);
      assert.match(output, /0:13 +- +0:14 +literal `\]`/);
      assert.equal((output.match(/"\]"/g) ?? []).length, 1);
      for (const source of [
        "print ~[$a[1]\n",
        "a=([$x[1]=y)\n",
        "print ~[$a[$b[1]]\n",
      ])
        assert.match(valid(source), /parameter_suffix_source/);
    });

    test("explicit braced parameter subscripts keep their own complete brackets in names", () => {
      const output = valid(`print ~[\${a[1]}]\n`);
      assert.doesNotMatch(output, /parameter_suffix_source/);
      assert.match(output, /0:11 +- +0:14 +subscript: array_subscript/);
      assert.equal((output.match(/"\]"/g) ?? []).length, 2);
    });

    test("pattern brackets retain brace expansion before filename generation", () => {
      const output = valid("print [a{b,c}d]\n");
      assert.match(output, /pattern_bracket_source/);
      assert.match(output, /0:8 +- +0:13 +brace_expansion/);
      assert.match(output, /brace_separator `,`/);
      const crossing = valid("print [a{b],c}d]\n");
      assert.match(crossing, /brace_expansion/);
      assert.doesNotMatch(crossing, /pattern_bracket_source/);
    });

    test("pattern character classes preserve explicit expansions and quoting", () => {
      for (const source of [
        "print [[:$class:]]\n",
        `print \${x#[[:\${class}:]]}\n`,
        "print [[:$(print digit):]]\n",
        'print [[:"$(print digit)":]]\n',
        "print [[:{digit,alpha}:]]\n",
      ]) {
        const output = valid(source);
        assert.match(output, /pattern_character_class/);
        assert.match(output, /pattern_class_delimiter/);
      }
      const output = valid("print [[:$class:]]\n");
      assert.match(output, /0:9 +- +0:15 +parameter_expansion/);
      assert.doesNotMatch(output, /pattern_class_text/);
    });

    test("file process substitution starts only at an original command argument boundary", () => {
      for (const source of ["print =(:)\n", "x==(:)\n", "a=(=(:))\n"])
        assert.match(valid(source), /process_substitution/);
      for (const source of [
        "print pre=(if)\n",
        "x=pre=(if)\n",
        "x=a:=(if)\n",
        "print {=(if),x}\n",
        "print (x|=(if))\n",
        `print \${x:-<(if)}\n`,
        `print \${x:s/a/=(if)/}\n`,
      ])
        assert.doesNotMatch(valid(source), /process_substitution/);
    });

    test("keyed element values keep process substitution bodies in enclosing lookahead", () => {
      const list = "x=([k]==(case a in a) :;; esac) [j]+==(:;:))";
      for (const { source, host } of [
        { source: `(( $( ${list}\n) ))\n`, host: /arithmetic_command/ },
        {
          source: `print $x[$( ${list}\n)]\n`,
          host: /parameter_suffix_source/,
        },
        {
          source: `print $(( x[$( ${list}\n)] ))\n`,
          host: /arithmetic_array_reference/,
        },
        { source: `x[$( ${list}\n)]=1\n`, host: /subscript: array_subscript/ },
        { source: `x=([$( ${list}\n)]=1)\n`, host: /key: array_element_key/ },
        {
          source: `cat <<E\n$(( $( ${list}\n) ))\nE\n`,
          host: /arithmetic_expansion/,
        },
      ]) {
        const output = valid(source);
        assert.match(output, host, source);
        assert.doesNotMatch(output, /subshell/, source);
        assert.equal(output.match(/ process_substitution/g)?.length, 2, source);
        assert.match(output, /case_clause/, source);
      }
    });

    test("process substitution remains structural inside original bracket arguments", () => {
      for (const source of [
        "print [a<(:)]\n",
        "print ~[a<(:)]\n",
        "a=([a<(:)]=x)\n",
        "print ~[a<(case x in x) :;; esac)]\n",
      ]) {
        const output = valid(source);
        assert.match(output, /process_substitution/);
        assert.match(
          output,
          /pattern_bracket_source|dynamic_directory_name|array_element_key/,
        );
      }
      const parameter = valid(`print \${x:-~[a<(:)]}\n`);
      assert.match(parameter, /dynamic_directory_name/);
      assert.doesNotMatch(parameter, /process_substitution/);
      const source = "a=([a<1-3>]=x)\n";
      const numeric = valid(source);
      assert.doesNotMatch(
        numeric,
        /pattern_numeric_range_source|process_substitution/,
      );
      assert.equal(
        sourceNodes(numeric, source).find(
          ({ type }) => type === "array_key_source",
        )?.text,
        "a<1-3>",
      );
    });

    test("bare qualifiers retain their arguments and ordinary groups keep literal hashes", () => {
      const output = valid(
        "print (#ia2)foo (#c2,4)bar *(Lk-50am+5om[1,3]u0g[root]f70?+check)\n",
      );
      assert.equal((output.match(/pattern_flags_prefix/g) ?? []).length, 0);
      for (const argument of [
        "k-50",
        "m+5",
        "m",
        "1,3",
        "0",
        "root",
        "70?",
        "check",
      ])
        assert.ok(
          output.includes(`glob_argument_text \`${argument}\``),
          argument,
        );
      assert.doesNotMatch(output, /arithmetic_source|parameter_flags/);
      assert.match(valid("print *(W,X)\n"), /glob_qualifier_separator `,`/);
    });

    test("a bare qualifier requires the end of its word", () => {
      for (const [source, type] of [
        ["print *(.)<(:)", "pattern_group_source"],
        ["print *(.)}tail", "pattern_group_source"],
        ["v=*(.)}", "pattern_group_source"],
        ["{ print *(.)}", "glob_qualifier"],
        ["print *(.)>file", "glob_qualifier"],
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.ok(
          nodes.some((n) => n.type === type && n.text === "(.)"),
          source,
        );
      }
    });

    test("case item parentheses use the current command source before continuation removal", () => {
      const body = "case x in (\\\n) :;; esac";
      assert.match(valid(`print $(${body})`), /line_continuation/);
      for (const source of [`print \`${body}\``, `cat <<E\n$(${body})\nE\n`])
        assert.equal(parse(source).hasError, true, source);
    });

    test("case pattern groups keep nested substitutions and numeric ranges inside their word", () => {
      for (const [group, suffix] of [
        ["()", ""],
        ["()", "x"],
        ["(a)", "<(:)"],
        ["(a)", "}tail"],
        ["(a>(case x in x) :;; esac))", "tail"],
        ["([a<1-3>b])", "tail"],
      ]) {
        const command = `case x in ${group}${suffix}) :;; esac`;
        for (const source of [command, `v[$(${command})]=ok`]) {
          const nodes = sourceNodes(valid(source), source);
          assert.ok(
            nodes.some(
              (n) => n.type === "pattern_group_source" && n.text === group,
            ),
          );
          if (group.includes("<1-3>")) {
            assert.ok(
              nodes.some(
                (n) =>
                  n.type === "pattern_bracket_source" && n.text === "[a<1-3>b]",
              ),
            );
            assert.ok(
              nodes.some(
                (n) =>
                  n.type === "pattern_character_range_source" &&
                  n.text === "1-3",
              ),
            );
          }
        }
      }
    });

    test("a trailing escape inside backquotes cannot borrow the outer closing bracket", () => {
      const source = "print `print [a\\\\`]";
      const nodes = sourceNodes(valid(source), source);
      assert.ok(nodes.every((n) => n.type !== "pattern_bracket_source"));
      assert.ok(
        nodes.some((n) => n.type === "escaped_character" && n.text === "\\\\"),
      );
      assert.equal(nodes.at(-1).text, "]");
    });

    test("an unfinished construct inside backquotes cannot consume the closing backquote", () => {
      for (const source of [
        `print \`print \${x:s\`a\`b\`}\`\n`,
        `print \`print \${x:F\`1\`a}\`\n`,
        `print \`print \${(j:":)x}\`"}\`\n`,
        "print `print $((##\\\\`M-a))`\n",
        `print \`print \${x:-~\`[a]}\`\n`,
        `print \`print \${(*)x/a\`#/_}\`\n`,
        `print \`print \${x:-$'a\\\\\`'}\`\n`,
        "print `print a(b}`\n",
      ]) {
        assert.equal(parse(source).hasError, true, source);
      }
    });

    test("closing brackets after a backquote that ends nested subscripts end in an error", () => {
      for (const source of [
        `\`\${x[y[\\\`x\`]]}\n`,
        `\`\${x[y[z[\\\`x\`]]]}\n`,
        `\`\${x[y[(r)\\\`x\`]]}\n`,
      ]) {
        const result = parse(source);
        assert.equal(result.status, 1, source);
        assert.equal(result.hasError, true, source);
      }
    });

    test("an unbraced modifier prefix ending at a closing backquote stays word source", () => {
      const source = "print `print $x:F`1`a`\n";
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes
          .filter((n) => n.type === "backquote_substitution")
          .map((n) => n.text),
        ["`print $x:F`", "`a`"],
      );
      assert.ok(nodes.every((n) => n.type !== "parameter_modifier"));
    });

    test("glob code arguments preserve shell quoting without parsing evaluated code", () => {
      const quoted = valid("print *(e:'[[ -n $REPLY ]]':P:-f:)\n");
      assert.match(quoted, /single_quote_content `\[\[ -n \$REPLY \]\]`/);
      assert.doesNotMatch(quoted, /conditional_command|parameter_expansion/);
      const expanded = valid('print *(P:"$tag":)\n');
      assert.match(expanded, /glob_argument_source/);
      assert.match(expanded, /parameter: variable_name `tag`/);
      assert.match(valid("print *(P:$(print tag):)\n"), /glob_qualifier/);
    });

    test("glob modifiers own control arguments and counts", () => {
      const output = valid("print *.c(:s/c/$suffix/:h2) *(:F:2:s/a/b/)\n");
      assert.equal((output.match(/glob_modifier/g) ?? []).length, 3);
      assert.match(output, /argument: modifier_count `2`/);
      assert.match(output, /modifier_control/);
      assert.match(output, /parameter: variable_name `suffix`/);
    });

    test("glob modifier controls without a following name leave the rest to the qualifier", () => {
      for (const { source, texts } of [
        { source: "print *(:f-1)\n", texts: ["-1"] },
        { source: "print *(:f )\n", texts: [" "] },
        { source: "print *(:F:2:-)\n", texts: ["-"] },
        { source: "print *(:fw,.)\n", texts: [",."] },
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes.filter((n) => n.type === "glob_text").map((n) => n.text),
          texts,
          source,
        );
        assert.equal(
          nodes.filter((n) => n.type === "glob_modifier").length,
          1,
          source,
        );
      }
      const chained = "print *(:f:h)\n";
      assert.deepEqual(
        sourceNodes(valid(chained), chained)
          .filter((n) => n.type === "glob_modifier")
          .map((n) => n.text),
        [":f", ":h"],
      );
      assert.match(valid("print *(:f{u+w})\n"), /brace_expansion/);
      assert.equal(parse(`print \${x:f-1}\n`).hasError, true);
    });

    test("glob argument delimiters cannot replace enclosing shell boundaries", () => {
      const grouped = valid("print *(#qP:(a:b):)\n");
      assert.match(grouped, /pattern_group_source/);
      assert.equal((grouped.match(/glob_argument_delimiter/g) ?? []).length, 0);
      const incomplete = valid("print *(e:unclosed)\n");
      assert.equal(
        (incomplete.match(/glob_argument_delimiter/g) ?? []).length,
        1,
      );
      assert.doesNotMatch(incomplete, /MISSING|•/);
      const commands = valid("print *(#qP:one; print yes\n");
      assert.equal((commands.match(/simple_command/g) ?? []).length, 2);
      assert.doesNotMatch(commands, /"\)"/);
      assert.match(valid("print *(#qP:<(:))\n"), /process_substitution/);
      assert.match(valid("print *(e{'true'})\n"), /brace_expansion/);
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

    test("nested command words release open pattern groups at their shell separators", () => {
      for (const body of [
        "print ((a; print 1",
        "x=a(b}; print 1",
        "x=(a(b;c); print 1",
        "print (a>/dev/null; print 1",
        "print (a<1-2>|b<(print c)); print 1",
      ]) {
        const command = `$(${body})`;
        for (const [expression, owner] of [
          [`items[${command}]=ok`, "assignment_word"],
          [`$((0+${command}+1))`, "arithmetic_expansion"],
        ]) {
          const source = `${expression}\nprint AFTER\n`;
          const nodes = sourceNodes(valid(source), source);
          assert.ok(
            nodes.some(
              ({ type, text }) => type === owner && text === expression,
            ),
            source,
          );
          assert.ok(
            nodes.some(
              ({ type, text }) =>
                type === "command_substitution" && text === command,
            ),
            source,
          );
          assert.equal(nodes.at(-1).text, "AFTER");
        }
      }
    });

    test("leading-dot numbers stop before a second point or a base marker", () => {
      for (const [expression, numbers] of [
        [".5.25", [".5", ".25"]],
        [".5#1", [".5", "1"]],
        [".5_0e-2", [".5_0e-2"]],
      ]) {
        for (const [source, number] of [
          [`print $((${expression}))\n`, "arithmetic_number"],
          [`(( f(${expression}) ))\n`, "arithmetic_candidate_number"],
        ]) {
          assert.deepEqual(
            sourceNodes(valid(source), source)
              .filter(({ type }) => type === number)
              .map(({ text }) => text),
            numbers,
          );
        }
      }
    });

    test("arithmetic calls and array references require adjacent delimiters", () => {
      for (const [open, close, prefix] of [
        ["print $((", "))", "arithmetic"],
        ['print "${a[', ']}"', "arithmetic_candidate"],
        ["((f(", ")))", "arithmetic_candidate"],
      ]) {
        for (const [name, suffix, kind] of [
          ["sqrt", "(9)", "function_source"],
          ["a", "[2]", "array_reference"],
        ]) {
          for (const [separator, attached] of [
            ["", true],
            ["\\\n", true],
            [" ", false],
            ["\t", false],
            ["\n", false],
          ]) {
            const spelling = name + separator + suffix;
            const source = open + spelling + close;
            const nodes = sourceNodes(valid(source), source);
            assert.deepEqual(
              nodes
                .filter(
                  ({ type, text }) =>
                    type === `${prefix}_${kind}` && text.startsWith(name),
                )
                .map(({ text }) => text),
              attached ? [spelling] : [],
              source,
            );
            if (!attached) {
              assert.ok(
                nodes.some(
                  ({ type, text }) =>
                    type === `${prefix}_variable` && text === name,
                ),
                source,
              );
            }
          }
        }
      }
    });

    test("unclosed square arithmetic after a broken heredoc preserves the preceding command", () => {
      const source = "print BEFORE\ncat <<$[x[1]\n$[x[1]";
      const result = parse(source);
      assert.ok(result.hasError);
      const nodes = sourceNodes(result.output, source);
      assert.equal(nodes[0].type, "program");
      assert.ok(
        nodes.some(
          ({ type, text }) =>
            type === "simple_command" && text === "print BEFORE",
        ),
      );
      assert.ok(
        nodes
          .filter(({ type }) => type === "ERROR")
          .every(({ start }) => start >= source.indexOf("<<")),
      );
    });

    test("arithmetic character values retain complete control and numeric escape source", () => {
      const values = [
        "##\\M-\\C-x",
        "##\\MA",
        "##\\CA",
        "##^A",
        "##\\n",
        "##\\x41",
        "##\\101",
        "##\\u0041",
        "#\\a",
        "##^\\M-a",
        "##^\\C-a",
        "##^\\x41",
        "##^\\101",
        "##^\\n",
        "##^\\)",
        "##^^",
        "##\\C-^",
        "##\\M-^a",
        "##^",
      ];
      for (const value of values) {
        const output = valid(`print $((${value}))\n`);
        assert.equal((output.match(/arithmetic_number/g) ?? []).length, 1);
        assert.doesNotMatch(output, /arithmetic_variable|arithmetic_operator/);
        assert.ok(output.includes(`0:9  - 0:${9 + value.length}`));
      }
      for (const { source, expected } of [
        { source: "print $((##\\C-^a))\n", expected: ["##\\C-^", "a"] },
        { source: "print $((##^^a))\n", expected: ["##^^", "a"] },
        {
          source: "for ((i = ##^; i < ##^\\;; i++)) :\n",
          expected: ["i", "##^", "i", "##^\\;", "i"],
        },
      ])
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) => /^arithmetic_(number|variable)$/.test(type))
            .map(({ text }) => text),
          expected,
          source,
        );
      valid(`print \${x:F:##^\\M-a:h} \${x:F:##^:h}\n`);
      assert.ok(parse("print $x:F:##\\C-^a:h\n").hasError);
      const parameter = valid("print $((##$a))\n");
      assert.match(parameter, /arithmetic_operator `##`/);
      assert.match(parameter, /parameter_expansion/);
      valid("print $((##)) $((##\\)))\n");
    });

    test("paired parameter flag arguments retain three separately delimited source operands", () => {
      const output = valid(`print \${(l[8][0][x])x}\n`);
      assert.equal((output.match(/argument: flag_argument/g) ?? []).length, 3);
      assert.equal((output.match(/flag_argument_delimiter/g) ?? []).length, 6);
      for (const [start, end, value] of [
        [11, 12, "8"],
        [14, 15, "0"],
        [17, 18, "x"],
      ])
        assert.match(
          output,
          new RegExp(
            `0:${start} +- +0:${end} +flag_argument_text \`${value}\``,
          ),
        );
      assert.match(output, /0:20 +- +0:21 +parameter: variable_name/);
      assert.doesNotMatch(output, /arithmetic_source|subscript/);
    });

    for (const prefix of ["##", "##^", "##\\M-", "##\\C-", "##\\M-\\C-"]) {
      test(`arithmetic character prefix ${JSON.stringify(prefix)} preserves substitutions and literal quotes`, () => {
        for (const [source, node] of [
          ["$a", "parameter_expansion"],
          ["$(print A)", "command_substitution"],
          ["`print A`", "backquote_substitution"],
          ["(1)", "parenthesized_arithmetic"],
        ]) {
          const output = valid(`print $((${prefix}${source}))\n`);
          assert.ok(output.includes(node), `${prefix}${source}`);
          assert.match(
            output,
            new RegExp(
              `0:${9 + prefix.length} +- +0:${9 + prefix.length + source.length} +${node}`,
            ),
          );
        }
        for (const quote of ["'", '"']) {
          const output = valid(`print $((${prefix}${quote}))\n`);
          assert.match(output, /arithmetic_number/);
          assert.doesNotMatch(
            output,
            /single_quoted|double_quoted|arithmetic_operator/,
          );
          assert.ok(output.includes(`0:9  - 0:${10 + prefix.length}`));
        }
      });
    }

    for (const prefix of ["\\", "##\\", "#\\", "##^\\"]) {
      test(`arithmetic prefix ${JSON.stringify(prefix)} leaves an opening parenthesis structural`, () => {
        const output = valid(`print $((${prefix}(1)))\n`);
        assert.match(output, /parenthesized_arithmetic/);
        assert.match(valid(`a[$((${prefix}(1)))]=x\n`), /assignment_word/);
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
      assert.equal(nodes.at(-1).text, "TAIL");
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
        const documents = nodes.filter(({ type }) => type === "here_document");
        assert.equal(documents[0].start, sequence.start + 1, source);
        assert.equal(documents.at(-1).end, sequence.end, source);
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

    test("dollar quote escape c cannot consume the closing quote", () => {
      const output = valid("print $'\\c' after\n");
      assert.match(output, /0:8 +- +0:10 +dollar_single_quote_escape/);
      assert.match(output, /0:12 +- +0:17 +literal `after`/);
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

    test("timing separator edits preserve pipeline scope and repair ordinary command boundaries", () => {
      for (const separator of ["|", "|&", "&&", "||", ";", "\n", "&"]) {
        const source = "time :; time true\n";
        const changed = `time :${separator} time true\n`;
        assert.equal(
          valid(source, [{ byte: 6, deleteBytes: 1, insert: separator }]),
          valid(changed),
        );
        assert.equal(
          valid(changed, [
            { byte: 6, deleteBytes: separator.length, insert: ";" },
          ]),
          valid(source),
        );
      }
      for (const [prefix, suffix] of [
        ["", "\n"],
        ["x=$(", ")\n"],
        ["{ ", "; }\n"],
      ]) {
        const source = `${prefix}time { :; }${suffix}`;
        const changed = `${prefix}time time { :; }${suffix}`;
        const edit = { byte: prefix.length, deleteBytes: 0, insert: "time " };
        const repair = { byte: prefix.length, deleteBytes: 5, insert: "" };
        assert.equal(parse(source, [edit]).hasError, true, changed);
        assert.equal(valid(changed, [repair]), valid(source));
        assert.equal(valid(source, [edit, repair]), valid(source));
      }
      for (const [prefix, suffix] of [
        ["", "\n"],
        ["cat <<$(", ")\nBODY\n"],
      ]) {
        const source = `${prefix}if time :; time case x in x) :;; esac; then :; fi${suffix}`;
        const changed = `${prefix}if :; time case x in x) :;; esac; then :; fi${suffix}`;
        const byte = prefix.length + 3;
        assert.equal(
          valid(source, [{ byte, deleteBytes: 5, insert: "" }]),
          valid(changed),
        );
        assert.equal(
          valid(changed, [{ byte, deleteBytes: 0, insert: "time " }]),
          valid(source),
        );
      }
    });

    for (const operator of ["&&", "||", "|", "|&"]) {
      test(`${operator} layout edits preserve the following operand across nested command sources`, () => {
        for (const [prefix, suffix] of [
          ["", "\n"],
          ["(", ")\n"],
          ["f() { ", "; }\n"],
          ["x=$(", ")\n"],
          ["cat <<$(", ")\nBODY\n"],
        ]) {
          const head = `${prefix}: ${operator}`;
          const tail = ` false; print AFTER${suffix}`;
          const source = head + tail;
          for (const insert of [
            " ;",
            " ; ;",
            " # comment\n;",
            "\n; # comment\n;",
          ]) {
            const changed = head + insert + tail;
            assert.equal(
              valid(source, [{ byte: head.length, deleteBytes: 0, insert }]),
              valid(changed),
              changed,
            );
            assert.equal(
              valid(changed, [
                { byte: head.length, deleteBytes: insert.length, insert: "" },
              ]),
              valid(source),
              source,
            );
          }
        }
      });

      test(`${operator} operand removal and repair preserve the distinction between final logical and pipe operators`, () => {
        const logical = operator === "&&" || operator === "||";
        for (const [prefix, suffix] of [
          ["", ""],
          ["(", ")\n"],
          ["f() { ", " }\n"],
          ["x=$(", ")\n"],
          ["if ", " then :; fi\n"],
          ["if :; then ", " fi\n"],
          ["for x in a; do ", " done\n"],
          ["foreach x (a)\n", " end\n"],
          ["case x in x) ", ";; esac\n"],
          ["", " &\n"],
        ]) {
          const head = `${prefix}: ${operator} ; `;
          const operand = suffix.trimStart().startsWith("&")
            ? "false"
            : "false; ";
          const source = head + operand + suffix;
          const omitted = head + suffix;
          const remove = {
            byte: head.length,
            deleteBytes: operand.length,
            insert: "",
          };
          const repair = { byte: head.length, deleteBytes: 0, insert: operand };
          const fresh = valid(source);
          if (logical) {
            assert.equal(valid(source, [remove]), valid(omitted));
          } else {
            assert.equal(parse(source, [remove]).hasError, true, omitted);
            assert.equal(parse(omitted).hasError, true, omitted);
          }
          assert.equal(valid(omitted, [repair]), fresh);
          assert.equal(valid(source, [remove, repair]), fresh);
        }
      });
    }

    for (const modifier of ["!", "coproc"]) {
      test(`${modifier} command edits preserve fresh and incremental trees in shared pipeline contexts`, () => {
        for (const [prefix, suffix] of [
          ["", ""],
          ["if ", "; then :; fi\n"],
          ["if :; then ", "; fi\n"],
          ["while ", "; do break; done\n"],
          ["for x in a; do ", "; done\n"],
          ["foreach x (a)\n", "; end\n"],
          ["case x in x) ", ";; esac\n"],
          ["f() { ", "; }; f\n"],
          ["(", ")\n"],
          ["x=$(", ")\n"],
          ["x=`", "`\n"],
          ["cat <<$(", ")\nBODY\n"],
          ["time ", "\n"],
          [": && ", " || :\n"],
          ["", " &\n"],
          [": && ", " &!\n"],
          ["false || ", " &|\n"],
        ]) {
          for (const tail of [" false", " false | :", " x=1", " >/dev/null"]) {
            const source = `${prefix}${modifier}${suffix}`;
            const changed = `${prefix}${modifier}${tail}${suffix}`;
            const byte = prefix.length + modifier.length;
            assert.equal(
              valid(source, [{ byte, deleteBytes: 0, insert: tail }]),
              valid(changed),
              changed,
            );
            assert.equal(
              valid(changed, [{ byte, deleteBytes: tail.length, insert: "" }]),
              valid(source),
              source,
            );
          }
          const replacement = modifier === "!" ? "coproc" : "!";
          assert.equal(
            valid(`${prefix}${modifier}${suffix}`, [
              {
                byte: prefix.length,
                deleteBytes: modifier.length,
                insert: replacement,
              },
            ]),
            valid(`${prefix}${replacement}${suffix}`),
          );
        }
      });

      test(`${modifier} boundary edits distinguish continuations from terminating newlines and repair repeated prefixes`, () => {
        for (const [prefix, suffix] of [
          ["", "\n"],
          ["if ", "; then :; fi\n"],
          ["f() { ", "; }\n"],
          ["x=$(", ")\n"],
        ]) {
          for (const [from, to] of [
            ["\n", " \\\n"],
            [" # comment\n", " "],
          ]) {
            const source = `${prefix}${modifier}${from}false${suffix}`;
            const changed = `${prefix}${modifier}${to}false${suffix}`;
            const byte = prefix.length + modifier.length;
            assert.equal(
              valid(source, [{ byte, deleteBytes: from.length, insert: to }]),
              valid(changed),
            );
            assert.equal(
              valid(changed, [{ byte, deleteBytes: to.length, insert: from }]),
              valid(source),
            );
          }
          const source = `${prefix}${modifier}${suffix}`;
          const byte = prefix.length + modifier.length;
          const repeated = ` ${modifier}`;
          const invalid = `${prefix}${modifier}${repeated}${suffix}`;
          assert.equal(
            parse(source, [{ byte, deleteBytes: 0, insert: repeated }])
              .hasError,
            true,
          );
          assert.equal(parse(invalid).hasError, true);
          assert.equal(
            valid(invalid, [
              { byte, deleteBytes: repeated.length, insert: "" },
            ]),
            valid(source),
          );
        }
      });
    }

    test("closing brace edits repair groups without borrowing scalar value source", () => {
      for (const assignment of ["x=a}", `x=\${x}}`, "typeset x=a}"]) {
        for (const [prefix, suffix] of [
          ["", "\n"],
          ['print "$(', ')"\n'],
          ["cat <<$(", ")\nBODY\n"],
        ]) {
          const incomplete = `${prefix}{ ${assignment}`;
          const complete = `${incomplete} }${suffix}`;
          assert.equal(parse(incomplete + suffix).hasError, true);
          assert.equal(
            valid(incomplete + suffix, [
              { byte: incomplete.length, deleteBytes: 0, insert: " }" },
            ]),
            valid(complete),
          );
          assert.equal(
            parse(complete, [
              { byte: incomplete.length, deleteBytes: 2, insert: "" },
            ]).hasError,
            true,
          );
        }
      }
    });

    test("leading condition lines stay with the branch or loop across body forms", () => {
      for (const [header, owner, body] of [
        ["if", "if_branch", "then :; fi"],
        ["if :; then :; elif", "if_branch", "then :; fi"],
        ["while", "while_clause", "do :; done"],
        ["until", "until_clause", "do :; done"],
      ]) {
        const prefix = `${header}\n# before\n\n`;
        const head = `${prefix}: # inside\n[[ x ]]`;
        for (const tail of [` ${body}`, " :\n", " { :; }\n", "", ";"]) {
          const source = head + tail;
          const nodes = sourceNodes(valid(source), source);
          const clause = nodes.findLast(({ type }) => type === owner);
          const condition = nodes.findLast(
            ({ type, field }) => type === "list" && field === "condition",
          );
          assert.ok(clause, source);
          assert.equal(condition?.start, prefix.length, source);
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "comment")
              .map(({ text, depth }) => [text, depth]),
            [
              ["# before", clause.depth + 2],
              ["# inside", condition.depth + 2],
            ],
            source,
          );
        }
      }
    });

    test("short condition edits preserve completed commands and keep body ownership", () => {
      for (const condition of [
        "case x in x) :;; esac",
        "{ :; } always { :; }",
        "f() [[ x ]]",
        "repeat 1 [[ x ]]",
        "for x (a) [[ x ]]",
        ": | case x in x) :;; esac",
        ": && case x in x) :;; esac",
        "time case x in x) :;; esac",
      ]) {
        for (const prefix of ["if ", "while ", "until "]) {
          const before = `${prefix}[[ x ]] { :; }\n`;
          const after = `${prefix}${condition} { :; }\n`;
          assert.equal(
            valid(before, [
              { byte: prefix.length, deleteBytes: 7, insert: condition },
            ]),
            valid(after),
          );
          assert.equal(
            valid(after, [
              {
                byte: prefix.length,
                deleteBytes: condition.length,
                insert: "[[ x ]]",
              },
            ]),
            valid(before),
          );
        }
      }
      const before = "if if :; then :; fi :\n";
      const body = before.lastIndexOf(":");
      const broken = `${before.slice(0, body)}{ :; }\n`;
      assert.equal(parse(broken).hasError, true);
      assert.equal(
        valid(broken, [{ byte: body, deleteBytes: 6, insert: ":" }]),
        valid(before),
      );
    });

    test("ordering comparisons keep an adjacent single digit in the operator", () => {
      for (const [source, left, operator, right] of [
        ["[[ a 2<f ]]", "a", "2<", "f"],
        ["[[ z 9> f ]]", "z", "9>", "f"],
        ["[[ 2 <f ]]", "2", "<", "f"],
        ["[[ 12>f ]]", "12", ">", "f"],
        ['[[ "2"<f ]]', '"2"', "<", "f"],
        ["[[ 2\\\n<f ]]", "2\\\n", "<", "f"],
        ["print `[[ a 2\\\n<f ]]`", "a", "2\\\n<", "f"],
        ["[[ 2<1-3> >f ]]", "2<1-3>", ">", "f"],
        ["[[ 2<(:) 3<<(:) ]]", "2<(:)", "3<", "<(:)"],
      ]) {
        const parts = sourceNodes(valid(source), source).filter(
          ({ field, type }) =>
            field === "left" ||
            type === "conditional_operator" ||
            field === "right",
        );
        assert.deepEqual(
          parts.map(({ text }) => text),
          [left, operator, right],
          source,
        );
      }
    });

    test("invalid ordering comparisons recover at the conditional close", () => {
      for (const expression of [
        "2<f",
        "( 0>f )",
        "a 2<",
        "a 12<f",
        "a 2>!f",
        "a 2<<1-3>",
        "x =~ 2<\\\n(:)",
        "x == 2<1-\\\n3>",
      ]) {
        const source = `print BEFORE\n[[ ${expression} ]]\nprint AFTER\n`;
        const result = parse(source);
        assert.ok(result.hasError, source);
        assert.deepEqual(
          sourceNodes(result.output, source)
            .filter(({ type }) => type === "simple_command")
            .map(({ text }) => text),
          ["print BEFORE", "print AFTER"],
          source,
        );
      }
    });

    test("condition operators require a complete word before an attached pattern or substitution", () => {
      for (const suffix of ["(a)", "<1-2>", "<(:)", "}suffix"]) {
        for (const prefix of ["!", "-", "-n"]) {
          const word = prefix + suffix;
          const source = `[[ ${word} ]]\n`;
          assert.deepEqual(
            sourceNodes(valid(source), source)
              .filter(({ field }) => field === "condition")
              .map(({ type, text }) => [type, text]),
            [["word", word]],
          );
        }
      }
      for (const operator of ["==", "!=", "=~"]) {
        for (const right of ["<1-2>", "<(:)", ">(:)"]) {
          const joined = `[[ x ${operator}${right} ]]\n`;
          assert.equal(parse(joined).hasError, true, joined);
          const separated = `[[ x ${operator} ${right} ]]\n`;
          assert.deepEqual(
            sourceNodes(valid(separated), separated)
              .filter(({ type }) => type === "conditional_operator")
              .map(({ text }) => text),
            [operator],
          );
        }
      }
    });

    test("regex delimiters keep unbraced references, subscripts and modifiers together", () => {
      for (const [pattern, reference, enclosing] of [
        ["[a$v[1]z]", "$v[1]", "bracket_expression"],
        ["a{$#v[1]}", "$#v[1]", "ere_dupl_symbol"],
        ["[[.$+v[1].]]", "$+v[1]", "collating_symbol"],
        ["[$#]", "$#", "bracket_expression"],
        ["[$~]", "$~", "bracket_expression"],
        ["a{$2:h}", "$2:h", "ere_dupl_symbol"],
        ["a{$v:s/x/b/}", "$v:s/x/b/", "ere_dupl_symbol"],
        ["[$v:s/]/b/]", "$v:s/]/b/", "bracket_expression"],
        ['[$v:s"a b"c" ] "]', '$v:s"a b"c"', "bracket_expression"],
        ["[$v:s`] a`b`:s`b`c`]", "$v:s`] a`b`:s`b`c`", "bracket_expression"],
        ["[$v:s/]/b/", "$v:s/]/b/", null],
      ]) {
        const source = `[[ x =~ ${pattern} ]]\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const parts = (type) => nodes.filter((node) => node.type === type);
        assert.deepEqual(
          parts("regex_operand").map(({ text }) => text),
          [pattern],
        );
        assert.deepEqual(
          parts("parameter_expansion").map(({ text }) => text),
          [reference],
        );
        if (enclosing) assert.equal(parts(enclosing).length, 1);
        else assert.equal(parts("bracket_expression").length, 0);
        assert.deepEqual(
          parts("simple_command").map(({ text }) => text),
          ["print AFTER"],
        );
      }
    });

    test("unbraced substitution operands close regex groups and braces opened before the reference", () => {
      for (const { pattern, operand, replacement } of [
        { pattern: "(a$v:s/b)c/d/", operand: "b)c", replacement: "d" },
        { pattern: "{$v:s/b}c/d/", operand: "b}c", replacement: "d" },
        { pattern: "a{$v:s/}/b/", operand: "}", replacement: "b" },
        { pattern: "{{{$v:s}b}c}", operand: "b", replacement: "c" },
        { pattern: "({$v:s/b)c/d/}", operand: "b)c", replacement: "d" },
      ]) {
        const source = `[[ x =~ ${pattern} ]]\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const texts = (field) =>
          nodes
            .filter(
              (node) =>
                node.type === "parameter_modifier_source" &&
                node.field === field,
            )
            .map(({ text }) => text);
        assert.deepEqual(
          nodes
            .filter((node) => node.type === "regex_operand")
            .map(({ text }) => text),
          [pattern],
        );
        assert.deepEqual(texts("pattern"), [operand], source);
        assert.deepEqual(texts("replacement"), [replacement], source);
        assert.deepEqual(
          nodes
            .filter((node) => node.type === "simple_command")
            .map(({ text }) => text),
          ["print AFTER"],
        );
      }
      for (const pattern of [
        "(a$v:s/b)c/d/)",
        "{$v:s/b}c/d/}",
        "a{$v:s/}/b/}",
        "{$v:s}b}c}",
        "a{1,$v:s/}/2/}",
      ])
        assert.equal(parse(`[[ x =~ ${pattern} ]]\n`).hasError, true, pattern);
    });

    test("control argument delimiters pair with the groups and braces of a regex operand", () => {
      for (const { pattern, modifiers } of [
        { pattern: "(($v:F)2)h", modifiers: [":F)2)h"] },
        { pattern: "{{a,$v:W}b}h", modifiers: [":W}b}h"] },
        { pattern: "{a,$v:W}b}h", modifiers: [] },
      ]) {
        const source = `[[ x =~ ${pattern} ]]\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((node) => node.type === "parameter_modifier")
            .map(({ text }) => text),
          modifiers,
          source,
        );
      }
    });

    test("conditional opening edits preserve nested source boundaries in every lookahead context", () => {
      const condition = "[[ x ]]";
      const command = "[[x]] case";
      for (const { source, expected } of [
        { source: 'print "$([[ x ]])"\n', expected: /command_substitution/ },
        { source: "a[$([[ x ]])]=x\n", expected: /assignment_word/ },
        {
          source: `print \${a[$([[ x ]])]}\n`,
          expected: /subscript: array_subscript/,
        },
        {
          source: "print [a$([[ x ]])b]\n",
          expected: /pattern_bracket_text `b`/,
        },
        { source: "(($([[ x ]])))\n", expected: /arithmetic_command/ },
        {
          source: `print \${(j:$([[ x ]]):)x}\n`,
          expected: /flag_argument_text/,
        },
        {
          source: "cat <<$([[ x ]])\nBODY\n$([[ x ]])\nprint AFTER\n",
          expected: /here_document_end_text/,
        },
      ]) {
        const changed = source.replaceAll(condition, command);
        const originalTree = valid(source);
        const changedTree = valid(changed);
        assert.match(originalTree, expected);
        assert.match(changedTree, expected);
        assert.doesNotMatch(changedTree, /conditional_command|case_clause/);
        for (const [before, oldText, newText, expectedTree] of [
          [source, condition, command, changedTree],
          [changed, command, condition, originalTree],
        ]) {
          const edits = [];
          for (
            let byte = before.indexOf(oldText);
            byte >= 0;
            byte = before.indexOf(oldText, byte + oldText.length)
          ) {
            edits.push({ byte, deleteBytes: oldText.length, insert: newText });
          }
          assert.equal(valid(before, edits.reverse()), expectedTree);
        }
      }
    });

    test("quoting and repairing whitespace braces restores the parameter boundary", () => {
      const source = `print \${x:-{ }x}\n`;
      const quoted = `print "\${x:-{ }x}"\n`;
      const open = source.indexOf("$");
      const close = source.length - 1;
      assert.equal(
        valid(source, [
          { byte: open, deleteBytes: 0, insert: '"' },
          { byte: close + 1, deleteBytes: 0, insert: '"' },
        ]),
        valid(quoted),
      );
      assert.equal(
        valid(quoted, [
          { byte: close + 1, deleteBytes: 1, insert: "" },
          { byte: open, deleteBytes: 1, insert: "" },
        ]),
        valid(source),
      );
      const missing = `${source.slice(0, close - 1)}\n`;
      assert.equal(
        parse(source, [{ byte: close - 1, deleteBytes: 1, insert: "" }])
          .hasError,
        true,
      );
      assert.equal(
        valid(missing, [{ byte: close - 1, deleteBytes: 0, insert: "}" }]),
        valid(source),
      );
      const heredoc = `cat <<\${x:-{a}x}\nbody\n\${x:-{a}x}\nprint after\n`;
      const edits = [heredoc.indexOf("{a"), heredoc.lastIndexOf("{a")].map(
        (byte) => ({ byte: byte + 1, deleteBytes: 1, insert: " " }),
      );
      assert.equal(
        valid(heredoc, edits),
        valid(heredoc.replaceAll("{a", "{ ")),
      );
    });

    test("crossing brace edits retain lexical state across groups and modifier operands", () => {
      for (const [source, oldText, newText] of [
        ["print (/{b})\n", "})", ")}"],
        [`print \${x:s/a{}/b/}\n`, "a{}/b/", "a{/b}/"],
        ["print {a({b})}\n", "})", ")}"],
        ["print [({a})]\n", "})", ")}"],
        ["print (#qe:({a})b:)\n", "})", ")}"],
        ["print ({b)}TAIL\n", "TAIL", ""],
        [`print \${x:s/a{/b}/}TAIL\n`, "TAIL", ""],
      ]) {
        const byte = source.indexOf(oldText);
        const changed =
          source.slice(0, byte) + newText + source.slice(byte + oldText.length);
        const edit = { byte, deleteBytes: oldText.length, insert: newText };
        const repair = { byte, deleteBytes: newText.length, insert: oldText };
        assert.equal(valid(source, [edit]), valid(changed));
        assert.equal(valid(changed, [repair]), valid(source));
        assert.equal(valid(source, [edit, repair]), valid(source));
      }
      const missing = `print \${x:s/a{/b/}\n`;
      const repaired = `print \${x:s/a{/b}/}\n`;
      const byte = missing.indexOf("b") + 1;
      assert.equal(parse(missing).hasError, true);
      assert.equal(
        valid(missing, [{ byte, deleteBytes: 0, insert: "}" }]),
        valid(repaired),
      );
      assert.equal(
        parse(repaired, [{ byte, deleteBytes: 1, insert: "" }]).hasError,
        true,
      );
    });

    test("crossing brace closures precede older enclosing braces even with adjacent literal tails", () => {
      for (const source of [
        "print {a({b)}}\n",
        "print {long({inner)}}TAIL\n",
        "print ({b)TAIL}END\n",
        `print \${unset_name:-{a({b)}}}\n`,
        `print \${unset_name:-[({a)b,c}d]}\n`,
        "print [[:({a)b,c}d:]]\n",
        "print (#i({a)b,c}d)\n",
        "print (#qe:({a)b,c}d:)\n",
        "print ({a)~name}TAIL\n",
      ]) {
        const tree = valid(source);
        const closers = tree
          .split("\n")
          .filter((line) => line.includes("brace_closing_source"));
        assert.equal(closers.length, 1, tree);
        const range = closers[0].match(/^0:([0-9]+) +- +0:([0-9]+)/);
        assert.deepEqual(
          range?.slice(1).map(Number),
          [source.indexOf("}"), source.indexOf("}") + 1],
          tree,
        );
      }
    });

    test("crossing brace state stays outside quotes nested expansions and later words", () => {
      for (const source of [
        `print ({a)"}"}\n`,
        `print ({a)\${(j:{z}:)a}}\n`,
        `print ({a)\${a[1]}}\n`,
        `print ({a)$a[1]}\n`,
        `print ({a)$(print -r -- inner)}\n`,
        `print \${x:s/a{/$(print -r -- b)}/}\n`,
      ]) {
        assert.equal(valid(source).split("brace_closing_source").length - 1, 1);
      }
      assert.equal(parse("print ({a) next}\n").hasError, true);
    });

    test("modifier separators close groups opened before the reference or inside an operand", () => {
      for (const [word, separators, pattern, replacement] of [
        ["(($x:s)a x)b", "))", "a x", "b"],
        ["{{$x:s}a}b}TAIL", "}}", "a", "b}TAIL"],
        ["($x:s)a(b)c(d)TAIL", ")))", "a(b", "c(d"],
        ["{$x:s}a{b}c{d}TAIL", "}}}", "a{b", "c{d"],
        ["$x:s}a{b}c}r", "}}", "a{b}c", "r"],
        ['{{{$x:s}a\\}$(print "}")}b}:u', "}}}", 'a\\}$(print "}")', "b"],
        [`\${y:-{{$x:s}a}b}`, "}}", "a", "b"],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              ({ field }) => field === "pattern" || field === "replacement",
            )
            .map(({ field, text }) => [field, text]),
          [
            ["pattern", pattern],
            ["replacement", replacement],
          ],
          source,
        );
        assert.equal(
          nodes
            .filter(({ type }) => type === "modifier_separator")
            .map(({ text }) => text)
            .join(""),
          separators,
          source,
        );
        assert.equal(
          nodes.filter(({ field }) => field === "argument").at(-1)?.text,
          "NEXT",
          source,
        );
      }
      for (const source of [
        "print ((($x:s)a)b))",
        "print {{{$x:s}a}b}}",
        "print {$x:s}a}b",
      ]) {
        assert.ok(parse(source).hasError, source);
      }
    });

    test("operands of an unbraced substitution keep the closers of groups opened before the reference", () => {
      for (const [word, pattern, replacement] of [
        ["(a$x:s/b)c/d/", "b)c", "d"],
        ["(a$x:s/b/c)d/", "b", "c)d"],
        ["((a$x:s/b/c)d)e/", "b", "c)d)e"],
        ["(a$x:s/[b)]/c/", "[b)]", "c"],
        ["(a$x:s/b(c)d)e/f/", "b(c)d)e", "f"],
        ["{a,$x:s/b}c/d/", "b}c", "d"],
        ["{a,$x:s/b/c}d/", "b", "c}d"],
        ["({a,$x:s/b/c)d/}", "b", "c)d"],
        ["(a$x:s/b/c/)d", "b", "c"],
        ["{a,$x:s/b/c/}d", "b", "c"],
      ]) {
        const source = `print ${word} NEXT\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              ({ field }) => field === "pattern" || field === "replacement",
            )
            .map(({ field, text }) => [field, text]),
          [
            ["pattern", pattern],
            ["replacement", replacement],
          ],
          source,
        );
        assert.equal(
          nodes.filter(({ field }) => field === "argument").at(-1)?.text,
          "NEXT",
          source,
        );
      }
      for (const source of [
        "print (a$x:s/b)c/d/)",
        "print (a$x:s/b)c",
        "print {a,$x:s/b}c/d/}",
        "[[ a == (a$x:s/b)c/d/) ]]",
      ]) {
        assert.ok(parse(source).hasError, source);
      }
    });

    test("a modifier crossing mixed groups leaves the other group's closer in the surrounding word", () => {
      for (const [word, reference, closingType, closer] of [
        ["{({{$x:s}a}b}c)d", "$x:s}a}b}", "literal", ")"],
        ["({(($x:s)a)b)c}d", "$x:s)a)b)", "brace_closing_source", "}"],
      ]) {
        const source = `print ${word}\n`;
        const nodes = sourceNodes(valid(source), source);
        const end = source.indexOf(reference) + reference.length;
        const groups = nodes.filter(
          ({ type }) =>
            type === "pattern_group_source" || type === "brace_expansion",
        );
        assert.deepEqual(
          groups.map((group) => group.end),
          [end, end, end, end],
          source,
        );
        assert.ok(
          nodes.some(
            (node) =>
              node.start === end + 1 &&
              node.type === closingType &&
              node.text === closer,
          ),
          source,
        );
      }
    });

    test("brace delimiters of a substitution modifier take part in brace correspondence", () => {
      for (const { source, expected } of [
        { source: `print \${x:s{a{b}}}\n`, expected: ["{", "{", "}", "}"] },
        { source: `print \${x:s{a}{b}}\n`, expected: ["{", "}", "{", "}"] },
        {
          source: `print \${x:s{a{b{:s}b}c}:h}\n`,
          expected: ["{", "{", "{", "}", "}", "}"],
        },
        {
          source: "print $x:s{a{b{}}} next\n",
          expected: ["{", "{", "{", "}", "}", "}"],
        },
        {
          source: "print $x:s{a{b{:s}b}c} next\n",
          expected: ["{", "{", "{", "}", "}", "}"],
        },
        {
          source: "{ print $x:s{a{b{}}} }\n",
          expected: ["{", "{", "{", "}", "}", "}"],
        },
        { source: `print "\${x:s{a{b{}"\n`, expected: ["{", "{", "{"] },
      ]) {
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) =>
              ["modifier_separator", "brace_closing_source"].includes(type),
            )
            .map(({ text }) => text),
          expected,
          source,
        );
      }
      for (const source of [
        `print \${x:s{a{b{}\n`,
        `print \${x:s{a{b{}}}}\n`,
        `print \${y:-$x:s{a{b{}\n`,
        "{ print $x:s{a{b{}\n",
      ]) {
        assert.ok(parse(source).hasError, source);
      }
    });

    test("a closing brace closes a quoted parameter before a brace-delimited argument", () => {
      for (const source of [
        `print "\${x:F{2}h}"\n`,
        `print "\${x:W{/}u}"\n`,
        `print "\${x[(s{,})1]}"\n`,
        `print $(( \${#x:F{2}h} ))\n`,
        `cat <<E\n\${x:F{2}h}\nE\n`,
        `print \${y:-"\${x:F{2}h}"}\n`,
      ]) {
        assert.ok(parse(source).hasError, source);
      }
      for (const { source, expected } of [
        {
          source: `print \${x:F{2}h} $x:F{2}h "$x:F{2}h"\n`,
          expected: ["{2}", "{2}", "{2}"],
        },
        {
          source: `print \${x[(s{,})1]} "$x[(s{,})1]"\n`,
          expected: ["{,}", "{,}"],
        },
        { source: `print \${y:-"$x:F{2}h"}\n`, expected: ["{2}"] },
        { source: `print "\${y:-$x:F{2}h}"\n`, expected: [] },
      ]) {
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter(({ type }) => type === "flag_argument")
            .map(({ text }) => text),
          expected,
          source,
        );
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

    test("removing and restoring a conditional expression distinguishes empty source from empty operands", () => {
      for (const [prefix, suffix] of [
        ["", "\n"],
        ["if ", "; then :; fi\n"],
        ["f() { ", "; }\n"],
        ["x=$(", ")\n"],
        ["cat <<$(", ")\nBODY\n"],
      ]) {
        for (const layout of [" ", "\n", " # comment\n"]) {
          const head = `${prefix}[[${layout}`;
          const tail = ` ]]${suffix}`;
          const empty = head + tail;
          assert.equal(parse(empty).hasError, true, empty);
          for (const expression of ['""', "$unset_value"]) {
            const source = head + expression + tail;
            const remove = {
              byte: head.length,
              deleteBytes: expression.length,
              insert: "",
            };
            const repair = {
              byte: head.length,
              deleteBytes: 0,
              insert: expression,
            };
            const fresh = valid(source);
            assert.equal(parse(source, [remove]).hasError, true, empty);
            assert.equal(valid(empty, [repair]), fresh);
            assert.equal(valid(source, [remove, repair]), fresh);
          }
        }
      }
    });

    test("descriptor edits reject compound redirections while preserving numeric redirections and inner simple bodies", () => {
      for (const command of [
        "{ :; }",
        "( : )",
        "if :; then :; fi",
        "for x in a; do :; done",
        "foreach x (a); :; end",
        "case x in x) :;; esac",
        "[[ x ]]",
        "((1))",
        "f() { :; }",
        "function f { :; }",
        "{ :; } always { :; }",
      ]) {
        for (const [prefix, suffix] of [
          ["", "\n"],
          ["if :; then ", "; fi\n"],
          ["x=$(", ")\n"],
        ]) {
          const head = `${prefix}${command} `;
          const tail = `>out${suffix}`;
          const source = `${head}2${tail}`;
          const changed = `${head}{fd}${tail}`;
          const edit = { byte: head.length, deleteBytes: 1, insert: "{fd}" };
          const repair = { byte: head.length, deleteBytes: 4, insert: "2" };
          const fresh = valid(source);
          assert.equal(parse(changed).hasError, true, changed);
          assert.equal(parse(source, [edit]).hasError, true, changed);
          assert.equal(valid(changed, [repair]), fresh);
          assert.equal(valid(source, [edit, repair]), fresh);
        }
      }
      for (const head of [
        "f() : ",
        "function f; : ",
        "for x; : ",
        "repeat 1 : ",
        "f ",
        "function f ",
        "() { :; } ",
        "function { :; } ",
        "x=y : ",
        "x=y exec ",
        "typeset x ",
      ]) {
        const tail = head === "f " ? ">out () { :; }\n" : ">out\n";
        const source = `${head}2${tail}`;
        const changed = `${head}{fd}${tail}`;
        const edit = { byte: head.length, deleteBytes: 1, insert: "{fd}" };
        const undo = { byte: head.length, deleteBytes: 4, insert: "2" };
        assert.equal(valid(source, [edit]), valid(changed), changed);
        assert.equal(valid(changed, [undo]), valid(source), source);
      }
    });

    test("unquoting a leading hash hides condition closers and repairing it restores the tree", () => {
      for (const source of ["[[ \\# ]]\n", "[[ x =~ \\# ]]\n"]) {
        const byte = source.indexOf("\\");
        const incomplete = source.slice(0, byte) + source.slice(byte + 1);
        assert.equal(
          parse(source, [{ byte, deleteBytes: 1, insert: "" }]).hasError,
          true,
        );
        assert.equal(parse(incomplete).hasError, true);
        assert.equal(
          valid(incomplete, [{ byte, deleteBytes: 0, insert: "\\" }]),
          valid(source),
        );
      }
    });

    test("editing conditional closing word boundaries rejects attached keywords and restores the complete tree", () => {
      for (const [prefix, keyword, suffix] of [
        ["if [[ x ]]", "then", " :; fi\n"],
        ["if :; then [[ x ]]", "fi", "\n"],
        ["if :; then [[ x ]]", "else", " :; fi\n"],
        ["if :; then [[ x ]]", "elif", " :; then :; fi\n"],
        ['while [[ "" ]]', "do", " break; done\n"],
        ["for x in a; do [[ x ]]", "done", "\n"],
        ["case x in x) [[ x ]]", "esac", "\n"],
        ["foreach x (a)\n[[ x ]]", "end", "\n"],
        ["[[ x ]]", "#comment", "\n"],
      ]) {
        for (const close of ["]]", "]\\\n]"]) {
          const head = prefix.slice(0, -2) + close;
          const complete = `${head} ${keyword}${suffix}`;
          const fresh = valid(complete);
          for (const gap of ["", "\\\n"]) {
            const incomplete = head + gap + keyword + suffix;
            const remove = { byte: head.length, deleteBytes: 1, insert: gap };
            const repair = {
              byte: head.length,
              deleteBytes: gap.length,
              insert: " ",
            };
            assert.equal(parse(complete, [remove]).hasError, true, incomplete);
            assert.equal(valid(incomplete, [repair]), fresh, incomplete);
            assert.equal(valid(complete, [remove, repair]), fresh, complete);
          }
        }
      }
    });

    test("removed continuations preserve pattern, assignment and subscript initial state", () => {
      for (const pattern of ["[\\\n]a]", "[!\\\n]]"]) {
        for (const source of [
          `print ${pattern}\n`,
          `print \${x:-${pattern}}\n`,
          `[[ x == ${pattern} ]]\n`,
          `case x in ${pattern}) :;; esac\n`,
        ]) {
          assert.match(valid(source), /pattern_bracket_source/);
        }
      }
      assert.match(valid("x=\\\n=(print x)\n"), /process_substitution/);
      assert.match(valid(`print \${a[\\\n(r)x]}\n`), /subscript_flags/);
      assert.match(valid(`print \${\\\n#x}\n`), /parameter_length_operator/);
    });

    test("parameter operand prefixes do not hide following pattern source", () => {
      for (const prefix of ["abc", "~user", "=command"]) {
        assert.match(
          valid(`print \${x:-${prefix}<1-2>}\n`),
          /pattern_numeric_range_source/,
        );
        assert.match(
          valid(`print \${x:-${prefix}(a|b)}\n`),
          /pattern_group_source/,
        );
        assert.match(
          valid(`print \${x:-${prefix}(#q)}\n`),
          /pattern_group_source/,
        );
        assert.doesNotMatch(
          valid(`print "\${x:-${prefix}<1-2>}"\n`),
          /pattern_numeric_range_source/,
        );
      }
    });

    test("asynchronous separators cannot end an empty condition", () => {
      for (const source of [
        "if &",
        "while &",
        "until & :",
        "if & { : }",
        "if :; then :; elif &!",
        "while # comment\n&| :",
        "until ; &",
      ])
        assert.equal(parse(source).hasError, true, source);

      for (const [source, expected] of [
        ["if : & then :; fi", ": &"],
        ["if :; then :; elif : &! then :; fi", ": &!"],
        ["until : &| :", ": &| :"],
        ["while &>out", "&>out"],
        ["if [[ x ]] : & :", "[[ x ]] "],
      ]) {
        const condition = sourceNodes(valid(source), source).findLast(
          ({ type, field }) => type === "list" && field === "condition",
        );
        assert.equal(condition?.text, expected, source);
      }
      assert.match(valid("while && :"), /and_if/);
    });

    test("function parentheses after the words of a short condition define a function in the condition", () => {
      for (const [source, definition] of [
        ["if : <in f() :; then :; fi\n", ": <in f() :"],
        ["while : >out f() :\n", ": >out f() :"],
        ["until builtin f() :\n", "builtin f() :"],
        ["if typeset f() :; then :; fi\n", "typeset f() :"],
        ["while noglob : () :\n", "noglob : () :"],
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(({ type }) => type === "function_definition")
            .map(({ text }) => text),
          [definition],
          source,
        );
        assert.equal(
          nodes.some(({ type, field }) => type === "sublist" && field),
          false,
          source,
        );
      }
      for (const source of ["if x=1 () :\n", "while x=(a) : () :\n"])
        assert.equal(parse(source).hasError, true, source);
      for (const [source, body] of [
        ["if [[ x ]] >out () :\n", "() :"],
        ["while () { : } a () :\n", "() :"],
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.equal(
          nodes.find(({ type, field }) => type === "sublist" && field)?.text,
          body,
          source,
        );
      }
    });

    test("each asynchronous list separator requires a preceding command", () => {
      for (const separators of ["& &", "; &", "&! &!", "&\n&", "& ; &|"]) {
        for (const source of [
          `: ${separators} :\n`,
          `(: ${separators} :)\n`,
          `{ : ${separators} :; }\n`,
          `if : ${separators} :\n`,
          `while : ${separators} :\n`,
          `if :; then : ${separators} :; fi\n`,
          `print $(: ${separators} :)\n`,
        ])
          assert.equal(parse(source).hasError, true, source);
      }
      for (const separators of ["&\n", "&!\n", ";\n", "&\n\n"]) {
        valid(`: ${separators} :\n`);
      }
    });

    test("redirections reject an incompatible leading process substitution", () => {
      for (const redirect of ["> <(:)", ">! <(:)", ">| <(:)", "< >(:)"]) {
        for (const prefix of ["", "cat ", "2", "{fd}"]) {
          for (const spacing of ["", " ", "\t\\\n"]) {
            if (redirect === "< >(:)" && !spacing) continue;
            const source = `${prefix}${redirect.replace(" ", spacing)}\n`;
            assert.equal(parse(source).hasError, true, source);
          }
        }
      }
      for (const redirect of ["> <(:)", ">! <(:)", ">| <(:)", "< >(:)"]) {
        for (const prefix of ["x", "''", '""', `\${x}`]) {
          assert.match(
            valid(`cat ${redirect.replace(" ", ` ${prefix}`)}\n`),
            /process_substitution/,
          );
        }
      }
      for (const redirect of [
        "> >(:)",
        "< <(:)",
        "> =(print x)",
        "< =(print x)",
        ">> <(:)",
        "<> >(:)",
        ">& <(:)",
        "<& >(:)",
        "&> <(:)",
        "<<< >(:)",
      ]) {
        assert.match(valid(`cat ${redirect}\n`), /process_substitution/);
      }
    });

    test("file redirect edits distinguish pipe-only targets from ordinary filenames", () => {
      const restricted = [
        ["<", "<(:)"],
        [">", ">(:)"],
        [">!", ">(:)"],
        [">|", ">(:)"],
        ["<>", "<(:)"],
        ["<>", ">(:)"],
      ];
      const ordinary = [
        [">>", "<(:)"],
        [">>!", "<(:)"],
        [">>|", "<(:)"],
        ["<&", "<(:)"],
        [">&", ">(:)"],
        ["&>", ">(:)"],
        [">&!", ">(:)"],
        [">&|", ">(:)"],
        ["&>!", ">(:)"],
        ["&>|", ">(:)"],
        [">>&", ">(:)"],
        [">>&!", ">(:)"],
        [">>&|", ">(:)"],
        ["&>>", ">(:)"],
        ["&>>!", ">(:)"],
        ["&>>|", ">(:)"],
        [">", "=(:)"],
        ["<", "=(:)"],
        ["<>", "=(:)"],
      ];
      for (const { pairs, allowSuffix } of [
        { pairs: restricted, allowSuffix: false },
        { pairs: ordinary, allowSuffix: true },
      ]) {
        for (const [operator, substitution] of pairs) {
          const prefix = `: ${operator} `;
          const source = `${prefix}${substitution} x\n`;
          const joined = `${prefix}${substitution}x\n`;
          const byte = prefix.length + substitution.length;
          const join = { byte, deleteBytes: 1, insert: "" };
          const separate = { byte, deleteBytes: 0, insert: " " };
          if (!allowSuffix) {
            assert.ok(parse(joined).hasError, joined);
            assert.ok(parse(source, [join]).hasError, joined);
          } else {
            const output = valid(joined);
            assert.equal(valid(source, [join]), output, joined);
            assert.deepEqual(
              sourceNodes(output, joined)
                .filter((n) => n.field === "filename")
                .map((n) => n.text),
              [`${substitution}x`],
              joined,
            );
          }
          assert.equal(valid(joined, [separate]), valid(source));
          assert.equal(valid(source, [join, separate]), valid(source));
          assert.equal(
            valid(joined, [
              { byte: prefix.length, deleteBytes: 0, insert: '""' },
            ]),
            valid(`${prefix}""${substitution}x\n`),
          );
        }
      }
    });

    test("process filename suffix restrictions survive quotation expansion and continuation edits", () => {
      const source = ": < <(:)\n";
      const byte = source.length - 1;
      const expected = valid(source);
      for (const suffix of [
        "x",
        "''",
        '""',
        String.raw`\x`,
        "$x",
        `\${x}`,
        "$(print x)",
        "`print x`",
        "$((1))",
        "{a,b}",
        "(N)",
        "<1-2>",
        "<(:)",
        "\\\nx",
      ]) {
        const changed = source.slice(0, byte) + suffix + source.slice(byte);
        const insert = { byte, deleteBytes: 0, insert: suffix };
        const remove = { byte, deleteBytes: suffix.length, insert: "" };
        assert.equal(parse(source, [insert]).hasError, true, changed);
        assert.equal(valid(changed, [remove]), expected);
        assert.equal(valid(source, [insert, remove]), expected);
      }
      for (const continuation of ["\\\n", "\\\n\\\n"]) {
        assert.equal(
          valid(source, [{ byte, deleteBytes: 0, insert: continuation }]),
          valid(source.slice(0, byte) + continuation + source.slice(byte)),
        );
      }
    });

    test("file and here string operator edits keep process suffix rules local to the operand", () => {
      for (const { prefix, suffix, accepted } of [
        { prefix: "", suffix: "\n", accepted: false },
        { prefix: "f() { ", suffix: "; }\n", accepted: false },
        { prefix: "x=$(", suffix: ")\n", accepted: false },
        { prefix: ": `", suffix: "`\n", accepted: false },
        { prefix: ": < <(", suffix: ")\n", accepted: false },
        { prefix: ": <<$(", suffix: ")\nBODY\n", accepted: true },
        { prefix: ": ${a[$(", suffix: ")]}\n", accepted: false },
      ]) {
        const source = `${prefix}: <<< <(:)x${suffix}`;
        const changed = `${prefix}: < <(:)x${suffix}`;
        const byte = prefix.length + 3;
        const edit = { byte, deleteBytes: 2, insert: "" };
        const repair = { byte, deleteBytes: 0, insert: "<<" };
        const expected = valid(source);
        assert.equal(parse(changed).hasError, !accepted, changed);
        if (accepted)
          assert.equal(valid(source, [edit]), valid(changed), changed);
        else assert.equal(parse(source, [edit]).hasError, true, changed);
        assert.equal(valid(changed, [repair]), expected);
        assert.equal(valid(source, [edit, repair]), expected);
      }
    });

    test("parenthesized filenames preserve complete redirection operators", () => {
      for (const operator of [
        ">!",
        ">|",
        ">>!",
        ">>|",
        "<&",
        ">&",
        "<>",
        ">&!",
        ">&|",
        ">>&",
        ">>&!",
        ">>&|",
        "&>",
        "&>>",
        "&>!",
        "&>|",
        "&>>!",
        "&>>|",
      ]) {
        for (const prefix of ["", "2", "{fd}"]) {
          const output = valid(`cat ${prefix}${operator}(x)\n`);
          assert.ok(
            output.includes(`redirect_operator \`${operator}\``),
            output,
          );
          assert.doesNotMatch(output, /process_substitution/);
        }
      }
      assert.match(valid("cat <<<(:)\n"), /here_string/);
      const document = valid("cat <<-(x)\nbody\n(x)\nprint after\n");
      assert.match(document, /here_document_end_text `\(x\)`/);
      assert.doesNotMatch(document, /process_substitution/);
    });

    test("dollar quote prefixes accept continuations in word and delimiter contexts", () => {
      for (const continuation of ["\\\n", "\\\n\\\n"]) {
        for (const source of [
          `x=$${continuation}'x'\n`,
          `print \${x:-$${continuation}'x'}\n`,
          `print $(print $${continuation}'x')\n`,
          `case x in $${continuation}'x') :;; esac\n`,
          `[[ x == $${continuation}'x' ]]\n`,
          `cat <<$${continuation}'E'\n$x\nE\nprint after\n`,
        ]) {
          const output = valid(source);
          assert.match(output, /dollar_single_quoted/);
          assert.match(output, /line_continuation/);
        }
      }
    });

    test("brace words preserve immediately nested patterns and substitutions", () => {
      for (const word of [
        "{(a|b)}",
        "{<1-2>}",
        "{<(print x)}",
        "{>(print x)}",
      ]) {
        assert.match(valid(`print ${word}\n`), /brace_expansion/);
      }
    });

    test("a command brace opener does not need whitespace before its body", () => {
      for (const source of [
        "{print x}\n",
        "{(print x)}\n",
        "time {:}\n",
        "for x; {print x}\n",
      ]) {
        assert.match(valid(source), /brace_group/);
      }
      for (const source of [
        "nocorrect {:}\n",
        "x=1 {:}\n",
        "function f {print x}\n",
      ]) {
        assert.equal(parse(source).hasError, true, source);
      }
    });

    test("numeric ranges do not terminate qualifier candidates or their arguments", () => {
      for (const word of ["(<1-2>)", "*(#qP:<1-2>:)", "*(e:<1-2>:)"]) {
        valid(`print ${word}\n`);
        valid(`[[ x == ${word} ]]\n`);
      }
    });

    test("case patterns preserve process substitutions at their original word positions", () => {
      for (const word of [
        "<(print x)",
        ">(print x)",
        "=(print x)",
        "[<(print x)]",
        "{<(print x)}",
        "*(#qP:<(print x):)",
      ]) {
        assert.match(
          valid(`case x in ${word}) :;; esac\n`),
          /process_substitution/,
        );
      }
      assert.doesNotMatch(
        valid("case x in pre=(print x)) :;; esac\n"),
        /process_substitution/,
      );
    });

    test("quoted parameter operands inherit literal apostrophes and braces", () => {
      for (const operand of ["{a", "'a", "$'a", `\${y:-'a}`]) {
        for (const source of [
          `print "\${x:-${operand}}"\n`,
          `cat <<E\n\${x:-${operand}}\nE\n`,
          `print $((\${x:-${operand}}))\n`,
        ])
          assert.doesNotMatch(valid(source), /single_quoted|brace_expansion/);
      }
      assert.match(valid(`print "\${x:-"a"}"\n`), /double_quoted/);
      assert.match(
        valid(`print "\${x:-$(print \${y:-{a,b}})}"\n`),
        /brace_expansion/,
      );
    });

    test("a backslash before a double quote stays literal in parameters in arithmetic and here-documents", () => {
      for (const [prefix, suffix] of [
        ['(( x["', '"] ))\n'],
        ["(( ", " ))\n"],
        ["print $(( ", " ))\n"],
        ['print "$(( ', ' ))"\n'],
        ["print $[ ", " ]\n"],
        ["for (( ", "; 0; )) do :; done\n"],
        ["cat <<E\n", "\nE\n"],
        [`(( \${y:-`, "} ))\n"],
        [`cat <<E\n\${y:-`, "}\nE\n"],
      ]) {
        const open = `${prefix}\${x:-\\"}${suffix}`;
        const closed = `${prefix}\${x:-\\"2"}${suffix}`;
        assert.ok(parse(open).hasError, open);
        const expected = valid(closed);
        const nodes = sourceNodes(expected, closed);
        assert.ok(
          nodes.some(({ type, text }) => type === "literal" && text === "\\"),
          closed,
        );
        assert.ok(
          nodes.some(
            ({ type, text }) => type === "double_quoted" && text === '"2"',
          ),
          closed,
        );
        const byte = open.indexOf("}", prefix.length);
        assert.equal(
          valid(open, [{ byte, deleteBytes: 0, insert: '2"' }]),
          expected,
          closed,
        );
      }
    });

    test("explicit quotes and command substitutions restore double quote escapes in parameters", () => {
      for (const source of [
        `print \${x:-\\"}\n`,
        `print "\${x:-\\"}"\n`,
        `(( \${y:-"\${x:-\\"}"} ))\n`,
        `cat <<E\n$(print \${x:-\\"})\nE\n`,
        `(( \${(j:":)y:-\${x:-\\"}}"} ))\n`,
      ]) {
        assert.match(valid(source), /escaped_character/, source);
      }
      for (const source of [
        `(( \${x:-"a\\"b"} ))\n`,
        `cat <<E\n\${x:-"a\\"b"}\nE\n`,
      ]) {
        assert.match(valid(source), /double_quote_escape/, source);
      }
    });

    test("parameter flags in arithmetic and here-documents count a double quote after a backslash", () => {
      for (const [prefix, suffix] of [
        ['print "$(( ', ' ))"\n'],
        ["cat <<E\n", "\nE\n"],
      ]) {
        const open = `${prefix}\${(j:\\":)x}${suffix}`;
        const closed = `${prefix}\${(j:\\"2":)x}${suffix}`;
        assert.ok(parse(open).hasError, open);
        assert.deepEqual(
          sourceNodes(valid(closed), closed)
            .filter(({ type }) => type === "flag_argument_text")
            .map(({ text }) => text),
          ['\\"2"'],
          closed,
        );
      }
    });

    test("unquoted flag arguments retain balanced literal braces", () => {
      for (const [open, close] of [
        [":", ":"],
        ["[", "]"],
        ["<", ">"],
        ["(", ")"],
      ]) {
        for (const flag of ["s", "j"]) {
          assert.match(
            valid(`print \${(${flag}${open}{{a,b}}${close})x}\n`),
            /flag_argument_text `\{\{a,b\}\}`/,
          );
        }
      }
      const fallback = valid(`print $((\${(s:{a,b}:)x}))\n`);
      assert.match(fallback, /command_substitution/);
      assert.doesNotMatch(fallback, /arithmetic_expansion/);
      assert.equal(parse(`print \${(s:{:)x}\n`).hasError, true);
      valid(`print "\${(s:{:)x}"\n`);
    });

    test("flag quotes close within their parameter operands and preserve adjacent syntax", () => {
      for (const { source, type, expected } of [
        {
          source: `v=\${(j:':)x:-a'b}`,
          type: "parameter_word",
          expected: ["a'b"],
        },
        {
          source: `v=\${(j:$':)x:-a'b}`,
          type: "parameter_word",
          expected: ["a'b"],
        },
        {
          source: `v=\${(j:':)x:-a\\'b}`,
          type: "literal",
          expected: ["a", "\\", "b"],
        },
        {
          source: `v=\${(j:":)x:+\\'}"}`,
          type: "literal",
          expected: ["\\", "'"],
        },
        {
          source: `v=\${(j:":)x#\\'a'}"}`,
          type: "parameter_pattern",
          expected: ["\\'a'"],
        },
        {
          source: `v=\${(j:":)x[1"]:-"a"}`,
          type: "subscript_source",
          expected: ['1"'],
        },
        {
          source: `v=\${(j:":)x[\\}]}"}`,
          type: "escaped_character",
          expected: ["\\}"],
        },
        {
          source: `v=\${(j:":)x[\\{a\\[b\\]]}"}`,
          type: "escaped_character",
          expected: ["\\{", "\\[", "\\]"],
        },
        {
          source: `v=\${(j:':)x[(r)a\\(b\\)]}'}`,
          type: "escaped_character",
          expected: ["\\(", "\\)"],
        },
        {
          source: `v=\${(j:":)x/a"b/c"d"}`,
          type: "parameter_pattern",
          expected: ['a"b'],
        },
        {
          source: `v=\${(j:":)x:1":2}`,
          type: "parameter_word",
          expected: ['1"', "2"],
        },
        {
          source: `v=\${(j:":)x:s/a"/b/}`,
          type: "parameter_word",
          expected: ['a"', "b"],
        },
        {
          source: `v=\${(j:":)x:-"\${y:-z}"}"}`,
          type: "double_quoted",
          expected: [`"\${y:-z}"`],
        },
        {
          source: `v=\${(j:":)x:-"\`echo \\"'\\"<<'\`"}"}`,
          type: "double_quoted",
          expected: [`"\`echo \\"'\\"<<'\`"`],
        },
        {
          source: `v=\${(j:":)x:-"$y[\`echo \\"'\\"<<'\`]"}"}`,
          type: "subscript_source",
          expected: [`\`echo \\"'\\"<<'\``],
        },
        {
          source: `v="\${(j:":)x:-"\`echo \\")\\"\`"}"}"`,
          type: "double_quote_text",
          expected: [")"],
        },
        {
          source: `v=\${(j:":)x:-$(echo \`echo \\"a\\"\`)}"}`,
          type: "escaped_character",
          expected: ['\\"', '\\"'],
        },
        {
          source: `v=\${(j:":)x:-'$y"b}`,
          type: "literal",
          expected: ["'", "b"],
        },
        {
          source: `v=\${(j:':)x:-$(ab'c}`,
          type: "literal",
          expected: ["$(ab", "c"],
        },
        {
          source: `v=\${(j:":)x:-{a,b"}}`,
          type: "literal",
          expected: ["{a,b", "}"],
        },
      ]) {
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter((node) => node.type === type)
            .map((node) => node.text),
          expected,
          source,
        );
      }
      for (const source of [
        `v=\${(j:":)x:-ab}`,
        `v=\${(j:":)x:-a"b`,
        `v=\${(j:":)x[\\}]}"`,
        `v=\${(j:":)x:-a\\"b}`,
        `v=\${(j:$':)x:-a\\'b}`,
        `v=\${(j:"":)x:-a"b}`,
        `v=\${(j:":)x:-$("b}`,
      ])
        assert.ok(parse(source).hasError, source);
    });

    test("a quote carried from a flag argument ends after value expansions close themselves", () => {
      for (const [quote, value, type] of [
        ['"', "$((1+2))", "arithmetic_expansion"],
        ['"', "$[1+\\\n2]", "arithmetic_expansion"],
        ['"', '`print \\`print a\\` ")"`', "backquote_substitution"],
        ['"', "$(print a # it's\ncat <<E\n\"\nE\n)", "command_substitution"],
        ['"', "$(cat <(print a) 'b\"c')", "command_substitution"],
        ['"', "'$(print a)'", "single_quoted"],
        ['"', "'$((1+2))'", "single_quoted"],
        ['"', `\${(j:":)y:-\`print a\`}"}`, "parameter_expansion"],
        ["'", `\${y}`, "parameter_expansion"],
        ["'", `\${(j:,:)y}`, "parameter_expansion"],
        ["'", "$(print a # c\\\nprint b)", "command_substitution"],
      ]) {
        const source = `print \${(j:${quote}:)x:-${value}}${quote}}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.ok(
          nodes.some((n) => n.type === type && n.text === value),
          source,
        );
        assert.equal(
          nodes.findLast((n) => n.type === "parameter_closing_source").text,
          `}${quote}`,
          source,
        );
      }
    });

    test("a comment quote in a value command substitution closes the quote carried from a flag argument", () => {
      const source = `print \${(j:':)x:-$(print a # it's\n)}\n`;
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes.filter((n) => n.type === "comment_text").map((n) => n.text),
        [" it's"],
      );
      assert.ok(nodes.every((n) => n.type !== "parameter_closing_source"));
      assert.ok(parse(`${source.slice(0, -1)}'}\n`).hasError);
    });

    test("a parameter that carries a quote from a flag argument ends only at its own closing brace", () => {
      for (const { source, closing } of [
        {
          source: `v=\${(j:':)x:-$(print \${(j:":)y}"})}'}\n`,
          closing: ['}"', "}'"],
        },
        {
          source: `v=\${(j:':)x:-\${(j:":)y}"}}'}\n`,
          closing: ['}"', "}'"],
        },
        {
          source: `print \${(j:":)x:-$(print \${(j:":)y:-"a"}"})}"}\n`,
          closing: ['}"', '}"'],
        },
        { source: `print \${(j:':)x:-"\${y:-a}"}'}\n`, closing: ["}'"] },
      ]) {
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter((n) => n.type === "parameter_closing_source")
            .map((n) => n.text),
          closing,
          source,
        );
      }
      for (const source of [
        `print \${(j:":)x:-$(print \${(j:":)y:-"}"})}"}\n`,
        `print \${(j:':)x:-"\${y:-a'b}"}\n`,
      ]) {
        assert.ok(parse(source).hasError, source);
      }
    });

    test("an exec option with attached source does not consume a separate operand", () => {
      for (const option of [
        "-a}x",
        "-a(x)",
        "-a<1-2>",
        "-a<(print x)",
        "-a>(print x)",
      ]) {
        const output = valid(`noglob exec ${option} /bin/echo output\n`);
        assert.match(output, /name: word\n[^\n]+literal `\/bin\/echo`/);
        assert.doesNotMatch(output, /operand:/);
      }
    });

    test("an assignment spelling after a builtin precommand modifier is a word with or without a final newline", () => {
      for (const modifier of [
        "noglob",
        "builtin",
        "command",
        "command -p",
        "exec",
        "exec -a name",
        "-",
      ]) {
        for (const target of ["x=", "x+=", "1=", "x[1]="]) {
          for (const end of ["", "\n"]) {
            const definition = `${modifier} ${target}() cmd${end}`;
            const output = valid(definition);
            assert.match(output, /function_definition/, definition);
            assert.doesNotMatch(output, /assignment_word/, definition);
            assert.equal(
              parse(`${modifier} ${target}()${end}`).hasError,
              true,
              definition,
            );
            const command = `${modifier} ${target}(a|b) cmd${end}`;
            assert.doesNotMatch(
              valid(command),
              /assignment_word|function_definition/,
              command,
            );
          }
        }
      }
      for (const source of [
        "nocorrect x=() cmd\n",
        "x=() cmd\n",
        "time x=() cmd\n",
        "! x=() cmd\n",
        "x=1 y=() cmd\n",
        ">out x=() cmd\n",
      ]) {
        const output = valid(source);
        assert.match(output, /array_assignment/, source);
        assert.doesNotMatch(output, /function_definition/, source);
      }
      assert.equal(parse("x=1 noglob y=() cmd\n").hasError, true);
    });

    test("reserved words and modifiers must occupy the complete command word", () => {
      for (const word of [
        "if",
        "while",
        "for",
        "case",
        "then",
        "esac",
        "in",
        "time",
        "function",
        "typeset",
        "exec",
        "nocorrect",
        "coproc",
        "!",
        "[[",
      ]) {
        for (const suffix of [
          "}x",
          "<1-2>",
          "(a)",
          "<(print x)",
          ">(print x)",
          "\\\n}x",
        ]) {
          const output = valid(`${word}${suffix} arg\n`);
          assert.match(output, /name: word/);
          assert.doesNotMatch(
            output,
            /keyword|precommand_modifier|conditional_command|if_clause|time_command/,
          );
        }
      }
    });

    test("arithmetic quotes preserve their raw source inside commands, subscripts and nested expansions", () => {
      for (const expression of [
        '"1',
        "'1",
        '##"',
        "##'",
        'a["1]',
        `\${x:-{}`,
      ]) {
        for (const source of [
          `((${expression}))\n`,
          `print $((${expression}))\n`,
          `print $[${expression}]\n`,
          `for ((${expression};0;)) do :; done\n`,
          `a[$((${expression}))]=x\n`,
          `[[ -n $((${expression})) ]]\n`,
        ]) {
          const output = valid(source);
          assert.doesNotMatch(
            output,
            /single_quoted|double_quoted|brace_expansion/,
          );
        }
      }
    });

    test("arithmetic lookahead falls back to shell syntax for unmatched raw delimiters", () => {
      for (const word of ['"("', "'('", "[1", "1]"]) {
        const output = valid(`print $((${word}))\n`);
        assert.match(output, /command_substitution/);
        assert.match(output, /subshell/);
        assert.doesNotMatch(output, /arithmetic_expansion/);
      }
      for (const operand of ['\\"})"', '\\"}]"']) {
        const source = `print $(( \${x:-${operand}} ))\n`;
        assert.match(valid(source), /arithmetic_expansion/, source);
      }
      assert.match(
        valid(`print $((1+$(print \${x:-{a}})))\n`),
        /brace_expansion/,
      );
    });

    test("separating arithmetic closers selects nested subshells and preserves the preceding continuation", () => {
      for (const { source, expected } of [
        {
          source: "(( a \\\n) )\n",
          expected: [
            ["subshell", 0, 10],
            ["subshell", 1, 8],
          ],
        },
        {
          source: "(( a \\\n))\n",
          expected: [["arithmetic_command", 0, 9]],
        },
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              ({ type }) =>
                type === "subshell" ||
                type === "arithmetic_command" ||
                type === "line_continuation",
            )
            .map(({ type, start, end }) => [type, start, end]),
          [...expected, ["line_continuation", 5, 6]],
          source,
        );
      }
    });

    test("parenthesized arithmetic lookahead counts a closing bracket after a backslash", () => {
      for (const source of [
        "(( x[\\[\\]] == 5 ))\n",
        "print $(( x[\\]\\[] + 1 ))\n",
        "for (( i = x[\\[\\]]; i < 6; i++ )) do :; done\n",
      ]) {
        const output = valid(source);
        assert.match(output, /arithmetic_array_reference/, source);
        assert.doesNotMatch(output, /command_substitution|subshell/, source);
      }
      for (const source of ["(( x[\\]] ))\n", "print $(( 1 \\] ))\n"]) {
        const output = valid(source);
        assert.match(output, /subshell/, source);
        assert.doesNotMatch(output, /arithmetic_(command|expansion)/, source);
      }
    });

    test("logical xor with an equals sign takes an expression on both sides at assignment precedence", () => {
      for (const [source, prefix] of [
        ["print $(( 1 ^^= 0 || 1 ))\n", "arithmetic"],
        [`print \${x[1 ^^= 0 || 1]}\n`, "arithmetic_candidate"],
      ]) {
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter((n) => n.type === `${prefix}_binary_expression`)
            .map((n) => n.text),
          ["1 ^^= 0 || 1", "0 || 1"],
        );
      }
      const source = "print $(( 1 ^^= n = 0 ))\n";
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter(
            (n) =>
              n.type === "arithmetic_binary_expression" ||
              n.type === "arithmetic_assignment_expression",
          )
          .map((n) => [n.type, n.field, n.text]),
        [
          ["arithmetic_binary_expression", "expression", "1 ^^= n = 0"],
          ["arithmetic_assignment_expression", "right", "n = 0"],
        ],
      );
    });

    test("a bare closing brace forms a condition without becoming an operator operand", () => {
      const source = "[[ ! } || ( } && } ) ]]\n";
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes.filter((n) => n.type === "word").map((n) => n.text),
        ["}", "}", "}"],
      );
      for (const condition of ["-n }", "} == x", "x = }"]) {
        assert.ok(parse(`[[ ${condition} ]]\n`).hasError, condition);
      }
    });

    test("an escaped closing bracket selects arithmetic without closing the subscript", () => {
      for (const source of ["(( x[a\\] ))\n", "print $(( x[a\\] ))\n"]) {
        const output = valid(source);
        assert.doesNotMatch(
          output,
          /command_substitution|subshell|array_subscript/,
          source,
        );
        assert.deepEqual(
          sourceNodes(output, source)
            .filter((n) =>
              [
                "arithmetic_variable",
                "arithmetic_source_fragment",
                "escaped_character",
              ].includes(n.type),
            )
            .map((n) => [n.type, n.text]),
          [
            ["arithmetic_variable", "x"],
            ["arithmetic_source_fragment", "["],
            ["arithmetic_variable", "a"],
            ["escaped_character", "\\]"],
          ],
          source,
        );
      }
    });

    test("a closing bracket in a command substitution cannot close the enclosing square arithmetic expansion", () => {
      for (const [substitution, type, body] of [
        ["`echo ]`", "backquote_substitution", "echo ]"],
        ['`echo "]"`', "backquote_substitution", 'echo "]"'],
        ["`echo \\]`", "backquote_substitution", "echo \\]"],
        ["$(echo ])", "command_substitution", "echo ]"],
      ]) {
        const expansion = `$[ ${substitution} ]`;
        const source = `print ${expansion}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              (node) =>
                node.type === "arithmetic_expansion" ||
                node.type === type ||
                node.field === "body",
            )
            .map((node) => [node.type, node.text]),
          [
            ["arithmetic_expansion", expansion],
            [type, substitution],
            ["list", body],
          ],
          source,
        );
        const incomplete = `print $[ ${substitution}\n`;
        assert.ok(parse(incomplete).hasError, incomplete);
      }
    });

    test("square arithmetic boundaries agree with enclosing lookahead", () => {
      for (const expression of [
        '$[1"["2]]',
        "$[1@[]]",
        "$[1'[]]",
        "$[(1[)]]",
        "$[[(1])]",
        "$[(1[) + $[2]]]",
        "$[a[(b[2])]]",
        "$[1\\[2]",
        "$[(1\\(2)]",
        "$[f(1\\[2)]",
        "$[1\\]2]",
        "$[1\\)2]",
        "$[(1[)\\\n]]",
      ]) {
        for (const source of [
          `print ${expression}\n`,
          `print $((1 + ${expression}))\n`,
          `a[${expression}]=x\n`,
          `cat <<END\n${expression}\nEND\n`,
        ]) {
          const output = valid(source);
          assert.match(output, /arithmetic_expansion/);
          assert.doesNotMatch(output, /command_substitution|subshell/);
        }
        assert.match(
          valid(`print \${(s:${expression}:)x}\n`),
          /flag_argument_text/,
        );
      }
    });

    test("arithmetic unbraced subscripts retain operators and shell separators", () => {
      for (const content of [
        "1",
        "a<b",
        "a>b",
        "a<(b)",
        "a b",
        "a|b",
        "a&b",
        "a;b",
        "a\nb",
        "a{b}<c",
        "a{b",
        "a(())",
        "a([])",
      ]) {
        for (const [prefix, suffix] of [
          ["print $[", "]\n"],
          ["print $((", "))\n"],
          ["((", "))\n"],
          ["print $(((", ")))\n"],
          ["print $((abs(", ")))\n"],
          ["for ((i=", ";i<1;i++)) :\n"],
        ]) {
          const source = `${prefix}$x[${content}]${suffix}`;
          const output = valid(source);
          const nodes = sourceNodes(output, source);
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "array_subscript")
              .map(({ text }) => text),
            [`[${content}]`],
            source,
          );
          assert.doesNotMatch(output, /io_file|process_substitution/, source);
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "parameter_expansion")
              .map(({ text }) => text),
            [`$x[${content}]`],
            source,
          );
        }
      }
    });

    test("unbalanced arithmetic subscripts cannot end as word prefixes", () => {
      for (const content of [
        "a([)",
        "a(()",
        "a((()",
        "a(b",
        "a[b",
        "a(])",
        ")",
        "a)b",
        "(a))",
      ]) {
        const parameter = `$x[${content}]`;
        const expression = `$[${parameter}]`;
        for (const source of [
          `print ${expression}\n`,
          `print "${expression}"\n`,
          `print $((1+${expression}))\n`,
          `cat <<END\n${expression}\nEND\n`,
          `print $[(${parameter})]\n`,
          `print $[abs(${parameter})]\n`,
          `print $[$y[${parameter}]]\n`,
        ]) {
          assert.ok(parse(source).hasError, source);
        }
      }
      for (const source of ["a[$[$x[a([)]]]=x\n", "a[$[$x[a(()]]]=x\n"]) {
        assert.ok(parse(source).hasError, source);
      }
    });

    test("nested arithmetic lookahead preserves subscript and expansion closers", () => {
      for (const expression of ["$[$x[a<b]]", "$[$x[a<(b)]]"]) {
        for (const [prefix, suffix] of [
          ["print ", "\n"],
          ["print $((1+", "))\n"],
          ["a[", "]=x\n"],
          ["cat <<END\n", "\nEND\n"],
        ]) {
          const source = prefix + expression + suffix;
          const output = valid(source);
          const nodes = sourceNodes(output, source);
          assert.deepEqual(
            nodes
              .filter(({ type }) => type === "array_subscript")
              .map(({ text }) => text),
            prefix === "a["
              ? [`[${expression}]`, expression.slice(4, -1)]
              : [expression.slice(4, -1)],
            source,
          );
          assert.ok(
            nodes.some(
              ({ type, text }) =>
                type === "arithmetic_expansion" && text === expression,
            ),
            source,
          );
          assert.doesNotMatch(output, /io_file|process_substitution/, source);
        }
        for (const source of [
          `print ${expression.slice(0, -1)}\n`,
          `print $((1+${expression.slice(0, -1)}))\n`,
          `cat <<END\n${expression.slice(0, -1)}\nEND\n`,
        ]) {
          assert.ok(parse(source).hasError, source);
        }
      }
    });

    test("commands inside arithmetic restore ordinary unbraced subscript boundaries", () => {
      for (const source of [
        "print $x[a<(b)]\n",
        "print $[$(print $x[a<(b)])]\n",
      ]) {
        const output = valid(source);
        assert.deepEqual(
          sourceNodes(output, source)
            .filter(({ type }) => type === "process_substitution")
            .map(({ text }) => text),
          ["<(b)"],
          source,
        );
      }
      assert.ok(parse("print $x[a<(b)\n").hasError);
    });

    test("escaped and quoted delimiters stay literal in every arithmetic for field", () => {
      const types = new Set([
        "arithmetic_source",
        "array_subscript",
        "escaped_character",
        "parameter_expansion",
        "double_quoted",
        "double_quote_text",
      ]);
      for (const [field, prefix, suffix] of [
        ["initializer", "", "; ;"],
        ["condition", "; ", ";"],
        ["update", "; ; ", ""],
      ]) {
        const check = (expression, expected) => {
          const source = `for (( ${prefix}${expression}${suffix} )) do :; done\n`;
          const nodes = sourceNodes(valid(source), source);
          assert.deepEqual(
            nodes
              .filter(({ type }) => types.has(type))
              .map((node) => [
                node.type === "arithmetic_source" ? node.field : node.type,
                node.text,
              ]),
            [[field, expression], ...expected],
            source,
          );
        };
        check("\\)", [["escaped_character", "\\)"]]);
        check("x[(a\\)b)]", [
          ["array_subscript", "[(a\\)b)]"],
          ["escaped_character", "\\)"],
        ]);
        for (const text of ["(", ")", "[", "]", "()", "[]"]) {
          const expression = `\${x:-"${text}"}`;
          check(expression, [
            ["parameter_expansion", expression],
            ["double_quoted", `"${text}"`],
            ["double_quote_text", text],
          ]);
        }
        check("x[a\\]", [["escaped_character", "\\]"]]);
        for (const expression of ["(a\\)", "x[(a\\)b]"]) {
          if (field === "update") {
            const source = `for (( ; ; ${expression} )) do :; done\n`;
            assert.ok(parse(source).hasError, source);
          } else {
            check(expression, [["escaped_character", "\\)"]]);
          }
        }
        const unclosed = `for (( ${prefix}\${x:-")}${suffix} )) do :; done\n`;
        assert.ok(parse(unclosed).hasError, unclosed);
      }
    });

    test("arithmetic fragments preserve every for header separator", () => {
      for (const fragment of ["@", ".", "$", "'", '"', "([1)]", "f(a;b)"]) {
        const output = valid(`for ((${fragment};0;)) do :; done\n`);
        assert.match(output, /initializer: arithmetic_source/);
        assert.match(output, /condition: arithmetic_source/);
        assert.doesNotMatch(output, /update: arithmetic_source/);
      }
    });

    test("nested unbraced subscript sources stop at their enclosing parameter", () => {
      for (const source of [
        `print \${x:-$a[1}\n`,
        `print \${x:-$a[1}after]\n`,
        `a[\${x:-$a[1}]=x\n`,
        `print $((1+\${x:-$a[1}))\n`,
        `[[ -n \${x:-$a[1} ]]\n`,
      ]) {
        const result = parse(source);
        assert.ok(result.hasError, source);
        assert.ok(
          sourceNodes(result.output, source).some(
            ({ type, text }) => type === "array_subscript" && text === "[1",
          ),
          source,
        );
      }
      assert.match(
        valid(`print \${x:-$a[{foo}]}\n`),
        /parameter_suffix_source/,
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

    test("empty single reference quotes follow the enclosing lexical quoting context", () => {
      for (const reference of [
        `\${''}`,
        `\${''x}`,
        `\${''''x}`,
        `\${''""x}`,
        `\${(U)^''x}`,
        `\${''#x}`,
        `\${'':-fallback}`,
        `\${''[1]}`,
        `\${(q)''}`,
        `\${\${''}}`,
        `\${\${x}''}`,
        `\${"\${x}"''}`,
        `\${$(print x)''}`,
        `\${$((1+2))''}`,
        `\${''\${x}''[1]:l}`,
        `\${''\\\nx}`,
      ]) {
        for (const [prefix, suffix, accepted] of [
          ["print ", "\nprint AFTER\n", true],
          ['print "$(print ', ')"\nprint AFTER\n', true],
          ['print "', '"\n', false],
          ["cat <<END\n", "\nEND\n", false],
          ["print $[", "]\n", false],
        ]) {
          const source = prefix + reference + suffix;
          if (!accepted) {
            assert.ok(parse(source).hasError, source);
            continue;
          }
          const nodes = sourceNodes(valid(source), source);
          assert.ok(
            nodes.some(
              ({ type, text }) =>
                type === "parameter_expansion" && text === reference,
            ),
            source,
          );
          assert.ok(
            nodes.some(
              ({ type, text }) =>
                type === "simple_command" && text === "print AFTER",
            ),
            source,
          );
        }
      }
      for (const reference of [
        `\${'x'}`,
        `\${x''}`,
        `\${'\${x}'}`,
        `\${$''}`,
        `\${#''x}`,
        `\${''(U)x}`,
        `\${''-fallback}`,
        `\${'\\\n'x}`,
      ]) {
        assert.ok(parse(`print ${reference}\n`).hasError, reference);
      }
    });

    test("empty reference quote nodes remain outside the actual parameter field", () => {
      for (const { reference, quotes, parameters } of [
        { reference: `\${''}`, quotes: ["single_quoted"], parameters: [] },
        {
          reference: `\${''x}`,
          quotes: ["single_quoted"],
          parameters: [["variable_name", "x"]],
        },
        {
          reference: `\${''\${x}''}`,
          quotes: ["single_quoted", "single_quoted"],
          parameters: [
            ["parameter_expansion", `\${x}`],
            ["variable_name", "x"],
          ],
        },
        {
          reference: `\${''""x}`,
          quotes: ["single_quoted", "double_quoted"],
          parameters: [["variable_name", "x"]],
        },
      ]) {
        const source = `: ${reference}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(
              ({ type }) =>
                type === "single_quoted" || type === "double_quoted",
            )
            .map(({ type, field, text }) => [type, field, text]),
          quotes.map((type) => [
            type,
            undefined,
            type === "single_quoted" ? "''" : '""',
          ]),
        );
        assert.deepEqual(
          nodes
            .filter(({ field }) => field === "parameter")
            .map(({ type, text }) => [type, text]),
          parameters,
        );
        assert.ok(!nodes.some(({ type }) => type === "single_quote_content"));
      }
    });

    test("reference quotes end in the operand that contains the closing delimiter", () => {
      for (const [reference, type, expected] of [
        [`\${"$[1]#x"}`, "array_subscript", ["[1]"]],
        [`\${"x[1"]}`, "subscript_source", ['1"']],
        [`\${"x+ab"cd"ef"}`, "double_quoted", ['"ef"']],
        [`\${'x+$(print if |)'}`, "literal", ["print", "$(print if |)"]],
        [`\${'x/$(print if |)/y'}`, "parameter_pattern", ["$(print if |)"]],
        [`\${"x#ab"cd"ef"}`, "double_quoted", ['"ef"']],
        [`\${'x:1'}`, "parameter_word", ["1'"]],
        [`\${'x:1:2'}`, "parameter_word", ["1", "2'"]],
      ]) {
        const source = `print ${reference}\n`;
        assert.deepEqual(
          sourceNodes(valid(source), source)
            .filter((node) => node.type === type)
            .map((node) => node.text),
          expected,
          source,
        );
      }
    });

    test("editing quoted references repairs nested values independently of the enclosing context", () => {
      for (const { before, after, offset, deleteBytes, insert, accepted } of [
        {
          before: `\${"$x"}`,
          after: `\${"$#x"}`,
          offset: 4,
          deleteBytes: 0,
          insert: "#",
          accepted: true,
        },
        {
          before: `\${"$x"}`,
          after: `\${"\${x}"}`,
          offset: 3,
          deleteBytes: 2,
          insert: `\${x}`,
          accepted: true,
        },
        {
          before: `\${"\${x}"}`,
          after: `\${"\${x}text"}`,
          offset: 7,
          deleteBytes: 0,
          insert: "text",
          accepted: false,
        },
        {
          before: `\${"$[1+2]"}`,
          after: `\${"$((1+2))"}`,
          offset: 3,
          deleteBytes: 6,
          insert: "$((1+2))",
          accepted: true,
        },
        {
          before: `\${"$x"}`,
          after: `\${:-"$x"}`,
          offset: 2,
          deleteBytes: 0,
          insert: ":-",
          accepted: true,
        },
      ]) {
        for (const [prefix, suffix] of [
          ["print ", "\n"],
          ['print "', '"\n'],
          ["print $(print ", ")\n"],
          ["(( ", " ))\n"],
          ["cat <<E\n", "\nE\nprint AFTER\n"],
        ]) {
          const source = prefix + before + suffix;
          const changed = prefix + after + suffix;
          const edit = { byte: prefix.length + offset, deleteBytes, insert };
          const undo = {
            byte: edit.byte,
            deleteBytes: insert.length,
            insert: before.slice(offset, offset + deleteBytes),
          };
          if (accepted) {
            assert.equal(parse(source).hasError, true, source);
            assert.equal(valid(source, [edit]), valid(changed));
            assert.equal(parse(changed, [undo]).hasError, true, source);
          } else {
            assert.equal(parse(changed).hasError, true, changed);
            assert.equal(parse(source, [edit]).hasError, true, changed);
            assert.equal(valid(changed, [undo]), valid(source));
            assert.equal(valid(source, [edit, undo]), valid(source));
          }
        }
      }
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

    test("editing parameter flag names rechecks their allowed arguments", () => {
      for (const { before, after, args, accepted } of [
        { before: "q+", after: "+", args: "", accepted: false },
        { before: "+", after: "q+", args: "", accepted: true },
        { before: "l", after: "j", args: ":5::0::X:", accepted: false },
        { before: "j", after: "l", args: ":5::0::X:", accepted: true },
        { before: "j", after: "_", args: ":x:", accepted: false },
        { before: "j", after: "g", args: ":x:", accepted: false },
        { before: "j", after: "Z", args: ":x:", accepted: false },
        { before: "g", after: "j", args: ":x:", accepted: true },
      ]) {
        for (const [prefix, suffix] of [
          ["print ", ":$after\n"],
          ['print "', ':$after"\n'],
          ["cat <<E\n", ":$after\nE\n"],
        ]) {
          const source = `${prefix}\${(${before}${args})x}${suffix}`;
          const changed = `${prefix}\${(${after}${args})x}${suffix}`;
          const edits = [
            {
              byte: prefix.length + 3,
              deleteBytes: before.length,
              insert: after,
            },
          ];
          if (accepted) assert.equal(valid(source, edits), valid(changed));
          else {
            assert.equal(parse(source, edits).hasError, true, changed);
            assert.equal(parse(changed).hasError, true, changed);
          }
        }
      }
    });

    test("fixed flag option edits preserve validation across delimiters and enclosing contexts", () => {
      for (const { before, after, byte, deleteBytes, insert } of [
        {
          before: `\${(_::)x}`,
          after: `\${(_:x:)x}`,
          byte: 5,
          deleteBytes: 0,
          insert: "x",
        },
        {
          before: `\${(g:oce:)x}`,
          after: `\${(g:ocx:)x}`,
          byte: 7,
          deleteBytes: 1,
          insert: "x",
        },
        {
          before: `\${(Z[cCn])x}`,
          after: `\${(Z[cCx])x}`,
          byte: 7,
          deleteBytes: 1,
          insert: "x",
        },
        {
          before: `\${(pg:c:)x}`,
          after: `\${(pg:$opt:)x}`,
          byte: 6,
          deleteBytes: 1,
          insert: "$opt",
        },
        {
          before: `\${(pZ:n:)x}`,
          after: `\${(pZ:\\x6e:)x}`,
          byte: 6,
          deleteBytes: 1,
          insert: "\\x6e",
        },
        {
          before: `\${(g:c\\\ne:)x}`,
          after: `\${(g:c\\\nx:)x}`,
          byte: 8,
          deleteBytes: 1,
          insert: "x",
        },
      ]) {
        for (const [prefix, suffix] of [
          ["print ", " $after\n"],
          ['print "', ':$after"\n'],
          ["cat <<E\n", ":$after\nE\n"],
          ["print $(( ", " + 1 ))\n"],
        ]) {
          const source = prefix + before + suffix;
          const changed = prefix + after + suffix;
          const edit = { byte: prefix.length + byte, deleteBytes, insert };
          const undo = {
            byte: edit.byte,
            deleteBytes: insert.length,
            insert: before.slice(byte, byte + deleteBytes),
          };
          assert.equal(parse(changed).hasError, true, changed);
          assert.equal(parse(source, [edit]).hasError, true, changed);
          assert.equal(valid(changed, [undo]), valid(source), source);
          assert.equal(valid(source, [edit, undo]), valid(source), source);
        }
      }
    });

    test("closing a replacement makes a following colon G an invalid modifier", () => {
      for (const { before, after, byte, deleteBytes, insert } of [
        {
          before: `\${x:s/a/A:G}`,
          after: `\${x:s/a/A/:G}`,
          byte: 9,
          deleteBytes: 0,
          insert: "/",
        },
        {
          before: `\${x:s/a/A/:u}`,
          after: `\${x:s/a/A/:G}`,
          byte: 11,
          deleteBytes: 1,
          insert: "G",
        },
        {
          before: `\${x:1:s/a/A/:u}`,
          after: `\${x:1:s/a/A/:G}`,
          byte: 13,
          deleteBytes: 1,
          insert: "G",
        },
        {
          before: `\${x:s/a/\${y:s!b!B!:u}/}`,
          after: `\${x:s/a/\${y:s!b!B!:G}/}`,
          byte: 19,
          deleteBytes: 1,
          insert: "G",
        },
      ]) {
        for (const [prefix, suffix] of [
          ["print ", " $after\n"],
          ['print "', ':$after"\n'],
          ["cat <<E\n", ":$after\nE\n"],
          ["print $(( ", " + 1 ))\n"],
        ]) {
          const source = prefix + before + suffix;
          const changed = prefix + after + suffix;
          const edit = { byte: prefix.length + byte, deleteBytes, insert };
          const undo = {
            byte: edit.byte,
            deleteBytes: insert.length,
            insert: before.slice(byte, byte + deleteBytes),
          };
          assert.equal(parse(changed).hasError, true, changed);
          assert.equal(parse(source, [edit]).hasError, true, changed);
          assert.equal(valid(changed, [undo]), valid(source), source);
          assert.equal(valid(source, [edit, undo]), valid(source), source);
        }
      }
      const source = "print $x:s/a/A/:G\n";
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter((n) => n.type === "literal")
          .map((n) => n.text),
        ["print", ":G"],
      );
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

    test("editing parameter source restores lexical state across flags and closing source", () => {
      const cases = [
        {
          before: `\${(j:":)x:-"\${y:-\`echo \\")\\"\`}"}"}`,
          after: `\${(j:":)x:-\${y:-\`echo \\")\\"\`}}"}`,
          accepted: true,
        },
        {
          before: `\${(j:"x:)y:-$(print \${(j*"*"*)x})}"}`,
          after: `\${(j:"x:)y:-$(case x in x) print \${(j*"*"*)x};; esac)}"}`,
          accepted: true,
        },
        {
          before: `\${(j:":)x:-a"b}`,
          after: `\${(j:":)x:-a}"b}`,
          accepted: true,
        },
        {
          before: `\${(j:":)x:-a}"b}`,
          after: `\${(j:":)x:-a"b}`,
          accepted: true,
        },
        {
          before: `\${(j:":)x:-'ab'"}`,
          after: `\${(j:":)x:-'ab"}`,
          accepted: true,
        },
        {
          before: `\${(j:":)x:-a"b}`,
          after: `\${(j:":)x:-ab}`,
          accepted: false,
        },
        {
          before: `\${(j:$(print A):)x}`,
          after: `\${(j:$(case x in x) print A;; esac):)x}`,
          accepted: true,
        },
        {
          before: `\${(j:$(print A):)x}`,
          after: `\${(j:$(cat <<'INNER'\n)\nINNER\nprint A\n):)x}`,
          accepted: true,
        },
        {
          before: `\${(j:$(ab):)x}`,
          after: `\${(j:$(a\\\nb):)x}`,
          accepted: true,
        },
        {
          before: `\${(j$X\\$Y$)x}`,
          after: `\${(j$X$Y$)x}`,
          accepted: false,
        },
        {
          before: `\${(j$X$Y$)x}`,
          after: `\${(j$X\\$Y$)x}`,
          accepted: true,
        },
        { before: `\${(j:"x:)x}"}`, after: `\${(j:"x:)x}Q"}`, accepted: true },
        { before: `\${(j:"x:)x}"}`, after: `\${(j:"x:)x"}`, accepted: false },
        { before: `\${(j:"x:)x"}`, after: `\${(j:"x:)x}"}`, accepted: true },
        {
          before: `\${(j:"x:)x}"}`,
          after: `\${(j:"x:)x:-Z}"}`,
          accepted: true,
        },
        {
          before: `\${(j:"x:)x}"}`,
          after: `\${(j:"x:)\${(q)x}}"}`,
          accepted: true,
        },
        {
          before: `\${(j:\${x:)x}}`,
          after: `\${(j:\${x:)x}TAIL}`,
          accepted: true,
        },
        { before: `\${(j:\${x:)x}}`, after: `\${(j:\${x:)x}`, accepted: false },
        { before: `\${(j:\${x:)x}`, after: `\${(j:\${x:)x}}`, accepted: true },
        {
          before: `\${(j:"x:)x}"}`,
          after: `\${(j:"x:)x}Q\\\n"}`,
          accepted: true,
        },
        {
          before: `\${(j:":j:":)x}`,
          after: `\${(j:":j:a":)x}`,
          accepted: true,
        },
        { before: `\${(j:":j:":)x}`, after: `\${(j:":j::)x}`, accepted: false },
        { before: `\${(j:":j::)x}`, after: `\${(j:":j:":)x}`, accepted: true },
        {
          before: `\${(j:':j:':)x}`,
          after: `\${(j:':j:a':)x}`,
          accepted: true,
        },
        {
          before: `\${(j:\${sep:j:}:)x}`,
          after: `\${(j:\${sep:j:a}:)x}`,
          accepted: true,
        },
        {
          before: `\${(j:\${sep:j:}:)x}`,
          after: `\${(j:\${sep:j::)x}`,
          accepted: false,
        },
        {
          before: `\${(j:\${sep:j::)x}`,
          after: `\${(j:\${sep:j:}:)x}`,
          accepted: true,
        },
        {
          before: `\${(j:$(;):)x}`,
          after: `\${(j:$(print -n x):)x}`,
          accepted: true,
        },
        {
          before: `\${(j:'a\\\nb':)x}`,
          after: `\${(j:'a\\\ncb':)x}`,
          accepted: true,
        },
      ];
      for (const { before, after, accepted } of cases) {
        for (const { prefix, suffix } of [
          { prefix: "print ", suffix: "\nprint AFTER\n" },
          { prefix: 'print "', suffix: '"\nprint AFTER\n' },
          { prefix: "cat <<E\n", suffix: "\nE\nprint AFTER\n" },
        ]) {
          const source = prefix + before + suffix;
          const target = prefix + after + suffix;
          let start = 0;
          while (source[start] === target[start]) start++;
          let end = 0;
          while (
            end < source.length - start &&
            end < target.length - start &&
            source[source.length - end - 1] === target[target.length - end - 1]
          )
            end++;
          const fresh = parse(target);
          const edited = parse(source, [
            {
              byte: start,
              deleteBytes: source.length - end - start,
              insert: target.slice(start, target.length - end),
            },
          ]);
          assert.equal(fresh.hasError, !accepted, target + fresh.output);
          assert.equal(edited.hasError, fresh.hasError, target + edited.output);
          if (accepted) assert.equal(edited.output, fresh.output, target);
        }
      }
    });

    test("editing substring separators restores operand and modifier ownership", () => {
      const cases = [
        {
          before: `\${x::1}`,
          byte: 5,
          deleteBytes: 1,
          insert: "=",
          after: `\${x::=}`,
        },
        {
          before: `\${x::=}`,
          byte: 5,
          deleteBytes: 1,
          insert: "1",
          after: `\${x::1}`,
        },
        {
          before: `\${x:}`,
          byte: 4,
          deleteBytes: 0,
          insert: ":",
          after: `\${x::}`,
        },
        {
          before: `\${x::}`,
          byte: 4,
          deleteBytes: 1,
          insert: "",
          after: `\${x:}`,
        },
        {
          before: `\${x:1:2}`,
          byte: 7,
          deleteBytes: 0,
          insert: ":h",
          after: `\${x:1:2:h}`,
        },
        {
          before: `\${x:1:2:h}`,
          byte: 7,
          deleteBytes: 2,
          insert: "",
          after: `\${x:1:2}`,
        },
        {
          before: `\${x:1:2:h}`,
          byte: 8,
          deleteBytes: 1,
          insert: "s/b/B/",
          after: `\${x:1:2:s/b/B/}`,
        },
        {
          before: `\${x:x}`,
          byte: 4,
          deleteBytes: 1,
          insert: "h",
          after: `\${x:h}`,
        },
        {
          before: `\${x:h}`,
          byte: 4,
          deleteBytes: 1,
          insert: "x",
          after: `\${x:x}`,
          error: true,
        },
        {
          before: `\${x:1:2:3}`,
          byte: 8,
          deleteBytes: 1,
          insert: "h",
          after: `\${x:1:2:h}`,
        },
        {
          before: `\${x::h}`,
          byte: 5,
          deleteBytes: 1,
          insert: "1",
          after: `\${x::1}`,
        },
        {
          before: `\${x::1}`,
          byte: 5,
          deleteBytes: 1,
          insert: "h",
          after: `\${x::h}`,
        },
        {
          before: `\${x:0:2:q}`,
          byte: 6,
          deleteBytes: 1,
          insert: `\${n:-2}`,
          after: `\${x:0:\${n:-2}:q}`,
        },
        {
          before: `\${x:0:2:q}`,
          byte: 6,
          deleteBytes: 1,
          insert: "$((1?2:3))",
          after: `\${x:0:$((1?2:3)):q}`,
        },
        {
          before: `\${x:1:2:h}`,
          byte: 8,
          deleteBytes: 0,
          insert: "\\\n",
          after: `\${x:1:2:\\\nh}`,
        },
        {
          before: `\${x::=}`,
          byte: 5,
          deleteBytes: 0,
          insert: "\\\n",
          after: `\${x::\\\n=}`,
        },
      ];
      for (const item of cases) {
        assert.equal(
          item.before.slice(0, item.byte) +
            item.insert +
            item.before.slice(item.byte + item.deleteBytes),
          item.after,
        );
        for (const { prefix, suffix } of [
          { prefix: "print ", suffix: "\nprint AFTER\n" },
          { prefix: 'print "', suffix: '"\nprint AFTER\n' },
          { prefix: "cat <<E\n", suffix: "\nE\nprint AFTER\n" },
        ]) {
          const source = prefix + item.before + suffix;
          const target = prefix + item.after + suffix;
          const fresh = parse(target);
          const edited = parse(source, [
            {
              byte: prefix.length + item.byte,
              deleteBytes: item.deleteBytes,
              insert: item.insert,
            },
          ]);
          assert.equal(
            fresh.hasError,
            item.error ?? false,
            target + fresh.output,
          );
          assert.equal(edited.hasError, fresh.hasError, target + edited.output);
          if (!fresh.hasError)
            assert.equal(edited.output, fresh.output, target);
        }
      }
    });

    test("continuations preserve token roles across command and quoted contexts", () => {
      for (const { source, byte, node } of [
        {
          source: ": && :\n",
          byte: 3,
          node: "and_if",
        },
        {
          source: ": || :\n",
          byte: 3,
          node: "or_if",
        },
        {
          source: "cat >!out\n",
          byte: 5,
          node: "redirect_operator",
        },
        {
          source: "f() :\n",
          byte: 1,
          node: "function_definition",
        },
        {
          source: "((1))\n",
          byte: 1,
          node: "arithmetic_command",
        },
        {
          source: "((1))\n",
          byte: 4,
          node: "arithmetic_command",
        },
        {
          source: 'print "$(print x)"\n',
          byte: 8,
          node: "command_substitution",
        },
        {
          source: `print "\${x}"\n`,
          byte: 8,
          node: "parameter_expansion",
        },
      ]) {
        const continued = `${source.slice(0, byte)}\\\n${source.slice(byte)}`;
        const tree = valid(continued);
        assert.ok(tree.includes(node), continued);
        assert.match(tree, /line_continuation/);
        assert.equal(
          valid(source, [{ byte, deleteBytes: 0, insert: "\\\n" }]),
          tree,
        );
        assert.equal(
          valid(continued, [{ byte, deleteBytes: 2, insert: "" }]),
          valid(source),
        );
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

    test("only outer continuation removal joins descriptors and case terminators", () => {
      const body = "case x in x) print 2\\\n>out;\\\n; esac";
      for (const { source, joined } of [
        { source: body, joined: false },
        { source: `print $(${body})`, joined: false },
        { source: `print \`${body}\``, joined: true },
        { source: `cat <<E\n$(${body})\nE\n`, joined: true },
      ]) {
        const tree = valid(source);
        assert.equal(tree.includes("io_number"), joined, source);
        assert.equal(tree.includes("case_break"), joined, source);
        assert.equal(
          (tree.match(/line_continuation/g) ?? []).length,
          2,
          source,
        );
      }
    });

    test("only outer continuation removal joins process substitutions, array assignments and numeric ranges", () => {
      for (const { body, node } of [
        { body: "cat <\\\n(:)", node: "process_substitution" },
        { body: "x=\\\n(1 2)", node: "array_assignment" },
        { body: "cat <1\\\n-2>out", node: "pattern_numeric_range_source" },
      ])
        for (const { source, joined } of [
          { source: `${body}\n`, joined: false },
          { source: `print $(${body})\n`, joined: false },
          { source: `print \`${body}\`\n`, joined: true },
          { source: `cat <<E\n$(${body})\nE\n`, joined: true },
        ]) {
          const tree = valid(source);
          assert.equal(tree.includes(node), joined, source);
          assert.equal(
            (tree.match(/line_continuation/g) ?? []).length,
            1,
            source,
          );
        }
      assert.ok(valid("print =\\\n(:)\n").includes("process_substitution"));
      for (const source of [
        "print hi >\\\n(read l; print got $l)\n",
        "x=\\\n(1;2)\n",
        "cat <1\\\n-2>\n",
        "[[ x =~ <\\\n(:) ]]\n",
        "[[ x =~ <\\\n1-2> ]]\n",
      ])
        assert.ok(parse(source).hasError, source);
    });

    test("case separator edits preserve terminator tokens and following items", () => {
      for (const { open, close } of [
        { open: "in", close: "esac" },
        { open: "in", close: "}" },
        { open: "{", close: "esac" },
        { open: "{", close: "}" },
      ]) {
        for (const terminator of [";;", ";&", ";|"]) {
          const source = `case x ${open} x) :${terminator} y) :;; ${close}\n`;
          const byte = source.indexOf(terminator) + terminator.length;
          const fresh = valid(source);
          for (const insert of [";", "; ; # BETWEEN\n"]) {
            const changed = source.slice(0, byte) + insert + source.slice(byte);
            const add = { byte, deleteBytes: 0, insert };
            const remove = { byte, deleteBytes: insert.length, insert: "" };
            assert.equal(valid(source, [add]), valid(changed));
            assert.equal(valid(changed, [remove]), fresh);
            assert.equal(valid(source, [add, remove]), fresh);
          }
          const invalid = `${source.slice(0, byte)};;${source.slice(byte)}`;
          assert.equal(
            parse(source, [{ byte, deleteBytes: 0, insert: ";;" }]).hasError,
            true,
          );
          assert.equal(
            valid(invalid, [{ byte, deleteBytes: 2, insert: "" }]),
            fresh,
          );
        }
      }
    });

    test("case item terminator removal preserves matching tails and repairs mixed endings", () => {
      for (const open of ["in", "{"]) {
        for (const close of ["esac", "}"]) {
          for (const body of ["", ":;", "{ :; }"]) {
            for (const terminator of [";;", ";&", ";|"]) {
              const head = `case x ${open} x) ${body} `;
              const source = `${head}${terminator} ${close}`;
              const omitted = `${head} ${close}`;
              const remove = {
                byte: head.length,
                deleteBytes: terminator.length,
                insert: "",
              };
              const restore = {
                byte: head.length,
                deleteBytes: 0,
                insert: terminator,
              };
              if ((open === "in") === (close === "esac")) {
                assert.equal(valid(source, [remove]), valid(omitted), omitted);
              } else {
                assert.equal(parse(omitted).hasError, true, omitted);
                assert.equal(parse(source, [remove]).hasError, true, omitted);
              }
              assert.equal(valid(omitted, [restore]), valid(source), source);
              assert.equal(
                valid(source, [remove, restore]),
                valid(source),
                source,
              );
            }
          }
        }
      }
    });

    for (const keyword of ["for", "select"]) {
      test(`${keyword} word header completion distinguishes comments and terminators from word source`, () => {
        const header = `${keyword} x in a b :`;
        for (const { ending, complete } of [
          { ending: "\n", complete: true },
          { ending: ";", complete: true },
          { ending: " # comment", complete: true },
          { ending: " # comment\n", complete: true },
          { ending: " ", complete: false },
          { ending: "#comment", complete: false },
          { ending: " '#comment'", complete: false },
          { ending: "\\\n", complete: false },
        ]) {
          const source = header + ending;
          const add = { byte: header.length, deleteBytes: 0, insert: ending };
          const remove = {
            byte: header.length,
            deleteBytes: ending.length,
            insert: "",
          };
          assert.equal(parse(source).hasError, !complete, source);
          assert.equal(parse(header, [add]).hasError, !complete, source);
          assert.equal(parse(source, [remove]).hasError, true, header);
          if (complete) assert.equal(valid(header, [add]), valid(source));
        }
      });
    }

    test("positional short for preserves structural bodies and in-list separators across command sources", () => {
      for (const [prefix, suffix] of [
        ["", "\nprint AFTER\n"],
        ["f() { ", "; }\n"],
        ['print "$(', ')"\n'],
        ["print `", "`\n"],
        ["a[$(", ")]=x\n"],
        ["cat <<$(", ")\nBODY\n"],
        ["cat <<E\n$(", ")\nE\nprint AFTER\n"],
      ]) {
        for (const body of [
          "{ :; }",
          "((++i))",
          "() :",
          "[[ x ]]",
          "if :; then :; fi",
          "x=1",
          "> /dev/null",
        ]) {
          const source = `${prefix}for x ${body}${suffix}`;
          const nodes = sourceNodes(valid(source), source);
          const loop = nodes.find(({ type }) => type === "for_clause");
          assert.ok(loop, source);
          assert.equal(loop.text, `for x ${body}`, source);
          assert.equal(
            nodes.find(
              ({ field, depth }) =>
                field === "body" && depth === loop.depth + 2,
            )?.text,
            body,
            source,
          );
          assert.equal(
            nodes.some(({ type }) => type === "loop_words"),
            false,
            source,
          );
          valid(`${prefix}for x in a; ${body}${suffix}`);
        }
        const withIn = `${prefix}for x in a { :; }${suffix}`;
        assert.equal(parse(withIn).hasError, true, withIn);
      }
      for (const source of ["for x :", 'for x print "$x"', 'for x "name"'])
        assert.equal(parse(source).hasError, true, source);
    });

    test("select header and body edits preserve classification across command sources", () => {
      for (const [prefix, suffix] of [
        ["", ""],
        ["f() { ", "; }\n"],
        ['echo "$(', ')"\n'],
        ["a[$(", ")]=x\n"],
        ["cat <<$(", ")\nBODY\n"],
      ]) {
        for (const { before, remove, insert, after } of [
          {
            before: "select x",
            remove: "",
            insert: " :",
            after: "select x :",
          },
          {
            before: "select x (a b)",
            remove: "",
            insert: " :",
            after: "select x (a b) :",
          },
          {
            before: "select x (a b)",
            remove: " (",
            insert: "\n(",
            after: "select x\n(a b)",
          },
          {
            before: "select x (a b) :",
            remove: "(a b)",
            insert: "in a b;",
            after: "select x in a b; :",
          },
          {
            before: "select x (a b) :",
            remove: ":",
            insert: "do :; done",
            after: "select x (a b) do :; done",
          },
          {
            before: "select x (a b)",
            remove: "(a b)",
            insert: "((a + b))",
            after: "select x ((a + b))",
          },
        ]) {
          const byte = remove ? before.indexOf(remove) : before.length;
          assert.ok(byte >= 0);
          assert.equal(
            before.slice(0, byte) + insert + before.slice(byte + remove.length),
            after,
          );
          const source = prefix + before + suffix;
          const changed = prefix + after + suffix;
          const edit = {
            byte: prefix.length + byte,
            deleteBytes: remove.length,
            insert,
          };
          const undo = {
            byte: prefix.length + byte,
            deleteBytes: insert.length,
            insert: remove,
          };
          const initial = valid(source);
          assert.equal(valid(source, [edit]), valid(changed), changed);
          assert.equal(valid(changed, [undo]), initial, source);
          assert.equal(valid(source, [edit, undo]), initial, source);
        }
      }
    });

    test("select body insertion keeps following control operators outside the loop", () => {
      for (const header of ["select x", "select x (a b)", "select x in a b;"]) {
        for (const operator of ["&&", "||", "|", "|&", "&", "&!", "&|"]) {
          const body = " { :; }";
          const source = `${header} ${operator} :`;
          const changed = `${header}${body} ${operator} :`;
          const initial = valid(source);
          const expected = valid(changed);
          for (const [text, output] of [
            [source, initial],
            [changed, expected],
          ]) {
            const loop = sourceNodes(output, text).find(
              (node) => node.type === "select_clause",
            );
            assert.ok(loop && loop.end <= text.indexOf(operator), output);
          }
          assert.equal(
            valid(source, [
              { byte: header.length, deleteBytes: 0, insert: body },
            ]),
            expected,
            changed,
          );
          assert.equal(
            valid(changed, [
              { byte: header.length, deleteBytes: body.length, insert: "" },
            ]),
            initial,
            source,
          );
        }
      }
    });

    test("select EOF comment edits preserve header and body boundaries", () => {
      for (const header of [
        "select x",
        "select x (a b)",
        "select x in a b :",
      ]) {
        const source = `${header} # tail`;
        const changed = `${source}\n`;
        const edit = { byte: source.length, deleteBytes: 0, insert: "\n" };
        const undo = { byte: source.length, deleteBytes: 1, insert: "" };
        assert.equal(valid(source, [edit]), valid(changed), changed);
        assert.equal(valid(changed, [undo]), valid(source), source);
        assert.equal(valid(source, [edit, undo]), valid(source), source);
      }
    });

    test("a redirected anonymous group body precedes arguments in every command source", () => {
      for (const [prefix, suffix] of [
        ["", "\n"],
        ['echo "$(', ')"\n'],
        ["print $x[$(", ")]\n"],
        ["a[$(", ")]=x\n"],
        ["print $(( x[$(", ")] ))\n"],
      ]) {
        for (const body of ["{ :; }", "(:)"]) {
          for (const redirections of [">o", "2>o <i", ">o\\\n"]) {
            const source = `${prefix}() ${redirections} ${body} case a in b${suffix}`;
            const nodes = sourceNodes(valid(source), source);
            assert.deepEqual(
              nodes
                .filter((n) => n.field === "argument")
                .map((n) => n.text)
                .slice(-4),
              ["case", "a", "in", "b"],
              source,
            );
            assert.ok(!nodes.some((n) => n.type === "case_clause"), source);
          }
          const separated = `${prefix}if :; then () >o\n${body} fi${suffix}`;
          assert.ok(
            !sourceNodes(valid(separated), separated).some(
              (n) => n.field === "argument" && n.text === "fi",
            ),
            separated,
          );
          const inline = `${prefix}if :; then () >o ${body} fi${suffix}`;
          assert.ok(parse(inline).hasError, inline);
        }
      }
    });

    test("loop parentheses preserve word lists and anonymous function bodies across command sources", () => {
      for (const [prefix, suffix, outerContinuation] of [
        ["", "\nprint AFTER\n", false],
        ["f() { ", "; }\nprint AFTER\n", false],
        ['echo "$(', ')"\nprint AFTER\n', false],
        ["echo `", "`\nprint AFTER\n", true],
        ["a[$(", ")]=x\nprint AFTER\n", false],
        ["cat <<$(", ")\nBODY\n", false],
        ["cat <<E\n$(", ")\nE\nprint AFTER\n", true],
      ]) {
        for (const { head, tail, separated } of [
          { head: "for x", tail: " :", separated: false },
          { head: "for x;", tail: " :", separated: true },
          { head: "foreach x", tail: " :; end", separated: false },
          { head: "select x", tail: " :", separated: false },
        ]) {
          for (const gap of ["", " ", "\n", "\\\n"]) {
            if (separated && gap !== "") continue;
            const source = `${prefix}${head} (${gap})${tail}${suffix}`;
            const adjacent =
              gap === "" || (gap === "\\\n" && outerContinuation);
            const result = parse(source);
            assert.equal(result.status, 0, result.output + source);
            assert.equal(result.hasError, false, result.output + source);
            const nodes = sourceNodes(result.output, source);
            const loop = nodes.find(
              ({ type }) => type === "for_clause" || type === "select_clause",
            );
            assert.ok(loop, source);
            const children = nodes.filter(
              ({ start, end, depth }) =>
                start >= loop.start && end <= loop.end && depth > loop.depth,
            );
            assert.equal(
              children.some(({ type }) => type === "loop_words"),
              !separated && !adjacent,
              source,
            );
            assert.equal(
              children.some(({ type }) => type === "function_definition"),
              adjacent,
              source,
            );
            assert.equal(
              children.some(({ type }) => type === "subshell"),
              separated && !adjacent,
              source,
            );
            if (head === "foreach x")
              assert.ok(
                children.some(({ type }) => type === "end_keyword"),
                source,
              );
          }
        }
      }
    });

    test("positional foreach keeps the maximal name list before a structural body", () => {
      for (const { loop, names, body } of [
        { loop: "foreach x y end", names: ["x", "y"], body: null },
        {
          loop: "foreach x print BODY; end",
          names: ["x", "print", "BODY"],
          body: null,
        },
        {
          loop: "foreach x; print BODY; end",
          names: ["x"],
          body: "print BODY;",
        },
        {
          loop: "foreach x ((++i)) end",
          names: ["x"],
          body: "((++i))",
        },
        {
          loop: "foreach x [[ x ]] end",
          names: ["x"],
          body: "[[ x ]]",
        },
        {
          loop: "foreach x if :; then :; fi; end",
          names: ["x"],
          body: "if :; then :; fi;",
        },
        {
          loop: "foreach x x=1; end",
          names: ["x"],
          body: "x=1;",
        },
        {
          loop: "foreach x > /dev/null; end",
          names: ["x"],
          body: "> /dev/null;",
        },
      ]) {
        const source = `${loop}\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes.filter(({ type }) => type === "name").map(({ text }) => text),
          names,
          source,
        );
        assert.equal(
          nodes.find(({ field }) => field === "body")?.text.trim() ?? null,
          body,
          source,
        );
        assert.equal(
          nodes.find(({ type }) => type === "for_clause")?.text,
          loop,
          source,
        );
        assert.equal(
          nodes.some(({ field }) => field === "words"),
          false,
        );
        assert.equal(
          nodes.filter(({ type }) => type === "end_keyword").length,
          1,
        );
        assert.ok(
          nodes.some(
            ({ type, text }) =>
              type === "simple_command" && text === "print AFTER",
          ),
          source,
        );
      }
      for (const source of [
        "foreach x :; end",
        'foreach x "name"; end',
        "foreach x name-x; end",
        "foreach x noglob :; end",
        "foreach x ((++i))",
        "foreach x end end",
      ])
        assert.equal(parse(source).hasError, true, source);
    });

    test("blank lines and comments between loop names and in continue the header", () => {
      const parts = (source, edits) =>
        sourceNodes(valid(source, edits), source)
          .filter(({ type }) => /^(loop_words|simple_command)$/.test(type))
          .map(({ type, text }) => [type, text]);
      for (const source of [
        "foreach x y\n\nin a b;\n:; end\n",
        "foreach x y # names\n# more\nin a b\n:\nend\n",
        "foreach x\n\nin a b; { : }\n",
        "for x y\n\n# names\nin a b; do :; done\n",
        "for x\n# name\nin a b; :\n",
        "select x\n\nin a b; do :; done\n",
      ])
        assert.deepEqual(
          parts(source),
          [
            ["loop_words", "in a b"],
            ["simple_command", ":"],
          ],
          source,
        );
      assert.deepEqual(parts("foreach x\n; in a b; :; end\n"), [
        ["simple_command", "in a b"],
        ["simple_command", ":"],
      ]);
      const edited = "foreach x y \n# names\nin a b; # header\n:; end\n";
      assert.equal(
        valid("foreach x y # names\nin a b; # header\n:; end\n", [
          { byte: 12, deleteBytes: 0, insert: "\n" },
        ]),
        valid(edited),
      );
    });

    test("foreach header edits preserve body forms across command sources", () => {
      for (const [prefix, suffix] of [
        ["", "\n"],
        ["f() { ", "; }\n"],
        ['echo "$(', ')"\n'],
        ["echo `", "`\n"],
        ["a[$(", ")]=x\n"],
        ["cat <<$(", ")\nBODY\n"],
      ]) {
        for (const { before, remove, insert, after } of [
          {
            before: "foreach x; end",
            remove: ";",
            insert: "",
            after: "foreach x end",
          },
          {
            before: "foreach x; ((++i)); end",
            remove: ";",
            insert: "",
            after: "foreach x ((++i)); end",
          },
          {
            before: "foreach x; if :; then :; fi; end",
            remove: ";",
            insert: "",
            after: "foreach x if :; then :; fi; end",
          },
          {
            before: "foreach x; print BODY; end",
            remove: ";",
            insert: "",
            after: "foreach x print BODY; end",
          },
          {
            before: "foreach x (a b) :; end",
            remove: "(a b)",
            insert: "in a b;",
            after: "foreach x in a b; :; end",
          },
          {
            before: "foreach x (a b) { :; }",
            remove: "(a b)",
            insert: "in a b;",
            after: "foreach x in a b; { :; }",
          },
          {
            before: "foreach x (a b) do :; done",
            remove: "(a b)",
            insert: "in a b;",
            after: "foreach x in a b; do :; done",
          },
          {
            before: "foreach x in a b; :; end",
            remove: " in a b",
            insert: "",
            after: "foreach x; :; end",
          },
          {
            before: "foreach x (a b) { :; }",
            remove: "(a b) ",
            insert: "",
            after: "foreach x { :; }",
          },
          {
            before: "foreach x (a b) do :; done",
            remove: "(a b) ",
            insert: "",
            after: "foreach x do :; done",
          },
          {
            before: "foreach x # header\nin a b; :; end",
            remove: "x # header",
            insert: "x; # header",
            after: "foreach x; # header\nin a b; :; end",
          },
          {
            before: "foreach x (a) case x in x) :;; esac; end",
            remove: "(a)",
            insert: "in a;",
            after: "foreach x in a; case x in x) :;; esac; end",
          },
          {
            before: "foreach x in a; :; end",
            remove: "x in",
            insert: "x # name\nin",
            after: "foreach x # name\nin a; :; end",
          },
          {
            before: "foreach x in a; :; end",
            remove: "a;",
            insert: "a # header\n",
            after: "foreach x in a # header\n :; end",
          },
          {
            before: "foreach x in a b :; end",
            remove: "b :",
            insert: "b; :",
            after: "foreach x in a b; :; end",
          },
        ]) {
          const byte = before.indexOf(remove);
          assert.ok(byte >= 0);
          assert.equal(
            before.slice(0, byte) + insert + before.slice(byte + remove.length),
            after,
          );
          const source = prefix + before + suffix;
          const changed = prefix + after + suffix;
          const edit = {
            byte: prefix.length + byte,
            deleteBytes: remove.length,
            insert,
          };
          const undo = {
            byte: prefix.length + byte,
            deleteBytes: insert.length,
            insert: remove,
          };
          const initial = valid(source);
          assert.equal(valid(source, [edit]), valid(changed), changed);
          assert.equal(valid(changed, [undo]), initial, source);
          assert.equal(valid(source, [edit, undo]), initial, source);
        }
      }
    });

    for (const { name, head, brace } of [
      { name: "a brace if", head: "if [[ x ]] { :; }", brace: true },
      {
        name: "a then to brace transition",
        head: "if false; then :; elif [[ x ]] { :; }",
        brace: true,
      },
      {
        name: "consecutive brace branches",
        head: "if [[ x ]] { :; } elif [[ x ]] { :; }",
        brace: true,
      },
      {
        name: "a brace to then transition",
        head: "if [[ x ]] { :; } elif false; then :;",
        brace: false,
      },
      {
        name: "consecutive then branches",
        head: "if false; then :; elif false; then :;",
        brace: false,
      },
    ]) {
      test(`${name} uses its final branch to determine the terminator`, () => {
        for (const { tail, accepted } of [
          { tail: "", accepted: false },
          { tail: " ", accepted: false },
          { tail: "\n", accepted: brace },
          { tail: "\nprint AFTER\n", accepted: brace },
          { tail: "; print AFTER\n", accepted: brace },
          { tail: " # comment", accepted: brace },
          { tail: " # comment\nprint AFTER\n", accepted: brace },
          { tail: " fi", accepted: true },
          { tail: " fi > /dev/null | :", accepted: true },
          { tail: " else { :; }", accepted: brace },
          { tail: " else { :; } fi", accepted: !brace },
          { tail: " else\n{ :; }", accepted: brace },
          { tail: " else\n{ :; } fi", accepted: !brace },
          { tail: " else; { :; }", accepted: brace },
          { tail: " else; { :; } fi", accepted: !brace },
          { tail: " else # comment\n{ :; }", accepted: brace },
          { tail: " else # comment\n{ :; } fi", accepted: !brace },
          { tail: " else :; fi", accepted: true },
          { tail: " else > /dev/null { :; } fi", accepted: true },
          { tail: " else > /dev/null { :; }", accepted: false },
          { tail: " > /dev/null\n", accepted: false },
          { tail: " | :", accepted: false },
          { tail: " && :", accepted: false },
          { tail: " &", accepted: false },
          { tail: "\nfi", accepted: !brace },
        ]) {
          const source = head + tail;
          if (!accepted) {
            assert.equal(parse(source).hasError, true, source);
            continue;
          }
          const nodes = sourceNodes(valid(source), source);
          const after = nodes.find(
            (node) =>
              node.type === "simple_command" && node.text === "print AFTER",
          );
          if (source.includes("print AFTER")) {
            assert.ok(after, source);
            assert.ok(
              nodes.every(
                (node) => node.type !== "if_clause" || node.end <= after.start,
              ),
              source,
            );
          }
        }
      });
    }

    test("a brace if requires its own terminator before an enclosing closer", () => {
      for (const [prefix, suffix] of [
        ["{ ", " }"],
        ["(", ")"],
        ["x=$(", ")"],
        ["x=`", "`"],
        ["case x in x) ", ";; esac"],
        ["case x in x) ", ";& esac"],
        ["case x in x) ", ";| esac"],
      ]) {
        const head = `${prefix}if false; then :; elif [[ x ]] { :; }`;
        assert.equal(parse(head + suffix).hasError, true, head + suffix);
        valid(`${head}\n${suffix}`);
        valid(`${head} fi${suffix}`);
      }
    });

    test("mixed inner branches leave following elif and else clauses with the outer if", () => {
      for (const ending of [";", " fi;", " else { print INNER_ELSE; };"]) {
        const inner = `if false; then :; elif [[ x ]] { print INNER; }${ending}`;
        const source = `if false; then ${inner} elif false; then print OUTER_ELIF; else print OUTER_ELSE; fi\nprint AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const clauses = nodes.filter((node) => node.type === "if_clause");
        assert.equal(clauses.length, 2, source);
        const [outer, nested] = clauses;
        assert.equal(nested.start, source.indexOf(inner), source);
        assert.equal(
          nested.end,
          source.indexOf(inner) + inner.length - 1,
          source,
        );
        assert.equal(outer.start, 0, source);
        for (const label of ["OUTER_ELIF", "OUTER_ELSE"]) {
          const command = nodes.find(
            (node) =>
              node.type === "simple_command" && node.text === `print ${label}`,
          );
          assert.ok(command, source);
          assert.ok(
            nested.end < command.start && command.end < outer.end,
            source,
          );
        }
        assert.ok(outer.end < source.indexOf("print AFTER"), source);
      }
    });

    test("mixed if branches keep their owners inside command source lookahead", () => {
      const body =
        "if [[ x ]] { :; } elif false; then :; elif [[ x ]] { :; } else { :; }";
      for (const [prefix, suffix] of [
        ["a[$(", ")]=x\n"],
        ["a[`", "`]=x\n"],
        ["print ${x[$(", ")]}\n"],
        ["cat <<$(", `)\nBODY\n$(${body})\n`],
      ]) {
        const source = `${prefix}${body}${suffix}print AFTER\n`;
        const nodes = sourceNodes(valid(source), source);
        const clauses = nodes.filter((node) => node.type === "if_clause");
        assert.equal(clauses.length, 1, source);
        assert.equal(clauses[0].text, body, source);
        assert.equal(
          nodes.filter((node) => node.type === "if_branch").length,
          3,
          source,
        );
        assert.equal(
          nodes.filter((node) => node.type === "else_clause").length,
          1,
          source,
        );
      }
    });

    test("compound body closer removal and repair preserve delimiter requirements", () => {
      for (const [source, closing] of [
        ["if false; then :;", " fi"],
        ["if [[ x ]] { :;", " };"],
        ["if [[ x ]] (:", ")"],
        ["if :; then :; elif false; then :;", " fi"],
        ["select x (a) do :;", " done"],
        ["select x (a) { :;", " }"],
        ["select x; (:", ")"],
        ["foreach x in a; :;", " end"],
        ["foreach x in a; do :;", " done"],
        ["foreach x in a; { :;", " }"],
        ["foreach x; :;", " end"],
        ["foreach x", " end"],
        ["foreach x ((++i))", " end"],
        ["foreach x if :; then :; fi;", " end"],
        ["foreach x do :;", " done"],
        ["foreach x { :;", " }"],
      ]) {
        const complete = source + closing;
        assert.equal(parse(source).hasError, true, source);
        assert.equal(
          valid(source, [
            { byte: source.length, deleteBytes: 0, insert: closing },
          ]),
          valid(complete),
          complete,
        );
        assert.equal(
          parse(complete, [
            { byte: source.length, deleteBytes: closing.length, insert: "" },
          ]).hasError,
          true,
          source,
        );
      }
    });

    test("editing square arithmetic brackets preserves their owner and closing boundary", () => {
      for (const { before, after, byte, deleteBytes, insert, accepted } of [
        {
          before: '$[1"["2]]',
          after: '$[1"["2]',
          byte: 8,
          deleteBytes: 1,
          insert: "",
          accepted: false,
        },
        {
          before: "$[(1[)]]",
          after: "$[(1[)]",
          byte: 7,
          deleteBytes: 1,
          insert: "",
          accepted: false,
        },
        {
          before: "$[(1[)]]",
          after: "$[(1\\[)]]",
          byte: 4,
          deleteBytes: 0,
          insert: "\\",
          accepted: true,
        },
        {
          before: "$[(1[) + $[2]]]",
          after: "$[(1[) + $[3]]]",
          byte: 11,
          deleteBytes: 1,
          insert: "3",
          accepted: true,
        },
        {
          before: "$[1\\[2]]",
          after: "$[1[2]]",
          byte: 3,
          deleteBytes: 1,
          insert: "",
          accepted: true,
        },
        {
          before: "$[1@[]]",
          after: "$[1@\\\n[]]",
          byte: 4,
          deleteBytes: 0,
          insert: "\\\n",
          accepted: true,
        },
      ]) {
        for (const [prefix, suffix] of [
          ["print ", " tail\nprint after\n"],
          ["print $((", " + 1))\n"],
          ["a[", "]=x\n"],
          ["print ${(s:", ":)x}\n"],
        ]) {
          const source = prefix + before + suffix;
          const changed = prefix + after + suffix;
          const edit = { byte: prefix.length + byte, deleteBytes, insert };
          const undo = {
            byte: edit.byte,
            deleteBytes: insert.length,
            insert: before.slice(byte, byte + deleteBytes),
          };
          const initial = valid(source);
          if (accepted) assert.equal(valid(source, [edit]), valid(changed));
          else {
            assert.equal(
              parse(source, [edit]).hasError,
              parse(changed).hasError,
              changed,
            );
          }
          assert.equal(valid(changed, [undo]), initial);
          assert.equal(valid(source, [edit, undo]), initial);
        }
      }
    });

    for (const source of [
      "print 'unfinished",
      'print "unfinished',
      "print $(unfinished",
    ]) {
      test(`incomplete source reports standard recovery: ${JSON.stringify(source)}`, () => {
        assert.equal(parse(source).hasError, true);
      });
    }

    test("subscripts pair braces across parenthesis boundaries in each candidate mode", () => {
      for (const key of [
        "a{(b})",
        "a({b)}",
        "a{((b}))",
        "a(({b))}",
        "a{(b,c})",
        "a({b,c)}",
        "a{(b}c)d",
        "a({b)c}d",
        "a{b(c})",
        "a{(b)}",
        "a({b})",
        'a{(b"}"c})',
        "a{(b\\}c})",
        'a{(b$(print -r -- "}")})',
        `a{(b\${y:-"}"}})`,
      ]) {
        for (const flag of ["", "(r)", "(re)"]) {
          for (const [prefix, suffix] of [
            ["print $x[", "]"],
            ["print ${x[", "]}"],
            ['print "${x[', ']}"'],
            ["[[ ${x[", "]} == 11 ]]"],
            ["print $[${x[", "]}]"],
          ]) {
            const source = `${prefix}${flag}${key}${suffix}\nprint AFTER\n`;
            const nodes = sourceNodes(valid(source), source);
            assert.deepEqual(
              nodes
                .filter(({ type }) => type === "array_subscript")
                .map(({ text }) => text),
              [`[${flag}${key}]`],
              source,
            );
            assert.ok(
              nodes.some(
                ({ type, text }) =>
                  type === "simple_command" && text === "print AFTER",
              ),
              source,
            );
          }
        }
      }
    });

    test("crossed subscript groups preserve source ownership without invented closers", () => {
      for (const key of ["a{(b})", "a({b)}", "a{(b}c)d", "a({b)c}d"]) {
        for (const flag of ["", "(r)", "(re)"]) {
          const source = `print "$x[${flag}${key}]"\n`;
          assert.deepEqual(
            sourceNodes(valid(source), source)
              .filter(({ type }) => type === "array_subscript")
              .map(({ text }) => text),
            [`[${flag}${key}]`],
          );
        }
      }
      for (const { key, expected } of [
        {
          key: "a{(b})",
          expected: [
            ["subscript_group", "{(b}"],
            ["parenthesized_arithmetic_candidate_source", "(b"],
            ["subscript_text", ")"],
          ],
        },
        {
          key: "a({b)}",
          expected: [
            ["arithmetic_candidate_function_source", "a({b)"],
            ["subscript_group", "{b"],
            ["subscript_text", "}"],
          ],
        },
      ]) {
        const source = `print \${x[${key}]}\n`;
        const nodes = sourceNodes(valid(source), source);
        const types = new Set(expected.map(([type]) => type));
        assert.deepEqual(
          nodes
            .filter(({ type }) => types.has(type))
            .map(({ type, text }) => [type, text]),
          expected,
        );
      }
    });

    test("only unquoted braced references require matching subscript braces", () => {
      for (const key of [
        "a{(b}}",
        "a{(b",
        "a({b)",
        "a({b)\\}",
        'a({b)"}"',
        'a({b)$(print -r -- "}")',
        `a({b)\${y:-"}"}`,
      ]) {
        for (const flag of ["", "(r)", "(re)"]) {
          for (const [prefix, suffix] of [
            ["print ${x[", "]}"],
            ['print "${x[', ']}"'],
            ["print $[${x[", "]}]"],
          ]) {
            const source = `${prefix}${flag}${key}${suffix}\n`;
            if (prefix === "print ${x[" || key.startsWith("a{(")) {
              assert.ok(parse(source).hasError, source);
            } else {
              valid(source);
            }
          }
        }
      }
      for (const source of [
        "print $x[a({)]\n",
        'print "$x[a({)]"\n',
        "(( x[a({)] ))\n",
      ]) {
        valid(source);
      }
      for (const source of ["print $x[a{(b}}]\n", `print \${x[{]}\n`]) {
        assert.ok(parse(source).hasError, source);
      }
    });

    test("a word brace closes across parenthesized source before a surplus shell closer", () => {
      for (const prefix of ["print ", "noglob print "]) {
        assert.notEqual(parse(`${prefix}a{(b}}`).status, 0);
        assert.notEqual(parse(`${prefix}a{(b}};`).status, 0);
        valid(`${prefix}a{(b})\nprint AFTER\n`);
        valid(`${prefix}a({b)}\nprint AFTER\n`);
        for (const word of [
          "a{(b}})",
          "a{(b}}x",
          "a{(b}} x)",
          "a{(b}}|x)",
          "a{(b}}\n",
          "a{(b}(c})",
          "a{(b}(c} ))",
          "a{(b}c})",
        ]) {
          valid(prefix + word);
        }
      }
      const source = "print a{(b})\n";
      assert.deepEqual(
        sourceNodes(valid(source), source)
          .filter(
            ({ type }) =>
              type === "brace_expansion" || type === "glob_qualifier",
          )
          .map(({ type, text }) => [type, text]),
        [
          ["brace_expansion", "{(b}"],
          ["glob_qualifier", "(b"],
        ],
      );
    });

    test("subscript candidates retain native expression fields without inferring declarations", () => {
      for (const declaration of ["", "typeset -a a; ", "typeset -A a; "]) {
        const source = `${declaration}print \${a[1+2&3]}\n`;
        const nodes = sourceNodes(valid(source), source);
        assert.deepEqual(
          nodes
            .filter(({ type }) => type.startsWith("arithmetic_candidate_"))
            .map(({ type, field, text }) => [type, field, text]),
          [
            ["arithmetic_candidate_binary_expression", "candidate", "1+2&3"],
            ["arithmetic_candidate_number", "left", "1"],
            ["arithmetic_candidate_operator", "operator", "+"],
            ["arithmetic_candidate_binary_expression", "right", "2&3"],
            ["arithmetic_candidate_number", "left", "2"],
            ["arithmetic_candidate_operator", "operator", "&"],
            ["arithmetic_candidate_number", "right", "3"],
          ],
        );
      }
    });

    test("explicit key candidate edits preserve first bracket boundaries and shell substitutions", () => {
      for (const [before, after] of [
        ["1+2", "1+2*3"],
        ["a=0+1", "a=0+$x"],
        ["a+++1", "a+++$x"],
        ["-1+2", "-1+$x"],
        ["1+(2*3)", "1+(2*$x)"],
        ["x[2", "x[3+1"],
        ["(r)x", "(r)$x"],
        ["foo<(:)", "foo<(print x)"],
        ["1+2", "1+$((2*3))"],
        ["1+2", "1+"],
        ["$name", "$name:s/a/b"],
        ["$name:h", "$name:t"],
        ["'quoted]key'", '"quoted]key"'],
      ]) {
        for (const declaration of ["typeset -a a; ", "typeset -A a; "]) {
          const open = `${declaration}a=([`;
          const close = "]=value untouched)\nprint after\n";
          const source = open + before + close;
          const changed = open + after + close;
          const edit = {
            byte: open.length,
            deleteBytes: before.length,
            insert: after,
          };
          const undo = {
            byte: edit.byte,
            deleteBytes: after.length,
            insert: before,
          };
          const output = valid(changed);
          assert.equal(valid(source, [edit]), output, changed);
          assert.equal(valid(source, [edit, undo]), valid(source), source);
          assert.equal(
            sourceNodes(output, changed).find(
              ({ type }) => type === "array_key_source",
            )?.text,
            after,
          );
        }
      }
    });

    test("arithmetic argument candidate edits preserve call boundaries and explicit arithmetic expansions", () => {
      for (const [before, after] of [
        ["1+2", "1+2&3,4"],
        ["1+2", "1+$x"],
        ["a=0+1", "a=0+$x"],
        ["a++ + 1", "a++ + $x"],
        ["-1+2", "-1+$x"],
        ["1+(2*3)", "1+(2*$x)"],
        ["1+2", "1+$((2*3))"],
        ["1+2", "g(1+2)"],
        ["1+2", "1+"],
        ["(1+2)", "(1+)"],
        ["1+2", '"text+1"'],
        ["1+2", ""],
      ]) {
        for (const [open, close] of [
          ["((f(", ")))\n"],
          ["print $((f(", ")))\n"],
          ["print $[f(", ")]\n"],
          ["cat <<END\n$((f(", ")))\nEND\n"],
          ["print `print $((f(", ")))`\n"],
          ["for ((f(", ");0;)) do :; done\n"],
        ]) {
          const source = open + before + close;
          const changed = open + after + close;
          const edit = {
            byte: open.length,
            deleteBytes: before.length,
            insert: after,
          };
          const undo = {
            byte: edit.byte,
            deleteBytes: after.length,
            insert: before,
          };
          assert.equal(valid(source, [edit]), valid(changed), changed);
          assert.equal(valid(source, [edit, undo]), valid(source), source);
        }
      }
      const source = "((f(1+$((2*3)))))\n";
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes
          .filter(({ type }) => type.endsWith("binary_expression"))
          .map(({ type, field, text }) => [type, field, text]),
        [
          ["arithmetic_candidate_binary_expression", "candidate", "1+$((2*3))"],
          ["arithmetic_binary_expression", "expression", "2*3"],
        ],
      );
    });

    test("subscript pattern candidates retain literal operators and explicit expansions", () => {
      const source = `print "\${a[(r)^foo~bar#]}" \${a[(r)foo\${part}#]} \${a[(r)(#i)foo]}\n`;
      const nodes = sourceNodes(valid(source), source);
      assert.deepEqual(
        nodes
          .filter(({ type }) => type === "pattern_candidate_text")
          .map(({ text }) => text),
        ["^foo~bar#", "foo", "#", "#i", "foo"],
      );
      assert.equal(
        nodes.filter(
          ({ type, text }) =>
            type === "parameter_expansion" && text === `\${part}`,
        ).length,
        1,
      );
      assert.equal(
        nodes.filter(({ type }) => type === "subscript_pattern_candidate")
          .length,
        3,
      );
    });

    test("repairing incomplete bodies and separators matches complete fresh parsing", () => {
      for (const { source, byte, insert } of [
        {
          source: "function f { :;\n",
          byte: 15,
          insert: "}",
        },
        {
          source: "if true then :; fi\n",
          byte: 7,
          insert: ";",
        },
      ]) {
        assert.equal(parse(source).hasError, true, source);
        const repaired = source.slice(0, byte) + insert + source.slice(byte);
        assert.equal(
          valid(source, [{ byte, deleteBytes: 0, insert }]),
          valid(repaired),
        );
      }
    });
  });
}
