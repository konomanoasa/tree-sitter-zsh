export const representativeSource = `function show { print -r -- "\${(j:,:)items}"; }
items=(one two [3]=three)
for item (one two) { [[ $item == [a-z]* ]] && print $item; }
if ((1)) { print yes; }
repeat 2 do (( count += 1 )); done
case $item in (one|two) show;; (*) print other;; esac
cat <<OUT
$(print "\${item:-none}")
OUT
`;

export function nestedForSubstitutions(depth) {
  return `${"for x in $(".repeat(depth)}:${"); do :; done".repeat(depth)}\n`;
}

export const scalingWorkloads = [
  {
    name: "command lists",
    units: 256,
    source: (n) => "print value\n".repeat(n),
  },
  {
    name: "brace group bodies",
    units: 256,
    source: (n) => `echo BEFORE\n{\n${"echo INNER\n".repeat(n)}}\necho AFTER\n`,
  },
  {
    name: "do loop bodies",
    units: 256,
    source: (n) =>
      `echo BEFORE\nwhile :; do\n${"echo INNER\n".repeat(n)}done\necho AFTER\n`,
  },
  {
    name: "array elements",
    units: 1024,
    source: (n) => `items=(${"value ".repeat(n)})\n`,
  },
  {
    name: "unquoted words",
    units: 64 * 1024,
    source: (n) => `print ${"x".repeat(n)}\n`,
  },
  {
    name: "heredoc bodies",
    units: 64 * 1024,
    source: (n) => `cat <<E\n${"x".repeat(n)}\nE\n`,
  },
  {
    name: "regex closing braces",
    units: 64 * 1024,
    source: (n) => `[[ x =~ ${"}".repeat(n)}x ]]\n`,
  },
  {
    name: "parameter flag command source",
    units: 64 * 1024,
    source: (n) => `print \${(j:$(print ${"x".repeat(n)}):)items}\n`,
  },
  {
    name: "nested arithmetic expansions",
    units: 4,
    source: (n) => `print ${"$((".repeat(n)}1${"))".repeat(n)}\n`,
  },
  {
    name: "nested for substitutions",
    units: 8,
    source: nestedForSubstitutions,
  },
  {
    name: "static arithmetic expressions",
    units: 256,
    source: (n) => `print $((1${" + 2 * 3".repeat(n)}))\n`,
  },
  {
    name: "subscript arithmetic candidates",
    units: 256,
    source: (n) => `print \${a[1${" + 2 * 3".repeat(n)}]}\n`,
  },
  {
    name: "array key arithmetic candidates",
    units: 256,
    source: (n) => `a=([1${"+2*3".repeat(n)}]=value)\n`,
  },
  {
    name: "arithmetic function argument candidates",
    units: 256,
    source: (n) => `((f(1${" + 2 * 3".repeat(n)})))\n`,
  },
  {
    name: "subscript pattern candidates",
    units: 256,
    source: (n) => `print \${a[(r)foo${"~a#".repeat(n)}]}\n`,
  },
  {
    name: "failing nested subscript assignment candidates",
    units: 4,
    source: (n) => `print ${"$(x[".repeat(n)}y${"]y)".repeat(n)}\n`,
  },
  {
    name: "subscripted assignments in an arithmetic command substitution",
    units: 4096,
    source: (n) => `(( $(${" a[1]=v".repeat(n)}) + 1 ))\n`,
  },
  {
    name: "keyed array elements in an arithmetic command substitution",
    units: 4096,
    source: (n) => `(( $(x=(${"[k]=v ".repeat(n)})) + 1 ))\n`,
  },
  {
    name: "arithmetic expressions with a dynamic tail",
    units: 256,
    source: (n) => `print $((1${" + 2 * 3".repeat(n)} + $x))\n`,
  },
  {
    name: "arithmetic assignments with a dynamic tail",
    units: 256,
    source: (n) => `(( ${"a=".repeat(n)}$x ))\n`,
  },
  {
    name: "arithmetic updates with a dynamic tail",
    units: 256,
    source: (n) => `(( ${"a++ + ".repeat(n)}$x ))\n`,
  },
  {
    name: "arithmetic unary expressions with a dynamic tail",
    units: 256,
    source: (n) => `(( ${"-1 + ".repeat(n)}$x ))\n`,
  },
  {
    name: "arithmetic argument assignments with a dynamic tail",
    units: 256,
    source: (n) => `((f(${"a=".repeat(n)}$x)))\n`,
  },
  {
    name: "parameter pattern exclusions",
    units: 256,
    source: (n) => `print \${(*)x/*${"~a#".repeat(n)}/_}\n`,
  },
  {
    name: "bare glob qualifier lists",
    units: 256,
    source: (n) => `print *(${Array(n).fill("N").join(",")})\n`,
  },
  {
    name: "nested loop bodies",
    units: 128,
    source: (n) => `${"while ((0)) { ".repeat(n)}:${"; }".repeat(n)}\n`,
  },
  {
    name: "nested brace groups",
    units: 128,
    source: (n) => `${"{ ".repeat(n)}:; ${"}; ".repeat(n)}\n`,
  },
  {
    name: "nested do loop bodies",
    units: 128,
    source: (n) =>
      `${"while :; do\n".repeat(n)}echo INNER\n${"done\n".repeat(n)}`,
  },
  {
    name: "nested positional foreach brace bodies",
    units: 128,
    source: (n) => `${"foreach x { ".repeat(n)}:${"; }".repeat(n)}\n`,
  },
  {
    name: "nested positional foreach list bodies",
    units: 128,
    source: (n) => `${"foreach x; ".repeat(n)}:${"; end".repeat(n)}\n`,
  },
];

