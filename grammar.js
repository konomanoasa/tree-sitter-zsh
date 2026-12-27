const lexeme = ($, name) => seq($[`_${name}`], repeat1($._piece));
const comment = ($, start) =>
  seq(start, alias($._comment_marker, "#"), optional($.comment_text));

const arithmeticNumber = ($) =>
  choice(
    seq($._arithmetic_number, $._number_parts),
    seq(
      $._arithmetic_character,
      $.character_prefix,
      repeat(alias($.escape_introducer, $.character_prefix)),
      field("value", alias($.escape_argument, $.character_value)),
    ),
    seq(field("prefix", $.base_prefix), $._number_digits, $._number_parts),
    field("prefix", alias($._bare_base_prefix_source, $.base_prefix)),
    seq(
      $.significand,
      choice(
        field("marker", $.exponent_marker),
        seq(
          field("marker", alias($._marker_before_digits, $.exponent_marker)),
          $._exponent_digits,
          $._number_parts,
        ),
        seq(
          field("marker", alias($._marker_before_sign, $.exponent_marker)),
          choice(
            $.exponent_sign,
            seq(
              alias($._sign_before_digits, $.exponent_sign),
              $._exponent_digits,
              $._number_parts,
            ),
          ),
        ),
      ),
    ),
  );

const characters = {
  "'": "_character_single_quote",
  '"': "_character_double_quote",
  $: "_character_dollar",
  "(": "_character_left_paren",
  ")": "_character_right_paren",
  "`": "_character_backquote",
  "<": "_character_less",
  ">": "_character_greater",
  "=": "_character_equals",
  ";": "_character_semicolon",
  "&": "_character_ampersand",
  "|": "_character_pipe",
  "!": "_character_bang",
  "{": "_character_left_brace",
  "}": "_character_right_brace",
  "[": "_character_left_bracket",
  "]": "_character_right_bracket",
  "*": "_character_star",
  "+": "_character_plus",
  "?": "_character_question",
  "^": "_character_caret",
  ",": "_character_comma",
  ".": "_character_dot",
  ":": "_character_colon",
  "-": "_character_hyphen",
};
const punctuation = ($, name, spelling, fieldName) =>
  seq(
    $[`_${name}`],
    fieldName === undefined
      ? alias($[characters[spelling]], spelling)
      : field(fieldName, alias($[characters[spelling]], spelling)),
  );

const optionalTerminatedList = ($, name) =>
  optional(field(name, alias($._terminated_list, $.list)));

const terminated = ($, name) =>
  seq(repeat($._line), optionalTerminatedList($, name));

const condition = ($) =>
  seq(repeat($._line), field("condition", alias($._condition_list, $.list)));

const headerSeparator = ($) => field("separator", $.term);
const namesSeparator = ($) => field("separator", alias($._names_term, $.term));
const loopWordItems = ($) => repeat(choice(field("word", $.word), $._term));

const separated = (item, separator) =>
  choice(
    seq(item, repeat(seq(separator, optional(item)))),
    repeat1(seq(separator, optional(item))),
  );

const shortBraceBody = ($, sublist) =>
  prec(1, seq(alias(sublist, $.sublist), $._closed_body_end));

const nocorrectModifier = ($) =>
  alias($._nocorrect_modifier, $.precommand_modifier);

const commandModifiers = ($) =>
  seq(
    choice($.assignment_word, $.precommand_modifier),
    repeat(
      choice(
        $.assignment_word,
        $._argument_redirect,
        $.precommand_modifier,
        nocorrectModifier($),
      ),
    ),
  );

const commandWords = ($) =>
  seq(
    field("name", $.word),
    repeat(choice(field("argument", $.word), $._argument_redirect)),
  );

const commandBody = ($) =>
  choice(seq(commandModifiers($), optional(commandWords($))), commandWords($));

const declarationKeyword = ($) =>
  choice(
    $.declare_keyword,
    $.export_keyword,
    $.float_keyword,
    $.integer_keyword,
    $.local_keyword,
    $.readonly_keyword,
    $.typeset_keyword,
  );

const redirected = ($, body) =>
  prec.right(seq(repeat($._redirect), body, repeat($._redirect)));

const redirection = ($, content) => seq(optional($.io_number), content);

const quotedParts = ($) => [
  $.escaped_character,
  $.single_quoted,
  $.double_quoted,
  $.dollar_single_quoted,
];

const expansions = ($) => [
  $.parameter_expansion,
  seq($._dollar_source, $.braced_word_source),
  $._process_id_with_source,
  $.arithmetic_expansion,
  $.command_substitution,
  $.backquote_substitution,
];

const bracedParameter = ($) =>
  seq(
    $._braced_parameter_head,
    optional($._parameter_tail),
    optional($.parameter_closing_source),
    $._parameter_close_source,
  );

const groupBody = ($) => [repeat($._line), optional(field("body", $.list))];

const subscriptGroup = ($, open, close) =>
  seq(open, optional($.subscript_source), close);

const assignmentWord = ($, begin) =>
  seq(
    begin,
    $._assignment_header,
    choice(
      seq(optional(field("value", $.assignment_value)), $._assignment_end),
      field("value", $.array_assignment),
    ),
  );

const arraySubscript = ($, open, required = false) => {
  const source = field("source", $.subscript_source);
  return seq(
    open,
    required ? source : optional(source),
    $._subscript_close_source,
  );
};

const arithmeticParentheses = ($, begin) =>
  seq(
    begin,
    $._arithmetic_open_source,
    $._arithmetic_open_source,
    optional($.arithmetic_source),
    $._arithmetic_close_first_source,
    $._arithmetic_close_source,
  );

const caseTail = ($, last, close) =>
  seq(
    repeat($._term),
    repeat(seq(alias($._terminated_case_item, $.case_item), repeat($._term))),
    choice(
      seq(alias(last, $.case_item), close),
      $.esac_keyword,
      $._right_brace_source,
    ),
  );

const whileClause = ($, keyword) =>
  prec.right(
    seq(
      repeat($._redirect),
      keyword,
      choice(
        seq(
          terminated($, "condition"),
          choice(
            seq(field("body", $.do_group), repeat($._redirect)),
            $._short_condition_end,
          ),
        ),
        seq(
          condition($),
          optional(seq(field("body", $._short_body), repeat($._redirect))),
        ),
      ),
    ),
  );

const ifBranches = ($, keyword) =>
  prec.right(
    choice(
      seq(
        field("branch", alias($[`_${keyword}_then_branch`], $.if_branch)),
        $._if_then_tail,
      ),
      prec(
        1,
        seq(
          field("branch", alias($[`_${keyword}_brace_branch`], $.if_branch)),
          $._if_brace_tail,
        ),
      ),
      seq(
        field("branch", alias($[`_${keyword}_short_branch`], $.if_branch)),
        repeat($._redirect),
      ),
      field("branch", alias($[`_${keyword}_omitted_branch`], $.if_branch)),
    ),
  );

const loopBody = ($, short = $._short_body) =>
  prec.right(
    seq(field("body", choice($.do_group, short)), repeat($._redirect)),
  );

const forClause = ($) =>
  choice(
    seq(choice($._for_header, $._for_names), optional(loopBody($))),
    seq($._foreach_group_header, loopBody($, $._foreach_brace_body)),
    seq(
      $._foreach_list_header,
      optionalTerminatedList($, "body"),
      $.end_keyword,
      repeat($._redirect),
    ),
  );

const functionBody = ($, body, args) =>
  seq(field("body", body), $._function_body_end, ...(args ? [args] : []));

const keywordFunctionTail = ($, anonymous) => {
  const body = (header, content, args = $._function_arguments) =>
    seq(header, functionBody($, content, anonymous ? args : undefined));
  return choice(
    prec(
      1,
      body(
        seq(optional($._function_parentheses), optional(headerSeparator($))),
        alias(
          anonymous ? $._header_brace_group_content : $._function_brace_group,
          $.brace_group,
        ),
      ),
    ),
    body(
      choice(
        seq($._function_parentheses, optional(headerSeparator($))),
        headerSeparator($),
        $._function_body_begin,
      ),
      $.sublist,
      $._inherited_function_arguments,
    ),
    seq(
      optional($._function_parentheses),
      optional(headerSeparator($)),
      $._function_body_end,
    ),
  );
};

const modifierOperation = ($, substitution) =>
  choice(
    seq(
      field("name", $.modifier_name),
      optional(field("argument", $.modifier_count)),
    ),
    substitution,
  );

const parameterModifier = ($, operation, bounded = false, glob = false) => {
  return seq(
    glob
      ? alias($._glob_modifier_prefix, $.modifier_prefix)
      : bounded
        ? alias($._unbraced_modifier_prefix, $.modifier_prefix)
        : $.modifier_prefix,
    repeat(
      bounded
        ? alias($._bounded_modifier_control, $.modifier_control)
        : $.modifier_control,
    ),
    glob ? optional(operation) : operation,
  );
};

const bracketNameSource = ($, text, group) =>
  repeat1(
    choice(
      text,
      group,
      ...quotedParts($),
      ...expansions($),
      $.process_substitution,
    ),
  );

const bracketName = ($, source) =>
  seq(
    $._array_key_open_source,
    optional(field("source", source)),
    $._array_key_close_source,
  );

const bracketNameGroup = ($, source) =>
  seq(
    $._array_key_group_open_source,
    optional(source),
    $._array_key_group_close_source,
  );

const modifierSubstitution = ($, operand, { candidate = false } = {}) => {
  const separator = alias(
    $._modifier_substitution_separator_source,
    $.modifier_separator,
  );
  const close = alias(
    $._modifier_substitution_close_source,
    $.modifier_separator,
  );
  const replacement = seq(
    candidate ? separator : choice(separator, $._modifier_expansion_separator),
    optional(field("replacement", operand)),
  );
  const pattern = seq(
    alias($._modifier_substitution_open_source, $.modifier_separator),
    optional(field("pattern", operand)),
    candidate ? optional(replacement) : replacement,
  );
  return seq(
    field("name", alias($._modifier_substitution_name_source, $.modifier_name)),
    candidate ? optional(pattern) : pattern,
    optional(
      candidate ? close : choice(close, $._modifier_expansion_separator),
    ),
  );
};

const regexSourceParts = ($) => [
  alias($._ere_source_group_expression, $.ere_expression),
  $._regex_source_group,
  $._regex_shell_part,
  $.regex_source_fragment,
  punctuation($, "ere_source_bar", "|"),
];

const ereCount = ($) =>
  choice(
    $.duplication_count,
    alias($._ere_count_source, $.regex_source_expression),
  );
const ereCompoundRules = (kind) => {
  const name = (part) => `_ere_${kind}_${part}`;
  return {
    [name("element")]: ($) =>
      choice(
        alias($[name("character")], $.collating_element_single),
        alias($[name("multi")], $.collating_element_multi),
      ),
    [name("character")]: ($) => lexeme($, name("character_begin").slice(1)),
    [name("multi")]: ($) => lexeme($, name("multi_begin").slice(1)),
    [name("source")]: ($) =>
      prec.right(
        1,
        seq(
          optional($[name("element")]),
          choice($._regex_shell_part, $.regex_source_fragment),
          repeat(
            choice(
              $[name("element")],
              $._regex_shell_part,
              $.regex_source_fragment,
            ),
          ),
        ),
      ),
  };
};

const arithmeticBinaryLevels = [
  "logical_or",
  "logical_and",
  "equality",
  "comparison",
  "additive",
  "multiplicative",
  "power",
  "bitwise_or",
  "bitwise_xor",
  "bitwise_and",
  "shift",
];
const arithmeticOperatorKinds = [
  "comma",
  "assignment",
  "xor_assignment",
  "question",
  "colon",
  ...arithmeticBinaryLevels,
  "unary",
  "update",
];
const arithmeticOperator = ($) =>
  choice(
    lexeme($, "arithmetic_operator"),
    seq(
      $._arithmetic_character_operator,
      field("prefix", $.character_prefix),
      repeat(field("prefix", alias($.escape_introducer, $.character_prefix))),
    ),
    ...arithmeticOperatorKinds.map((kind) => $[`_arithmetic_${kind}_source`]),
  );
const arithmeticRules = (prefix = "arithmetic") => {
  const expression = ($) => $[`_${prefix}_expression`];
  const operator = ($, kind) =>
    alias($[`_arithmetic_${kind}_source`], $[`${prefix}_operator`]);
  const reference = ($) =>
    choice($[`${prefix}_variable`], $[`${prefix}_array_reference`]);
  return {
    [`_${prefix}_expression`]: ($) =>
      choice(
        $[`${prefix}_number`],
        reference($),
        $[`${prefix}_function_source`],
        $.arithmetic_expansion,
        $[`parenthesized_${prefix}`],
        $[`${prefix}_unary_expression`],
        $[`${prefix}_update_expression`],
        $[`${prefix}_binary_expression`],
        $[`${prefix}_assignment_expression`],
        $[`${prefix}_conditional_expression`],
        $[`${prefix}_sequence_expression`],
      ),
    [`${prefix}_sequence_expression`]: ($) =>
      prec.left(
        "arithmetic_sequence",
        seq(
          field("left", expression($)),
          field("operator", operator($, "comma")),
          field("right", expression($)),
        ),
      ),
    [`${prefix}_assignment_expression`]: ($) =>
      prec.right(
        "arithmetic_assignment",
        seq(
          field("left", reference($)),
          field("operator", operator($, "assignment")),
          field("right", expression($)),
        ),
      ),
    [`${prefix}_conditional_expression`]: ($) =>
      prec.right(
        "arithmetic_conditional",
        seq(
          field("condition", expression($)),
          field("operator", operator($, "question")),
          field("consequence", expression($)),
          field("operator", operator($, "colon")),
          field("alternative", expression($)),
        ),
      ),
    [`${prefix}_binary_expression`]: ($) =>
      choice(
        prec.right(
          "arithmetic_assignment",
          seq(
            field("left", expression($)),
            field("operator", operator($, "xor_assignment")),
            field("right", expression($)),
          ),
        ),
        ...arithmeticBinaryLevels.map((kind) =>
          (kind === "power" ? prec.right : prec.left)(
            `arithmetic_${kind}`,
            seq(
              field("left", expression($)),
              field("operator", operator($, kind)),
              field("right", expression($)),
            ),
          ),
        ),
      ),
    [`${prefix}_unary_expression`]: ($) =>
      prec.right(
        "arithmetic_unary",
        seq(
          field(
            "operator",
            choice(operator($, "unary"), operator($, "additive")),
          ),
          field("operand", expression($)),
        ),
      ),
    [`${prefix}_update_expression`]: ($) =>
      prec(
        "arithmetic_update",
        choice(
          seq(
            field("operator", operator($, "update")),
            field("operand", reference($)),
          ),
          seq(
            field("operand", reference($)),
            field("operator", operator($, "update")),
          ),
        ),
      ),
    [`${prefix}_array_reference`]: ($) =>
      prec.right(
        1,
        seq(
          field(
            "name",
            alias($._arithmetic_array_name_source, $[`${prefix}_variable`]),
          ),
          field("subscript", $.array_subscript),
        ),
      ),
  };
};

