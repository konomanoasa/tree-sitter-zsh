import unittest
from importlib.resources import files
from types import CapsuleType

import tree_sitter_zsh as grammar

from tree_sitter import Language, Parser, Query, QueryCursor


class BindingsTest(unittest.TestCase):
    def test_language_parses_source_and_packaged_query_captures_comments(self):
        source = b"# sample\ncat <<E\n$expanded\nE\n"
        capsule = grammar.language()
        self.assertIsInstance(capsule, CapsuleType)
        language = Language(capsule)
        self.assertEqual(language.name, "zsh")
        tree = Parser(language).parse(source)
        self.assertEqual(tree.root_node.type, "program")
        self.assertFalse(tree.root_node.has_error)
        self.assertEqual(tree.root_node.text, source)
        query = Query(language, grammar.HIGHLIGHTS_QUERY)
        captures = QueryCursor(query).captures(tree.root_node)
        self.assertEqual(
            [
                n.text
                for n in sorted(captures["comment"], key=lambda n: n.start_byte)
            ],
            [b"#", b" sample"],
        )

    def test_package_contains_python_type_files(self):
        package = files(grammar)
        for filename in ("binding.pyi", "py.typed"):
            with self.subTest(filename=filename):
                self.assertTrue(package.joinpath(filename).is_file())


if __name__ == "__main__":
    unittest.main()
