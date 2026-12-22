package tree_sitter_zsh_test

import (
	"testing"

	grammar "github.com/konomanoasa/tree-sitter-zsh/bindings/go"
	sitter "github.com/tree-sitter/go-tree-sitter"
)

func TestParsesZshHereDocumentWithExpansion(t *testing.T) {
	source := []byte("# sample\ncat <<E\n$expanded\nE\n")
	language := sitter.NewLanguage(grammar.Language())
	parser := sitter.NewParser()
	defer parser.Close()
	if err := parser.SetLanguage(language); err != nil {
		t.Fatal(err)
	}
	tree := parser.Parse(source, nil)
	if tree == nil {
		t.Fatal("parser returned no tree")
	}
	defer tree.Close()
	root := tree.RootNode()
	if root.Kind() != "program" || root.HasError() || root.Utf8Text(source) != string(source) {
		t.Fatalf("expected a complete program, got %s", root.ToSexp())
	}
}
