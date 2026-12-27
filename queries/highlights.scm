[
  (literal)
  (single_quote_content)
  (double_quote_text)
  (dollar_single_quote_text)
  (here_document_text)
  (quoted_here_document_text)
  (parameter_modifier_text)
] @string

[
  (escaped_character)
  (double_quote_escape)
  (escape_introducer)
  (escape_argument)
  (dollar_single_quote_escape
    !argument)
  (here_document_escape)
] @string.escape

(comment
  "#" @comment)

(comment_text) @comment

(io_number) @number

(ordinary_character) @string.regexp

(duplication_count) @number

[
  (class_name)
  (collating_element_single)
  (collating_element_multi)
  (meta_character)
] @character.special

(end_range
  (collating_element_single) @string.regexp)

(extended_reg_exp
  "|" @operator)

(regex_source_expression
  "|" @operator)

(ere_expression
  [
    "^"
    "$"
  ] @operator)

(ere_expression
  [
    "("
    ")"
  ] @punctuation.bracket)

(regex_source_expression
  "(" @punctuation.bracket)

(ere_dupl_symbol
  [
    "*"
    "+"
    "?"
  ] @operator)

(ere_dupl_symbol
  modifier: (repetition_modifier) @operator)

(ere_dupl_symbol
  [
    "{"
    "}"
  ] @punctuation.bracket)

(ere_dupl_symbol
  "," @punctuation.delimiter)

(one_char_or_coll_elem_ere
  "." @character.special)

(bracket_expression
  [
    "["
    "]"
  ] @punctuation.bracket)

(nonmatching_list
  "^" @operator)

(start_range
  "-" @operator)

[
  (range_expression
    "-" @string.regexp)
  (bracket_list
    "-" @string.regexp)
]

[
  (character_class
    [
      "["
      "]"
    ] @punctuation.bracket)
  (collating_symbol
    [
      "["
      "]"
    ] @punctuation.bracket)
  (equivalence_class
    [
      "["
      "]"
    ] @punctuation.bracket)
]

(character_class
  ":" @punctuation.delimiter)

(collating_symbol
  "." @punctuation.delimiter)

(equivalence_class
  "=" @punctuation.delimiter)

[
  (always_keyword)
  (coproc_keyword)
  (declare_keyword)
  (export_keyword)
  (float_keyword)
  (integer_keyword)
  (local_keyword)
  (readonly_keyword)
  (time_keyword)
  (typeset_keyword)
] @keyword

[
  (case_keyword)
  (elif_keyword)
  (else_keyword)
  (esac_keyword)
  (fi_keyword)
  (if_keyword)
  (then_keyword)
] @keyword.conditional

[
  (do_keyword)
  (done_keyword)
  (end_keyword)
  (for_keyword)
  (foreach_keyword)
  (repeat_keyword)
  (select_keyword)
  (until_keyword)
  (while_keyword)
] @keyword.repeat

(function_keyword) @keyword.function

(case_clause
  (in_keyword) @keyword.conditional)

(loop_words
  (in_keyword) @keyword.repeat)

(precommand_modifier
  name: (precommand_modifier_name) @keyword.modifier)

(function_option) @keyword.modifier

[
  (and_if)
  (or_if)
  (pipe_err)
  (async_disown)
  (case_break)
  (case_fallthrough)
  (case_continue)
  (conditional_operator)
  (assignment_operator)
  (redirect_operator)
  (dless)
  (dlessdash)
  (here_string_operator)
] @operator

(pipeline
  [
    "!"
    "|"
  ] @operator)

(list
  "&" @operator)

";" @punctuation.delimiter

[
  "'"
  "\""
] @punctuation.delimiter

(dollar_single_quoted
  "$" @punctuation.delimiter)

(backquote_substitution
  "`" @punctuation.delimiter)

(command_substitution
  "$" @punctuation.special)

(_
  "$" @punctuation.special
  .
  (braced_word_source))

(arithmetic_expansion
  "$" @punctuation.special)

(process_substitution
  [
    "<"
    ">"
    "="
  ] @operator)

