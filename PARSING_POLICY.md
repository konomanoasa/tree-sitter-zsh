# Parsing Policy

The grammar targets native Zsh 5.9.3 with its default options. When the
manual and Zsh disagree, the grammar follows Zsh's behavior.

The grammar can still accept syntax that Zsh rejects when the manual leaves
the rejection unspecified, ordinary rules preserve the structure, and matching
the rejection would require a special check. For example, a `foreach` list
terminated by `end` can start with a brace group.

These commands are parsed without changing how subsequent source is parsed.

| Command                                | Effects not applied                       |
| -------------------------------------- | ----------------------------------------- |
| `alias`, `unalias`                     | Alias substitution and definitions.       |
| `disable`, `enable`                    | Reserved word and pattern syntax changes. |
| `emulate`, `set`, `setopt`, `unsetopt` | Shell option and emulation changes.       |

## Type-Dependent Syntax

Array assignments retain words without distinguishing elements from
associative array key-value pairs.

```zsh
items=(a b c d)
```

Subscripts retain arithmetic, range, and pattern candidates without assuming
a variable type.

```zsh
${items[1+2]}
```

Arithmetic function arguments retain arithmetic candidates without
distinguishing numeric from string arguments.

```zsh
$((f(1+2)))
```