const sourceSequence = (part, separator) =>
  choice(part, seq(optional(part), repeat1(seq(separator, optional(part)))));

function withPatternCandidates(rules) {
  const shared = [
    "pattern_star_source",
    "pattern_question_source",
    "pattern_bracket_source",
    "pattern_bracket_text",
    "pattern_character_range_source",
    "pattern_negation",
    "pattern_range_operator",
    "pattern_character_class",
    "pattern_class_source",
    "_pattern_class_group",
    "pattern_class_text",
    "pattern_group_source",
    "pattern_alternatives",
    "pattern_alternative",
    "pattern_alternation",
    "pattern_numeric_range_source",
    "pattern_number",
  ];
  const candidateName = (name) =>
    name.startsWith("_")
      ? `_${candidateName(name.slice(1))}`
      : `pattern_candidate_${name.startsWith("pattern_") ? name.slice(8) : name}`;
  const names = Object.fromEntries(
    shared.map((name) => [name, candidateName(name)]),
  );
  Object.assign(names, {
    _word_source: "_subscript_pattern_parts",
    pattern_class_delimiter: "pattern_candidate_class_delimiter",
    literal: "pattern_candidate_text",
    brace_expansion: "subscript_group",
  });
  return {
    ...rules,
    ...Object.fromEntries(
      shared.map((name) => [
        names[name],
        ($) =>
          rules[name](
            new Proxy($, {
              get: (symbols, key) =>
                symbols[typeof key === "string" ? (names[key] ?? key) : key],
            }),
          ),
      ]),
    ),
  };
}

const tokens = [
  "word_begin",
  "redirect_word_begin",
  "count_word_begin",
  "word_end",
  "precommand_nocorrect_name",
  "header_brace_open",
  "header_separator_end",
  "command_prefix_end",
  "logical_layout_end",
  "arithmetic_expression_begin",
  "arithmetic_for_begin",
  "layout",
  "newline",
  "literal",
  "single_quote_content",
  "double_quote_text",
  "double_quote_escape",
  "dollar_single_quote_text",
  "dollar_single_quote_escape",
  "escaped_character",
  "variable_name",
  "positional_parameter",
  "special_parameter",
  "comment_text",
  "sq_open",
  "sq_close",
  "dq_open",
  "dq_close",
  "dollar_sq_open",
  "dollar_sq_close",
  "dollar",
  "parameter_dollar",
  "command_open",
  "command_close",
  "backquote_open",
  "backquote_close",
  "process_in",
  "process_out",
  "process_file",
  "semicolon",
  "ampersand",
  "pipe",
  "and_if",
  "or_if",
  "left_paren",
  "right_paren",
  "left_brace",
  "right_brace",
  "piece",
  "comment_marker",
  "pattern_class_first",
  "escape_introducer_start",
  "escape_introducer_piece",
  "character_single_quote",
  "character_double_quote",
  "character_dollar",
  "character_left_paren",
  "character_right_paren",
  "character_backquote",
  "character_less",
  "character_greater",
  "character_equals",
  "character_semicolon",
  "character_ampersand",
  "character_pipe",
  "character_bang",
  "character_left_brace",
  "character_right_brace",
  "character_left_bracket",
  "character_right_bracket",
  "prefix",
  "line_continuation",
  "removed_newline",
  "layout_piece",
  "layout_end",
  "removed_source",
  "dollar_sq_quote",
  "dless",
  "dlessdash",
  "redirect_operator",
  "process_redirect_operator",
  "here_string_operator",
  "io_number",
  "delimiter_begin",
  "delimiter_end",
  "unexpanded_word_begin",
  "unexpanded_word_end",
  "unexpanded_dollar",
  "unexpanded_arithmetic_dollar",
  "unexpanded_brace_open",
  "unexpanded_brace_close",
  "unexpanded_square_open",
  "unexpanded_square_close",
  "unexpanded_arithmetic_open",
  "unexpanded_paren_open",
  "unexpanded_paren_close",
  "unexpanded_group_end",
  "here_end_text",
  "here_sequence_begin",
  "here_sequence_end",
  "document_begin",
  "document_finish",
  "here_end_begin",
  "here_end_finish",
  "here_document_end_text",
  "here_document_text",
  "quoted_here_document_text",
  "here_document_escape",
  "recovery",
  "if_keyword",
  "then_keyword",
  "elif_keyword",
  "else_keyword",
  "fi_keyword",
  "for_keyword",
  "in_keyword",
  "do_keyword",
  "done_keyword",
  "while_keyword",
  "until_keyword",
  "repeat_keyword",
  "select_keyword",
  "foreach_keyword",
  "end_keyword",
  "function_keyword",
  "always_keyword",
  "time_keyword",
  "coproc_keyword",
  "name",
  "negation",
  "pipe_err",
  "async_disown",
  "io_variable_open",
  "io_variable_close",
  "assignment_begin",
  "assignment_end",
  "assignment_operator",
  "array_open",
  "array_close",
  "parameter_open",
  "parameter_close",
  "parameter_closing_text",
  "parameter_quote_continue",
  "parameter_quote_close",
  "subscript_open",
  "unbraced_subscript_open",
  "subscript_prefix_open",
  "subscript_prefix_end",
  "subscript_close",
  "subscript_text",
  "parameter_value_operator",
  "parameter_pattern_operator",
  "parameter_length_operator",
  "declare_keyword",
  "export_keyword",
  "float_keyword",
  "integer_keyword",
  "local_keyword",
  "readonly_keyword",
  "typeset_keyword",
  "parameter_flags_open",
  "parameter_flags_close",
  "parameter_flag_name",
  "subscript_flags_open",
  "subscript_flags_close",
  "subscript_flag_name",
  "flag_argument_open",
  "flag_argument_close",
  "flag_argument_end",
  "flag_argument_text",
  "parameter_prefix_operator",
  "subscript_comma",
  "subscript_all_elements",
  "subscript_pattern_begin",
  "subscript_literal_begin",
  "subscript_paren_open",
  "subscript_paren_close",
  "subscript_paren_end",
  "subscript_bracket_open",
  "subscript_bracket_close",
  "subscript_brace_open",
  "subscript_brace_close",
  "subscript_brace_end",
  "parameter_replacement_operator",
  "parameter_replacement_separator",
  "parameter_replacement_end",
  "parameter_substring_operator",
  "parameter_substring_separator",
  "parameter_substring_end",
  "modifier_begin",
  "unbraced_modifier_begin",
  "modifier_name",
  "modifier_substitution_name",
  "modifier_count",
  "modifier_substitution_open",
  "modifier_substitution_separator",
  "modifier_substitution_close",
  "modifier_replacement_reference",
  "modifier_end",
  "arithmetic_begin",
  "arithmetic_end",
  "arithmetic_dollar",
  "arithmetic_open",
  "arithmetic_close_first",
  "arithmetic_close",
  "arithmetic_square_open",
  "arithmetic_square_close",
  "arithmetic_group_open",
  "arithmetic_group_close",
  "arithmetic_function_open",
  "arithmetic_function_close",
  "arithmetic_group_end",
  "arithmetic_number",
  "arithmetic_variable",
  "arithmetic_operator",
  "arithmetic_comma_operator",
  "arithmetic_assignment_operator",
  "arithmetic_xor_assignment_operator",
  "arithmetic_question_operator",
  "arithmetic_colon_operator",
  "arithmetic_logical_or_operator",
  "arithmetic_logical_and_operator",
  "arithmetic_equality_operator",
  "arithmetic_comparison_operator",
  "arithmetic_additive_operator",
  "arithmetic_multiplicative_operator",
  "arithmetic_power_operator",
  "arithmetic_bitwise_or_operator",
  "arithmetic_bitwise_xor_operator",
  "arithmetic_bitwise_and_operator",
  "arithmetic_shift_operator",
  "arithmetic_unary_operator",
  "arithmetic_update_operator",
  "arithmetic_output_base",
  "arithmetic_character",
  "arithmetic_character_operator",
  "character_prefix_piece",
  "bracket_base",
  "bare_bracket_base",
  "base_open",
  "base_close",
  "base_hash",
  "base_separator",
  "number_point",
  "expansion_marker",
  "arithmetic_base_piece",
  "arithmetic_base_end",
  "arithmetic_function_name",
  "arithmetic_source_fragment",
  "condition_begin",
  "condition_open",
  "condition_close_first",
  "condition_close",
  "condition_group_open",
  "condition_group_close",
  "condition_unary_operator",
  "condition_binary_operator",
  "condition_pattern_operator",
  "condition_regex_operator",
  "condition_not",
  "condition_brace",
  "regex_begin",
  "regex_end",
  "ere_bar",
  "ere_bracket_close",
  "ere_bracket_open",
  "ere_character_begin",
  "ere_class_name_begin",
  "ere_class_open",
  "ere_collating_character_begin",
  "ere_collating_open",
  "ere_colon",
  "ere_comma",
  "ere_compound_character_begin",
  "ere_compound_close",
  "ere_compound_multi_begin",
  "ere_count_begin",
  "ere_dot",
  "ere_equal",
  "ere_equivalence_character_begin",
  "ere_equivalence_multi_begin",
  "ere_equivalence_open",
  "ere_fragment_begin",
  "ere_hyphen",
  "ere_initial_close_begin",
  "ere_initial_hyphen",
  "ere_interval_close",
  "ere_interval_open",
  "ere_left_anchor_begin",
  "ere_literal_hyphen",
  "ere_member_close_begin",
  "ere_member_open_begin",
  "ere_meta_character_begin",
  "ere_modifier_begin",
  "ere_negation",
  "ere_ordinary_brace",
  "ere_ordinary_close",
  "ere_plus",
  "ere_question",
  "ere_range_end_hyphen",
  "ere_right_anchor_begin",
  "ere_source_bar",
  "ere_star",
  "ere_wildcard_begin",
  "regex_close",
  "regex_open",
  "regex_source_group_end",
  "precommand_plain_name",
  "precommand_exec_name",
  "precommand_command_name",
  "precommand_option_begin",
  "precommand_operand_begin",
  "precommand_end",
  "pattern_star",
  "pattern_question",
  "pattern_bracket_open",
  "pattern_bracket_close",
  "pattern_bracket_text",
  "pattern_negation",
  "pattern_range_operator",
  "pattern_class_open",
  "pattern_class_close",
  "pattern_class_text",
  "pattern_group_open",
  "pattern_group_close",
  "pattern_group_end",
  "pattern_alternation",
  "pattern_negation_operator",
  "pattern_exclusion_operator",
  "pattern_repetition",
  "pattern_operator_source",
  "pattern_repeat_character",
  "pattern_flags_open",
  "pattern_flags_close",
  "glob_qualifier_open",
  "glob_qualifier_close",
  "glob_text",
  "pattern_flags_prefix",
  "glob_flag_name",
  "glob_qualifier_flag_name",
  "glob_qualifier_separator",
  "glob_argument_begin",
  "glob_argument_end",
  "glob_argument_open",
  "glob_argument_close",
  "glob_argument_text",
  "glob_modifier_begin",
  "numeric_range_open",
  "numeric_range_close",
  "pattern_number",
  "brace_expansion_open",
  "brace_expansion_close",
  "brace_expansion_end",
  "brace_source_close",
  "brace_separator",
  "brace_comma",
  "brace_sequence_separator",
  "brace_sign",
  "brace_digits",
  "pattern_range_start",
  "pattern_range_end",
  "function_open",
  "for_words_open",
  "function_arguments_begin",
  "function_arguments_end",
  "function_body_begin",
  "function_body_end",
  "case_keyword",
  "esac_keyword",
  "case_pattern_begin",
  "case_pattern_open",
  "case_pattern_end",
  "case_break",
  "case_fallthrough",
  "case_continue",
  "tilde_source",
  "dynamic_tilde_source",
  "equals_source",
  "array_element_begin",
  "array_element_end",
  "array_key_open",
  "array_key_close",
  "array_key_text",
  "array_key_group_open",
  "array_key_group_close",
  "function_option",
  "function_options_end",
  "modifier_control_name",
  "declaration_assignment_begin",
  "here_document_delimiter_quoted",
  "trailing_comment_text",
  "control_end",
  "closed_body_end",
  "if_brace_end",
  "short_if_end",
  "function_arguments_resume",
  "function_argument_begin",
  "short_condition_end",
  "time_end",
  "character_star",
  "character_plus",
  "character_question",
  "character_caret",
  "character_comma",
  "character_dot",
  "character_colon",
  "character_hyphen",
  "unrecognized_source",
  "declaration_word_begin",
  "process_id_begin",
  "process_id_brace_open",
  "process_id_quote_open",
  "modifier_source_break",
  "modifier_expansion_separator",
  "modifier_resume_single",
  "modifier_resume_double",
  "modifier_resume_dollar_single",
  "modifier_resume_process_id",
  "modifier_resume_process_id_quote",
  "modifier_resume_process_id_brace",
  "deferred_subscript_open",
  "arithmetic_array_name",
  "base_prefix",
  "number_digits",
  "bare_base_prefix",
  "significand",
  "exponent_marker",
  "exponent_sign",
  "exponent_digits",
  "marker_before_digits_begin",
  "marker_before_sign_begin",
  "sign_before_digits_begin",
];

