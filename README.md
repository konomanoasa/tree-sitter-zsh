# tree-sitter-zsh

[![CI](https://github.com/konomanoasa/tree-sitter-zsh/actions/workflows/ci.yaml/badge.svg)](https://github.com/konomanoasa/tree-sitter-zsh/actions/workflows/ci.yaml)
[![crates.io](https://img.shields.io/crates/v/konomanoasa-tree-sitter-zsh?color=ea7233)](https://crates.io/crates/konomanoasa-tree-sitter-zsh)
[![npm](https://img.shields.io/npm/v/@konomanoasa/tree-sitter-zsh?color=ea7233)](https://www.npmjs.com/package/@konomanoasa/tree-sitter-zsh)
[![pkg.go.dev](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fpkg.go.dev%2Fv1%2Fmodule%2Fgithub.com%2Fkonomanoasa%2Ftree-sitter-zsh&query=%24.version&label=pkg.go.dev&color=ea7233)](https://pkg.go.dev/github.com/konomanoasa/tree-sitter-zsh/bindings/go)
[![PyPI](https://img.shields.io/pypi/v/konomanoasa-tree-sitter-zsh?color=ea7233)](https://pypi.org/project/konomanoasa-tree-sitter-zsh/)
[![Swift Package Index](https://img.shields.io/github/v/tag/konomanoasa/tree-sitter-zsh?sort=semver&label=swift%20package%20index&color=ea7233)](https://swiftpackageindex.com/konomanoasa/tree-sitter-zsh)
[![Wasm](https://img.shields.io/github/v/release/konomanoasa/tree-sitter-zsh?label=wasm&color=ea7233)](https://github.com/konomanoasa/tree-sitter-zsh/releases/latest)

[Tree-sitter](https://tree-sitter.github.io/tree-sitter/) grammar for
Z Shell 5.9.3.

This grammar was written from scratch.

## Installation

```sh
npm install @konomanoasa/tree-sitter-zsh
```

## Parsing Policy

[Parsing Policy](PARSING_POLICY.md)

## Development

```sh
npm ci
npm test
```

## Specifications

- [Zsh Manual](https://zsh.sourceforge.io/Doc/Release/)
- [POSIX.1-2024 extended regular expressions](https://pubs.opengroup.org/onlinepubs/9799919799.2024edition/basedefs/V1_chap09.html#tag_09_04)

## License

[MIT](LICENSE)