[
  (brace_group
    [
      "{"
      "}"
    ] @punctuation.bracket)
  (subshell
    [
      "("
      ")"
    ] @punctuation.bracket)
  (command_substitution
    [
      "("
      ")"
    ] @punctuation.bracket)
  (parenthesized_command_source
    [
      "("
      ")"
    ] @punctuation.bracket)
  (braced_word_source
    [
      "{"
      "}"
    ] @punctuation.bracket)
  (process_substitution
    [
      "("
      ")"
    ] @punctuation.bracket)
  (function_definition
    [
      "("
      ")"
    ] @punctuation.bracket)
  (loop_words
    [
      "("
      ")"
    ] @punctuation.bracket)
  (case_clause
    [
      "{"
      "}"
    ] @punctuation.bracket)
  (conditional_command
    [
      "["
      "]"
    ] @punctuation.bracket)
  (conditional_group
    [
      "("
      ")"
    ] @punctuation.bracket)
  (arithmetic_command
    [
      "("
      ")"
    ] @punctuation.bracket)
  (arithmetic_expansion
    [
      "("
      ")"
      "["
      "]"
    ] @punctuation.bracket)
  (array_assignment
    [
      "("
      ")"
    ] @punctuation.bracket)
  (io_variable
    [
      "{"
      "}"
    ] @punctuation.bracket)
  (parameter_flags
    [
      "("
      ")"
    ] @punctuation.bracket)
]

(pattern_list
  "(" @punctuation.bracket
  ")" @punctuation.bracket)

(arithmetic_number
  [
    "_"
    "."
  ] @number)

(arithmetic_number
  (significand
    [
      (number_digits)
      "_"
      "."
    ] @number))

(brace_sequence_source
  (word
    (number_digits) @number))

(brace_sign) @operator

[
  (arithmetic_for_header
    [
      "(" @punctuation.bracket
      ")" @punctuation.bracket
      (arithmetic_output_base
        [
          (number_digits) @number
          "[" @punctuation.bracket
          "]" @punctuation.bracket
          "#" @punctuation.special
          "_" @punctuation.special
        ])
    ])
  (arithmetic_command
    (arithmetic_output_base
      [
        (number_digits) @number
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        "#" @punctuation.special
        "_" @punctuation.special
      ]))
  (arithmetic_expansion
    (arithmetic_output_base
      [
        (number_digits) @number
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        "#" @punctuation.special
        "_" @punctuation.special
      ]))
  (parenthesized_arithmetic
    (arithmetic_output_base
      [
        (number_digits) @number
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        "#" @punctuation.special
        "_" @punctuation.special
      ]))
  (arithmetic_source
    (arithmetic_output_base
      [
        (number_digits) @number
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        "#" @punctuation.special
        "_" @punctuation.special
      ]))
  (_
    operator: (arithmetic_operator)
    (arithmetic_output_base
      [
        (number_digits) @number
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        "#" @punctuation.special
        "_" @punctuation.special
      ]))
  (_
    (arithmetic_output_base
      [
        (number_digits) @number
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        "#" @punctuation.special
        "_" @punctuation.special
      ])
    operator: (arithmetic_operator))
]

(arithmetic_number
  [
    (base_prefix
      !opening)
    (number_digits)
    (exponent_marker)
    (exponent_sign)
    (character_prefix)
    (character_value)
  ] @number)

(arithmetic_number
  (base_prefix
    [
      "["
      "]"
    ] @punctuation.bracket))

(arithmetic_number
  (base_prefix
    (number_digits) @number))

(arithmetic_variable) @variable

(arithmetic_operator
  !prefix) @operator

(arithmetic_operator
  prefix: (character_prefix) @operator)

(parenthesized_arithmetic
  [
    "("
    ")"
  ] @punctuation.bracket)

(arithmetic_function_name) @function.call

(arithmetic_function_source
  [
    "("
    ")"
  ] @punctuation.bracket)

(assignment_word
  name: (variable_name) @variable)

(positional_parameter) @variable.parameter

(special_parameter) @variable.builtin

(parameter_source
  (variable_name) @variable)

(array_element_key
  [
    "["
    "]"
  ] @punctuation.bracket)

(dynamic_directory_name
  [
    "["
    "]"
  ] @punctuation.bracket)

(directory_name_group
  [
    "("
    ")"
  ] @punctuation.bracket)

(directory_name_text) @string.special.path

(io_variable
  name: (variable_name) @variable)

(for_clause
  name: (name) @variable)

(select_clause
  name: (name) @variable)

[
  (parameter_length_operator)
  (parameter_prefix_operator)
  (parameter_value_operator)
  (parameter_pattern_operator)
  (parameter_replacement_operator)
  (parameter_substring_operator)
] @operator

[
  (parameter_replacement_separator)
  (parameter_substring_separator)
] @punctuation.delimiter

(parameter_flag_name) @character.special

(parameter_flag
  (flag_argument
    (flag_argument_delimiter) @punctuation.delimiter))

(parameter_flag
  (flag_argument
    (flag_argument_source
      (flag_argument_text) @string)))

(parameter_modifier
  (modifier_name) @character.special)

(modifier_replacement_reference) @string.special.symbol

(parameter_modifier
  (modifier_control
    name: (modifier_name) @character.special))