export default grammar({
  name: "zsh",
  externals: ($) => tokens.map((name) => $[`_${name}`]),
  extras: ($) => [
    $._unmatchable,
    $.arithmetic_output_base,
    $._layout_source,
    $.line_continuation,
    $._removed_newline,
    $._removed_source,
    $._prefix,
  ],
  inline: ($) => [
    $._logical_operator,
    $._separator,
    $._parameter_header,
    $._parameter_control_prefixes,
  ],
  precedences: () => [
    [
      "arithmetic_update",
      "arithmetic_unary",
      ...arithmeticBinaryLevels
        .toReversed()
        .map((kind) => `arithmetic_${kind}`),
      "arithmetic_conditional",
      "arithmetic_assignment",
      "arithmetic_sequence",
    ],
  ],
  conflicts: ($) => [
    [$.simple_command, $._parenthesized_function_names],
    [$.declaration_command, $._declaration_function_word],
    [$.precommand_modifier, $._precommand_function_first_word],
    [$._parenthesized_loop_words, $._foreach_group_header_end],
    [$._foreach_header, $._foreach_group_header],
    [$._foreach_header, $._foreach_group_header_separator],
    [$._foreach_header, $._foreach_group_names_separator],
    [$.else_clause, $._term],
    [$._terminated_sublist, $._term],
    [$._conditional_primary, $.conditional_binary_expression],
    [$._conditional_unary_operands],
    [$._conditional_expression, $.conditional_and_expression],
    [$.conditional_and_expression, $.conditional_or_expression],
    [$._brace_unclassified_source, $._brace_sequence_operand],
    [$._arithmetic_expression, $._arithmetic_part],
    [$._arithmetic_expression, $.arithmetic_source],
    [$._arithmetic_candidate_expression, $._arithmetic_candidate_part],
    [$.arithmetic_assignment_expression, $._arithmetic_part],
    [$.arithmetic_update_expression, $._arithmetic_part],
    [$.arithmetic_update_expression, $.arithmetic_operator],
    [$.arithmetic_unary_expression, $.arithmetic_operator],
    [
      $.arithmetic_candidate_assignment_expression,
      $._arithmetic_candidate_part,
    ],
    [$.arithmetic_candidate_update_expression, $._arithmetic_candidate_part],
    [$.arithmetic_candidate_update_expression, $.arithmetic_candidate_operator],
    [$.arithmetic_candidate_unary_expression, $.arithmetic_candidate_operator],
  ],
  rules: withPatternCandidates({
    program: ($) =>
      seq(repeat($._line), optional($.list), optional($._trailing_comment)),
    _unmatchable: () => token(seq(/[\s\S]/, /[^\s\S]/)),
    list: ($) => choice($.sublist, seq($._list_prefix, optional($.sublist))),
    _terminated_list: ($) =>
      choice(
        $._list_prefix,
        seq(optional($._list_prefix), $.sublist, $._control_end),
      ),
    _list_prefix: ($) =>
      choice(
        $._terminated_sublist,
        seq($._list_prefix, choice($._terminated_sublist, $._line)),
      ),
    _terminated_sublist: ($) =>
      choice(seq($.sublist, $._separator), $._semicolon_source),
    _condition_list: ($) =>
      seq(optional($._list_prefix), $.sublist, $._short_condition_end),
    sublist: ($) =>
      prec.right(
        seq(
          $.pipeline,
          repeat(seq($._logical_operator, $.pipeline)),
          optional($._logical_operator),
        ),
      ),
    _logical_operator: ($) =>
      prec.right(
        seq(choice($.and_if, $.or_if), repeat($._term), $._logical_layout_end),
      ),
    pipeline: ($) =>
      prec.right(
        choice(
          $._pipeline_commands,
          seq(
            choice($._negation_source, $.coproc_keyword),
            optional($._pipeline_commands),
          ),
        ),
      ),
    _pipeline_commands: ($) =>
      prec.right(
        seq(
          $.command,
          repeat(
            seq(choice($._pipe_source, $.pipe_err), repeat($._term), $.command),
          ),
        ),
      ),
    command: ($) => choice($.simple_command, $.complex_command),
    complex_command: ($) =>
      choice(
        $.brace_group,
        $.always_clause,
        $.subshell,
        $.if_clause,
        $.for_clause,
        $.while_clause,
        $.until_clause,
        $.repeat_clause,
        $.select_clause,
        $.function_definition,
        $.time_command,
        $.arithmetic_command,
        $.arithmetic_for_clause,
        $.conditional_command,
        $.case_clause,
      ),
    case_clause: ($) => redirected($, $._case_clause_content),
    _case_clause_content: ($) =>
      seq(
        $._case_selector,
        choice(
          seq($.in_keyword, $._case_tail),
          seq($._header_brace_open_source, $._brace_case_tail),
        ),
      ),
    _case_selector: ($) =>
      seq($.case_keyword, field("word", $.word), repeat($._term)),
    _case_tail: ($) => caseTail($, $._last_case_item, $.esac_keyword),
    _brace_case_tail: ($) =>
      caseTail($, $._last_brace_case_item, $._right_brace_source),
    _terminated_case_item: ($) =>
      seq(
        $._case_item_header,
        optional(field("body", $.list)),
        choice($.case_break, $.case_fallthrough, $.case_continue),
      ),
    _last_case_item: ($) =>
      seq($._case_item_header, optionalTerminatedList($, "body")),
    _last_brace_case_item: ($) =>
      seq($._case_item_header, optional(field("body", $.list))),
    _case_item_header: ($) => seq($.pattern_list, repeat($._line)),
    pattern_list: ($) =>
      seq(
        $._case_pattern_begin,
        optional($._case_pattern_open_source),
        optional($.pattern_alternatives),
        $._case_pattern_close_source,
      ),
    case_break: ($) => lexeme($, "case_break"),
    case_fallthrough: ($) => lexeme($, "case_fallthrough"),
    case_continue: ($) => lexeme($, "case_continue"),
    if_clause: ($) => prec.right(seq(repeat($._redirect), ifBranches($, "if"))),
    _if_branches: ($) => ifBranches($, "elif"),
    _if_then_tail: ($) =>
      prec.right(
        choice(
          $._if_branches,
          seq(
            optional(field("alternative", $.else_clause)),
            $.fi_keyword,
            repeat($._redirect),
          ),
        ),
      ),
    _if_brace_tail: ($) =>
      prec.right(
        choice(
          $._if_then_tail,
          $._if_brace_end,
          seq(
            field("alternative", alias($._brace_else_clause, $.else_clause)),
            $._closed_body_end,
            repeat($._redirect),
          ),
        ),
      ),
    _brace_branch_content: ($) =>
      seq(
        condition($),
        field("body", alias($._header_brace_group_content, $.brace_group)),
      ),
    _short_branch_content: ($) =>
      seq(condition($), field("body", $.sublist), $._short_if_end),
    _omitted_branch_content: ($) =>
      choice(
        seq(condition($), $._short_if_end),
        seq(
          terminated($, "condition"),
          $._short_condition_end,
          $._short_if_end,
        ),
      ),
    ...Object.fromEntries(
      ["if", "elif"].flatMap((keyword) =>
        ["brace", "short", "omitted"].map((form) => [
          `_${keyword}_${form}_branch`,
          ($) => seq($[`${keyword}_keyword`], $[`_${form}_branch_content`]),
        ]),
      ),
    ),
    _if_then_header: ($) =>
      seq($.if_keyword, terminated($, "condition"), $.then_keyword),
    _elif_then_header: ($) =>
      seq($.elif_keyword, terminated($, "condition"), $.then_keyword),
    _if_then_branch: ($) => seq($._if_then_header, terminated($, "body")),
    _elif_then_branch: ($) => seq($._elif_then_header, terminated($, "body")),
    else_clause: ($) => seq($.else_keyword, terminated($, "body")),
    _brace_else_clause: ($) =>
      seq(
        $.else_keyword,
        repeat($._term),
        field("body", alias($._header_brace_group_content, $.brace_group)),
      ),
    do_group: ($) => seq($._do_open_body, $.done_keyword),
    _do_open_body: ($) => seq($.do_keyword, terminated($, "body")),
    while_clause: ($) => whileClause($, $.while_keyword),
    until_clause: ($) => whileClause($, $.until_keyword),
    for_clause: ($) => prec.right(seq(repeat($._redirect), forClause($))),
    _for_names: ($) => seq($.for_keyword, repeat1(field("name", $.name))),
    _for_header: ($) =>
      prec.right(
        seq(
          $._for_names,
          choice(
            seq(
              $._loop_in_words,
              choice(headerSeparator($), $._trailing_comment),
            ),
            namesSeparator($),
            seq(
              field("words", alias($._parenthesized_loop_words, $.loop_words)),
              optional(headerSeparator($)),
            ),
          ),
        ),
      ),
    _foreach_names: ($) =>
      seq($.foreach_keyword, repeat1(field("name", $.name))),
    _foreach_header: ($) =>
      prec.right(
        seq(
          $._foreach_names,
          choice(
            field("words", alias($._parenthesized_loop_words, $.loop_words)),
            seq($._loop_in_words, headerSeparator($)),
            optional(namesSeparator($)),
          ),
        ),
      ),
    _foreach_list_header: ($) => seq($._foreach_header, repeat($._line)),
    _foreach_group_header: ($) =>
      prec.right(
        seq(
          $._foreach_names,
          choice(
            seq(
              field("words", alias($._foreach_group_words, $.loop_words)),
              optional(headerSeparator($)),
            ),
            seq($._loop_in_words, $._foreach_group_header_separator),
            optional($._foreach_group_names_separator),
          ),
        ),
      ),
    _foreach_group_header_end: ($) => $._right_paren_source,
    _foreach_group_header_separator: ($) => headerSeparator($),
    _foreach_group_names_separator: ($) => namesSeparator($),
    _loop_in_words: ($) => seq(repeat($._line), field("words", $.loop_words)),
    loop_words: ($) => seq($.in_keyword, repeat(field("word", $.word))),
    _parenthesized_loop_words: ($) =>
      seq($._for_words_open_source, loopWordItems($), $._right_paren_source),
    _foreach_group_words: ($) =>
      seq(
        $._for_words_open_source,
        loopWordItems($),
        $._foreach_group_header_end,
      ),
    repeat_clause: ($) =>
      prec.right(
        seq(repeat($._redirect), $._repeat_header, optional(loopBody($))),
      ),
    _repeat_header: ($) =>
      prec.right(
        seq(
          $.repeat_keyword,
          field("count", alias($._count_word, $.word)),
          optional(headerSeparator($)),
        ),
      ),
    select_clause: ($) =>
      prec.right(
        seq(repeat($._redirect), $._select_header, optional(loopBody($))),
      ),
    _select_header: ($) =>
      prec.right(
        seq(
          $.select_keyword,
          field("name", $.name),
          choice(
            seq(
              $._loop_in_words,
              choice(headerSeparator($), $._trailing_comment),
            ),
            seq(
              field("words", alias($._parenthesized_loop_words, $.loop_words)),
              optional(headerSeparator($)),
            ),
            optional(namesSeparator($)),
          ),
        ),
      ),
    function_definition: ($) => redirected($, $._function_definition_content),
    _function_definition_content: ($) =>
      prec.right(
        choice(
          seq(
            optional($._nocorrect_prefix),
            choice(
              seq(
                $._parenthesized_function_names,
                $._named_parenthesized_function_tail,
              ),
              seq(
                $._function_parentheses,
                optional(headerSeparator($)),
                $._anonymous_parenthesized_function_tail,
              ),
            ),
          ),
          seq(
            $._keyword_function_prefix,
            choice(
              seq($._function_names, $._named_keyword_function_tail),
              $._anonymous_keyword_function_tail,
            ),
          ),
        ),
      ),
    _keyword_function_prefix: ($) =>
      seq(
        $.function_keyword,
        optional($.function_option),
        optional(alias($._function_options_end_source, $.function_option)),
        $._command_prefix_end,
      ),
    _named_parenthesized_function_tail: ($) =>
      prec.right(
        seq(
          $._function_open_source,
          $._right_paren_source,
          optional(headerSeparator($)),
          functionBody(
            $,
            choice(
              prec(1, alias($._named_brace_command, $.command)),
              $.command,
            ),
          ),
        ),
      ),
    _anonymous_parenthesized_function_tail: ($) =>
      prec.right(
        choice(
          functionBody(
            $,
            choice(
              prec(1, alias($._header_brace_group_content, $.brace_group)),
              prec(1, alias($._function_group_command, $.command)),
            ),
            $._parenthesized_function_arguments,
          ),
          functionBody(
            $,
            $.command,
            $._inherited_parenthesized_function_arguments,
          ),
        ),
      ),
    _named_keyword_function_tail: ($) =>
      prec.right(keywordFunctionTail($, false)),
    _anonymous_keyword_function_tail: ($) =>
      prec.right(keywordFunctionTail($, true)),
    _short_body: ($) =>
      choice(shortBraceBody($, $._short_brace_sublist), $.sublist),
    _foreach_brace_body: ($) => shortBraceBody($, $._foreach_brace_sublist),
    _foreach_brace_sublist: ($) => alias($._foreach_brace_pipeline, $.pipeline),
    _foreach_brace_pipeline: ($) => alias($._foreach_brace_command, $.command),
    _foreach_brace_command: ($) =>
      alias($._foreach_brace_complex_command, $.complex_command),
    _foreach_brace_complex_command: ($) =>
      alias($._brace_group_content, $.brace_group),
    _short_brace_sublist: ($) => alias($._short_brace_pipeline, $.pipeline),
    _short_brace_pipeline: ($) => alias($._short_brace_command, $.command),
    _short_brace_command: ($) =>
      alias($._short_brace_complex_command, $.complex_command),
    _short_brace_complex_command: ($) =>
      alias($._header_brace_group_content, $.brace_group),
    _named_brace_command: ($) =>
      alias($._named_brace_complex_command, $.complex_command),
    _named_brace_complex_command: ($) =>
      alias($._function_brace_group, $.brace_group),
    _function_group_command: ($) =>
      alias($._function_group_complex_command, $.complex_command),
    _function_group_complex_command: ($) =>
      choice(
        alias($._function_subshell, $.subshell),
        alias($._function_redirected_brace_group, $.brace_group),
      ),
    _function_subshell: ($) =>
      prec.right(
        1,
        seq(repeat($._redirect), $._subshell_content, repeat($._redirect)),
      ),
    _function_redirected_brace_group: ($) =>
      prec.right(
        1,
        seq(repeat1($._redirect), $._brace_group_content, repeat($._redirect)),
      ),
    _inherited_function_arguments: ($) =>
      seq(
        $._function_arguments_resume,
        repeat(field("argument", alias($._function_argument, $.word))),
        repeat($._redirect),
        $._function_arguments_end,
      ),
    _inherited_parenthesized_function_arguments: ($) =>
      seq(
        $._function_arguments_resume,
        repeat(choice(field("argument", $.word), $._redirect)),
        $._function_arguments_end,
      ),
    _function_brace_group: ($) =>
      prec.right(seq($._header_brace_group_content, repeat($._redirect))),
    _function_parentheses: ($) =>
      seq($._function_open_source, $._right_paren_source),
    _function_arguments: ($) =>
      seq(
        $._function_arguments_begin,
        repeat(field("argument", $.word)),
        repeat($._redirect),
        $._function_arguments_end,
      ),
    _parenthesized_function_arguments: ($) =>
      seq(
        $._function_arguments_begin,
        repeat(choice(field("argument", $.word), $._redirect)),
        $._function_arguments_end,
      ),
    function_option: ($) => lexeme($, "function_option"),
    _function_options_end_source: ($) => lexeme($, "function_options_end"),
    _function_open_source: ($) => punctuation($, "function_open", "("),
    _for_words_open_source: ($) => punctuation($, "for_words_open", "("),
    _function_names: ($) => repeat1(field("name", $.word)),
    _parenthesized_function_names: ($) =>
      choice(
        seq(
          choice(field("name", $.word), $._precommand_function_names),
          repeat(choice(field("name", $.word), $._argument_redirect)),
        ),
        seq(
          field("name", alias($._declaration_function_word, $.word)),
          repeat(
            choice(
              field("name", alias($._declaration_word, $.word)),
              $._argument_redirect,
            ),
          ),
        ),
      ),
    _declaration_function_word: ($) => alias(declarationKeyword($), $.literal),
    _precommand_function_names: ($) =>
      seq(
        field("name", alias($._precommand_function_first_word, $.word)),
        repeat(
          choice(
            seq($._precommand_option_begin, field("name", $.word)),
            seq($._precommand_operand_begin, field("name", $.word)),
            $._argument_redirect,
          ),
        ),
        $._precommand_end,
      ),
    _precommand_function_first_word: ($) =>
      alias(
        choice(
          $._precommand_plain_name_source,
          $._precommand_exec_name_source,
          $._precommand_command_name_source,
        ),
        $.literal,
      ),
    always_clause: ($) =>
      redirected(
        $,
        seq(
          field("body", alias($._brace_group_content, $.brace_group)),
          $.always_keyword,
          repeat($._term),
          field("always", alias($._brace_group_content, $.brace_group)),
        ),
      ),
    time_command: ($) => seq($._time_command_content, $._time_end),
    _time_command_content: ($) =>
      prec.right(
        seq(
          repeat($._redirect),
          $.time_keyword,
          optional(field("pipeline", $.pipeline)),
        ),
      ),
    arithmetic_for_clause: ($) =>
      prec.right(
        seq(
          repeat($._redirect),
          $._arithmetic_for_clause_header,
          optional(loopBody($)),
        ),
      ),
    _arithmetic_for_clause_header: ($) =>
      prec.right(
        seq(
          $.for_keyword,
          field("header", $.arithmetic_for_header),
          optional(headerSeparator($)),
        ),
      ),
    arithmetic_for_header: ($) =>
      seq($._arithmetic_for_header_content, $._arithmetic_end),
    _arithmetic_for_header_content: ($) =>
      seq(
        $._arithmetic_for_begin,
        $._arithmetic_open_source,
        $._arithmetic_open_source,
        optional(field("initializer", $.arithmetic_source)),
        $._semicolon_source,
        optional(field("condition", $.arithmetic_source)),
        $._semicolon_source,
        optional(field("update", $.arithmetic_source)),
        $._arithmetic_close_first_source,
        $._arithmetic_close_source,
      ),
    arithmetic_command: ($) => redirected($, $._arithmetic_parentheses),
    _arithmetic_parentheses: ($) =>
      seq($._arithmetic_parentheses_content, $._arithmetic_end),
    _arithmetic_parentheses_content: ($) =>
      arithmeticParentheses($, $._arithmetic_begin),
    _arithmetic_expansion_parentheses: ($) =>
      seq($._arithmetic_expansion_parentheses_content, $._arithmetic_end),
    _arithmetic_expansion_parentheses_content: ($) =>
      arithmeticParentheses($, $._arithmetic_expression_begin),
    arithmetic_expansion: ($) =>
      seq(
        $._arithmetic_dollar_source,
        choice(
          $._arithmetic_expansion_parentheses,
          seq(
            $._arithmetic_square_open_source,
            optional($.arithmetic_source),
            $._arithmetic_square_close_source,
          ),
        ),
      ),
    _parenthesized_arithmetic_expansion: ($) =>
      seq($._arithmetic_dollar_source, $._arithmetic_expansion_parentheses),
    ...arithmeticRules(),
    ...arithmeticRules("arithmetic_candidate"),
    ...Object.fromEntries(
      arithmeticOperatorKinds.map((kind) => [
        `_arithmetic_${kind}_source`,
        ($) => lexeme($, `arithmetic_${kind}_operator`),
      ]),
    ),
    arithmetic_source: ($) =>
      choice(
        $._unexpanded_word_source,
        prec.dynamic(1, field("expression", $._arithmetic_expression)),
        prec.dynamic(
          -1,
          repeat1(
            choice(
              $._arithmetic_part,
              $.parenthesized_arithmetic,
              alias(
                $._open_parenthesized_arithmetic,
                $.parenthesized_arithmetic,
              ),
              alias(
                $._open_arithmetic_function_source,
                $.arithmetic_function_source,
              ),
            ),
          ),
        ),
      ),
    _arithmetic_candidate_content: ($) =>
      choice(
        prec.dynamic(1, field("candidate", $._arithmetic_candidate_expression)),
        prec.dynamic(-1, repeat1($._arithmetic_candidate_part)),
      ),
    _arithmetic_candidate_part: ($) =>
      choice(
        $.arithmetic_candidate_number,
        $.arithmetic_candidate_variable,
        $.arithmetic_candidate_array_reference,
        $.arithmetic_candidate_operator,
        $.arithmetic_candidate_function_source,
        $.parenthesized_arithmetic_candidate,
        $.parenthesized_arithmetic_candidate_source,
        $.subscript_group,
        $.subscript_text,
        $.array_key_text,
        $.arithmetic_source_fragment,
        $.process_substitution,
        $._parameter_operand_quote,
        ...quotedParts($),
        ...expansions($),
      ),
    parenthesized_arithmetic_candidate: ($) =>
      seq(
        $._candidate_group_open_source,
        field("expression", $._arithmetic_candidate_expression),
        $._candidate_group_close_source,
      ),
    parenthesized_arithmetic_candidate_source: ($) =>
      prec.dynamic(
        -1,
        seq(
          $._candidate_group_open_source,
          optional($.arithmetic_candidate_source_expression),
          choice(
            $._candidate_group_close_source,
            $._subscript_paren_end,
            $._arithmetic_group_end,
          ),
        ),
      ),
    arithmetic_candidate_source_expression: ($) =>
      repeat1($._arithmetic_candidate_part),
    _candidate_group_open_source: ($) =>
      choice(
        $._subscript_paren_open_source,
        $._array_key_group_open_source,
        $._arithmetic_group_open_source,
      ),
    _candidate_group_close_source: ($) =>
      choice(
        $._subscript_paren_close_source,
        $._array_key_group_close_source,
        $._arithmetic_group_close_source,
      ),
    base_prefix: ($) =>
      choice(lexeme($, "base_prefix"), seq($._bracket_base, $._bracketed_base)),
    _number_parts: ($) =>
      repeat1(
        choice(
          alias($._arithmetic_base_piece, $.number_digits),
          alias($._base_separator, "_"),
          alias($._number_point, "."),
        ),
      ),
    _bare_base_prefix_source: ($) =>
      choice(
        lexeme($, "bare_base_prefix"),
        seq($._bare_bracket_base, $._bracketed_base),
      ),
    _bracketed_base: ($) =>
      seq(
        field("opening", alias($._base_open, "[")),
        repeat1(
          choice(
            alias($._base_hash, "#"),
            alias($._base_separator, "_"),
            alias($._arithmetic_base_piece, $.number_digits),
          ),
        ),
        field("closing", alias($._base_close, "]")),
      ),
    character_prefix: ($) => repeat1($._character_prefix_piece),
    significand: ($) => seq($._significand, $._number_parts),
    exponent_marker: ($) => lexeme($, "exponent_marker"),
    exponent_sign: ($) => lexeme($, "exponent_sign"),
    _marker_before_digits: ($) => lexeme($, "marker_before_digits_begin"),
    _marker_before_sign: ($) => lexeme($, "marker_before_sign_begin"),
    _sign_before_digits: ($) => lexeme($, "sign_before_digits_begin"),
    arithmetic_candidate_number: arithmeticNumber,
    arithmetic_candidate_variable: ($) => lexeme($, "arithmetic_variable"),
    arithmetic_candidate_operator: arithmeticOperator,
    arithmetic_candidate_function_source: ($) =>
      seq(
        field("name", $.arithmetic_candidate_function_name),
        choice(
          $._subscript_paren_open_source,
          $._array_key_group_open_source,
          $._arithmetic_function_open_source,
        ),
        optional(field("arguments", $.arithmetic_argument_source)),
        choice(
          $._subscript_paren_close_source,
          $._subscript_paren_end,
          $._array_key_group_close_source,
          $._arithmetic_function_close_source,
          $._arithmetic_group_end,
        ),
      ),
    arithmetic_candidate_function_name: ($) =>
      lexeme($, "arithmetic_function_name"),
    _arithmetic_part: ($) =>
      choice(
        $.arithmetic_number,
        $.arithmetic_variable,
        $.arithmetic_array_reference,
        $.arithmetic_operator,
        $.arithmetic_function_source,
        $.array_subscript,
        $.arithmetic_source_fragment,
        $.escaped_character,
        ...expansions($),
      ),
    parenthesized_arithmetic: ($) =>
      seq(
        $._arithmetic_group_open_source,
        optional($.arithmetic_source),
        $._arithmetic_group_close_source,
      ),
    _open_parenthesized_arithmetic: ($) =>
      seq(
        $._arithmetic_group_open_source,
        optional($.arithmetic_source),
        $._arithmetic_group_end,
      ),
    arithmetic_function_source: ($) =>
      seq(
        field("name", $.arithmetic_function_name),
        $._arithmetic_function_open_source,
        optional(field("arguments", $.arithmetic_argument_source)),
        $._arithmetic_function_close_source,
      ),
    _open_arithmetic_function_source: ($) =>
      seq(
        field("name", $.arithmetic_function_name),
        $._arithmetic_function_open_source,
        optional(field("arguments", $.arithmetic_argument_source)),
        $._arithmetic_group_end,
      ),
    arithmetic_argument_source: ($) => $._arithmetic_candidate_content,
    arithmetic_number: arithmeticNumber,
    _arithmetic_array_name_source: ($) => lexeme($, "arithmetic_array_name"),
    arithmetic_variable: ($) => lexeme($, "arithmetic_variable"),
    arithmetic_operator: arithmeticOperator,
    arithmetic_output_base: ($) =>
      seq($._arithmetic_output_base, $._bracketed_base, $._arithmetic_base_end),
    arithmetic_function_name: ($) => lexeme($, "arithmetic_function_name"),
    arithmetic_source_fragment: ($) => lexeme($, "arithmetic_source_fragment"),
    conditional_command: ($) => redirected($, $._conditional_command_content),
    _conditional_command_content: ($) =>
      seq(
        $._condition_begin,
        $._condition_open_source,
        $._condition_open_source,
        repeat($._condition_line),
        field("condition", $._conditional_expression),
        repeat($._condition_line),
        $._condition_close_first_source,
        $._condition_close_source,
      ),
    _condition_line: ($) => choice($.comment, $.here_document_sequence),
    _conditional_expression: ($) =>
      choice($.conditional_or_expression, $._conditional_and),
    _conditional_and: ($) =>
      choice($.conditional_and_expression, $._conditional_not),
    _conditional_not: ($) =>
      choice($.conditional_negation, $._conditional_primary),
    _conditional_primary: ($) =>
      choice(
        $.word,
        alias($._condition_brace_word, $.word),
        $.conditional_unary_expression,
        $.conditional_binary_expression,
        $.conditional_group,
      ),
    _condition_brace_word: ($) => alias($._condition_brace_source, $.literal),
    _condition_brace_source: ($) => lexeme($, "condition_brace"),
    conditional_unary_expression: ($) =>
      prec.right(
        seq(
          alias($._condition_unary_operator_source, $.conditional_operator),
          repeat($._condition_line),
          optional($._conditional_unary_operands),
        ),
      ),
    _conditional_unary_operands: ($) =>
      seq(
        field("operand", $.word),
        repeat(seq(repeat($._condition_line), field("operand", $.word))),
      ),
    conditional_binary_expression: ($) =>
      seq(
        field("left", $.word),
        repeat($._condition_line),
        choice(
          seq(
            alias($._condition_binary_operator_source, $.conditional_operator),
            repeat($._condition_line),
            field("right", $.word),
          ),
          seq(
            alias($._condition_pattern_operator_source, $.conditional_operator),
            repeat($._condition_line),
            field("right", $.conditional_pattern),
          ),
          seq(
            alias($._condition_regex_operator_source, $.conditional_operator),
            repeat($._condition_line),
            field("right", $.regex_operand),
          ),
        ),
      ),
    conditional_negation: ($) =>
      seq(
        alias($._condition_not_source, $.conditional_operator),
        repeat($._condition_line),
        field("operand", $._conditional_not),
      ),
    conditional_and_expression: ($) =>
      seq(
        field("left", $._conditional_and),
        repeat($._condition_line),
        alias($.and_if, $.conditional_operator),
        repeat($._condition_line),
        field("right", $._conditional_not),
      ),
    conditional_or_expression: ($) =>
      seq(
        field("left", $._conditional_expression),
        repeat($._condition_line),
        alias($.or_if, $.conditional_operator),
        repeat($._condition_line),
        field("right", $._conditional_and),
      ),
    conditional_group: ($) =>
      seq(
        $._condition_group_open_source,
        repeat($._condition_line),
        field("condition", $._conditional_expression),
        repeat($._condition_line),
        $._condition_group_close_source,
      ),
    conditional_pattern: ($) => seq($._word_begin, $._word_source, $._word_end),
    _condition_unary_operator_source: ($) =>
      lexeme($, "condition_unary_operator"),
    _condition_binary_operator_source: ($) =>
      lexeme($, "condition_binary_operator"),
    _condition_pattern_operator_source: ($) =>
      lexeme($, "condition_pattern_operator"),
    _condition_regex_operator_source: ($) =>
      lexeme($, "condition_regex_operator"),
    _condition_not_source: ($) => lexeme($, "condition_not"),
    regex_operand: ($) =>
      seq(
        $._regex_begin,
        field(
          "expression",
          choice(alias($._unexpanded_word_source, $.word), $._regex_expression),
        ),
        $._regex_end,
      ),
    _regex_expression: ($) =>
      choice($.extended_reg_exp, $.regex_source_expression),
    extended_reg_exp: ($) =>
      choice(
        $.ere_branch,
        prec.left(
          1,
          seq(
            choice($.ere_branch, $.regex_source_expression),
            repeat1(
              seq(
                punctuation($, "ere_bar", "|"),
                choice($.ere_branch, $.regex_source_expression),
              ),
            ),
          ),
        ),
      ),
    ere_branch: ($) =>
      prec.left(
        2,
        seq(
          optional($.regex_source_expression),
          $.ere_expression,
          repeat(
            choice(
              $.ere_expression,
              alias(
                $._regex_following_source_expression,
                $.regex_source_expression,
              ),
            ),
          ),
        ),
      ),
    ere_expression: ($) =>
      prec.right(
        4,
        seq(
          choice(
            field("operand", $.one_char_or_coll_elem_ere),
            punctuation($, "ere_left_anchor_begin", "^"),
            punctuation($, "ere_right_anchor_begin", "$"),
            prec(3, $._ere_group),
          ),
          repeat(field("quantifier", $.ere_dupl_symbol)),
        ),
      ),
    _ere_group: ($) =>
      seq(
        punctuation($, "regex_open", "(", "opening"),
        optional(field("body", $._regex_expression)),
        punctuation($, "regex_close", ")", "closing"),
      ),
    _ere_source_group_expression: ($) =>
      prec.right(
        seq($._ere_group, repeat(field("quantifier", $.ere_dupl_symbol))),
      ),
    one_char_or_coll_elem_ere: ($) =>
      choice(
        $.ordinary_character,
        punctuation($, "ere_wildcard_begin", "."),
        $.bracket_expression,
      ),
    ordinary_character: ($) =>
      choice(
        lexeme($, "ere_character_begin"),
        lexeme($, "ere_ordinary_close"),
        lexeme($, "ere_ordinary_brace"),
      ),
    ere_dupl_symbol: ($) =>
      prec.right(
        5,
        seq(
          choice(
            punctuation($, "ere_star", "*", "operator"),
            punctuation($, "ere_plus", "+", "operator"),
            punctuation($, "ere_question", "?", "operator"),
            seq(
              punctuation($, "ere_interval_open", "{", "opening"),
              choice(
                field("count", ereCount($)),
                seq(
                  field("minimum", ereCount($)),
                  punctuation($, "ere_comma", ","),
                  optional(field("maximum", ereCount($))),
                ),
              ),
              punctuation($, "ere_interval_close", "}", "closing"),
            ),
          ),
          optional(field("modifier", $.repetition_modifier)),
        ),
      ),
    repetition_modifier: ($) => lexeme($, "ere_modifier_begin"),
    duplication_count: ($) => lexeme($, "ere_count_begin"),
    _ere_count_source: ($) =>
      prec.right(
        1,
        seq(
          optional($.duplication_count),
          choice($._regex_shell_part, $.regex_source_fragment),
          repeat(
            choice(
              $.duplication_count,
              $._regex_shell_part,
              $.regex_source_fragment,
            ),
          ),
        ),
      ),
    _regex_source_group: ($) =>
      seq(
        punctuation($, "regex_open", "(", "opening"),
        optional(field("expression", $._regex_expression)),
        $._regex_source_group_end,
      ),
    regex_source_expression: ($) =>
      prec.right(
        -1,
        repeat1(choice(...regexSourceParts($), $.ere_dupl_symbol)),
      ),
    _regex_following_source_expression: ($) =>
      prec.right(
        -1,
        seq(
          choice(...regexSourceParts($)),
          repeat(choice(...regexSourceParts($), $.ere_dupl_symbol)),
        ),
      ),
    regex_source_fragment: ($) => lexeme($, "ere_fragment_begin"),
    bracket_expression: ($) =>
      seq(
        punctuation($, "ere_bracket_open", "[", "opening"),
        choice($.matching_list, $.nonmatching_list),
        punctuation($, "ere_bracket_close", "]", "closing"),
      ),
    matching_list: ($) => $.bracket_list,
    nonmatching_list: ($) =>
      seq(punctuation($, "ere_negation", "^"), $.bracket_list),
    bracket_list: ($) =>
      seq(
        choice($.follow_list, alias($._ere_initial_follow_list, $.follow_list)),
        optional(punctuation($, "ere_literal_hyphen", "-")),
      ),
    _ere_initial_follow_list: ($) =>
      seq(
        alias($._ere_initial_term, $.expression_term),
        repeat($.expression_term),
      ),
    _ere_initial_term: ($) =>
      choice(
        alias($._ere_initial_single, $.single_expression),
        alias($._ere_initial_range, $.range_expression),
      ),
    _ere_initial_single: ($) => alias($._ere_initial_end, $.end_range),
    _ere_initial_range: ($) =>
      seq(
        alias($._ere_initial_start, $.start_range),
        choice(
          field("end", $.end_range),
          punctuation($, "ere_range_end_hyphen", "-", "end"),
        ),
      ),
    _ere_initial_start: ($) =>
      seq(
        field("start", alias($._ere_initial_end, $.end_range)),
        punctuation($, "ere_hyphen", "-", "operator"),
      ),
    _ere_initial_end: ($) =>
      alias($._ere_initial_character, $.collating_element_single),
    _ere_initial_character: ($) =>
      choice(
        lexeme($, "ere_initial_close_begin"),
        lexeme($, "ere_initial_hyphen"),
      ),
    follow_list: ($) => repeat1($.expression_term),
    expression_term: ($) =>
      choice(
        $.single_expression,
        $.range_expression,
        alias($._ere_member_source, $.regex_source_expression),
      ),
    single_expression: ($) =>
      choice($.end_range, $.character_class, $.equivalence_class),
    range_expression: ($) =>
      seq(
        $.start_range,
        choice(
          field("end", $.end_range),
          punctuation($, "ere_range_end_hyphen", "-", "end"),
        ),
      ),
    start_range: ($) =>
      seq(
        field("start", $.end_range),
        punctuation($, "ere_hyphen", "-", "operator"),
      ),
    end_range: ($) => choice($.collating_element_single, $.collating_symbol),
    collating_element_single: ($) =>
      choice(
        lexeme($, "ere_collating_character_begin"),
        lexeme($, "ere_member_open_begin"),
        lexeme($, "ere_member_close_begin"),
      ),
    _ere_member_source: ($) =>
      prec.right(
        1,
        repeat1(choice($._regex_shell_part, $.regex_source_fragment)),
      ),
    character_class: ($) =>
      seq(
        punctuation($, "ere_class_open", "["),
        punctuation($, "ere_colon", ":"),
        field(
          "name",
          choice(
            $.class_name,
            alias($._ere_class_source, $.regex_source_expression),
          ),
        ),
        punctuation($, "ere_colon", ":"),
        punctuation($, "ere_compound_close", "]"),
      ),
    class_name: ($) => lexeme($, "ere_class_name_begin"),
    _ere_class_source: ($) =>
      prec.right(
        1,
        seq(
          optional($.class_name),
          choice($._regex_shell_part, $.regex_source_fragment),
          repeat(
            choice($.class_name, $._regex_shell_part, $.regex_source_fragment),
          ),
        ),
      ),
    collating_symbol: ($) =>
      seq(
        punctuation($, "ere_collating_open", "["),
        punctuation($, "ere_dot", "."),
        field(
          "element",
          choice(
            $._ere_compound_element,
            $.meta_character,
            alias($._ere_compound_source, $.regex_source_expression),
          ),
        ),
        punctuation($, "ere_dot", "."),
        punctuation($, "ere_compound_close", "]"),
      ),
    equivalence_class: ($) =>
      seq(
        punctuation($, "ere_equivalence_open", "["),
        punctuation($, "ere_equal", "="),
        field(
          "element",
          choice(
            $._ere_equivalence_element,
            alias($._ere_equivalence_source, $.regex_source_expression),
          ),
        ),
        punctuation($, "ere_equal", "="),
        punctuation($, "ere_compound_close", "]"),
      ),
    ...ereCompoundRules("compound"),
    ...ereCompoundRules("equivalence"),
    meta_character: ($) => lexeme($, "ere_meta_character_begin"),
    _regex_shell_part: ($) =>
      choice(...quotedParts($), $.process_substitution, ...expansions($)),

    name: ($) => lexeme($, "name"),
    pipe_err: ($) => lexeme($, "pipe_err"),
    async_disown: ($) => lexeme($, "async_disown"),
    _negation_source: ($) => punctuation($, "negation", "!"),
    _term: ($) => choice($._semicolon_source, $._line),
    term: ($) => prec.right(seq(repeat1($._term), $._header_separator_end)),
    _names_term: ($) =>
      seq(
        choice(
          seq(repeat1($._line), optional($._semicolon_term)),
          $._semicolon_term,
        ),
        $._header_separator_end,
      ),
    _semicolon_term: ($) => seq($._semicolon_source, repeat($._term)),
    simple_command: ($) =>
      prec.right(
        choice(
          $.declaration_command,
          seq(
            repeat1($._redirect),
            optional($._nocorrect_prefix),
            optional(commandBody($)),
          ),
          seq($._nocorrect_prefix, optional(commandBody($))),
          commandBody($),
        ),
      ),
    precommand_modifier: ($) =>
      seq(
        field(
          "name",
          choice(
            alias($._precommand_plain_name_source, $.precommand_modifier_name),
            alias($._precommand_exec_name_source, $.precommand_modifier_name),
            alias(
              $._precommand_command_name_source,
              $.precommand_modifier_name,
            ),
          ),
        ),
        repeat(
          choice(
            seq($._precommand_option_begin, field("option", $.word)),
            seq($._precommand_operand_begin, field("operand", $.word)),
            $._argument_redirect,
          ),
        ),
        $._precommand_end,
      ),
    _nocorrect_prefix: ($) =>
      prec.right(
        seq(
          nocorrectModifier($),
          repeat(choice(nocorrectModifier($), $._redirect)),
          $._command_prefix_end,
        ),
      ),
    _nocorrect_modifier: ($) =>
      field(
        "name",
        alias($._precommand_nocorrect_name_source, $.precommand_modifier_name),
      ),
    _precommand_nocorrect_name_source: ($) =>
      lexeme($, "precommand_nocorrect_name"),
    _precommand_plain_name_source: ($) => lexeme($, "precommand_plain_name"),
    _precommand_exec_name_source: ($) => lexeme($, "precommand_exec_name"),
    _precommand_command_name_source: ($) =>
      lexeme($, "precommand_command_name"),
    declaration_command: ($) =>
      prec.right(
        seq(
          repeat($._redirect),
          optional($._nocorrect_prefix),
          optional(commandModifiers($)),
          declarationKeyword($),
          repeat(
            choice(
              alias($._declaration_assignment_word, $.assignment_word),
              field("argument", alias($._declaration_word, $.word)),
              $._argument_redirect,
            ),
          ),
        ),
      ),
    _declaration_assignment_word: ($) =>
      assignmentWord($, $._declaration_assignment_begin),
    _declaration_word: ($) =>
      seq($._declaration_word_begin, $._word_source, $._word_end),
    assignment_word: ($) => assignmentWord($, $._assignment_begin),
    _assignment_header: ($) =>
      seq(
        choice(
          field("name", $.positional_parameter),
          seq(
            field("name", $.variable_name),
            optional(
              field(
                "subscript",
                alias($._assignment_subscript, $.array_subscript),
              ),
            ),
          ),
        ),
        $.assignment_operator,
      ),
    _assignment_subscript: ($) =>
      arraySubscript($, $._subscript_open_source, true),
    assignment_operator: ($) => lexeme($, "assignment_operator"),
    assignment_value: ($) => $._word_source,
    array_assignment: ($) =>
      seq(
        $._array_open_source,
        repeat(choice($.word, $.array_element_assignment, $._term)),
        $._array_close_source,
      ),
    array_element_assignment: ($) =>
      seq(
        $._array_element_begin,
        field("key", $.array_element_key),
        $.assignment_operator,
        optional(field("value", $.assignment_value)),
        $._array_element_end,
      ),
    array_element_key: ($) => bracketName($, $.array_key_source),
    array_key_source: ($) =>
      choice($._unexpanded_word_source, $._arithmetic_candidate_content),
    array_key_text: ($) => lexeme($, "array_key_text"),
    _array_key_open_source: ($) => punctuation($, "array_key_open", "["),
    _array_key_close_source: ($) => punctuation($, "array_key_close", "]"),
    _array_key_group_open_source: ($) =>
      punctuation($, "array_key_group_open", "("),
    _array_key_group_close_source: ($) =>
      punctuation($, "array_key_group_close", ")"),
    array_subscript: ($) => arraySubscript($, $._subscript_open_source),
    subscript_source: ($) =>
      choice(
        $._unexpanded_word_source,
        prec.dynamic(2, field("candidate", $.subscript_range_candidate)),
        $._subscript_endpoint,
        seq(
          optional($._subscript_endpoint),
          $.subscript_comma,
          optional($._subscript_endpoint),
          repeat1(seq($.subscript_comma, optional($._subscript_endpoint))),
        ),
      ),
    _subscript_endpoint: ($) =>
      choice(
        seq($.subscript_flags, optional($._subscript_value)),
        $._subscript_value,
      ),
    _subscript_value: ($) =>
      choice(
        field("candidate", $.subscript_all_elements_candidate),
        field("candidate", $.subscript_pattern_candidate),
        seq($._subscript_literal_begin, repeat1($._subscript_literal_part)),
        $._arithmetic_candidate_content,
      ),
    _subscript_literal_part: ($) =>
      choice(
        $.subscript_text,
        $.subscript_group,
        alias($._subscript_literal_group, $.subscript_group),
        $._parameter_operand_quote,
        ...quotedParts($),
        ...expansions($),
      ),
    _subscript_literal_group: ($) =>
      subscriptGroup(
        $,
        $._subscript_paren_open_source,
        choice($._subscript_paren_close_source, $._subscript_paren_end),
      ),
    subscript_pattern_candidate: ($) =>
      seq($._subscript_pattern_begin, $._subscript_pattern_parts),
    _subscript_pattern_parts: ($) =>
      prec.right(repeat1($._subscript_pattern_part)),
    pattern_candidate_text: ($) => lexeme($, "literal"),
    _subscript_pattern_part: ($) =>
      choice(
        $.pattern_candidate_text,
        $.pattern_candidate_star_source,
        $.pattern_candidate_question_source,
        $.pattern_candidate_bracket_source,
        $.pattern_candidate_group_source,
        $.pattern_candidate_numeric_range_source,
        $.subscript_group,
        $._parameter_operand_quote,
        ...quotedParts($),
        ...expansions($),
      ),
    subscript_range_candidate: ($) =>
      seq(
        optional(
          field("start", alias($._subscript_endpoint, $.subscript_source)),
        ),
        field("separator", $.subscript_comma),
        optional(
          field("end", alias($._subscript_endpoint, $.subscript_source)),
        ),
      ),
    subscript_all_elements_candidate: ($) =>
      lexeme($, "subscript_all_elements"),
    subscript_text: ($) => lexeme($, "subscript_text"),
    subscript_comma: ($) => lexeme($, "subscript_comma"),
    subscript_flags: ($) =>
      seq(
        $._subscript_flags_open_source,
        repeat($.subscript_flag),
        $._subscript_flags_close_source,
      ),
    subscript_flag: ($) =>
      prec.right(
        seq($.subscript_flag_name, repeat(field("argument", $.flag_argument))),
      ),
    subscript_flag_name: ($) => lexeme($, "subscript_flag_name"),
    subscript_group: ($) =>
      choice(
        subscriptGroup(
          $,
          $._subscript_bracket_open_source,
          $._subscript_bracket_close_source,
        ),
        subscriptGroup(
          $,
          $._subscript_brace_open_source,
          choice($._subscript_brace_close_source, $._subscript_brace_end),
        ),
      ),
    _array_open_source: ($) => punctuation($, "array_open", "("),
    _array_close_source: ($) => punctuation($, "array_close", ")"),
    _subscript_open_source: ($) => punctuation($, "subscript_open", "["),
    _subscript_close_source: ($) => punctuation($, "subscript_close", "]"),
    subshell: ($) => redirected($, $._subshell_content),
    _subshell_content: ($) => seq($._subshell_open_body, $._right_paren_source),
    _subshell_open_body: ($) => seq($._left_paren_source, ...groupBody($)),
    brace_group: ($) => redirected($, $._brace_group_content),
    _brace_group_content: ($) =>
      seq($._brace_group_open_body, $._right_brace_source),
    _brace_group_open_body: ($) => seq($._left_brace_source, ...groupBody($)),
    _header_brace_group_content: ($) =>
      seq($._header_brace_group_open_body, $._right_brace_source),
    _header_brace_group_open_body: ($) =>
      seq($._header_brace_open_source, ...groupBody($)),
    word: ($) => seq($._word_begin, $._word_source, $._word_end),
    _function_argument: ($) =>
      seq($._function_argument_begin, $._word_source, $._word_end),
    _redirect_word: ($) =>
      seq($._redirect_word_begin, $._word_source, $._word_end),
    _process_redirect_word: ($) =>
      seq(
        $._redirect_word_begin,
        choice($._unexpanded_word_source, $.process_substitution),
        $._word_end,
      ),
    _count_word: ($) => seq($._count_word_begin, $._word_source, $._word_end),
    _word_source: ($) =>
      choice(
        $._unexpanded_word_source,
        sourceSequence($._pattern_exclusion, $.brace_separator),
      ),
    _unexpanded_word_source: ($) =>
      seq(
        $._unexpanded_word_begin,
        repeat1($._unexpanded_part),
        $._unexpanded_word_end,
      ),
    _unexpanded_part: ($) =>
      choice(
        $.here_end_text,
        $.here_end_group,
        $.escaped_character,
        $.single_quoted,
        $.dollar_single_quoted,
        alias($._unexpanded_double_quoted, $.double_quoted),
        $.here_document_delimiter_quoted,
        $.command_substitution,
        $.backquote_substitution,
        $.process_substitution,
      ),
    _unexpanded_double_quoted: ($) =>
      seq(
        $._dq_open_source,
        repeat(
          choice(
            $.here_end_text,
            $.double_quote_escape,
            $.here_end_group,
            $.here_document_delimiter_quoted,
            $.command_substitution,
            $.backquote_substitution,
          ),
        ),
        $._dq_close_source,
      ),
    here_end_text: ($) => lexeme($, "here_end_text"),
    here_end_group: ($) =>
      choice(
        seq(
          punctuation($, "unexpanded_dollar", "$"),
          punctuation($, "unexpanded_brace_open", "{"),
          repeat($._unexpanded_part),
          punctuation($, "unexpanded_brace_close", "}"),
        ),
        seq(
          punctuation($, "unexpanded_dollar", "$"),
          punctuation($, "unexpanded_square_open", "["),
          repeat($._unexpanded_part),
          punctuation($, "unexpanded_square_close", "]"),
        ),
        seq(
          punctuation($, "unexpanded_arithmetic_dollar", "$"),
          punctuation($, "unexpanded_arithmetic_open", "("),
          punctuation($, "unexpanded_paren_open", "("),
          repeat($._unexpanded_part),
          punctuation($, "unexpanded_paren_close", ")"),
          punctuation($, "unexpanded_paren_close", ")"),
        ),
        seq(
          punctuation($, "unexpanded_paren_open", "("),
          repeat($._unexpanded_part),
          choice(
            punctuation($, "unexpanded_paren_close", ")"),
            $._unexpanded_group_end,
          ),
        ),
      ),
    _pattern_exclusion: ($) =>
      prec.right(
        choice(
          $._pattern_sequence,
          alias($._pattern_exclusion_expression, $.extended_pattern),
        ),
      ),
    _pattern_exclusion_expression: ($) =>
      prec.left(
        1,
        seq(
          field("left", alias($._pattern_exclusion, $.pattern_sequence)),
          field(
            "operator",
            alias($._pattern_exclusion_operator_source, $.pattern_operator),
          ),
          optional(
            field("right", alias($._pattern_sequence, $.pattern_sequence)),
          ),
        ),
      ),
    _pattern_sequence: ($) =>
      prec.right(
        repeat1(
          choice(
            $._pattern_part,
            alias($._pattern_negated, $.extended_pattern),
            alias($._pattern_repeated, $.extended_pattern),
          ),
        ),
      ),
    _pattern_negated: ($) =>
      prec.right(
        2,
        seq(
          field(
            "operator",
            alias($._pattern_negation_operator_source, $.pattern_operator),
          ),
          optional(
            field("operand", alias($._pattern_sequence, $.pattern_sequence)),
          ),
        ),
      ),
    _pattern_repeated: ($) =>
      prec.left(
        3,
        seq(
          field(
            "operand",
            choice(
              alias($._pattern_repeat_character_source, $.literal),
              $.pattern_question_source,
              $.pattern_bracket_source,
              $.pattern_numeric_range_source,
              $.pattern_group_source,
            ),
          ),
          field(
            "operator",
            alias($._pattern_repetition_source, $.pattern_operator),
          ),
        ),
      ),
    _pattern_repeat_character_source: ($) =>
      lexeme($, "pattern_repeat_character"),
    _pattern_negation_operator_source: ($) =>
      lexeme($, "pattern_negation_operator"),
    _pattern_exclusion_operator_source: ($) =>
      lexeme($, "pattern_exclusion_operator"),
    _pattern_repetition_source: ($) => lexeme($, "pattern_repetition"),
    _pattern_part: ($) =>
      choice(
        $.here_document_delimiter_quoted,
        $.literal,
        $.pattern_star_source,
        $.pattern_question_source,
        $.pattern_bracket_source,
        $.pattern_group_source,
        $.pattern_numeric_range_source,
        $.pattern_flags,
        $.pattern_operator_source,
        alias($._pattern_repeat_character_source, $.literal),
        $.glob_qualifier,
        $.brace_expansion,
        $.brace_closing_source,
        $.tilde_expansion,
        $.equals_expansion,
        $._parameter_operand_quote,
        ...quotedParts($),
        ...expansions($),
        $.process_substitution,
      ),
    pattern_star_source: ($) => lexeme($, "pattern_star"),
    tilde_expansion: ($) =>
      choice(
        seq($._tilde_source, $._filename_expansion),
        seq(
          alias($._dynamic_tilde_source_content, $.literal),
          $.dynamic_directory_name,
        ),
      ),
    dynamic_directory_name: ($) => bracketName($, $.directory_name_source),
    directory_name_source: ($) =>
      bracketNameSource($, $.directory_name_text, $.directory_name_group),
    directory_name_group: ($) => bracketNameGroup($, $.directory_name_source),
    directory_name_text: ($) => lexeme($, "array_key_text"),
    equals_expansion: ($) => seq($._equals_source, $._filename_expansion),
    _filename_expansion: ($) =>
      seq(
        field("prefix", alias($._expansion_marker, $.literal)),
        optional(field("name", alias($._expansion_name, $.literal))),
      ),
    _expansion_name: ($) => repeat1($._piece),
    _dynamic_tilde_source_content: ($) => lexeme($, "dynamic_tilde_source"),
    pattern_question_source: ($) => lexeme($, "pattern_question"),
    pattern_bracket_source: ($) =>
      seq(
        $._pattern_bracket_open_source,
        optional(field("negation", $.pattern_negation)),
        repeat1(
          choice(
            $.pattern_character_range_source,
            $.pattern_bracket_text,
            $.pattern_range_operator,
            $.pattern_character_class,
            $.brace_expansion,
            $.brace_closing_source,
            $.brace_separator,
            $.pattern_group_source,
            ...quotedParts($),
            ...expansions($),
            $.process_substitution,
          ),
        ),
        choice($._pattern_bracket_close_source, $._modifier_source_break),
      ),
    pattern_bracket_text: ($) => lexeme($, "pattern_bracket_text"),
    pattern_character_range_source: ($) =>
      seq(
        field(
          "start",
          alias($._pattern_range_start_source, $.pattern_bracket_text),
        ),
        field("operator", $.pattern_range_operator),
        field(
          "end",
          alias($._pattern_range_end_source, $.pattern_bracket_text),
        ),
      ),
    _pattern_range_start_source: ($) => lexeme($, "pattern_range_start"),
    _pattern_range_end_source: ($) => lexeme($, "pattern_range_end"),
    pattern_negation: ($) => lexeme($, "pattern_negation"),
    pattern_range_operator: ($) => lexeme($, "pattern_range_operator"),
    pattern_character_class: ($) =>
      seq(
        $._pattern_class_open,
        field(
          "opening",
          alias($._pattern_class_first, $.pattern_class_delimiter),
        ),
        alias($._piece, $.pattern_class_delimiter),
        optional(field("name", $.pattern_class_source)),
        $._pattern_class_close,
        alias($._pattern_class_first, $.pattern_class_delimiter),
        field("closing", alias($._piece, $.pattern_class_delimiter)),
      ),
    pattern_class_source: ($) =>
      bracketNameSource($, $.pattern_class_text, $._pattern_class_group),
    _pattern_class_group: ($) =>
      choice(
        $.brace_expansion,
        $.brace_closing_source,
        $.brace_separator,
        $.pattern_group_source,
      ),
    pattern_class_text: ($) => lexeme($, "pattern_class_text"),
    pattern_group_source: ($) =>
      seq(
        $._pattern_group_open_source,
        optional($.pattern_alternatives),
        choice($._pattern_group_close_source, $._pattern_group_end),
      ),
    pattern_alternatives: ($) =>
      separated(
        field("alternative", $.pattern_alternative),
        $.pattern_alternation,
      ),
    pattern_alternative: ($) => $._word_source,
    pattern_alternation: ($) => lexeme($, "pattern_alternation"),
    pattern_flags: ($) =>
      seq(
        $._pattern_flags_open_source,
        $.pattern_flags_prefix,
        repeat($._glob_source_part),
        choice($._pattern_flags_close_source, $._pattern_group_end),
      ),
    pattern_operator_source: ($) => lexeme($, "pattern_operator_source"),
    glob_qualifier: ($) =>
      seq(
        $._glob_qualifier_open_source,
        optional(
          seq(
            $.pattern_flags_prefix,
            alias($._glob_qualifier_flag, $.glob_flag),
          ),
        ),
        optional($._glob_qualifier_lists),
        optional($._glob_modifier_tail),
        choice($._glob_qualifier_close_source, $._pattern_group_end),
      ),
    _glob_qualifier_lists: ($) =>
      separated($.glob_qualifier_list, $.glob_qualifier_separator),
    glob_qualifier_list: ($) => repeat1($._glob_part),
    _glob_modifier_tail: ($) =>
      seq(
        $.glob_modifier,
        repeat(
          choice($.glob_modifier, $._glob_part, $.glob_qualifier_separator),
        ),
      ),
    glob_source: ($) => repeat1($._glob_source_part),
    _glob_source_part: ($) =>
      choice($._glob_part, $.pattern_flags_prefix, $.glob_modifier),
    _glob_part: ($) =>
      choice(
        $.glob_text,
        $.glob_flag,
        $.glob_argument,
        ...quotedParts($),
        ...expansions($),
        $.glob_group,
        $.process_substitution,
        $.brace_expansion,
        $.brace_closing_source,
        $.brace_separator,
      ),
    _glob_qualifier_flag: ($) =>
      field(
        "name",
        alias($._glob_qualifier_flag_name_source, $.glob_flag_name),
      ),
    _glob_qualifier_flag_name_source: ($) =>
      lexeme($, "glob_qualifier_flag_name"),
    glob_group: ($) =>
      seq(
        $._pattern_flags_open_source,
        optional($.glob_source),
        choice($._pattern_flags_close_source, $._pattern_group_end),
      ),
    glob_text: ($) => lexeme($, "glob_text"),
    pattern_flags_prefix: ($) => lexeme($, "pattern_flags_prefix"),
    glob_flag: ($) =>
      prec.right(
        seq(
          field("name", $.glob_flag_name),
          optional(field("argument", $.glob_argument)),
        ),
      ),
    glob_flag_name: ($) => lexeme($, "glob_flag_name"),
    glob_qualifier_separator: ($) => lexeme($, "glob_qualifier_separator"),
    glob_argument: ($) =>
      seq(
        $._glob_argument_begin,
        choice(
          seq(
            alias($._glob_argument_open_source, $.glob_argument_delimiter),
            optional($.glob_argument_source),
            choice(
              alias($._glob_argument_close_source, $.glob_argument_delimiter),
              $._glob_argument_end,
            ),
          ),
          seq($.glob_argument_source, $._glob_argument_end),
        ),
      ),
    _glob_argument_open_source: ($) => lexeme($, "glob_argument_open"),
    _glob_argument_close_source: ($) => lexeme($, "glob_argument_close"),
    glob_argument_source: ($) =>
      bracketNameSource(
        $,
        $.glob_argument_text,
        choice(
          $.glob_group,
          $.brace_expansion,
          $.brace_closing_source,
          $.brace_separator,
        ),
      ),
    glob_argument_text: ($) => lexeme($, "glob_argument_text"),
    glob_modifier: ($) => seq($._glob_modifier_content, $._modifier_end),
    _glob_modifier_content: ($) =>
      parameterModifier(
        $,
        modifierOperation($, $._bounded_modifier_substitution),
        true,
        true,
      ),
    pattern_numeric_range_source: ($) =>
      seq(
        $._numeric_range_open_source,
        optional(field("start", $.pattern_number)),
        field("operator", $.pattern_range_operator),
        optional(field("end", $.pattern_number)),
        $._numeric_range_close_source,
      ),
    pattern_number: ($) => lexeme($, "pattern_number"),
    brace_expansion: ($) =>
      seq(
        $._brace_expansion_open_source,
        optional(
          choice(
            $._brace_choices,
            $.brace_sequence_source,
            $._brace_unclassified_source,
          ),
        ),
        choice($._brace_expansion_close_source, $._brace_expansion_end),
      ),
    _brace_choices: ($) =>
      seq(
        optional(field("alternative", $.brace_alternative)),
        repeat1(
          seq(
            alias($._brace_comma_source, $.brace_separator),
            optional(field("alternative", $.brace_alternative)),
          ),
        ),
      ),
    brace_alternative: ($) => $._brace_unclassified_source,
    _brace_unclassified_source: ($) =>
      sourceSequence(
        $._pattern_exclusion,
        alias($._brace_sequence_separator_source, $.brace_separator),
      ),
    brace_sequence_source: ($) =>
      prec.dynamic(
        1,
        seq(
          field("start", alias($._brace_sequence_operand, $.word)),
          alias($._brace_sequence_separator_source, $.brace_separator),
          field("end", alias($._brace_sequence_operand, $.word)),
          optional(
            seq(
              alias($._brace_sequence_separator_source, $.brace_separator),
              field("step", alias($._brace_sequence_operand, $.word)),
            ),
          ),
        ),
      ),
    _brace_sequence_operand: ($) =>
      choice(
        $._pattern_exclusion,
        seq($.brace_sign, alias($._brace_digits_source, $.number_digits)),
      ),
    brace_sign: ($) => lexeme($, "brace_sign"),
    _brace_digits_source: ($) => lexeme($, "brace_digits"),
    brace_separator: ($) => lexeme($, "brace_separator"),
    _brace_comma_source: ($) => lexeme($, "brace_comma"),
    _brace_sequence_separator_source: ($) =>
      lexeme($, "brace_sequence_separator"),
    brace_closing_source: ($) => lexeme($, "brace_source_close"),
    literal: ($) => lexeme($, "literal"),
    escaped_character: ($) => lexeme($, "escaped_character"),
    single_quoted: ($) =>
      seq(
        choice($._sq_open_source, $._modifier_resume_single),
        optional(
          sourceSequence(
            $.single_quote_content,
            $.modifier_replacement_reference,
          ),
        ),
        choice($._sq_close_source, $._modifier_source_break),
      ),
    double_quoted: ($) =>
      seq(
        $._double_quote_prefix,
        choice($._dq_close_source, $._modifier_source_break),
      ),
    _double_quote_prefix: ($) =>
      choice(
        $._dq_open_source,
        $._modifier_resume_double,
        seq($._double_quote_prefix, $._double_quote_part),
      ),
    _double_quote_part: ($) =>
      choice(
        $.double_quote_text,
        $.double_quote_escape,
        $.modifier_replacement_reference,
        ...expansions($),
      ),
    dollar_single_quoted: ($) =>
      seq(
        choice(
          seq($._dollar_sq_open_source, $._dollar_sq_quote_source),
          $._modifier_resume_dollar_single,
        ),
        repeat(
          choice(
            $.dollar_single_quote_text,
            $.dollar_single_quote_escape,
            $.modifier_replacement_reference,
          ),
        ),
        choice($._dollar_sq_close_source, $._modifier_source_break),
      ),
    single_quote_content: ($) => lexeme($, "single_quote_content"),
    double_quote_text: ($) => lexeme($, "double_quote_text"),
    double_quote_escape: ($) => lexeme($, "double_quote_escape"),
    dollar_single_quote_text: ($) => lexeme($, "dollar_single_quote_text"),
    dollar_single_quote_escape: ($) =>
      seq(
        $._dollar_single_quote_escape,
        choice(
          repeat1($._piece),
          seq(
            repeat1($.escape_introducer),
            field("argument", $.escape_argument),
          ),
        ),
      ),
    escape_introducer: ($) =>
      seq($._escape_introducer_start, repeat($._escape_introducer_piece)),
    escape_argument: ($) => repeat1($._piece),
    parameter_expansion: ($) =>
      prec.right(
        choice(
          bracedParameter($),
          seq(
            $._parameter_dollar_source,
            optional($.parameter_length_operator),
            field(
              "parameter",
              choice(
                $.variable_name,
                $.positional_parameter,
                $.special_parameter,
                $.parameter_source,
              ),
            ),
            optional($.parameter_suffix_source),
          ),
        ),
      ),
    _braced_parameter_expansion: bracedParameter,
    _braced_parameter_head: ($) =>
      seq(
        $._parameter_dollar_source,
        $._parameter_open_source,
        optional($._parameter_header),
        optional($._parameter_reference),
      ),
    parameter_closing_source: ($) =>
      repeat1(lexeme($, "parameter_closing_text")),
    _parameter_header: ($) =>
      choice(
        seq($.parameter_flags, optional($._parameter_control_prefixes)),
        $._parameter_control_prefixes,
      ),
    _parameter_control_prefixes: ($) =>
      choice(
        seq(
          repeat1(
            choice(
              $.parameter_prefix_operator,
              $._empty_parameter_quote,
              seq(
                choice($._sq_open_source, $._dq_open_source),
                $._parameter_quote_continue,
              ),
            ),
          ),
          optional($.parameter_length_operator),
        ),
        $.parameter_length_operator,
      ),
    _parameter_reference: ($) =>
      choice(
        field(
          "parameter",
          choice($.variable_name, $.positional_parameter, $.special_parameter),
        ),
        seq(
          field(
            "parameter",
            choice(
              $._nested_parameter_reference,
              alias($._quoted_parameter_reference, $.double_quoted),
            ),
          ),
          repeat($._empty_parameter_quote),
        ),
        seq(
          $._dq_open_source,
          field("parameter", $._nested_parameter_reference),
          $._parameter_quote_continue,
        ),
      ),
    _nested_parameter_reference: ($) =>
      choice(
        alias($._braced_parameter_expansion, $.parameter_expansion),
        $.command_substitution,
        alias($._parenthesized_arithmetic_expansion, $.arithmetic_expansion),
      ),
    _quoted_parameter_reference: ($) =>
      seq($._dq_open_source, $._nested_parameter_reference, $._dq_close_source),
    _empty_parameter_quote: ($) =>
      choice(
        alias($._empty_single_quoted, $.single_quoted),
        alias($._empty_double_quoted, $.double_quoted),
      ),
    _empty_single_quoted: ($) => seq($._sq_open_source, $._sq_close_source),
    _empty_double_quoted: ($) => seq($._dq_open_source, $._dq_close_source),
    _parameter_tail: ($) =>
      choice(
        seq(
          repeat1(field("subscript", $.array_subscript)),
          optional($._parameter_operation),
        ),
        $._parameter_operation,
      ),
    _parameter_operation: ($) =>
      choice(
        seq($.parameter_value_operator, optional($.parameter_word)),
        seq($.parameter_pattern_operator, optional($.parameter_pattern)),
        $.parameter_replacement,
        seq($.parameter_substring, optional($._parameter_modifiers)),
        $._parameter_modifiers,
      ),
    parameter_source: ($) =>
      seq(
        repeat1($.parameter_prefix_operator),
        optional($.parameter_length_operator),
        optional(
          choice($.variable_name, $.positional_parameter, $.special_parameter),
        ),
      ),
    parameter_suffix_source: ($) =>
      prec.right(
        choice(
          seq(
            alias($._unbraced_subscript_prefix, $.array_subscript),
            choice($._subscript_prefix_end, $._subscript_close_source),
          ),
          seq(
            alias($._unbraced_array_subscript, $.array_subscript),
            repeat(alias($._unbraced_parameter_modifier, $.parameter_modifier)),
          ),
          repeat1(alias($._unbraced_parameter_modifier, $.parameter_modifier)),
        ),
      ),
    _unbraced_subscript_prefix: ($) =>
      seq(
        $._subscript_prefix_open_source,
        optional(
          field(
            "source",
            alias($._subscript_prefix_source, $.subscript_source),
          ),
        ),
      ),
    _unbraced_array_subscript: ($) =>
      arraySubscript($, $._unbraced_subscript_open_source),
    _unbraced_subscript_open_source: ($) =>
      seq(
        choice($._unbraced_subscript_open, $._deferred_subscript_open),
        alias($._character_left_bracket, "["),
      ),
    _subscript_prefix_source: ($) =>
      bracketNameSource(
        $,
        alias($.array_key_text, $.subscript_text),
        alias($._subscript_prefix_group, $.subscript_group),
      ),
    _subscript_prefix_group: ($) =>
      bracketNameGroup(
        $,
        alias($._subscript_prefix_source, $.subscript_source),
      ),
    _subscript_prefix_open_source: ($) =>
      punctuation($, "subscript_prefix_open", "["),
    parameter_length_operator: ($) => lexeme($, "parameter_length_operator"),
    parameter_prefix_operator: ($) => lexeme($, "parameter_prefix_operator"),
    parameter_flags: ($) =>
      seq(
        $._parameter_flags_open_source,
        repeat($.parameter_flag),
        $._parameter_flags_close_source,
      ),
    parameter_flag: ($) =>
      prec.right(
        seq(
          $.parameter_flag_name,
          repeat(
            field(
              "argument",
              alias($._parameter_flag_argument, $.flag_argument),
            ),
          ),
        ),
      ),
    parameter_flag_name: ($) => lexeme($, "parameter_flag_name"),
    _parameter_flag_argument: ($) =>
      seq(
        alias($._flag_argument_open_source, $.flag_argument_delimiter),
        optional(
          alias($._parameter_flag_argument_source, $.flag_argument_source),
        ),
        alias($._flag_argument_close_source, $.flag_argument_delimiter),
      ),
    _parameter_flag_argument_source: ($) =>
      alias($._parameter_flag_argument_text, $.flag_argument_text),
    _parameter_flag_argument_text: ($) =>
      repeat1(lexeme($, "flag_argument_text")),
    flag_argument: ($) =>
      seq(
        alias($._flag_argument_open_source, $.flag_argument_delimiter),
        optional($.flag_argument_source),
        alias($._flag_argument_close_source, $.flag_argument_delimiter),
      ),
    _bounded_flag_argument: ($) =>
      seq(
        alias($._flag_argument_open_source, $.flag_argument_delimiter),
        optional($.flag_argument_source),
        choice(
          alias($._flag_argument_close_source, $.flag_argument_delimiter),
          $._flag_argument_end,
        ),
      ),
    flag_argument_source: ($) =>
      repeat1(
        choice(
          $.flag_argument_text,
          $.process_substitution,
          ...quotedParts($),
          ...expansions($),
        ),
      ),
    flag_argument_text: ($) => lexeme($, "flag_argument_text"),
    _flag_argument_open_source: ($) => lexeme($, "flag_argument_open"),
    _flag_argument_close_source: ($) => lexeme($, "flag_argument_close"),
    parameter_value_operator: ($) => lexeme($, "parameter_value_operator"),
    parameter_pattern_operator: ($) => lexeme($, "parameter_pattern_operator"),
    parameter_replacement: ($) =>
      seq(
        $.parameter_replacement_operator,
        optional(field("pattern", $.parameter_pattern)),
        optional(
          seq(
            $.parameter_replacement_separator,
            optional(field("replacement", $.parameter_word)),
          ),
        ),
        $._parameter_replacement_end,
      ),
    parameter_replacement_operator: ($) =>
      lexeme($, "parameter_replacement_operator"),
    parameter_replacement_separator: ($) =>
      lexeme($, "parameter_replacement_separator"),
    parameter_substring: ($) =>
      seq(
        $.parameter_substring_operator,
        optional(field("offset", $.parameter_word)),
        optional(
          seq(
            $.parameter_substring_separator,
            optional(field("length", $.parameter_word)),
          ),
        ),
        $._parameter_substring_end,
      ),
    parameter_substring_operator: ($) =>
      lexeme($, "parameter_substring_operator"),
    parameter_substring_separator: ($) =>
      lexeme($, "parameter_substring_separator"),
    _parameter_modifiers: ($) => repeat1($.parameter_modifier),
    parameter_modifier: ($) =>
      seq($._parameter_modifier_content, $._modifier_end),
    _parameter_modifier_content: ($) =>
      parameterModifier($, modifierOperation($, $._modifier_substitution)),
    _unbraced_parameter_modifier: ($) =>
      seq($._unbraced_parameter_modifier_content, $._modifier_end),
    _unbraced_parameter_modifier_content: ($) =>
      parameterModifier(
        $,
        modifierOperation($, $._unbraced_modifier_substitution),
        true,
      ),
    parameter_modifier_source: ($) => repeat1($._parameter_modifier_part),
    _parameter_modifier_part: ($) =>
      choice(
        $.modifier_replacement_reference,
        alias($.brace_closing_source, $.parameter_modifier_text),
        alias($.brace_separator, $.parameter_modifier_text),
        alias($.literal, $.parameter_modifier_text),
        alias($.pattern_star_source, $.parameter_modifier_text),
        alias($.pattern_question_source, $.parameter_modifier_text),
        alias($.pattern_bracket_source, $.parameter_modifier_group),
        alias($.pattern_numeric_range_source, $.parameter_modifier_group),
        $.parameter_modifier_group,
        ...quotedParts($),
        ...expansions($),
        $.process_substitution,
      ),
    parameter_modifier_group: ($) =>
      choice(
        seq(
          $._pattern_group_open_source,
          optional(
            alias(
              $._parameter_modifier_alternatives,
              $.parameter_modifier_source,
            ),
          ),
          choice($._pattern_group_close_source, $._pattern_group_end),
        ),
        seq(
          $._brace_expansion_open_source,
          repeat($._parameter_modifier_part),
          choice($._brace_expansion_close_source, $._brace_expansion_end),
        ),
      ),
    _parameter_modifier_alternatives: ($) =>
      repeat1(
        choice(
          $._parameter_modifier_part,
          alias($.pattern_alternation, $.parameter_modifier_text),
        ),
      ),
    modifier_control: ($) =>
      seq(
        field("name", alias($._modifier_control_name_source, $.modifier_name)),
        optional(field("argument", $.flag_argument)),
      ),
    _bounded_modifier_control: ($) =>
      seq(
        field("name", alias($._modifier_control_name_source, $.modifier_name)),
        optional(
          field("argument", alias($._bounded_flag_argument, $.flag_argument)),
        ),
      ),
    _modifier_control_name_source: ($) => lexeme($, "modifier_control_name"),
    _modifier_substitution: ($) => modifierSubstitution($, $.parameter_word),
    _unbraced_modifier_substitution: ($) =>
      modifierSubstitution($, $.parameter_modifier_source),
    _bounded_modifier_substitution: ($) =>
      modifierSubstitution($, $.glob_argument_source, { candidate: true }),
    modifier_prefix: ($) => lexeme($, "modifier_begin"),
    _unbraced_modifier_prefix: ($) => lexeme($, "unbraced_modifier_begin"),
    _glob_modifier_prefix: ($) => lexeme($, "glob_modifier_begin"),
    modifier_name: ($) => lexeme($, "modifier_name"),
    modifier_count: ($) => lexeme($, "modifier_count"),
    _modifier_substitution_name_source: ($) =>
      lexeme($, "modifier_substitution_name"),
    _modifier_substitution_open_source: ($) =>
      lexeme($, "modifier_substitution_open"),
    _modifier_substitution_separator_source: ($) =>
      lexeme($, "modifier_substitution_separator"),
    _modifier_substitution_close_source: ($) =>
      lexeme($, "modifier_substitution_close"),
    modifier_replacement_reference: ($) =>
      lexeme($, "modifier_replacement_reference"),
    parameter_word: ($) =>
      sourceSequence($._word_source, $.modifier_replacement_reference),
    parameter_pattern: ($) => $._word_source,
    _parameter_operand_quote: ($) =>
      seq(
        $._parameter_quote_close,
        choice(
          alias($._character_single_quote, "'"),
          alias($._character_double_quote, '"'),
        ),
      ),
    _parameter_open_source: ($) => punctuation($, "parameter_open", "{"),
    _parameter_close_source: ($) => punctuation($, "parameter_close", "}"),
    variable_name: ($) => lexeme($, "variable_name"),
    positional_parameter: ($) => lexeme($, "positional_parameter"),
    special_parameter: ($) => lexeme($, "special_parameter"),
    _process_id_with_source: ($) =>
      seq(
        choice(
          seq($._process_id_begin, $.parameter_expansion),
          $._modifier_resume_process_id,
        ),
        choice(
          $.parenthesized_command_source,
          $.braced_word_source,
          $.single_quoted_source,
        ),
      ),
    parenthesized_command_source: ($) =>
      choice($._command_parentheses, $._arithmetic_expansion_parentheses),
    braced_word_source: ($) =>
      seq(
        choice(
          punctuation($, "process_id_brace_open", "{"),
          $._modifier_resume_process_id_brace,
        ),
        optional($._word_source),
        choice($._parameter_close_source, $._modifier_source_break),
      ),
    single_quoted_source: ($) =>
      seq(
        choice(
          punctuation($, "process_id_quote_open", "'"),
          $._modifier_resume_process_id_quote,
        ),
        repeat(choice($.single_quote_content, $.escaped_character)),
        choice($._sq_close_source, $._modifier_source_break),
      ),
    command_substitution: ($) => seq($._dollar_source, $._command_parentheses),
    _command_parentheses: ($) =>
      seq($._command_open_source, ...groupBody($), $._command_close_source),
    backquote_substitution: ($) =>
      seq(
        $._backquote_open_source,
        repeat($._line),
        optional(field("body", $.list)),
        optional($._trailing_comment),
        $._backquote_close_source,
      ),
    process_substitution: ($) =>
      seq(
        choice(
          $._process_in_source,
          $._process_out_source,
          $._process_file_source,
        ),
        $._command_parentheses,
      ),
    _redirect: ($) => choice($.io_file, $.io_here, $.here_string),
    _argument_redirect: ($) =>
      choice(
        $._redirect,
        alias($._variable_io_file, $.io_file),
        alias($._variable_io_here, $.io_here),
        alias($._variable_here_string, $.here_string),
      ),
    _variable_io_file: ($) => seq($.io_variable, $._io_file_content),
    _variable_io_here: ($) => seq($.io_variable, $._io_here_content),
    _variable_here_string: ($) => seq($.io_variable, $._here_string_content),
    io_file: ($) => redirection($, $._io_file_content),
    _io_file_content: ($) =>
      choice(
        seq(
          $.redirect_operator,
          field("filename", alias($._redirect_word, $.word)),
        ),
        seq(
          alias($._process_redirect_operator_source, $.redirect_operator),
          field("filename", alias($._process_redirect_word, $.word)),
        ),
      ),
    _process_redirect_operator_source: ($) =>
      lexeme($, "process_redirect_operator"),
    io_here: ($) => redirection($, $._io_here_content),
    _io_here_content: ($) =>
      seq(
        choice($.dless, $.dlessdash),
        $._delimiter_begin,
        field("here_end", alias($._redirect_word, $.word)),
        $._delimiter_end,
      ),
    here_string: ($) => redirection($, $._here_string_content),
    _here_string_content: ($) =>
      seq(
        $.here_string_operator,
        field("value", alias($._redirect_word, $.word)),
      ),
    io_variable: ($) =>
      seq(
        $._io_variable_open_source,
        field("name", $.variable_name),
        $._io_variable_close_source,
      ),
    _io_variable_open_source: ($) => punctuation($, "io_variable_open", "{"),
    _io_variable_close_source: ($) => punctuation($, "io_variable_close", "}"),
    io_number: ($) => lexeme($, "io_number"),
    redirect_operator: ($) => lexeme($, "redirect_operator"),
    here_string_operator: ($) => lexeme($, "here_string_operator"),
    dless: ($) => lexeme($, "dless"),
    dlessdash: ($) => lexeme($, "dlessdash"),
    here_document_sequence: ($) =>
      seq(
        $._here_document_sequence_header,
        repeat1(field("document", $.here_document)),
        $._here_sequence_end,
      ),
    _here_document_sequence_header: ($) =>
      seq(
        $._here_sequence_begin,
        optional($.comment),
        field("line_end", alias($._newline_source, $.here_document_line_end)),
      ),
    here_document: ($) =>
      seq(
        $._document_begin,
        optional($.here_document_body),
        optional($.here_document_end),
        $._document_finish,
      ),
    here_document_body: ($) =>
      repeat1(
        choice(
          $.here_document_text,
          $.quoted_here_document_text,
          $.here_document_escape,
          ...expansions($),
        ),
      ),
    here_document_delimiter_quoted: ($) =>
      lexeme($, "here_document_delimiter_quoted"),
    here_document_text: ($) => lexeme($, "here_document_text"),
    quoted_here_document_text: ($) => lexeme($, "quoted_here_document_text"),
    here_document_escape: ($) => lexeme($, "here_document_escape"),
    here_document_end: ($) =>
      seq(
        $._here_end_begin,
        optional($.here_document_end_text),
        optional($._newline_source),
        $._here_end_finish,
      ),
    here_document_end_text: ($) => lexeme($, "here_document_end_text"),
    comment: ($) => comment($, $._comment_text),
    comment_text: ($) => repeat1($._piece),
    _trailing_comment: ($) => alias($._trailing_comment_source, $.comment),
    _trailing_comment_source: ($) => comment($, $._trailing_comment_text),
    _separator: ($) =>
      choice($._semicolon_source, $._ampersand_source, $.async_disown, $._line),
    _line: ($) =>
      choice(
        seq(optional($.comment), $._newline_source),
        $.here_document_sequence,
      ),
    _layout_source: ($) =>
      seq($._layout, repeat1($._layout_piece), $._layout_end),
    _newline_source: ($) => lexeme($, "newline"),
    and_if: ($) => lexeme($, "and_if"),
    or_if: ($) => lexeme($, "or_if"),
    line_continuation: ($) => $._line_continuation,
    ...Object.fromEntries(
      tokens
        .filter((name) => name.endsWith("_keyword"))
        .map((name) => [name, ($) => lexeme($, name)]),
    ),
    ...Object.fromEntries(
      Object.entries({
        header_brace_open: "{",
        sq_open: "'",
        sq_close: "'",
        dq_open: '"',
        dq_close: '"',
        dollar_sq_open: "$",
        dollar_sq_quote: "'",
        dollar_sq_close: "'",
        dollar: "$",
        parameter_dollar: "$",
        command_open: "(",
        command_close: ")",
        backquote_open: "`",
        backquote_close: "`",
        process_in: "<",
        process_out: ">",
        process_file: "=",
        semicolon: ";",
        ampersand: "&",
        pipe: "|",
        left_paren: "(",
        right_paren: ")",
        left_brace: "{",
        right_brace: "}",
        parameter_flags_open: "(",
        parameter_flags_close: ")",
        subscript_flags_open: "(",
        subscript_flags_close: ")",
        subscript_paren_open: "(",
        subscript_paren_close: ")",
        subscript_bracket_open: "[",
        subscript_bracket_close: "]",
        subscript_brace_open: "{",
        subscript_brace_close: "}",
        arithmetic_dollar: "$",
        arithmetic_open: "(",
        arithmetic_close_first: ")",
        arithmetic_close: ")",
        arithmetic_square_open: "[",
        arithmetic_square_close: "]",
        arithmetic_group_open: "(",
        arithmetic_group_close: ")",
        arithmetic_function_open: "(",
        arithmetic_function_close: ")",
        condition_open: "[",
        condition_close_first: "]",
        condition_close: "]",
        condition_group_open: "(",
        condition_group_close: ")",
      }).map(([name, spelling]) => [
        `_${name}_source`,
        ($) => punctuation($, name, spelling),
      ]),
    ),
    _case_pattern_open_source: ($) =>
      punctuation($, "case_pattern_open", "(", "opening"),
    _case_pattern_close_source: ($) =>
      punctuation($, "case_pattern_end", ")", "closing"),
    ...Object.fromEntries(
      Object.entries({
        pattern_bracket: "[]",
        pattern_group: "()",
        pattern_flags: "()",
        glob_qualifier: "()",
        numeric_range: "<>",
        brace_expansion: "{}",
      }).flatMap(([name, [opening, closing]]) => [
        [
          `_${name}_open_source`,
          ($) => punctuation($, `${name}_open`, opening, "opening"),
        ],
        [
          `_${name}_close_source`,
          ($) => punctuation($, `${name}_close`, closing, "closing"),
        ],
      ]),
    ),
  }),
});