const recoveryWorkloads = [
  {
    name: "unclosed brace group bodies",
    units: 256,
    source: (n) => `echo BEFORE\n{\n${"echo INNER\n".repeat(n)}`,
  },
  {
    name: "unclosed do loop bodies",
    units: 256,
    source: (n) => `echo BEFORE\nwhile :; do\n${"echo INNER\n".repeat(n)}`,
  },
  {
    name: "heredoc bodies following unclosed parameter flags",
    units: 64 * 1024,
    source: (n) => `cat <<E\n\${(j)name}\n${"x".repeat(n)}\nE\necho AFTER\n`,
  },
  {
    name: "heredoc bodies with unclosed subscripts",
    units: 1024,
    source: (n) => `cat <<E\n${"$x[1\n".repeat(n)}E\necho AFTER\n`,
  },
  {
    name: "unknown parameter flag sequences",
    units: 1024,
    source: (n) => `echo BEFORE\necho \${(${"?".repeat(n)})name}\necho AFTER\n`,
  },
  {
    name: "unclosed flag arguments before a brace in a heredoc",
    units: 1024,
    source: (n) => `cat <<E\n\${(j)${"x".repeat(n)}}\nE\necho AFTER\n`,
  },
  {
    name: "flag arguments with an invalid final option in a heredoc",
    units: 1024,
    source: (n) => `cat <<E\n\${(g:${"o".repeat(n)}x:)name}\nE\necho AFTER\n`,
  },
  {
    name: "flag arguments ending in an unclosed substitution in a heredoc",
    units: 1024,
    source: (n) => `cat <<E\n\${(j:${"x".repeat(n)}$(\nE\necho AFTER\n`,
  },
  {
    name: "unclosed substitutions following unclosed parameter flags",
    units: 128,
    source: (n) => `echo \${(a${"$(a".repeat(n)}\n`,
  },
  {
    name: "unclosed substitutions in an array parameter operator's operand",
    units: 64,
    source: (n) => `echo \${x:|${"$(".repeat(n)}} NEXT\nprint AFTER\n`,
  },
  {
    name: "damaged select bodies",
    units: 512,
    source: (n) =>
      `echo BEFORE\nselect x in a; do ${") ; ".repeat(n)}done\necho AFTER\n`,
  },
  {
    name: "case items with incomplete pipelines",
    units: 128,
    source: (n) =>
      `echo BEFORE\ncase x in ${"x) echo SAME | ;; ".repeat(n)}esac\necho AFTER\n`,
  },
];

export function* performanceCases(applyEdits) {
  yield {
    name: "representative native source",
    ordinary: true,
    inputs: [{ fresh: { source: representativeSource } }],
  };
  const commandCounts = [1000, 4000, 16_000];
  const command = "print x\n";
  for (const count of commandCounts) {
    const source = command.repeat(count);
    function local(index) {
      const byte = index * command.length + command.indexOf("x");
      return { source, edits: [{ byte, deleteBytes: 1, insert: "y" }] };
    }
    const group = `{\n${source}}\n`;
    const byte = group.lastIndexOf("}");
    const edits = [{ byte, deleteBytes: 1, insert: "" }];
    const damaged = applyEdits(group, edits);
    yield {
      name: `${count} commands`,
      inputs: [
        {
          fresh: { source },
          first: local(0),
          middle: local(count / 2),
          last: local(count - 1),
          structure: { source: group, edits, statuses: [1] },
          repair: {
            source: damaged,
            edits: [{ byte, deleteBytes: 0, insert: "}" }],
          },
        },
      ],
    };
  }
  const scaleFactors = [1, 2, 4];
  for (const { name, units, source, statuses } of [
    ...scalingWorkloads.map((workload) => ({ ...workload, statuses: [0] })),
    ...recoveryWorkloads.map((workload) => ({ ...workload, statuses: [1] })),
  ]) {
    yield {
      name,
      inputs: scaleFactors.map((factor) => ({
        fresh: { source: source(units * factor), statuses },
      })),
    };
  }
}