(parameter_modifier
  [
    (modifier_prefix)
    (modifier_separator)
  ] @punctuation.delimiter)

(parameter_modifier
  (modifier_count) @number)

(parameter_modifier
  (modifier_control
    (flag_argument
      (flag_argument_delimiter) @punctuation.delimiter)))

(parameter_modifier
  (modifier_control
    (flag_argument
      (flag_argument_source
        (flag_argument_text) @string))))

(parameter_expansion
  [
    "$" @punctuation.special
    "{" @punctuation.special
    "}" @punctuation.special
    (variable_name) @variable
    (array_subscript
      [
        "[" @punctuation.bracket
        "]" @punctuation.bracket
        (subscript_source
          [
            (subscript_flags
              [
                "(" @punctuation.bracket
                ")" @punctuation.bracket
                (subscript_flag
                  [
                    (subscript_flag_name) @character.special
                    (flag_argument
                      [
                        (flag_argument_delimiter) @punctuation.delimiter
                        (flag_argument_source
                          (flag_argument_text) @string)
                      ])
                  ])
              ])
            (subscript_range_candidate
              (subscript_source
                (subscript_flags
                  [
                    "(" @punctuation.bracket
                    ")" @punctuation.bracket
                    (subscript_flag
                      [
                        (subscript_flag_name) @character.special
                        (flag_argument
                          [
                            (flag_argument_delimiter) @punctuation.delimiter
                            (flag_argument_source
                              (flag_argument_text) @string)
                          ])
                      ])
                  ])))
          ])
      ])
  ])

(assignment_word
  subscript: (array_subscript
    [
      "[" @punctuation.bracket
      "]" @punctuation.bracket
      (subscript_source
        [
          (subscript_flags
            [
              "(" @punctuation.bracket
              ")" @punctuation.bracket
              (subscript_flag
                [
                  (subscript_flag_name) @character.special
                  (flag_argument
                    [
                      (flag_argument_delimiter) @punctuation.delimiter
                      (flag_argument_source
                        (flag_argument_text) @string)
                    ])
                ])
            ])
          (subscript_range_candidate
            (subscript_source
              (subscript_flags
                [
                  "(" @punctuation.bracket
                  ")" @punctuation.bracket
                  (subscript_flag
                    [
                      (subscript_flag_name) @character.special
                      (flag_argument
                        [
                          (flag_argument_delimiter) @punctuation.delimiter
                          (flag_argument_source
                            (flag_argument_text) @string)
                        ])
                    ])
                ])))
        ])
    ]))

(parameter_suffix_source
  "]" @punctuation.bracket)

(parameter_suffix_source
  (array_subscript
    [
      "[" @punctuation.bracket
      "]" @punctuation.bracket
      (subscript_source
        [
          (subscript_flags
            [
              "(" @punctuation.bracket
              ")" @punctuation.bracket
              (subscript_flag
                [
                  (subscript_flag_name) @character.special
                  (flag_argument
                    [
                      (flag_argument_delimiter) @punctuation.delimiter
                      (flag_argument_source
                        (flag_argument_text) @string)
                    ])
                ])
            ])
          (subscript_range_candidate
            (subscript_source
              (subscript_flags
                [
                  "(" @punctuation.bracket
                  ")" @punctuation.bracket
                  (subscript_flag
                    [
                      (subscript_flag_name) @character.special
                      (flag_argument
                        [
                          (flag_argument_delimiter) @punctuation.delimiter
                          (flag_argument_source
                            (flag_argument_text) @string)
                        ])
                    ])
                ])))
        ])
    ]))

(arithmetic_source
  (array_subscript
    [
      "[" @punctuation.bracket
      "]" @punctuation.bracket
      (subscript_source
        [
          (subscript_flags
            [
              "(" @punctuation.bracket
              ")" @punctuation.bracket
              (subscript_flag
                [
                  (subscript_flag_name) @character.special
                  (flag_argument
                    [
                      (flag_argument_delimiter) @punctuation.delimiter
                      (flag_argument_source
                        (flag_argument_text) @string)
                    ])
                ])
            ])
          (subscript_range_candidate
            (subscript_source
              (subscript_flags
                [
                  "(" @punctuation.bracket
                  ")" @punctuation.bracket
                  (subscript_flag
                    [
                      (subscript_flag_name) @character.special
                      (flag_argument
                        [
                          (flag_argument_delimiter) @punctuation.delimiter
                          (flag_argument_source
                            (flag_argument_text) @string)
                        ])
                    ])
                ])))
        ])
    ]))

(arithmetic_array_reference
  (array_subscript
    [
      "[" @punctuation.bracket
      "]" @punctuation.bracket
      (subscript_source
        [
          (subscript_flags
            [
              "(" @punctuation.bracket
              ")" @punctuation.bracket
              (subscript_flag
                [
                  (subscript_flag_name) @character.special
                  (flag_argument
                    [
                      (flag_argument_delimiter) @punctuation.delimiter
                      (flag_argument_source
                        (flag_argument_text) @string)
                    ])
                ])
            ])
          (subscript_range_candidate
            (subscript_source
              (subscript_flags
                [
                  "(" @punctuation.bracket
                  ")" @punctuation.bracket
                  (subscript_flag
                    [
                      (subscript_flag_name) @character.special
                      (flag_argument
                        [
                          (flag_argument_delimiter) @punctuation.delimiter
                          (flag_argument_source
                            (flag_argument_text) @string)
                        ])
                    ])
                ])))
        ])
    ]))

(extended_pattern
  (pattern_operator) @operator)

(pattern_sequence
  (literal) @string.regexp)

(extended_pattern
  operand: (literal) @string.regexp)

(pattern_flags
  [
    "("
    ")"
  ] @punctuation.bracket)

(glob_qualifier
  [
    "("
    ")"
  ] @punctuation.bracket)

(glob_group
  [
    "("
    ")"
  ] @punctuation.bracket)

(pattern_flags_prefix) @punctuation.special

(glob_flag_name) @character.special

(glob_argument_delimiter) @punctuation.delimiter

(glob_argument_text) @string

(glob_qualifier_separator) @punctuation.delimiter

(glob_modifier
  (modifier_name) @character.special)

(glob_modifier
  (modifier_control
    name: (modifier_name) @character.special))

(glob_modifier
  [
    (modifier_prefix)
    (modifier_separator)
  ] @punctuation.delimiter)

(glob_modifier
  (modifier_count) @number)

(glob_modifier
  (modifier_control
    (flag_argument
      (flag_argument_delimiter) @punctuation.delimiter)))

(glob_modifier
  (modifier_control
    (flag_argument
      (flag_argument_source
        (flag_argument_text) @string))))

[
  (pattern_star_source)
  (pattern_question_source)
] @character.special

(pattern_bracket_source
  [
    "["
    "]"
  ] @punctuation.bracket)

(pattern_group_source
  [
    "("
    ")"
  ] @punctuation.bracket)

(pattern_numeric_range_source
  [
    "<"
    ">"
  ] @punctuation.bracket)

(pattern_bracket_source
  [
    (pattern_negation)
    (pattern_range_operator)
  ] @operator)

(pattern_alternatives
  (pattern_alternation) @operator)

(pattern_numeric_range_source
  (pattern_range_operator) @operator)

(pattern_bracket_source
  (pattern_bracket_text) @character)

(pattern_bracket_source
  (pattern_character_range_source
    (pattern_range_operator) @operator))

(pattern_bracket_source
  (pattern_character_range_source
    (pattern_bracket_text) @character))

(pattern_bracket_source
  (pattern_character_class
    opening: (pattern_class_delimiter) @punctuation.bracket
    .
    (pattern_class_delimiter) @punctuation.delimiter))

(pattern_bracket_source
  (pattern_character_class
    (pattern_class_delimiter) @punctuation.delimiter
    .
    closing: (pattern_class_delimiter) @punctuation.bracket))

(pattern_bracket_source
  (pattern_character_class
    (pattern_class_source
      (pattern_class_text) @character.special)))

(pattern_numeric_range_source
  (pattern_number) @number)

(brace_expansion
  [
    "{"
    "}"
  ] @punctuation.bracket)

(brace_closing_source) @punctuation.bracket

(brace_separator) @punctuation.delimiter

(simple_command
  name: (word
    (literal) @function.call))

(function_definition
  name: (word
    (literal) @function))

(pattern_alternative
  (literal) @string.regexp)

(conditional_pattern
  (literal) @string.regexp)

(parameter_pattern
  (literal) @string.regexp)

[
  (tilde_expansion
    (literal) @string.special.path)
  (equals_expansion
    (literal) @string.special.path)
]

[
  (here_end_text)
  (here_document_delimiter_quoted)
  (here_document_end_text)
] @label

(here_end_group
  "$" @label)

(here_end_group
  [
    "{"
    "}"
    "["
    "]"
    "("
    ")"
  ] @punctuation.bracket)

[
  (io_here
    here_end: (word
      (single_quoted
        [
          "'"
          (single_quote_content)
        ] @label)))
  (io_here
    here_end: (word
      (double_quoted
        [
          "\""
          (double_quote_text)
        ] @label)))
  (io_here
    here_end: (word
      (dollar_single_quoted
        [
          "$"
          "'"
          (dollar_single_quote_text)
        ] @label)))
]

(line_continuation) @punctuation.special
