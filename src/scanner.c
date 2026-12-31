#include "input.h"
#include "tokens.h"
#include <stdlib.h>

enum SourceQuoting {
  SOURCE_UNQUOTED,
  SOURCE_DOUBLE_QUOTED,
  SOURCE_HERE_DOCUMENT,
  SOURCE_ARITHMETIC,
  SOURCE_PARAMETER_IMPLICIT,
  SOURCE_PARAMETER_QUOTED,
};

enum GlobArgument {
  GLOB_NO_ARGUMENT,
  GLOB_INTEGER,
  GLOB_RANGE,
  GLOB_MODE,
  GLOB_TIME,
  GLOB_SIZE,
  GLOB_NAME,
  GLOB_ORDER,
  GLOB_DELIMITED,
  GLOB_SOURCE,
};

enum ParameterCharacter {
  PARAMETER_LITERAL,
  PARAMETER_SPECIAL,
  PARAMETER_QUOTED_DOLLAR,
};

enum ParameterOperand {
  PARAMETER_WORD_OPERAND,
  PARAMETER_PATTERN_OPERAND,
  PARAMETER_INVALID_ARRAY_NAME,
  PARAMETER_UNCLOSED_ARRAY_SUBSTITUTION,
};

enum SubscriptFlag {
  SUBSCRIPT_MATCH = 1,
  SUBSCRIPT_LITERAL_MATCH = 2,
};

enum SubscriptForm {
  BRACED_SUBSCRIPT,
  UNBRACED_SUBSCRIPT,
  DEFERRED_SUBSCRIPT,
  // The bracket after a process ID that zsh reads like `$[…]`.
  PROCESS_ID_SUBSCRIPT,
};

struct Context {
  enum Token opener;
  size_t stages;
  bool disabled;
  int32_t delimiter;
  size_t arguments;
  size_t braces;
  size_t parentheses;
  size_t brackets;
  bool initial;
  bool word_start;
  bool word_only;
  bool end_pending;
  // Regex groups that the modifiers of an unbraced reference closed.
  size_t closed_groups;
  bool paired_brace_separator;
  bool unclosed_subscript;
  enum SourceQuoting quoting;
  enum ParameterCharacter delimiter_kind;
  int32_t flag_name;
  size_t source_depth;
  bool source_tail;
  bool extended_pattern;
  enum ParameterOperand operand;
  unsigned subscript_flags;
  enum SubscriptForm subscript_form;
};

struct ParameterSourceFrame {
  enum Token opener;
  enum SourceQuoting quoting;
  bool escaped;
  bool dollar;
  bool reference_quote;
  size_t remaining;
  size_t context;
};

struct ControlTail {
  enum Token opener;
  size_t owner;
  size_t remaining;
};

enum { DOCUMENT_STAGE_COUNT = 5 };

struct Document {
  uint8_t *delimiter;
  size_t length;
  size_t depth;
  size_t delimiter_remaining;
  bool quoted;
  bool strip_tabs;
  bool active;
  bool finished;
  bool found;
  bool ending;
  bool end_line;
  bool declaring;
};

struct Scanner {
  struct SourceSnapshot source;
  struct Context *contexts;
  size_t count;
  size_t capacity;
  size_t suspended;
  bool resuming;
  size_t backquote_word_remaining;
  struct ControlTail *control_tails;
  size_t control_count;
  size_t control_capacity;
  struct ParameterSourceFrame *parameter_frames;
  size_t parameter_count;
  size_t parameter_capacity;
  enum Token emission;
  size_t remaining;
  size_t character;
  size_t prefix_remaining;
  bool physical;
  bool removed_newline;
  struct Document *documents;
  size_t document_count;
  size_t document_capacity;
  bool strip_next;
  int32_t argument_delimiter;
  bool detached;
  bool continued;
  bool positional;
  bool paired_process_id;
  bool word_only;
  bool failed;
};

static bool word_context(enum Token token) {
  return token == WORD_BEGIN ||
    token == REDIRECT_WORD_BEGIN ||
    token == FUNCTION_ARGUMENT_BEGIN ||
    token == COUNT_WORD_BEGIN;
}

static bool scalar_assignment_context(enum Token token) {
  return token == ASSIGNMENT_BEGIN || token == DECLARATION_ASSIGNMENT_BEGIN;
}

static bool assignment_context(enum Token token) {
  return scalar_assignment_context(token) || token == ARRAY_ELEMENT_BEGIN;
}

static bool declaration_keyword(enum Token token) {
  switch (token) {
    case DECLARE_KEYWORD:
    case EXPORT_KEYWORD:
    case FLOAT_KEYWORD:
    case INTEGER_KEYWORD:
    case LOCAL_KEYWORD:
    case READONLY_KEYWORD:
    case TYPESET_KEYWORD:
      return true;
    default:
      return false;
  }
}

static bool parameter_modifier_context(enum Token token) {
  return token == MODIFIER_BEGIN || token == UNBRACED_MODIFIER_BEGIN;
}

static bool modifier_context(enum Token token) {
  return parameter_modifier_context(token) || token == GLOB_MODIFIER_BEGIN;
}

enum ModifierProgress {
  MODIFIER_PENDING,
  MODIFIER_NO_ARGUMENT,
  MODIFIER_PATTERN,
  MODIFIER_REPLACEMENT,
  MODIFIER_CLOSED,
  MODIFIER_NAMED,
  MODIFIER_EXPANSION_SPLIT,
  MODIFIER_EXPANSION_CLOSE,
  MODIFIER_EXPANSION_TAIL,
  MODIFIER_WORD_TAIL,
  MODIFIER_CONTROLLED,
  MODIFIER_SPLIT_CONTROL,
  MODIFIER_INVALID_CONTROL,
};

enum ModifierSourceState {
  QUOTE_END_NORMAL,
  MODIFIER_INHERITED_SOURCE,
  QUOTE_END_ESCAPED_SEPARATOR,
  QUOTE_END_CONSUMED_SEPARATOR,
};

static bool modifier_outside_double_quote(const struct Context *context) {
  return context->opener == UNBRACED_MODIFIER_BEGIN &&
    context->quoting == SOURCE_DOUBLE_QUOTED &&
    context->delimiter == '"' &&
    context->arguments == MODIFIER_PATTERN;
}

static bool modifier_expansion_boundary(const struct Context *owner) {
  return parameter_modifier_context(owner->opener) &&
    (owner->arguments == MODIFIER_EXPANSION_SPLIT ||
      owner->arguments == MODIFIER_EXPANSION_CLOSE ||
      owner->arguments == MODIFIER_EXPANSION_TAIL);
}

static bool modifier_closed(const struct Context *owner) {
  return owner->arguments == MODIFIER_CLOSED ||
    owner->arguments == MODIFIER_WORD_TAIL;
}

static bool modifier_operand(const struct Context *owner) {
  return owner &&
    modifier_context(owner->opener) &&
    (owner->arguments == MODIFIER_PATTERN ||
      owner->arguments == MODIFIER_REPLACEMENT);
}

static bool modifier_initial(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '&';
}

static bool precommand_context(enum Token token) {
  return token == PRECOMMAND_PLAIN_NAME ||
    token == PRECOMMAND_EXEC_NAME ||
    token == PRECOMMAND_COMMAND_NAME;
}

static bool substitution_context(enum Token token) {
  return token == COMMAND_OPEN || token == BACKQUOTE_OPEN;
}

static bool timing_context(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    enum Token opener = s->contexts[i - 1].opener;
    if (opener == TIME_KEYWORD) return true;
    if (substitution_context(opener)) break;
  }
  return false;
}

static bool subscript_context(enum Token token) {
  return token == SUBSCRIPT_OPEN ||
    token == SUBSCRIPT_PAREN_OPEN ||
    token == SUBSCRIPT_BRACKET_OPEN ||
    token == SUBSCRIPT_BRACE_OPEN;
}

static bool key_context(enum Token token) {
  return token == ARRAY_KEY_OPEN || token == ARRAY_KEY_GROUP_OPEN;
}

static bool condition_context(enum Token token) {
  return token == CONDITION_BEGIN || token == CONDITION_GROUP_OPEN;
}

static bool quote_context(enum Token token) {
  return token == SQ_OPEN ||
    token == DQ_OPEN ||
    token == DOLLAR_SQ_OPEN ||
    token == PROCESS_ID_QUOTE_OPEN;
}

static enum Token modifier_resume_token(enum Token opener) {
  switch (opener) {
    case SQ_OPEN:
      return MODIFIER_RESUME_SINGLE;
    case DQ_OPEN:
      return MODIFIER_RESUME_DOUBLE;
    case DOLLAR_SQ_OPEN:
      return MODIFIER_RESUME_DOLLAR_SINGLE;
    case PROCESS_ID_QUOTE_OPEN:
      return MODIFIER_RESUME_PROCESS_ID_QUOTE;
    case PROCESS_ID_BRACE_OPEN:
      return MODIFIER_RESUME_PROCESS_ID_BRACE;
    default:
      return TOKEN_COUNT;
  }
}

static bool arithmetic_key_context(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    enum Token token = s->contexts[i - 1].opener;
    if (token == ARRAY_KEY_GROUP_OPEN) continue;
    return token == ARRAY_KEY_OPEN &&
      i > 1 &&
      s->contexts[i - 2].opener == ARRAY_ELEMENT_BEGIN;
  }
  return false;
}

static bool arithmetic_context(enum Token token);

static enum SourceQuoting source_quoting(const struct Scanner *s) {
  if (!s->count) return SOURCE_UNQUOTED;
  const struct Context *top = &s->contexts[s->count - 1];
  if (top->opener == DQ_OPEN)
    return top->arguments == QUOTE_END_CONSUMED_SEPARATOR
      ? SOURCE_UNQUOTED
      : SOURCE_DOUBLE_QUOTED;
  if (top->opener == DOCUMENT_BEGIN) return SOURCE_HERE_DOCUMENT;
  if (arithmetic_context(top->opener)) return SOURCE_ARITHMETIC;
  if (modifier_outside_double_quote(top)) return SOURCE_UNQUOTED;
  return top->quoting;
}

static enum SourceQuoting parameter_quoting(enum SourceQuoting quoting) {
  if (quoting == SOURCE_ARITHMETIC || quoting == SOURCE_HERE_DOCUMENT)
    return SOURCE_PARAMETER_IMPLICIT;
  return quoting == SOURCE_DOUBLE_QUOTED ? SOURCE_PARAMETER_QUOTED : quoting;
}

static bool quoted_parameter(enum SourceQuoting quoting) {
  return quoting == SOURCE_PARAMETER_QUOTED ||
    quoting == SOURCE_PARAMETER_IMPLICIT;
}

// Zsh pairs the parentheses that an unbraced modifier writes in arithmetic
// source with that source, as it pairs those of an unquoted word.
static bool pairs_groups(enum SourceQuoting quoting) {
  return quoting == SOURCE_UNQUOTED || quoting == SOURCE_ARITHMETIC;
}

static bool name_start(int32_t c) {
  return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}
static bool digit(int32_t c) {
  return c >= '0' && c <= '9';
}
static bool name_character(int32_t c) {
  return name_start(c) || digit(c);
}
static bool in_set(int32_t c, const char *set) {
  return c > 0 && c < 128 && strchr(set, (char)c) != NULL;
}

static bool special_parameter_character(int32_t c) {
  return in_set(c, "?!#$*-@");
}

static bool prefix_operator_character(int32_t c) {
  return in_set(c, "^=~+");
}

static bool modifier_name(int32_t c) {
  return in_set(c, "aAcehlPqQrstu&");
}

static int32_t closing_delimiter(int32_t c) {
  switch (c) {
    case '(':
      return ')';
    case '[':
      return ']';
    case '{':
      return '}';
    case '<':
      return '>';
    default:
      return c;
  }
}
static bool horizontal(int32_t c) {
  return c == ' ' || c == '\t';
}
static bool source_end(int32_t c) {
  return c == SOURCE_END_BOUNDARY || c == SOURCE_BACKQUOTE_BOUNDARY;
}
static bool boundary(int32_t c) {
  return source_end(c) ||
    horizontal(c) ||
    c == '\n' ||
    c == ';' ||
    c == '&' ||
    c == '|' ||
    c == '<' ||
    c == '>' ||
    c == '(' ||
    c == ')' ||
    c == '}';
}

static void advance_to(struct LogicalLexer *in, size_t end) {
  while (in->result == SOURCE_CHARACTER && in->consumed < end) advance(in);
}

static bool command_word_end(struct LogicalLexer *in);

static bool closing_brace_start(struct LogicalLexer *in) {
  if (current(in) != '}') return false;
  struct LogicalPosition saved = logical_position(in);
  do {
    advance(in);
  } while (current(in) == '}');
  bool result = command_word_end(in);
  logical_restore_position(in, &saved);
  return result;
}

static bool word_boundary(struct LogicalLexer *in, enum Token context) {
  int32_t c = current(in);
  if (context == CASE_PATTERN_BEGIN && c == '(') return false;
  if (c != '}') return boundary(c);
  if (scalar_assignment_context(context)) return false;
  return logical_peek(in) != '}' && closing_brace_start(in);
}

static bool pattern_context(enum Token token) {
  return token == PATTERN_GROUP_OPEN ||
    token == PATTERN_FLAGS_OPEN ||
    token == GLOB_QUALIFIER_OPEN ||
    token == PATTERN_BRACKET_OPEN ||
    token == PATTERN_CLASS_OPEN ||
    token == GLOB_ARGUMENT_BEGIN ||
    token == BRACE_EXPANSION_OPEN;
}

static bool parenthesized_pattern_context(enum Token token) {
  return token == PATTERN_GROUP_OPEN ||
    token == PATTERN_FLAGS_OPEN ||
    token == GLOB_QUALIFIER_OPEN;
}

static bool subscript_group(enum Token token) {
  return token == SUBSCRIPT_PAREN_OPEN ||
    token == SUBSCRIPT_BRACE_OPEN ||
    token == PATTERN_GROUP_OPEN;
}

static enum Token assignment_subscript_closer(const struct Scanner *s) {
  enum Token closer = SUBSCRIPT_CLOSE;
  for (size_t i = s->count; i > 1; --i) {
    enum Token opener = s->contexts[i - 1].opener;
    if (opener == SUBSCRIPT_OPEN)
      return scalar_assignment_context(s->contexts[i - 2].opener) ? closer
                                                                  : TOKEN_COUNT;
    if (opener == SUBSCRIPT_BRACKET_OPEN) closer = SUBSCRIPT_BRACKET_CLOSE;
    else if (!subscript_group(opener)) break;
  }
  return TOKEN_COUNT;
}

static bool arithmetic_group_context(enum Token token) {
  return token == ARITHMETIC_GROUP_OPEN || token == ARITHMETIC_FUNCTION_OPEN;
}

static enum Token deferred_group_end(const struct Context *context) {
  if (context->closed_groups) return REGEX_SOURCE_GROUP_END;
  if (!context->end_pending) return TOKEN_COUNT;
  if (context->opener == PATTERN_BRACKET_OPEN) return MODIFIER_SOURCE_BREAK;
  if (context->opener == SUBSCRIPT_PAREN_OPEN) return SUBSCRIPT_PAREN_END;
  if (arithmetic_group_context(context->opener)) return ARITHMETIC_GROUP_END;
  return context->opener == BRACE_EXPANSION_OPEN ? BRACE_EXPANSION_END
                                                 : PATTERN_GROUP_END;
}

static struct Context *find_group_owner(
  const struct Scanner *s,
  size_t count,
  enum Token group,
  bool include_open
) {
  for (size_t i = count; i > 0; --i) {
    struct Context *owner = &s->contexts[i - 1];
    if (quote_context(owner->opener) || owner->opener == FLAG_ARGUMENT_OPEN)
      break;
    if (owner->opener == REGEX_BEGIN)
      return (group == BRACE_EXPANSION_OPEN
                 ? owner->braces
                 : owner->parentheses || (include_open && owner->arguments))
        ? owner
        : NULL;
    if (group == BRACE_EXPANSION_OPEN ? owner->braces : owner->parentheses)
      return owner;
    if (owner->end_pending) continue;
    if (arithmetic_context(owner->opener))
      return include_open &&
          group != BRACE_EXPANSION_OPEN &&
          arithmetic_group_context(owner->opener)
        ? owner
        : NULL;
    if (
      owner->opener == group ||
      (group != BRACE_EXPANSION_OPEN &&
        parenthesized_pattern_context(owner->opener))
    )
      return include_open ? owner : NULL;
    if (
      (group == BRACE_EXPANSION_OPEN &&
        owner->opener == SUBSCRIPT_BRACE_OPEN) ||
      (group == PATTERN_GROUP_OPEN && owner->opener == SUBSCRIPT_PAREN_OPEN) ||
      owner->opener == SUBSCRIPT_OPEN ||
      owner->opener == SUBSCRIPT_BRACKET_OPEN ||
      word_context(owner->opener) ||
      assignment_context(owner->opener) ||
      owner->opener == PARAMETER_OPEN ||
      owner->opener == PROCESS_ID_BRACE_OPEN ||
      owner->opener == CASE_PATTERN_BEGIN ||
      substitution_context(owner->opener)
    )
      break;
  }
  return NULL;
}

static struct Context *group_source_owner(struct Scanner *s, enum Token group) {
  return find_group_owner(s, s->count, group, false);
}

static void close_modifier_group(
  struct Context *group,
  const struct Context *modifier,
  int32_t c
) {
  size_t *pending = c == ')' ? &group->parentheses : &group->braces;
  if (*pending) {
    --*pending;
    return;
  }
  if (group->opener == REGEX_BEGIN) {
    group->arguments--;
    group->closed_groups++;
    return;
  }
  group->end_pending = true;
  for (struct Context *inner = group + 1; inner < modifier; ++inner) {
    if (inner->end_pending) continue;
    if (inner->opener == BRACE_EXPANSION_OPEN) inner->braces++;
    else if (parenthesized_pattern_context(inner->opener)) inner->parentheses++;
    else continue;
    inner->end_pending = true;
  }
}

// The group that a closer written as text ends: one that an enclosing context
// counts, or one opened before an unbraced substitution whose operand holds
// the closer. Zsh cuts those operands from the text of the word, so they run
// past the closer.
static struct Context *closed_source_group(struct Scanner *s, int32_t c) {
  enum Token opener = c == '}' ? BRACE_EXPANSION_OPEN : PATTERN_GROUP_OPEN;
  struct Context *group = find_group_owner(s, s->count, opener, true);
  if (!group || (c == '}' ? group->braces : group->parentheses)) return group;
  const struct Context *top = &s->contexts[s->count - 1];
  return (group->opener == opener ||
           group->opener == REGEX_BEGIN ||
           arithmetic_context(group->opener)) &&
      top->opener == UNBRACED_MODIFIER_BEGIN &&
      modifier_operand(top)
    ? group
    : NULL;
}

static bool matches_modifier_delimiter(
  const struct Scanner *s,
  const struct Context *modifier,
  int32_t c
) {
  if (c != modifier->delimiter) return false;
  if (
    c != '}' || modifier->opener != UNBRACED_MODIFIER_BEGIN || modifier->quoting
  )
    return true;
  return modifier->paired_brace_separator ==
    (find_group_owner(s, s->count, BRACE_EXPANSION_OPEN, true) != NULL);
}

static unsigned subscript_flags(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (context->opener == SUBSCRIPT_OPEN) return context->subscript_flags;
    if (
      !subscript_context(context->opener) && !pattern_context(context->opener)
    )
      break;
  }
  return 0;
}

static bool subscript_pattern(const struct Scanner *s) {
  return subscript_flags(s) == SUBSCRIPT_MATCH;
}

static bool arithmetic_layout(const struct Scanner *s) {
  if (!s->count) return false;
  enum Token opener = s->contexts[s->count - 1].opener;
  return arithmetic_context(opener) ||
    (subscript_context(opener) && !(subscript_flags(s) & SUBSCRIPT_MATCH)) ||
    arithmetic_key_context(s);
}

static bool braced_source(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    enum Token opener = s->contexts[i - 1].opener;
    if (opener == PARAMETER_OPEN || opener == PROCESS_ID_BRACE_OPEN)
      return true;
    if (
      !subscript_context(opener) &&
      !pattern_context(opener) &&
      !modifier_context(opener) &&
      opener != SUBSCRIPT_PREFIX_OPEN &&
      opener != SUBSCRIPT_FLAGS_OPEN &&
      opener != PARAMETER_FLAGS_OPEN &&
      opener != FLAG_ARGUMENT_OPEN &&
      opener != PARAMETER_REPLACEMENT_OPERATOR &&
      opener != PARAMETER_SUBSTRING_OPERATOR &&
      opener != NUMERIC_RANGE_OPEN
    )
      break;
  }
  return false;
}

// Whether a `}` here closes the braced parameter around the source rather
// than a brace that the raw source of that parameter opened.
static bool closes_parameter(const struct Scanner *s) {
  if (!braced_source(s)) return false;
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (context->opener == PARAMETER_OPEN)
      return !context->source_depth ||
        s->parameter_count == context->source_depth;
    if (context->opener == PROCESS_ID_BRACE_OPEN) break;
  }
  return true;
}

static bool unbraced_subscript(const struct Scanner *s) {
  bool unbraced = false;
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (context->opener == SUBSCRIPT_OPEN)
      unbraced = context->subscript_form != BRACED_SUBSCRIPT;
    else if (
      !subscript_context(context->opener) && !pattern_context(context->opener)
    )
      break;
  }
  return unbraced;
}

static const struct Context *word_source_owner(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i)
    if (!pattern_context(s->contexts[i - 1].opener)) return &s->contexts[i - 1];
  return NULL;
}

static bool modifier_metacharacter(int32_t c) {
  return in_set(c, "*?[]^~#(){}=|-$'\"`\\");
}

static enum Token modifier_quote(int32_t delimiter) {
  return delimiter == '\'' ? SQ_OPEN : delimiter == '"' ? DQ_OPEN : TOKEN_COUNT;
}

static enum Token pending_modifier_source(const struct Scanner *s) {
  return s->resuming ? s->contexts[s->count + s->suspended - 1].opener
                     : TOKEN_COUNT;
}

static struct Context *
modifier_source_owner(const struct Scanner *s, bool expansion) {
  bool quoted = false;
  bool inherited = false;
  bool split_source = s->suspended != 0;
  for (size_t i = s->count; i > 0; --i) {
    struct Context *context = &s->contexts[i - 1];
    if (modifier_resume_token(context->opener) != TOKEN_COUNT) {
      split_source = true;
      inherited = context->arguments == MODIFIER_INHERITED_SOURCE;
      quoted |= !inherited && quote_context(context->opener);
      continue;
    }
    if (pattern_context(context->opener)) continue;
    if (!expansion && modifier_expansion_boundary(context)) return context;
    if (!expansion && inherited && context->opener == FLAG_ARGUMENT_OPEN)
      return context;
    // Zsh ends the pattern of `${name/pattern/repl}` at the first `/` and
    // the operands of `${name:offset:length}` at a `:`, also inside a quote.
    if (
      ((context->opener == PARAMETER_REPLACEMENT_OPERATOR &&
         !context->arguments) ||
        context->opener == PARAMETER_SUBSTRING_OPERATOR) &&
      !expansion &&
      split_source
    )
      return context;
    if (!modifier_operand(context) || context->opener == GLOB_MODIFIER_BEGIN)
      break;
    if (expansion) return context;
    if (!split_source) break;
    bool quote_end = i + 1 == s->count &&
      s->contexts[i].opener == modifier_quote(context->delimiter);
    if (quote_end && s->contexts[i].arguments == QUOTE_END_ESCAPED_SEPARATOR)
      break;
    if (
      quoted &&
      (!context->quoting || modifier_outside_double_quote(context)) &&
      modifier_metacharacter(context->delimiter) &&
      !quote_end
    )
      break;
    return context;
  }
  return NULL;
}

static bool modifier_separator(const struct Scanner *s, int32_t c) {
  for (size_t i = s ? s->count : 0; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (pattern_context(context->opener)) continue;
    if (!modifier_operand(context)) {
      if (modifier_resume_token(context->opener) == TOKEN_COUNT) break;
      const struct Context *owner = modifier_source_owner(s, false);
      return owner && matches_modifier_delimiter(s, owner, c);
    }
    if (matches_modifier_delimiter(s, context, c)) return true;
    if (context->opener == MODIFIER_BEGIN) break;
  }
  return false;
}

static bool pattern_syntax(const struct Scanner *s) {
  const struct Context *owner = word_source_owner(s);
  if (owner && subscript_context(owner->opener)) return subscript_pattern(s);
  enum SourceQuoting quoting = source_quoting(s);
  if (!quoting) return true;
  if (!quoted_parameter(quoting) || !owner) return false;
  return owner->opener == PARAMETER_REPLACEMENT_OPERATOR
    ? owner->arguments == 0
    : owner->opener == PARAMETER_OPEN &&
      owner->operand == PARAMETER_PATTERN_OPERAND;
}

static bool extended_replacement_pattern(const struct Scanner *s) {
  const struct Context *owner = word_source_owner(s);
  return owner &&
    owner->opener == PARAMETER_REPLACEMENT_OPERATOR &&
    owner->arguments == 0 &&
    owner > s->contexts &&
    owner[-1].extended_pattern;
}

static bool filename_pattern(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    enum Token token = s->contexts[i - 1].opener;
    if (substitution_context(token)) return true;
    if (
      token == CASE_PATTERN_BEGIN ||
      condition_context(token) ||
      subscript_context(token) ||
      token == PARAMETER_OPEN ||
      token == PROCESS_ID_BRACE_OPEN ||
      token == PARAMETER_REPLACEMENT_OPERATOR ||
      modifier_context(token)
    )
      return false;
  }
  return true;
}

static bool argument_source(const struct Context *owner) {
  if (!owner) return true;
  enum Token token = owner->opener;
  return word_context(token) ||
    assignment_context(token) ||
    token == ARRAY_OPEN ||
    key_context(token) ||
    token == SUBSCRIPT_PREFIX_OPEN ||
    token == UNBRACED_MODIFIER_BEGIN ||
    precommand_context(token) ||
    substitution_context(token) ||
    token == TIME_KEYWORD ||
    token == LEFT_PAREN ||
    token == FOR_WORDS_OPEN ||
    token == CASE_PATTERN_BEGIN ||
    token == REGEX_BEGIN ||
    condition_context(token);
}

static int32_t peek_before_continuations(struct LogicalLexer *in);

static bool process_prefix(struct LogicalLexer *in, bool allow_equals) {
  int32_t c = current(in);
  if (c == '<' || c == '>') return peek_before_continuations(in) == '(';
  return allow_equals && c == '=' && logical_peek(in) == '(';
}

static bool process_start(const struct Scanner *s, struct LogicalLexer *in) {
  if (!process_prefix(in, true)) return false;
  // Zsh reads `<(` and `>(` in the subscript of an assignment target as
  // process substitutions and `=(` as text.
  if (assignment_subscript_closer(s) != TOKEN_COUNT) return current(in) != '=';
  const struct Context *owner = NULL;
  for (size_t i = s->count; i > 0; --i) {
    enum Token token = s->contexts[i - 1].opener;
    if (
      pattern_context(token) ||
      token == UNEXPANDED_WORD_BEGIN ||
      token == UNEXPANDED_PAREN_OPEN ||
      key_context(token) ||
      token == SUBSCRIPT_PREFIX_OPEN ||
      token == UNBRACED_MODIFIER_BEGIN ||
      token == GLOB_MODIFIER_BEGIN
    )
      continue;
    owner = &s->contexts[i - 1];
    break;
  }
  if (!argument_source(owner)) return false;
  if (current(in) != '=') return true;
  if (!owner || s->contexts[s->count - 1].opener == TIME_KEYWORD) return true;
  const struct Context *top = &s->contexts[s->count - 1];
  enum Token context =
    top->opener == UNEXPANDED_WORD_BEGIN ? owner->opener : top->opener;
  if (context == CASE_PATTERN_BEGIN && top->delimiter == '(') return false;
  return (top->word_start || (context == CASE_PATTERN_BEGIN && top->initial)) &&
    (word_context(context) ||
      context == CASE_PATTERN_BEGIN ||
      context == REGEX_BEGIN ||
      assignment_context(context));
}

static bool word_source_grouped(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (
      context->parentheses ||
      (!context->end_pending && parenthesized_pattern_context(context->opener))
    )
      return true;
    if (!pattern_context(context->opener) && !modifier_context(context->opener))
      return (context->opener == CASE_PATTERN_BEGIN &&
               context->delimiter == '(') ||
        (context->opener == REGEX_BEGIN && context->arguments);
  }
  return false;
}

static bool grouped_word_end(struct LogicalLexer *in) {
  struct LogicalPosition saved = logical_position(in);
  if (current(in) == '}') advance(in);
  bool end = !logical_inside(in) ||
    (in_set(current(in), ";&<>(") && command_word_end(in));
  logical_restore_position(in, &saved);
  return end;
}

static bool word_source_end(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool grouped
) {
  if (!logical_inside(in)) return true;
  int32_t c = current(in);
  if (owner) {
    switch (owner->opener) {
      case UNEXPANDED_BRACE_OPEN:
        return c == '}' && !owner->braces;
      case UNEXPANDED_SQUARE_OPEN:
        return c == ']' && !owner->brackets;
      case ARITHMETIC_SQUARE_OPEN:
        return c == ']' && !owner->brackets;
      case ARITHMETIC_BEGIN:
        return c == ')' || (c == ';' && owner->delimiter == ';');
      case ARITHMETIC_GROUP_OPEN:
      case ARITHMETIC_FUNCTION_OPEN:
      case UNEXPANDED_ARITHMETIC_OPEN:
      case UNEXPANDED_PAREN_OPEN:
        return c == ')';
      case PARAMETER_OPEN:
      case PROCESS_ID_BRACE_OPEN:
        return c == '}';
      case PARAMETER_REPLACEMENT_OPERATOR:
        return c == '}' || (owner->arguments == 0 && c == '/');
      case PARAMETER_SUBSTRING_OPERATOR:
        return c == '}' || c == ':';
      case MODIFIER_BEGIN:
      case UNBRACED_MODIFIER_BEGIN:
      case GLOB_MODIFIER_BEGIN:
        if (c == owner->delimiter) return true;
        if (owner->initial) return c == '}';
        break;
      default:
        break;
    }
  }
  if (owner && owner->parentheses) {
    if (c == ')') return false;
    grouped = true;
  }
  if (grouped && c == '}')
    return !(owner && scalar_assignment_context(owner->opener)) &&
      grouped_word_end(in);
  if (grouped && (horizontal(c) || c == '\n' || c == '|')) return false;
  return word_boundary(in, owner ? owner->opener : WORD_BEGIN);
}

static bool pattern_class_start(struct LogicalLexer *in) {
  return current(in) == '[' && logical_peek(in) == ':';
}

static bool pattern_class_end(struct LogicalLexer *in) {
  return current(in) == ':' && logical_peek(in) == ']';
}

static bool enclosing_source_end(
  const struct Scanner *s,
  struct LogicalLexer *in,
  size_t count,
  bool grouped
) {
  if (!logical_inside(in)) return true;
  int32_t c = current(in);
  bool outside_quote =
    count < s->count && modifier_outside_double_quote(&s->contexts[count]);
  bool inner = false;
  for (size_t i = count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (context->parentheses) {
      if (c == ')') return false;
      grouped = true;
    }
    if (context->end_pending) continue;
    switch (context->opener) {
      case PARAMETER_OPEN:
        // A brace that the raw source of the parameter pairs or quotes stays
        // in the subscript it is written in.
        if (
          inner &&
          c == '}' &&
          context->source_depth &&
          s->parameter_count != context->source_depth
        )
          return false;
        return word_source_end(in, context, grouped);
      case UNBRACED_MODIFIER_BEGIN:
      case GLOB_MODIFIER_BEGIN:
        if (
          modifier_operand(context) && matches_modifier_delimiter(s, context, c)
        )
          return true;
        outside_quote |= modifier_outside_double_quote(context);
        break;
      case PATTERN_BRACKET_OPEN:
      case ARRAY_KEY_OPEN:
      case SUBSCRIPT_PREFIX_OPEN:
      case SUBSCRIPT_OPEN:
      case SUBSCRIPT_BRACKET_OPEN:
        if (c == ']') return true;
        if (context->subscript_form == PROCESS_ID_SUBSCRIPT) return false;
        inner = true;
        break;
      case PATTERN_CLASS_OPEN:
        if (pattern_class_end(in)) return true;
        break;
      case PATTERN_GROUP_OPEN:
      case UNEXPANDED_PAREN_OPEN:
      case PATTERN_FLAGS_OPEN:
      case GLOB_QUALIFIER_OPEN:
      case ARRAY_KEY_GROUP_OPEN:
      case SUBSCRIPT_PAREN_OPEN:
        if (c == ')') return true;
        grouped = true;
        break;
      case BRACE_EXPANSION_OPEN:
      case SUBSCRIPT_BRACE_OPEN:
        if (c == '}') return true;
        break;
      case DQ_OPEN:
        if (context->arguments == QUOTE_END_CONSUMED_SEPARATOR) break;
        if (!outside_quote) return c == '"';
        outside_quote = false;
        break;
      case DOCUMENT_BEGIN:
        return c == '\n' &&
          !(i < s->count &&
            (s->contexts[i].opener == UNBRACED_MODIFIER_BEGIN ||
              s->contexts[i].opener == SUBSCRIPT_OPEN));
      case FLAG_ARGUMENT_OPEN:
        return c == context->delimiter || (c == '}' && !context->braces);
      case GLOB_ARGUMENT_BEGIN:
        break;
      case ARITHMETIC_GROUP_OPEN:
      case ARITHMETIC_FUNCTION_OPEN:
        if (c != ']') return c == ')';
        break;
      case REGEX_BEGIN:
        if (context->arguments) {
          if (c == ')') return true;
          grouped = true;
        }
        return word_source_end(in, context, grouped);
      default:
        return word_source_end(in, context, grouped);
    }
  }
  return word_source_end(in, NULL, grouped);
}
static bool physical(enum Token token) {
  switch (token) {
    case ERE_SOURCE_BAR:
    case ERE_BAR:
    case ERE_LEFT_ANCHOR_BEGIN:
    case ERE_RIGHT_ANCHOR_BEGIN:
    case REGEX_OPEN:
    case REGEX_CLOSE:
    case ERE_WILDCARD_BEGIN:
    case ERE_STAR:
    case ERE_PLUS:
    case ERE_QUESTION:
    case ERE_INTERVAL_OPEN:
    case ERE_COMMA:
    case ERE_INTERVAL_CLOSE:
    case ERE_BRACKET_OPEN:
    case ERE_BRACKET_CLOSE:
    case ERE_NEGATION:
    case ERE_LITERAL_HYPHEN:
    case ERE_RANGE_END_HYPHEN:
    case ERE_HYPHEN:
    case ERE_CLASS_OPEN:
    case ERE_COLON:
    case ERE_COMPOUND_CLOSE:
    case ERE_COLLATING_OPEN:
    case ERE_DOT:
    case ERE_EQUIVALENCE_OPEN:
    case ERE_EQUAL:
    case SQ_OPEN:
    case SQ_CLOSE:
    case DQ_OPEN:
    case DQ_CLOSE:
    case DOLLAR_SQ_OPEN:
    case DOLLAR_SQ_CLOSE:
    case DOLLAR_SQ_QUOTE:
    case PROCESS_ID_QUOTE_OPEN:
    case PROCESS_ID_BRACE_OPEN:
    case DOLLAR:
    case PARAMETER_DOLLAR:
    case UNEXPANDED_DOLLAR:
    case UNEXPANDED_ARITHMETIC_DOLLAR:
    case UNEXPANDED_BRACE_OPEN:
    case UNEXPANDED_BRACE_CLOSE:
    case UNEXPANDED_SQUARE_OPEN:
    case UNEXPANDED_SQUARE_CLOSE:
    case UNEXPANDED_ARITHMETIC_OPEN:
    case UNEXPANDED_PAREN_OPEN:
    case UNEXPANDED_PAREN_CLOSE:
    case COMMAND_OPEN:
    case COMMAND_CLOSE:
    case BACKQUOTE_OPEN:
    case BACKQUOTE_CLOSE:
    case PROCESS_IN:
    case PROCESS_OUT:
    case PROCESS_FILE:
    case SEMICOLON:
    case AMPERSAND:
    case PIPE:
    case NEGATION:
    case LEFT_PAREN:
    case FUNCTION_OPEN:
    case FOR_WORDS_OPEN:
    case CASE_PATTERN_OPEN:
    case CASE_PATTERN_END:
    case RIGHT_PAREN:
    case LEFT_BRACE:
    case HEADER_BRACE_OPEN:
    case RIGHT_BRACE:
    case IO_VARIABLE_OPEN:
    case IO_VARIABLE_CLOSE:
    case ARRAY_OPEN:
    case ARRAY_CLOSE:
    case ARRAY_KEY_OPEN:
    case ARRAY_KEY_CLOSE:
    case ARRAY_KEY_GROUP_OPEN:
    case ARRAY_KEY_GROUP_CLOSE:
    case PARAMETER_OPEN:
    case PARAMETER_CLOSE:
    case PARAMETER_QUOTE_CLOSE:
    case SUBSCRIPT_OPEN:
    case UNBRACED_SUBSCRIPT_OPEN:
    case DEFERRED_SUBSCRIPT_OPEN:
    case SUBSCRIPT_PREFIX_OPEN:
    case SUBSCRIPT_CLOSE:
    case PARAMETER_FLAGS_OPEN:
    case PARAMETER_FLAGS_CLOSE:
    case SUBSCRIPT_FLAGS_OPEN:
    case SUBSCRIPT_FLAGS_CLOSE:
    case SUBSCRIPT_PAREN_OPEN:
    case SUBSCRIPT_PAREN_CLOSE:
    case SUBSCRIPT_BRACKET_OPEN:
    case SUBSCRIPT_BRACKET_CLOSE:
    case SUBSCRIPT_BRACE_OPEN:
    case SUBSCRIPT_BRACE_CLOSE:
    case ARITHMETIC_DOLLAR:
    case ARITHMETIC_OPEN:
    case ARITHMETIC_CLOSE_FIRST:
    case ARITHMETIC_CLOSE:
    case ARITHMETIC_SQUARE_OPEN:
    case ARITHMETIC_SQUARE_CLOSE:
    case ARITHMETIC_GROUP_OPEN:
    case ARITHMETIC_GROUP_CLOSE:
    case ARITHMETIC_FUNCTION_OPEN:
    case ARITHMETIC_FUNCTION_CLOSE:
    case CONDITION_OPEN:
    case CONDITION_CLOSE_FIRST:
    case CONDITION_CLOSE:
    case CONDITION_GROUP_OPEN:
    case CONDITION_GROUP_CLOSE:
    case PATTERN_BRACKET_OPEN:
    case PATTERN_BRACKET_CLOSE:
    case PATTERN_GROUP_OPEN:
    case PATTERN_GROUP_CLOSE:
    case PATTERN_FLAGS_OPEN:
    case PATTERN_FLAGS_CLOSE:
    case GLOB_QUALIFIER_OPEN:
    case GLOB_QUALIFIER_CLOSE:
    case NUMERIC_RANGE_OPEN:
    case NUMERIC_RANGE_CLOSE:
    case BRACE_EXPANSION_OPEN:
    case BRACE_EXPANSION_CLOSE:
      return true;
    default:
      return false;
  }
}

static void clear(struct Scanner *s) {
  ts_free(s->control_tails);
  source_snapshot_clear(&s->source);
  ts_free(s->contexts);
  ts_free(s->parameter_frames);
  for (size_t i = 0; i < s->document_count; ++i)
    ts_free(s->documents[i].delimiter);
  ts_free(s->documents);
  *s = (struct Scanner){0};
}

static bool init_source(struct Scanner *s) {
  if (s->source.stage_count) return true;
  s->source.stages = ts_malloc(sizeof(*s->source.stages));
  if (!s->source.stages) return false;
  s->source.stages[0] = source_stage(SOURCE_REMOVE_CONTINUATIONS);
  s->source.stage_count = 1;
  return true;
}

static bool quote_start(enum SourceQuoting quoting, int32_t c) {
  return (c == '\'' && !quoting) ||
    (c == '"' && (!quoting || quoted_parameter(quoting)));
}

static enum SourceQuoting
modifier_quoting_after(enum SourceQuoting quoting, int32_t opening) {
  if (opening == '"') {
    if (quoting == SOURCE_DOUBLE_QUOTED) return SOURCE_UNQUOTED;
    if (quoting == SOURCE_UNQUOTED) return SOURCE_DOUBLE_QUOTED;
  }
  return quoting;
}

static void
set_modifier_quoting(struct Context *modifier, enum SourceQuoting quoting) {
  if (modifier->quoting == quoting) return;
  modifier->quoting = quoting;
  modifier[-1].arguments = quoting == SOURCE_DOUBLE_QUOTED
    ? QUOTE_END_NORMAL
    : QUOTE_END_CONSUMED_SEPARATOR;
}

// The lexer of a quoted source pairs `$[` as an arithmetic expansion, so that
// `$` is no delimiter.
static bool paired_square(struct LogicalLexer *in, enum SourceQuoting quoting) {
  return quoting && current(in) == '$' && logical_peek(in) == '[';
}

static bool control_delimiter(
  int32_t c,
  int32_t delimiter,
  enum SourceQuoting opening,
  enum SourceQuoting quoting
) {
  return c == delimiter &&
    (c == '"' ||
      !modifier_metacharacter(c) ||
      (opening == SOURCE_UNQUOTED) == (quoting == SOURCE_UNQUOTED));
}

static bool unbraced_control_argument(const struct Scanner *s) {
  return s->count >= 2 &&
    s->contexts[s->count - 1].opener == FLAG_ARGUMENT_OPEN &&
    s->contexts[s->count - 2].opener == UNBRACED_MODIFIER_BEGIN;
}

static bool
control_process_start(const struct Scanner *s, struct LogicalLexer *in) {
  static const enum Token inner[] =
    {FLAG_ARGUMENT_OPEN, UNBRACED_MODIFIER_BEGIN, DQ_OPEN};
  if (!process_prefix(in, false)) return false;
  struct Scanner word = *s;
  for (size_t i = 0; i < sizeof(inner) / sizeof(*inner); ++i)
    if (word.count && word.contexts[word.count - 1].opener == inner[i])
      word.count--;
  return process_start(&word, in);
}

static bool
unquoted_control_argument(const struct Scanner *s, enum SourceQuoting quoting) {
  if (quoting || !unbraced_control_argument(s)) return false;
  const struct Context *argument = &s->contexts[s->count - 1];
  return argument->delimiter != '`' &&
    (argument->delimiter != '\'' || argument[-1].quoting);
}

static bool
count_control_group(int32_t c, size_t *parentheses, size_t *braces) {
  if (c == '(') ++*parentheses;
  else if (c == '{') ++*braces;
  else if (c == ')' && *parentheses) --*parentheses;
  else if (c == '}' && *braces) --*braces;
  else return false;
  return true;
}

static bool
track_control_group(struct Scanner *s, struct Context *modifier, int32_t c) {
  if (count_control_group(c, &modifier->parentheses, &modifier->braces))
    return true;
  if (c != ')' && c != '}') return false;
  enum Token opener = c == ')' ? PATTERN_GROUP_OPEN : BRACE_EXPANSION_OPEN;
  struct Context *group =
    find_group_owner(s, modifier - s->contexts, opener, true);
  if (!group) return false;
  close_modifier_group(group, modifier, c);
  return true;
}

static bool control_argument_close(
  const struct Scanner *s,
  const struct Context *argument,
  int32_t c
) {
  if (!control_delimiter(
        c,
        argument->delimiter,
        argument[-1].quoting,
        argument->quoting
      ))
    return false;
  if (c != '}' || argument->quoting) return true;
  return argument->paired_brace_separator ==
    (find_group_owner(s, s->count - 1, BRACE_EXPANSION_OPEN, true) != NULL);
}

static enum SourceQuoting
context_quoting(const struct Scanner *s, enum Token token) {
  enum SourceQuoting quoting = source_quoting(s);
  if (token == PARAMETER_OPEN || token == PROCESS_ID_BRACE_OPEN)
    return parameter_quoting(quoting);
  if (token == UNEXPANDED_BRACE_OPEN)
    return quoting ? SOURCE_PARAMETER_QUOTED : SOURCE_UNQUOTED;
  if (token == UNEXPANDED_SQUARE_OPEN || token == UNEXPANDED_ARITHMETIC_OPEN)
    return SOURCE_ARITHMETIC;
  return token == UNEXPANDED_WORD_BEGIN ||
      token == UNEXPANDED_PAREN_OPEN ||
      token == SUBSCRIPT_PREFIX_OPEN ||
      token == ARRAY_KEY_GROUP_OPEN ||
      pattern_context(token) ||
      subscript_context(token) ||
      modifier_context(token) ||
      token == PARAMETER_FLAGS_OPEN ||
      token == PARAMETER_REPLACEMENT_OPERATOR ||
      token == PARAMETER_SUBSTRING_OPERATOR ||
      token == SUBSCRIPT_FLAGS_OPEN ||
      token == FLAG_ARGUMENT_OPEN
    ? quoting
    : SOURCE_UNQUOTED;
}

static bool within_double_quotes(const struct Scanner *s) {
  if (s->parameter_count) {
    const struct ParameterSourceFrame *frame =
      &s->parameter_frames[s->parameter_count - 1];
    if (frame->opener == BACKQUOTE_OPEN && frame->context == s->count + 1)
      return frame->quoting == SOURCE_DOUBLE_QUOTED;
  }
  for (size_t i = s->count; i > 0; --i) {
    enum Token opener = s->contexts[i - 1].opener;
    if (
      opener == FLAG_ARGUMENT_OPEN &&
      i >= 2 &&
      s->contexts[i - 2].opener == UNBRACED_MODIFIER_BEGIN &&
      (s->contexts[i - 1].quoting == SOURCE_UNQUOTED ||
        s->contexts[i - 1].quoting == SOURCE_DOUBLE_QUOTED)
    )
      return s->contexts[i - 1].quoting == SOURCE_DOUBLE_QUOTED;
    if (opener == DQ_OPEN) return true;
    if (substitution_context(opener)) break;
  }
  return false;
}
static bool within_backquote(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i)
    if (s->contexts[i - 1].opener == BACKQUOTE_OPEN) return true;
  return false;
}
static bool
document_backquote_end(const struct Scanner *s, const struct LogicalLexer *in) {
  if (!logical_backquote_end(in)) return false;
  for (size_t i = s->count; i > 0; --i) {
    enum Token opener = s->contexts[i - 1].opener;
    if (opener == BACKQUOTE_OPEN) return false;
    if (opener == DOCUMENT_BEGIN) break;
  }
  return true;
}

static void
document_stages(struct SourceStage *stages, const struct Document *d) {
  stages[0].disabled = true;
  stages[1] = source_stage(SOURCE_STRIP_LEADING_TABS);
  stages[1].disabled = !d->strip_tabs;
  stages[2] = source_stage(SOURCE_REMOVE_CONTINUATIONS);
  stages[2].disabled = d->quoted;
  stages[3] = source_stage(SOURCE_STRIP_LEADING_TABS);
  stages[3].disabled = true;
  stages[4] = source_stage(SOURCE_REMOVE_CONTINUATIONS);
  stages[4].disabled = true;
}

static struct Document *active_document(const struct Scanner *s);

static bool push_stages(struct Scanner *s, enum Token token, bool quoted) {
  size_t count = s->source.stage_count;
  if (
    token == SQ_OPEN || token == PROCESS_ID_QUOTE_OPEN || token == COMMENT_TEXT
  ) {
    s->source.stages[count - 1].disabled = true;
    return true;
  }
  if (!substitution_context(token) && token != DOCUMENT_BEGIN) return true;
  size_t added = token == COMMAND_OPEN ? 1
    : token == DOCUMENT_BEGIN          ? DOCUMENT_STAGE_COUNT - 1
                                       : 2;
  struct SourceStage *stages =
    ts_realloc(s->source.stages, (count + added) * sizeof(*stages));
  if (!stages) return false;
  s->source.stages = stages;
  if (token == COMMAND_OPEN) {
    stages[count - 1].disabled = true;
    stages[count] = source_stage(SOURCE_REMOVE_CONTINUATIONS);
  } else if (token == BACKQUOTE_OPEN) {
    stages[count] = source_stage(SOURCE_BACKQUOTE_DECODE);
    stages[count].quoted = quoted;
    stages[count + 1] = source_stage(SOURCE_REMOVE_CONTINUATIONS);
  } else {
    const struct Document *doc = active_document(s);
    if (!doc) doc = &s->documents[s->document_count - 1];
    document_stages(&stages[count - 1], doc);
  }
  s->source.stage_count = count + added;
  return true;
}

static bool push(struct Scanner *s, enum Token token) {
  if (
    s->suspended &&
    (!s->resuming ||
      !(parameter_modifier_context(token) || token == FLAG_ARGUMENT_OPEN))
  )
    return false;
  struct Context *contexts = source_grow(
    s->contexts,
    &s->capacity,
    s->count + s->suspended + 1,
    sizeof(*contexts)
  );
  if (!contexts) return false;
  s->contexts = contexts;
  bool quoted = token == BACKQUOTE_OPEN && within_double_quotes(s);
  enum SourceQuoting quoting = context_quoting(s, token);
  size_t count = s->source.stage_count;
  bool sourced = token == PARAMETER_OPEN &&
    s->parameter_count &&
    s->parameter_frames[s->parameter_count - 1].context == s->count + 1;
  bool disabled = s->source.stages[count - 1].disabled;
  if (s->suspended) {
    disabled = s->contexts[s->count].disabled;
    for (size_t i = s->count + s->suspended; i > s->count; --i) {
      s->contexts[i] = s->contexts[i - 1];
      s->contexts[i].arguments = MODIFIER_INHERITED_SOURCE;
    }
  }
  s->contexts[s->count++] = (struct Context){
    .opener = token,
    .stages = count,
    .disabled = disabled,
    .initial = !modifier_context(token) || token == MODIFIER_BEGIN,
    .word_start = token != PROCESS_ID_BRACE_OPEN,
    .word_only = s->word_only,
    .quoting = quoting,
    .source_depth = sourced ? s->parameter_count : 0,
  };
  struct Context *context = &s->contexts[s->count - 1];
  if (token == PARAMETER_REPLACEMENT_OPERATOR) context->delimiter = '/';
  if (token == PARAMETER_SUBSTRING_OPERATOR) context->delimiter = ':';
  if (token == SUBSCRIPT_PREFIX_OPEN) {
    context->brackets = 1;
    if (s->count > 1 && context[-1].opener == DOCUMENT_BEGIN)
      context[-1].unclosed_subscript = true;
  }
  if (substitution_context(token)) s->word_only = false;
  else if (
    word_context(token) ||
    assignment_context(token) ||
    precommand_context(token) ||
    token == ARRAY_OPEN ||
    token == FOR_WORDS_OPEN ||
    token == ARITHMETIC_BEGIN ||
    token == CONDITION_BEGIN
  )
    s->word_only = true;
  int32_t delimiter = s->argument_delimiter;
  if (token == GLOB_QUALIFIER_OPEN) context->delimiter = 'q';
  if (token == FLAG_ARGUMENT_OPEN) {
    context->delimiter = closing_delimiter(delimiter);
    if (s->count > 1 && modifier_context(context[-1].opener)) {
      context->arguments = context[-1].arguments;
      context[-1].arguments = MODIFIER_PENDING;
    }
    if (unbraced_control_argument(s)) {
      context->quoting = modifier_quoting_after(quoting, delimiter);
      if (
        pairs_groups(quoting) && track_control_group(s, context - 1, delimiter)
      )
        context->paired_brace_separator = context->delimiter == '}';
      if (delimiter == '\'' && !quoting)
        s->source.stages[count - 1].disabled = true;
    }
    if (s->count > 1)
      context->delimiter_kind = s->contexts[s->count - 2].delimiter_kind;
  }
  if (token == GLOB_ARGUMENT_BEGIN && s->count > 1) {
    struct Context *parent = &s->contexts[s->count - 2];
    context->arguments = parent->arguments;
    parent->arguments = 0;
    if (context->arguments == GLOB_DELIMITED)
      context->delimiter = delimiter == '[' ? ']'
        : delimiter == '<'                  ? '>'
                                            : delimiter;
  }
  return push_stages(s, token, quoted);
}

static bool
word_only_after_context(enum Token opener, bool saved, bool previous) {
  if (opener == WORD_BEGIN) return true;
  if (
    opener == COUNT_WORD_BEGIN ||
    opener == ARITHMETIC_BEGIN ||
    opener == CONDITION_BEGIN ||
    opener == CASE_PATTERN_BEGIN
  )
    return false;
  if (
    opener == REDIRECT_WORD_BEGIN ||
    opener == FUNCTION_ARGUMENT_BEGIN ||
    assignment_context(opener) ||
    substitution_context(opener)
  )
    return saved;
  return previous;
}

static bool pop(struct Scanner *s) {
  if (!s->count) return false;
  struct Context context = s->contexts[--s->count];
  while (
    s->control_count && s->control_tails[s->control_count - 1].owner > s->count
  )
    s->control_count--;
  if (s->suspended)
    memmove(
      s->contexts + s->count,
      s->contexts + s->count + 1,
      s->suspended * sizeof(*s->contexts)
    );
  if (
    s->count &&
    (pattern_context(context.opener) ||
      modifier_context(context.opener) ||
      context.opener == ARRAY_KEY_GROUP_OPEN ||
      context.opener == SUBSCRIPT_PREFIX_OPEN ||
      context.opener == SUBSCRIPT_PAREN_OPEN ||
      context.opener == SUBSCRIPT_BRACE_OPEN ||
      arithmetic_group_context(context.opener))
  ) {
    s->contexts[s->count - 1].braces += context.braces;
    s->contexts[s->count - 1].parentheses += context.parentheses;
  }
  for (size_t i = s->parameter_count; i > 0; --i) {
    if (s->parameter_frames[i - 1].context == s->count + 1) {
      s->parameter_count = i - 1;
      break;
    }
  }
  s->word_only =
    word_only_after_context(context.opener, context.word_only, s->word_only);
  s->source.stage_count = context.stages;
  if (!s->suspended)
    s->source.stages[context.stages - 1].disabled = context.disabled;
  return true;
}

static size_t depth(const struct Scanner *s) {
  size_t count = 0;
  for (size_t i = 0; i < s->count; ++i)
    if (substitution_context(s->contexts[i].opener)) count++;
  return count;
}
static struct Document *active_document(const struct Scanner *s) {
  for (size_t i = s->document_count; i > 0; --i)
    if (s->documents[i - 1].active && !s->documents[i - 1].finished)
      return &s->documents[i - 1];
  return NULL;
}
static struct Document *declaring_document(struct Scanner *s) {
  size_t current_depth = depth(s);
  for (size_t i = s->document_count; i > 0; --i)
    if (
      s->documents[i - 1].declaring &&
      s->documents[i - 1].depth == current_depth
    )
      return &s->documents[i - 1];
  return NULL;
}
static bool within_here_delimiter(const struct Scanner *s) {
  for (size_t i = s->document_count; i > 0; --i)
    if (s->documents[i - 1].declaring) return true;
  return false;
}
static bool pending(const struct Document *d, size_t current_depth) {
  return !d->active &&
    !d->finished &&
    !d->declaring &&
    d->depth == current_depth;
}
static struct Document *pending_document(struct Scanner *s) {
  size_t current_depth = depth(s);
  for (size_t i = 0; i < s->document_count; ++i)
    if (pending(&s->documents[i], current_depth)) return &s->documents[i];
  return NULL;
}
static bool document_boundary_due(struct Scanner *s, const bool *valid) {
  if (pending_document(s) ? valid[DOCUMENT_BEGIN] : valid[HERE_SEQUENCE_END])
    return true;
  const struct Document *d = active_document(s);
  return d && d->end_line && (valid[HERE_END_FINISH] || valid[DOCUMENT_FINISH]);
}
static void release_finished(struct Scanner *s) {
  while (s->document_count && s->documents[s->document_count - 1].finished)
    ts_free(s->documents[--s->document_count].delimiter);
}
static void finish_pending_documents(struct Scanner *s, size_t document_depth) {
  for (size_t i = 0; i < s->document_count; ++i) {
    struct Document *d = &s->documents[i];
    if (d->depth == document_depth && !d->active && !d->declaring)
      d->finished = true;
  }
  release_finished(s);
}
static bool word_only_after(enum Token token, bool previous) {
  if (declaration_keyword(token)) return true;
  switch (token) {
    case NEWLINE:
    case SEMICOLON:
    case AMPERSAND:
    case ASYNC_DISOWN:
    case PIPE:
    case PIPE_ERR:
    case AND_IF:
    case OR_IF:
    case NEGATION:
    case LEFT_PAREN:
    case RIGHT_PAREN:
    case LEFT_BRACE:
    case HEADER_BRACE_OPEN:
    case RIGHT_BRACE:
    case CONDITION_CLOSE:
    case ARITHMETIC_END:
    case IF_KEYWORD:
    case ELIF_KEYWORD:
    case THEN_KEYWORD:
    case ELSE_KEYWORD:
    case WHILE_KEYWORD:
    case UNTIL_KEYWORD:
    case DO_KEYWORD:
    case ESAC_KEYWORD:
    case ALWAYS_KEYWORD:
    case TIME_KEYWORD:
    case COPROC_KEYWORD:
    case NAME:
    case FUNCTION_BODY_BEGIN:
    case PRECOMMAND_NOCORRECT_NAME:
      return false;
    case FI_KEYWORD:
    case DONE_KEYWORD:
    case END_KEYWORD:
    case FOR_KEYWORD:
    case SELECT_KEYWORD:
    case FOREACH_KEYWORD:
    case REPEAT_KEYWORD:
    case CASE_KEYWORD:
    case IN_KEYWORD:
    case FUNCTION_KEYWORD:
    case CLOSED_BODY_END:
    case IF_BRACE_END:
    case FUNCTION_ARGUMENTS_BEGIN:
      return true;
    default:
      return previous;
  }
}

static void track_word_only(struct Scanner *s, enum Token token) {
  s->word_only = word_only_after(token, s->word_only);
  if (
    (token == NEWLINE || token == SEMICOLON) &&
    s->count &&
    s->contexts[s->count - 1].opener == FOR_WORDS_OPEN
  )
    s->word_only = true;
}

static bool layout_token(enum Token token) {
  return token == LAYOUT ||
    token == LAYOUT_END ||
    token == ARITHMETIC_OUTPUT_BASE ||
    token == ARITHMETIC_BASE_END;
}

static void track_context(struct Context *top, enum Token token) {
  bool layout = layout_token(token);
  if (!layout)
    top->word_start = token == ASSIGNMENT_OPERATOR ||
      token == PARAMETER_VALUE_OPERATOR ||
      token == PARAMETER_PATTERN_OPERATOR ||
      token == PARAMETER_REPLACEMENT_SEPARATOR ||
      token == PARAMETER_SUBSTRING_SEPARATOR ||
      token == MODIFIER_SUBSTITUTION_OPEN ||
      token == MODIFIER_SUBSTITUTION_SEPARATOR ||
      token == MODIFIER_EXPANSION_SEPARATOR ||
      token == BRACE_SEPARATOR ||
      token == PATTERN_ALTERNATION;
  if (
    word_context(top->opener) ||
    assignment_context(top->opener) ||
    top->opener == PARAMETER_OPEN
  ) {
    top->initial = token == ASSIGNMENT_OPERATOR ||
      token == PARAMETER_VALUE_OPERATOR ||
      token == PARAMETER_PATTERN_OPERATOR;
    if (token != LITERAL) top->delimiter = 0;
  }
  if (condition_context(top->opener))
    top->delimiter = token == CONDITION_CLOSE_FIRST ? ']' : 0;
  if (top->opener == CASE_PATTERN_BEGIN && !layout) {
    if (token == CASE_PATTERN_OPEN) top->delimiter = '(';
    top->initial = token == PATTERN_ALTERNATION || token == CASE_PATTERN_OPEN;
    // Zsh reads a parenthesized pattern list as one word.
    if (top->delimiter == '(') top->word_start = token == CASE_PATTERN_OPEN;
  }
  if (top->opener == PATTERN_BRACKET_OPEN && token != PATTERN_NEGATION)
    top->initial = false;
  if (
    top->opener == PATTERN_FLAGS_OPEN ||
    top->opener == GLOB_QUALIFIER_OPEN ||
    top->opener == GLOB_ARGUMENT_BEGIN ||
    (top->opener == FLAG_ARGUMENT_OPEN && !layout)
  )
    top->initial = false;
  if (arithmetic_context(top->opener) && !layout)
    top->arguments = token == ARITHMETIC_ARRAY_NAME;
  // Zsh splits the header of an arithmetic `for` at its first two semicolons.
  if (top->opener == ARITHMETIC_BEGIN && token == SEMICOLON) {
    if (!top->initial) top->delimiter = 0;
    top->initial = false;
  }
  if (subscript_context(top->opener)) {
    top->initial = token == SUBSCRIPT_COMMA;
    top->word_start = token == SUBSCRIPT_FLAGS_OPEN || token == SUBSCRIPT_COMMA;
    if (token == SUBSCRIPT_COMMA) top->subscript_flags = 0;
    if (!layout) top->arguments = token == ARITHMETIC_ARRAY_NAME;
  }
}

static bool context_opener(enum Token token) {
  switch (token) {
    case TIME_KEYWORD:
    case HERE_SEQUENCE_BEGIN:
    case LEFT_PAREN:
    case FOR_WORDS_OPEN:
    case DOCUMENT_BEGIN:
    case ARRAY_ELEMENT_BEGIN:
    case ASSIGNMENT_BEGIN:
    case DECLARATION_ASSIGNMENT_BEGIN:
    case ARRAY_OPEN:
    case UNEXPANDED_WORD_BEGIN:
    case UNEXPANDED_BRACE_OPEN:
    case UNEXPANDED_SQUARE_OPEN:
    case UNEXPANDED_ARITHMETIC_OPEN:
    case UNEXPANDED_PAREN_OPEN:
    case PARAMETER_OPEN:
    case PROCESS_ID_BRACE_OPEN:
    case SUBSCRIPT_OPEN:
    case SUBSCRIPT_PREFIX_OPEN:
    case ARRAY_KEY_OPEN:
    case ARRAY_KEY_GROUP_OPEN:
    case PARAMETER_FLAGS_OPEN:
    case SUBSCRIPT_FLAGS_OPEN:
    case FLAG_ARGUMENT_OPEN:
    case SUBSCRIPT_PAREN_OPEN:
    case SUBSCRIPT_BRACKET_OPEN:
    case SUBSCRIPT_BRACE_OPEN:
    case PARAMETER_REPLACEMENT_OPERATOR:
    case PARAMETER_SUBSTRING_OPERATOR:
    case MODIFIER_BEGIN:
    case UNBRACED_MODIFIER_BEGIN:
    case GLOB_MODIFIER_BEGIN:
    case GLOB_ARGUMENT_BEGIN:
    case ARITHMETIC_BEGIN:
    case ARITHMETIC_SQUARE_OPEN:
    case ARITHMETIC_GROUP_OPEN:
    case ARITHMETIC_FUNCTION_OPEN:
    case CONDITION_BEGIN:
    case CONDITION_GROUP_OPEN:
    case REGEX_BEGIN:
    case PRECOMMAND_PLAIN_NAME:
    case PRECOMMAND_EXEC_NAME:
    case PRECOMMAND_COMMAND_NAME:
    case PATTERN_BRACKET_OPEN:
    case PATTERN_CLASS_OPEN:
    case PATTERN_GROUP_OPEN:
    case PATTERN_FLAGS_OPEN:
    case GLOB_QUALIFIER_OPEN:
    case NUMERIC_RANGE_OPEN:
    case BRACE_EXPANSION_OPEN:
    case CASE_PATTERN_BEGIN:
    case WORD_BEGIN:
    case REDIRECT_WORD_BEGIN:
    case FUNCTION_ARGUMENT_BEGIN:
    case COUNT_WORD_BEGIN:
    case SQ_OPEN:
    case DQ_OPEN:
    case DOLLAR_SQ_OPEN:
    case PROCESS_ID_QUOTE_OPEN:
    case COMMAND_OPEN:
    case BACKQUOTE_OPEN:
      return true;
    default:
      return false;
  }
}

static bool context_closer(enum Token token) {
  switch (token) {
    case TIME_END:
    case COMMENT_TEXT:
    case ARRAY_ELEMENT_END:
    case ASSIGNMENT_END:
    case ARRAY_CLOSE:
    case UNEXPANDED_WORD_END:
    case UNEXPANDED_GROUP_END:
    case UNEXPANDED_BRACE_CLOSE:
    case UNEXPANDED_SQUARE_CLOSE:
    case UNEXPANDED_PAREN_CLOSE:
    case PARAMETER_CLOSE:
    case SUBSCRIPT_CLOSE:
    case SUBSCRIPT_PREFIX_END:
    case ARRAY_KEY_CLOSE:
    case ARRAY_KEY_GROUP_CLOSE:
    case PARAMETER_FLAGS_CLOSE:
    case SUBSCRIPT_FLAGS_CLOSE:
    case FLAG_ARGUMENT_CLOSE:
    case FLAG_ARGUMENT_END:
    case SUBSCRIPT_PAREN_CLOSE:
    case SUBSCRIPT_PAREN_END:
    case SUBSCRIPT_BRACKET_CLOSE:
    case SUBSCRIPT_BRACE_CLOSE:
    case SUBSCRIPT_BRACE_END:
    case PARAMETER_REPLACEMENT_END:
    case PARAMETER_SUBSTRING_END:
    case MODIFIER_END:
    case GLOB_ARGUMENT_END:
    case GLOB_ARGUMENT_CLOSE:
    case ARITHMETIC_END:
    case ARITHMETIC_SQUARE_CLOSE:
    case ARITHMETIC_GROUP_CLOSE:
    case ARITHMETIC_FUNCTION_CLOSE:
    case ARITHMETIC_GROUP_END:
    case CONDITION_GROUP_CLOSE:
    case REGEX_END:
    case PRECOMMAND_END:
    case PATTERN_BRACKET_CLOSE:
    case PATTERN_CLASS_CLOSE:
    case PATTERN_GROUP_CLOSE:
    case PATTERN_GROUP_END:
    case PATTERN_FLAGS_CLOSE:
    case GLOB_QUALIFIER_CLOSE:
    case NUMERIC_RANGE_CLOSE:
    case BRACE_EXPANSION_CLOSE:
    case BRACE_EXPANSION_END:
    case CASE_PATTERN_END:
    case WORD_END:
    case SQ_CLOSE:
    case DQ_CLOSE:
    case DOLLAR_SQ_CLOSE:
      return true;
    default:
      return false;
  }
}

static bool parameter_source_push(
  struct Scanner *s,
  enum Token opener,
  enum SourceQuoting quoting,
  size_t context
) {
  struct ParameterSourceFrame *source = source_grow(
    s->parameter_frames,
    &s->parameter_capacity,
    s->parameter_count + 1,
    sizeof(*source)
  );
  if (!source) return false;
  s->parameter_frames = source;
  source[s->parameter_count++] = (struct ParameterSourceFrame){
    .opener = opener,
    .quoting = quoting,
    .context = context,
  };
  return true;
}

static bool
parameter_frame_delegated(const struct ParameterSourceFrame *frame) {
  return frame->context && frame->opener != PARAMETER_OPEN;
}

static bool parameter_source_delegated(const struct Scanner *s) {
  return s->parameter_count &&
    parameter_frame_delegated(&s->parameter_frames[s->parameter_count - 1]);
}

static bool parameter_source_literal(const struct Scanner *s) {
  if (!s->parameter_count) return false;
  enum Token opener = s->parameter_frames[s->parameter_count - 1].opener;
  return opener == SQ_OPEN ||
    opener == DOLLAR_SQ_OPEN ||
    (opener == COMMAND_OPEN &&
      s->parameter_frames[s->parameter_count - 1].remaining);
}

static void update_parameter_quoting(struct Scanner *s) {
  if (s->parameter_count && !parameter_source_delegated(s))
    s->source.stages[s->source.stage_count - 1].disabled =
      parameter_source_literal(s);
}

// Pair quotes and braces across the parameter's syntactic boundaries.
static bool track_parameter_source(struct Scanner *s, size_t index) {
  struct Context *owner = &s->contexts[index];
  if (owner->source_depth) return true;
  enum SourceQuoting quoting = owner->quoting == SOURCE_PARAMETER_QUOTED
    ? SOURCE_DOUBLE_QUOTED
    : owner->quoting;
  if (!parameter_source_push(s, PARAMETER_OPEN, quoting, index + 1))
    return false;
  owner->source_depth = s->parameter_count;
  return true;
}

static void release_parameter_source(struct Scanner *s, struct Context *owner) {
  size_t depth = owner->source_depth;
  if (
    depth &&
    depth == s->parameter_count &&
    (depth == 1 || parameter_frame_delegated(&s->parameter_frames[depth - 2]))
  ) {
    owner->source_depth = 0;
    s->parameter_count--;
  }
}

static bool commit_modifier_separator(struct Scanner *s, enum Token token) {
  struct Context *modifier = &s->contexts[s->count - 1];
  enum Token quote = modifier_quote(modifier->delimiter);
  if (modifier->opener == GLOB_MODIFIER_BEGIN || quote == TOKEN_COUNT)
    return true;
  if (s->suspended) {
    if (s->contexts[s->count].opener != quote) return true;
    s->count++;
    s->suspended--;
    s->resuming = s->suspended != 0;
    return pop(s);
  }
  if (
    modifier->opener == UNBRACED_MODIFIER_BEGIN &&
    modifier->quoting == SOURCE_DOUBLE_QUOTED &&
    quote == DQ_OPEN &&
    token == MODIFIER_SUBSTITUTION_CLOSE
  ) {
    for (size_t i = s->count - 1; i > 0; --i) {
      if (s->contexts[i - 1].opener == DQ_OPEN) {
        s->contexts[i - 1].arguments = QUOTE_END_CONSUMED_SEPARATOR;
        break;
      }
    }
    return true;
  }
  if (!quote_start(modifier->quoting, modifier->delimiter)) return true;
  if (!push(s, quote)) return false;
  s->count--;
  s->contexts[s->count].arguments = MODIFIER_INHERITED_SOURCE;
  s->suspended = 1;
  s->resuming = true;
  return true;
}

static size_t control_quote_to_resume(const struct Scanner *s) {
  for (size_t i = 0; i < s->control_count; ++i) {
    const struct ControlTail *tail = &s->control_tails[i];
    if (tail->owner == s->count && quote_context(tail->opener)) return i;
  }
  return s->control_count;
}

static bool commit(struct Scanner *s, enum Token token) {
  if (
    s->control_count &&
    (token == MODIFIER_RESUME_DOUBLE ||
      token == MODIFIER_RESUME_SINGLE ||
      token == MODIFIER_RESUME_PROCESS_ID_QUOTE)
  ) {
    size_t i = control_quote_to_resume(s);
    if (
      i < s->control_count &&
      token == modifier_resume_token(s->control_tails[i].opener)
    ) {
      if (!push(s, s->control_tails[i].opener)) return false;
      for (size_t j = i + 1; j < s->control_count; j++) {
        s->control_tails[j - 1] = s->control_tails[j];
        s->control_tails[j - 1].owner++;
      }
      s->control_count--;
      return true;
    }
  }
  if (token == PARAMETER_QUOTE_CONTINUE) {
    if (s->count < 2 || s->contexts[s->count - 2].opener != PARAMETER_OPEN)
      return false;
    enum Token quote = s->contexts[s->count - 1].opener;
    if (!pop(s)) return false;
    if (!s->contexts[s->count - 1].source_depth) {
      enum SourceQuoting quoting =
        quote == DQ_OPEN ? SOURCE_DOUBLE_QUOTED : SOURCE_UNQUOTED;
      if (
        !track_parameter_source(s, s->count - 1) ||
        !parameter_source_push(s, quote, quoting, 0)
      )
        return false;
    }
    if (!s->parameter_count) return false;
    struct ParameterSourceFrame *frame =
      &s->parameter_frames[s->parameter_count - 1];
    if (frame->opener == quote) frame->reference_quote = true;
    update_parameter_quoting(s);
    return true;
  }
  if (token == MODIFIER_RESUME_PROCESS_ID) return true;
  if (token == MODIFIER_SOURCE_BREAK) {
    if (s->count && deferred_group_end(&s->contexts[s->count - 1]) == token)
      return pop(s);
    if (
      !s->count ||
      modifier_resume_token(s->contexts[s->count - 1].opener) == TOKEN_COUNT
    )
      return false;
    if (
      s->contexts[s->count - 1].opener == DQ_OPEN &&
      s->contexts[s->count - 1].arguments == QUOTE_END_CONSUMED_SEPARATOR
    )
      return pop(s);
    s->count--;
    s->suspended++;
    s->resuming = false;
    return true;
  }
  if (
    s->suspended && token == modifier_resume_token(s->contexts[s->count].opener)
  ) {
    s->count++;
    s->suspended--;
    s->resuming = s->suspended != 0;
    return true;
  }
  if (
    s->suspended &&
    (token == FLAG_ARGUMENT_CLOSE ||
      token == MODIFIER_SUBSTITUTION_SEPARATOR ||
      token == MODIFIER_EXPANSION_SEPARATOR ||
      token == MODIFIER_SUBSTITUTION_CLOSE ||
      token == PARAMETER_REPLACEMENT_SEPARATOR ||
      token == PARAMETER_SUBSTRING_SEPARATOR)
  )
    s->resuming = true;
  if (token == REMOVED_SOURCE) return true;
  if (token == UNRECOGNIZED_SOURCE) {
    update_parameter_quoting(s);
    return true;
  }
  if (token == BRACE_EXPANSION_END || token == SUBSCRIPT_BRACE_END) {
    enum Token opener = token == BRACE_EXPANSION_END ? BRACE_EXPANSION_OPEN
                                                     : SUBSCRIPT_BRACE_OPEN;
    if (!s->count || s->contexts[s->count - 1].opener != opener) return false;
    if (!s->contexts[s->count - 1].end_pending)
      s->contexts[s->count - 1].braces++;
  } else if (token == PATTERN_GROUP_END || token == SUBSCRIPT_PAREN_END) {
    if (
      !s->count ||
      (token == PATTERN_GROUP_END
          ? !parenthesized_pattern_context(s->contexts[s->count - 1].opener)
          : s->contexts[s->count - 1].opener != SUBSCRIPT_PAREN_OPEN)
    )
      return false;
    if (!s->contexts[s->count - 1].end_pending)
      s->contexts[s->count - 1].parentheses++;
  } else if (token == BRACE_SOURCE_CLOSE) {
    struct Context *owner = closed_source_group(s, '}');
    if (!owner) return false;
    close_modifier_group(owner, &s->contexts[s->count - 1], '}');
  }
  bool for_header = token == ARITHMETIC_FOR_BEGIN;
  if (token == ARITHMETIC_EXPRESSION_BEGIN || for_header)
    token = ARITHMETIC_BEGIN;
  if (token == DECLARATION_WORD_BEGIN) token = WORD_BEGIN;
  enum SubscriptForm subscript_form = token == DEFERRED_SUBSCRIPT_OPEN
    ? DEFERRED_SUBSCRIPT
    : token == UNBRACED_SUBSCRIPT_OPEN ? UNBRACED_SUBSCRIPT
                                       : BRACED_SUBSCRIPT;
  if (subscript_form != BRACED_SUBSCRIPT) token = SUBSCRIPT_OPEN;
  if (token == BRACE_COMMA || token == BRACE_SEQUENCE_SEPARATOR)
    token = BRACE_SEPARATOR;
  track_word_only(s, token);
  if (s->count) track_context(&s->contexts[s->count - 1], token);
  s->detached = layout_token(token) && arithmetic_layout(s);
  s->continued = false;
  if (token != POSITIONAL_PARAMETER) s->positional = false;
  if (subscript_form == UNBRACED_SUBSCRIPT && s->paired_process_id)
    subscript_form = PROCESS_ID_SUBSCRIPT;
  if (
    token != PARAMETER_DOLLAR &&
    token != PARAMETER_PREFIX_OPERATOR &&
    token != PARAMETER_LENGTH_OPERATOR &&
    token != SPECIAL_PARAMETER
  )
    s->paired_process_id = false;
  if (token == DLESS || token == DLESSDASH) s->strip_next = token == DLESSDASH;
  if (token == DOLLAR_SQ_QUOTE)
    s->source.stages[s->source.stage_count - 1].disabled = true;
  struct Document *d;
  switch (token) {
    case MODIFIER_END:
      if (s->count && s->contexts[s->count - 1].arguments == MODIFIER_WORD_TAIL)
        s->detached = true;
      break;
    case MODIFIER_SUBSTITUTION_OPEN:
    case MODIFIER_SUBSTITUTION_SEPARATOR:
    case MODIFIER_SUBSTITUTION_CLOSE:
      return s->count && commit_modifier_separator(s, token);
    case NEWLINE:
      d = active_document(s);
      if (d && d->ending) d->end_line = true;
      break;
    case DELIMITER_BEGIN:
      if (!s->document_count) return false;
      s->documents[s->document_count - 1].declaring = true;
      return true;
    case DELIMITER_END:
      d = declaring_document(s);
      if (!d || d->delimiter_remaining) return false;
      d->declaring = false;
      return true;
    case HERE_SEQUENCE_END:
      release_finished(s);
      return pop(s);
    case RIGHT_PAREN:
      return !s->count ||
        (s->contexts[s->count - 1].opener != LEFT_PAREN &&
          s->contexts[s->count - 1].opener != FOR_WORDS_OPEN) ||
        pop(s);
    case HERE_END_BEGIN:
      d = active_document(s);
      if (!d) return false;
      s->suspended = 0;
      s->resuming = false;
      while (s->count && s->contexts[s->count - 1].opener != DOCUMENT_BEGIN)
        if (!pop(s)) return false;
      d->ending = true;
      return true;
    case HERE_END_FINISH:
      d = active_document(s);
      if (!d) return false;
      d->found = false;
      return true;
    case DOCUMENT_FINISH:
      d = active_document(s);
      if (!d) return false;
      d->finished = true;
      while (s->count && s->contexts[s->count - 1].opener != DOCUMENT_BEGIN)
        if (!pop(s)) return false;
      return pop(s);
    case SUBSCRIPT_CLOSE:
    case SUBSCRIPT_BRACKET_CLOSE:
      while (s->count && subscript_group(s->contexts[s->count - 1].opener))
        if (!pop(s)) return false;
      break;
    case CONDITION_CLOSE:
      while (
        s->count && s->contexts[s->count - 1].opener == CONDITION_GROUP_OPEN
      )
        if (!pop(s)) return false;
      return s->count &&
        s->contexts[s->count - 1].opener == CONDITION_BEGIN &&
        pop(s);
    case COMMAND_CLOSE:
      finish_pending_documents(s, depth(s));
      return pop(s);
    case BACKQUOTE_CLOSE:
      while (s->count) {
        finish_pending_documents(s, depth(s));
        enum Token opener = s->contexts[s->count - 1].opener;
        if (!pop(s)) return false;
        if (opener == BACKQUOTE_OPEN) return true;
      }
      return false;
    default:
      break;
  }
  if (context_opener(token)) {
    if (!push(s, token)) return false;
    s->contexts[s->count - 1].subscript_form = subscript_form;
    if (subscript_form == PROCESS_ID_SUBSCRIPT)
      s->contexts[s->count - 1].quoting = SOURCE_ARITHMETIC;
    if (for_header) {
      s->contexts[s->count - 1].delimiter = ';';
      s->contexts[s->count - 1].initial = true;
    }
  } else if (context_closer(token)) {
    if (!pop(s)) return false;
    if (token == ARRAY_CLOSE && !pop(s)) return false;
  }
  if (token == PARAMETER_FLAGS_OPEN) {
    if (s->count < 2 || s->contexts[s->count - 2].opener != PARAMETER_OPEN)
      return false;
    if (!track_parameter_source(s, s->count - 2)) return false;
  }
  if (
    token == SUBSCRIPT_FLAGS_OPEN &&
    s->count >= 3 &&
    s->contexts[s->count - 3].opener == PARAMETER_OPEN &&
    !track_parameter_source(s, s->count - 3)
  )
    return false;
  if (token == PARAMETER_FLAGS_CLOSE && s->count)
    release_parameter_source(s, &s->contexts[s->count - 1]);
  if (
    token == SUBSCRIPT_FLAGS_CLOSE &&
    s->count >= 2 &&
    s->contexts[s->count - 2].opener == PARAMETER_OPEN
  )
    release_parameter_source(s, &s->contexts[s->count - 2]);
  update_parameter_quoting(s);
  // A suspended source needs the context that resumes it.
  return !s->suspended || s->count;
}

#define CONTEXT_FIELDS(F) \
  F(opener, enum Token, TOKEN_COUNT - 1) \
  F(stages, size_t, SIZE_MAX) \
  F(disabled, bool, 1) \
  F(delimiter, int32_t, INT32_MAX) \
  F(arguments, size_t, SIZE_MAX) \
  F(braces, size_t, SIZE_MAX) \
  F(parentheses, size_t, SIZE_MAX) \
  F(word_start, bool, 1) \
  F(word_only, bool, 1) \
  F(quoting, enum SourceQuoting, SOURCE_PARAMETER_QUOTED)
#define PARAMETER_FRAME_FIELDS(F) \
  F(opener, enum Token, TOKEN_COUNT - 1) \
  F(quoting, enum SourceQuoting, SOURCE_PARAMETER_QUOTED) \
  F(escaped, bool, 1) \
  F(dollar, bool, 1) \
  F(reference_quote, bool, 1) \
  F(remaining, size_t, SIZE_MAX) \
  F(context, size_t, SIZE_MAX)
#define SCANNER_FIELDS(F) \
  F(emission, enum Token, TOKEN_COUNT - 1) \
  F(remaining, size_t, SIZE_MAX) \
  F(character, size_t, SIZE_MAX) \
  F(prefix_remaining, size_t, SIZE_MAX) \
  F(physical, bool, 1) \
  F(removed_newline, bool, 1) \
  F(strip_next, bool, 1) \
  F(argument_delimiter, int32_t, INT32_MAX) \
  F(detached, bool, 1) \
  F(continued, bool, 1) \
  F(positional, bool, 1) \
  F(paired_process_id, bool, 1) \
  F(word_only, bool, 1)
#define COUNT_FIELD(name, type, limit) +1
enum {
  CONTEXT_FIELD_COUNT = 1 CONTEXT_FIELDS(COUNT_FIELD),
  PARAMETER_FRAME_FIELD_COUNT = PARAMETER_FRAME_FIELDS(COUNT_FIELD),
};
#undef COUNT_FIELD

static bool serializes_brackets(enum Token opener) {
  return opener == ARITHMETIC_BEGIN ||
    opener == ARITHMETIC_SQUARE_OPEN ||
    opener == UNEXPANDED_SQUARE_OPEN ||
    opener == UNEXPANDED_WORD_BEGIN ||
    opener == SUBSCRIPT_PREFIX_OPEN;
}

static bool serializes_delimiter_kind(enum Token opener) {
  return opener == PARAMETER_FLAGS_OPEN || opener == FLAG_ARGUMENT_OPEN;
}

static bool encode(const struct Scanner *s, uint8_t *buffer, size_t *length) {
  size_t offset = 0;
  uint8_t source[SOURCE_STATE_CAPACITY];
  size_t source_length;
  if (!source_snapshot_serialize(
        &s->source,
        source,
        sizeof(source),
        &source_length
      ))
    return false;
#define PUT(value) \
  do { \
    if (!source_write_unsigned( \
          buffer, \
          TREE_SITTER_SERIALIZATION_BUFFER_SIZE, \
          &offset, \
          (value) \
        )) \
      return false; \
  } while (0)
  PUT(source_length);
  if (source_length > TREE_SITTER_SERIALIZATION_BUFFER_SIZE - offset)
    return false;
  memcpy(buffer + offset, source, source_length);
  offset += source_length;
  PUT(s->count + s->suspended);
  PUT(
    8 * s->suspended +
    4 * (s->control_count != 0) +
    2 * (s->backquote_word_remaining != 0) +
    s->resuming
  );
  if (s->backquote_word_remaining) PUT(s->backquote_word_remaining);
  if (s->control_count) {
    PUT(s->control_count);
    for (size_t i = 0; i < s->control_count; i++) {
      PUT(s->control_tails[i].opener);
      PUT(s->control_tails[i].owner);
      PUT(s->control_tails[i].remaining);
    }
  }
  for (size_t i = 0; i < s->count + s->suspended; ++i) {
    const struct Context *context = &s->contexts[i];
#define PUT_CONTEXT(name, type, limit) PUT(context->name);
    CONTEXT_FIELDS(PUT_CONTEXT)
#undef PUT_CONTEXT
    PUT(
      context->initial |
      (context->end_pending << 1) |
      (context->paired_brace_separator << 2) |
      (context->unclosed_subscript << 3)
    );
    if (context->opener == SUBSCRIPT_OPEN) {
      PUT(context->subscript_flags);
      PUT(context->subscript_form);
    }
    if (serializes_brackets(context->opener)) PUT(context->brackets);
    if (context->opener == REGEX_BEGIN) PUT(context->closed_groups);
    if (context->opener == PARAMETER_FLAGS_OPEN) PUT(context->flag_name);
    if (serializes_delimiter_kind(context->opener))
      PUT(context->delimiter_kind);
    if (context->opener == PARAMETER_OPEN) {
      PUT(context->source_depth);
      PUT(context->source_tail);
      PUT(context->extended_pattern);
      PUT(context->operand);
    }
  }
  PUT(s->parameter_count);
  for (size_t i = 0; i < s->parameter_count; ++i) {
    const struct ParameterSourceFrame *frame = &s->parameter_frames[i];
#define PUT_FRAME(name, type, limit) PUT(frame->name);
    PARAMETER_FRAME_FIELDS(PUT_FRAME)
#undef PUT_FRAME
  }
#define PUT_SCANNER(name, type, limit) PUT(s->name);
  SCANNER_FIELDS(PUT_SCANNER)
#undef PUT_SCANNER
  PUT(s->document_count);
  for (size_t i = 0; i < s->document_count; ++i) {
    const struct Document *d = &s->documents[i];
    PUT(d->length);
    PUT(d->depth);
    PUT(d->delimiter_remaining);
    PUT(
      d->quoted |
      (d->strip_tabs << 1) |
      (d->active << 2) |
      (d->finished << 3) |
      (d->found << 4) |
      (d->ending << 5) |
      (d->declaring << 6) |
      (d->end_line << 7)
    );
    for (size_t j = 0; j < d->length; ++j) PUT((uint32_t)d->delimiter[j]);
  }
#undef PUT
  *length = offset;
  return true;
}

static bool decode(struct Scanner *s, const uint8_t *buffer, size_t length) {
  size_t offset = 0;
#define GET(target, type, limit) \
  do { \
    uint64_t value; \
    if ( \
      !source_read_unsigned(buffer, length, &offset, &value) || \
      value > (limit) \
    ) \
      return false; \
    (target) = (type)value; \
  } while (0)
#define GET_SIZE(target) GET(target, size_t, SIZE_MAX)
  size_t source_length;
  GET_SIZE(source_length);
  if (
    source_length > length - offset ||
    !source_snapshot_deserialize(&s->source, buffer + offset, source_length)
  )
    return false;
  offset += source_length;
  size_t count;
  GET_SIZE(count);
  size_t suspension;
  GET_SIZE(suspension);
  s->suspended = suspension / 8;
  s->resuming = suspension % 2;
  if (suspension & 2) GET_SIZE(s->backquote_word_remaining);
  if (suspension & 4) {
    GET_SIZE(s->control_count);
    if (!s->control_count || s->control_count > (length - offset) / 3)
      return false;
    s->control_tails = ts_calloc(s->control_count, sizeof(*s->control_tails));
    if (!s->control_tails) return false;
    s->control_capacity = s->control_count;
    for (size_t i = 0; i < s->control_count; ++i) {
      struct ControlTail *tail = &s->control_tails[i];
      GET(tail->opener, enum Token, TOKEN_COUNT - 1);
      GET_SIZE(tail->owner);
      GET_SIZE(tail->remaining);
      if (
        tail->owner > count ||
        !tail->remaining ||
        !(quote_context(tail->opener) ||
          tail->opener == PARAMETER_OPEN ||
          tail->opener == COMMAND_OPEN ||
          tail->opener == ARITHMETIC_OPEN ||
          tail->opener == MODIFIER_BEGIN)
      )
        return false;
    }
  }
  if ((s->suspended && s->suspended >= count) || (s->resuming && !s->suspended))
    return false;
  if (count > (length - offset) / CONTEXT_FIELD_COUNT) return false;
  if (count) {
    s->contexts = ts_calloc(count, sizeof(*s->contexts));
    if (!s->contexts) return false;
    s->capacity = count;
    s->count = count - s->suspended;
  }
  for (size_t i = 0; i < count; ++i) {
    struct Context *context = &s->contexts[i];
#define GET_CONTEXT(name, type, limit) GET(context->name, type, limit);
    CONTEXT_FIELDS(GET_CONTEXT)
#undef GET_CONTEXT
    unsigned flags;
    GET(flags, unsigned, 15);
    context->initial = flags & 1;
    context->end_pending = flags & 2;
    context->paired_brace_separator = flags & 4;
    context->unclosed_subscript = flags & 8;
    if (context->unclosed_subscript && context->opener != DOCUMENT_BEGIN)
      return false;
    if (
      context->end_pending &&
      context->opener != BRACE_EXPANSION_OPEN &&
      context->opener != PATTERN_BRACKET_OPEN &&
      context->opener != SUBSCRIPT_PAREN_OPEN &&
      !arithmetic_group_context(context->opener) &&
      !parenthesized_pattern_context(context->opener)
    )
      return false;
    if (
      context->paired_brace_separator &&
      ((context->opener != UNBRACED_MODIFIER_BEGIN &&
         context->opener != FLAG_ARGUMENT_OPEN) ||
        context->delimiter != '}')
    )
      return false;
    if (context->opener == SUBSCRIPT_OPEN) {
      GET(
        context->subscript_flags,
        unsigned,
        SUBSCRIPT_MATCH | SUBSCRIPT_LITERAL_MATCH
      );
      GET(context->subscript_form, enum SubscriptForm, PROCESS_ID_SUBSCRIPT);
    }
    if (serializes_brackets(context->opener)) GET_SIZE(context->brackets);
    if (context->opener == REGEX_BEGIN) GET_SIZE(context->closed_groups);
    if (context->opener == PARAMETER_FLAGS_OPEN)
      GET(context->flag_name, int32_t, INT32_MAX);
    if (serializes_delimiter_kind(context->opener))
      GET(
        context->delimiter_kind,
        enum ParameterCharacter,
        PARAMETER_QUOTED_DOLLAR
      );
    if (context->opener == PARAMETER_OPEN) {
      GET_SIZE(context->source_depth);
      GET(context->source_tail, bool, 1);
      GET(context->extended_pattern, bool, 1);
      GET(
        context->operand,
        enum ParameterOperand,
        PARAMETER_UNCLOSED_ARRAY_SUBSTITUTION
      );
    }
    if (
      (i >= s->count &&
        modifier_resume_token(context->opener) == TOKEN_COUNT) ||
      context->stages == 0 ||
      context->stages > s->source.stage_count
    )
      return false;
  }
  GET_SIZE(s->parameter_count);
  if (s->parameter_count > (length - offset) / PARAMETER_FRAME_FIELD_COUNT)
    return false;
  for (size_t i = 0; i < count; ++i)
    if (s->contexts[i].source_depth > s->parameter_count + 1) return false;
  if (s->parameter_count) {
    s->parameter_frames =
      ts_calloc(s->parameter_count, sizeof(*s->parameter_frames));
    if (!s->parameter_frames) return false;
    s->parameter_capacity = s->parameter_count;
  }
  for (size_t i = 0; i < s->parameter_count; ++i) {
    struct ParameterSourceFrame *frame = &s->parameter_frames[i];
#define GET_FRAME(name, type, limit) GET(frame->name, type, limit);
    PARAMETER_FRAME_FIELDS(GET_FRAME)
#undef GET_FRAME
    if (frame->context > count + 1) return false;
  }
#define GET_SCANNER(name, type, limit) GET(s->name, type, limit);
  SCANNER_FIELDS(GET_SCANNER)
#undef GET_SCANNER
  GET_SIZE(s->document_count);
  if (s->document_count > (length - offset) / 4) {
    s->document_count = 0;
    return false;
  }
  if (s->document_count) {
    s->documents = ts_calloc(s->document_count, sizeof(*s->documents));
    if (!s->documents) {
      s->document_count = 0;
      return false;
    }
    s->document_capacity = s->document_count;
  }
  for (size_t i = 0; i < s->document_count; ++i) {
    struct Document *d = &s->documents[i];
    unsigned flags;
    GET_SIZE(d->length);
    GET_SIZE(d->depth);
    GET_SIZE(d->delimiter_remaining);
    GET(flags, unsigned, UINT8_MAX);
    if (d->length > length - offset) return false;
    d->quoted = flags & 1;
    d->strip_tabs = flags & 2;
    d->active = flags & 4;
    d->finished = flags & 8;
    d->found = flags & 16;
    d->ending = flags & 32;
    d->declaring = flags & 64;
    d->end_line = flags & 128;
    if (d->length) {
      d->delimiter = ts_calloc(d->length, sizeof(*d->delimiter));
      if (!d->delimiter) return false;
    }
    for (size_t j = 0; j < d->length; ++j)
      GET(d->delimiter[j], uint8_t, UINT8_MAX);
  }
#undef GET_SIZE
#undef GET
  return offset == length;
}

static enum Token source_character(int32_t c) {
  switch (c) {
    case '\'':
      return CHARACTER_SINGLE_QUOTE;
    case '"':
      return CHARACTER_DOUBLE_QUOTE;
    case '$':
      return CHARACTER_DOLLAR;
    case '(':
      return CHARACTER_LEFT_PAREN;
    case ')':
      return CHARACTER_RIGHT_PAREN;
    case '`':
      return CHARACTER_BACKQUOTE;
    case '<':
      return CHARACTER_LESS;
    case '>':
      return CHARACTER_GREATER;
    case '=':
      return CHARACTER_EQUALS;
    case ';':
      return CHARACTER_SEMICOLON;
    case '&':
      return CHARACTER_AMPERSAND;
    case '|':
      return CHARACTER_PIPE;
    case '!':
      return CHARACTER_BANG;
    case '{':
      return CHARACTER_LEFT_BRACE;
    case '}':
      return CHARACTER_RIGHT_BRACE;
    case '[':
      return CHARACTER_LEFT_BRACKET;
    case ']':
      return CHARACTER_RIGHT_BRACKET;
    case '*':
      return CHARACTER_STAR;
    case '+':
      return CHARACTER_PLUS;
    case '?':
      return CHARACTER_QUESTION;
    case '^':
      return CHARACTER_CARET;
    case ',':
      return CHARACTER_COMMA;
    case '.':
      return CHARACTER_DOT;
    case ':':
      return CHARACTER_COLON;
    case '-':
      return CHARACTER_HYPHEN;
    default:
      return TOKEN_COUNT;
  }
}

static enum Token base_part(int32_t c) {
  switch (c) {
    case '[':
      return BASE_OPEN;
    case ']':
      return BASE_CLOSE;
    case '#':
      return BASE_HASH;
    case '_':
      return BASE_SEPARATOR;
    case '.':
      return NUMBER_POINT;
    default:
      return ARITHMETIC_BASE_PIECE;
  }
}

static bool emit(struct Scanner *s, TSLexer *lexer, const bool *valid) {
  struct SourceCursor cursor;
  if (!source_cursor_resume(&cursor, &s->source, NULL, NULL)) return false;
  size_t consumed = 0;
  bool bracket = s->emission == ARITHMETIC_OUTPUT_BASE ||
    s->emission == BRACKET_BASE ||
    s->emission == BARE_BRACKET_BASE;
  bool number = s->emission == ARITHMETIC_NUMBER ||
    s->emission == SIGNIFICAND ||
    s->emission == NUMBER_DIGITS ||
    s->emission == EXPONENT_DIGITS;
  bool character = s->emission == ARITHMETIC_CHARACTER ||
    s->emission == ARITHMETIC_CHARACTER_OPERATOR;
  enum Token token = s->physical ? PREFIX
    : bracket || number          ? base_part(lexer->lookahead)
    : s->character && !character ? EXPANSION_MARKER
    : character && s->character  ? CHARACTER_PREFIX_PIECE
    : s->prefix_remaining && s->emission == COMMENT_TEXT ? COMMENT_MARKER
    : s->prefix_remaining &&
      !character &&
      s->emission != DOLLAR_SINGLE_QUOTE_ESCAPE
    ? PATTERN_CLASS_FIRST
    : s->prefix_remaining &&
      (lexer->lookahead == '\\' || (character && lexer->lookahead == '^'))
    ? ESCAPE_INTRODUCER_START
    : s->prefix_remaining                ? ESCAPE_INTRODUCER_PIECE
    : s->emission == LAYOUT              ? LAYOUT_PIECE
    : s->emission == REMOVED_SOURCE      ? REMOVED_SOURCE
    : s->emission == UNRECOGNIZED_SOURCE ? UNRECOGNIZED_SOURCE
                                         : PIECE;
  if (s->removed_newline) {
    token = REMOVED_NEWLINE;
    if (lexer->lookahead != '\n') {
      source_cursor_clear(&cursor);
      return false;
    }
    source_feed(&cursor, '\n');
    lexer->advance(lexer, false);
    consumed = 1;
    s->removed_newline = false;
  } else {
    while (consumed < s->remaining && !lexer->eof(lexer)) {
      if (
        consumed &&
        (lexer->lookahead == '\\' ||
          (bracket &&
            (token != ARITHMETIC_BASE_PIECE || !digit(lexer->lookahead))) ||
          (number &&
            (token != ARITHMETIC_BASE_PIECE ||
              base_part(lexer->lookahead) != token)) ||
          (token == EXPANSION_MARKER && consumed == s->character) ||
          (character &&
            (consumed == s->character ||
              (s->prefix_remaining && lexer->lookahead == '^'))) ||
          consumed == s->prefix_remaining ||
          (s->physical && consumed == s->character))
      )
        break;
      int32_t c = take_scalar(lexer);
      if (!source_feed(&cursor, c)) {
        source_cursor_clear(&cursor);
        return false;
      }
      consumed++;
      lexer->mark_end(lexer);
      if (s->physical && consumed - 1 == s->character) {
        token = source_character(c);
        break;
      }
      if (c == '\\') {
        if (lexer->lookahead == '\n' && consumed < s->remaining) {
          source_feed(&cursor, '\n');
          for (size_t i = 0; i < cursor.removal_count; ++i) {
            if (
              cursor.removals[i].kind == SOURCE_REMOVED_CONTINUATION &&
              cursor.removals[i].slash == (int64_t)consumed - 1
            ) {
              token = LINE_CONTINUATION;
              s->removed_newline = true;
              break;
            }
          }
        }
        break;
      }
    }
  }
  bool success = consumed > 0 &&
    token < TOKEN_COUNT &&
    valid[token] &&
    source_snapshot_at(&cursor, consumed, &s->source);
  source_cursor_clear(&cursor);
  if (!success) return false;
  lexer->mark_end(lexer);
  for (size_t i = 0; i < s->document_count; ++i) {
    struct Document *d = &s->documents[i];
    if (d->declaring) {
      if (consumed > d->delimiter_remaining) return false;
      d->delimiter_remaining -= consumed;
    }
  }
  s->remaining -= consumed;
  if (s->prefix_remaining) s->prefix_remaining -= consumed;
  if (s->control_count) {
    size_t kept = 0;
    for (size_t i = 0; i < s->control_count; ++i) {
      struct ControlTail tail = s->control_tails[i];
      if (tail.remaining <= consumed) continue;
      tail.remaining -= consumed;
      s->control_tails[kept++] = tail;
    }
    s->control_count = kept;
  }
  s->backquote_word_remaining = s->backquote_word_remaining > consumed
    ? s->backquote_word_remaining - consumed
    : 0;
  s->character = s->character > consumed ? s->character - consumed : 0;
  if (s->remaining == 0 && !commit(s, s->emission)) return false;
  lexer->result_symbol = token;
  return true;
}

static void skip_horizontal(struct LogicalLexer *in) {
  while (horizontal(current(in))) advance(in);
}

enum { LOOKAHEAD_EXTENSION = 16 };
static void extend_lookahead(struct LogicalLexer *in) {
  struct LogicalPosition saved = logical_position(in);
  skip_horizontal(in);
  for (
    size_t i = 0; i < LOOKAHEAD_EXTENSION && in->result == SOURCE_CHARACTER; ++i
  )
    advance(in);
  logical_restore_position(in, &saved);
}
static void skip_name(struct LogicalLexer *in) {
  while (name_character(current(in))) advance(in);
}
static void skip_digits(struct LogicalLexer *in) {
  while (digit(current(in))) advance(in);
}
static void skip_number_digits(struct LogicalLexer *in) {
  while (digit(current(in)) || current(in) == '_') advance(in);
}
static void skip_numeric_range(struct LogicalLexer *in) {
  do {
    advance(in);
  } while (in->result == SOURCE_CHARACTER && current(in) != '>');
  advance(in);
}
static void skip_line(struct LogicalLexer *in) {
  while (logical_inside(in) && current(in) != '\n') advance(in);
}

static bool read_comment(struct LogicalLexer *in) {
  size_t index = in->cursor.stage_count - 1;
  struct SourceStage original = in->cursor.stages[index], raw = original;
  raw.disabled = true;
  if (!logical_replace_view(in, index, &raw, 1)) return false;
  skip_line(in);
  return logical_replace_view(in, index, &original, 1);
}

static enum Token comment_kind(struct LogicalLexer *in) {
  struct LogicalLexer ahead;
  if (!logical_fork(&ahead, in, in->consumed, in->cursor.stage_count, NULL, 0))
    return TOKEN_COUNT;
  enum Token token = TOKEN_COUNT;
  if (read_comment(&ahead))
    token = current(&ahead) == '\n' ? COMMENT_TEXT : TRAILING_COMMENT_TEXT;
  logical_clear(&ahead);
  return token;
}

static bool dollar_group(int32_t next) {
  return next == '(' || next == '[' || next == '{';
}
static bool double_quote_escape(int32_t next) {
  return next == '$' || next == '`' || next == '\\' || next == '"';
}
static bool literal_backslash(enum SourceQuoting quoting, int32_t next) {
  return quoting == SOURCE_PARAMETER_IMPLICIT && next == '"';
}
static bool dollar_quote_start(struct LogicalLexer *in) {
  return current(in) == '$' && logical_peek(in) == '\'';
}
static bool arithmetic_escape(int32_t closer, int32_t c) {
  return in_set(c, "$`\\") ||
    (closer && c == closer) ||
    (closer == ']' && in_set(c, "()[{}"));
}

static int32_t arithmetic_closer(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    enum Token opener = s->contexts[i - 1].opener;
    if (opener == ARITHMETIC_SQUARE_OPEN) return ']';
    if (opener == ARITHMETIC_BEGIN) return ')';
    if (opener == DOCUMENT_BEGIN) break;
  }
  return 0;
}

static bool quoted_escape(
  const struct Scanner *s,
  enum SourceQuoting quoting,
  struct LogicalLexer *in
) {
  if (current(in) != '\\') return false;
  int32_t next = logical_peek(in);
  switch (quoting) {
    case SOURCE_UNQUOTED:
      return false;
    case SOURCE_DOUBLE_QUOTED:
      return double_quote_escape(next);
    case SOURCE_PARAMETER_QUOTED:
      return double_quote_escape(next) || next == '}';
    case SOURCE_PARAMETER_IMPLICIT:
      return next == '}' || arithmetic_escape(arithmetic_closer(s), next);
    case SOURCE_ARITHMETIC:
    case SOURCE_HERE_DOCUMENT:
      return arithmetic_escape(arithmetic_closer(s), next);
  }
  return false;
}

static bool quoted_pair(
  const struct Scanner *s,
  enum SourceQuoting quoting,
  struct LogicalLexer *in
) {
  return quoted_escape(s, quoting, in) && logical_peek(in) != '\\';
}
static bool
parameter_length_target(int32_t c, const struct Scanner *modifiers) {
  return (name_character(c) || in_set(c, "?$*-@")) &&
    !modifier_separator(modifiers, c);
}

static bool read_process_id_prefix(
  struct LogicalLexer *in,
  const struct Scanner *modifiers,
  bool *prefixed
) {
  if (current(in) != '$') return false;
  struct LogicalPosition start = logical_position(in);
  advance(in);
  size_t name = in->consumed;
  while (
    in_set(current(in), "^=~") && !modifier_separator(modifiers, current(in))
  )
    advance(in);
  if (current(in) == '#' && !modifier_separator(modifiers, '#')) advance(in);
  if (current(in) == '$' && !modifier_separator(modifiers, '$')) {
    if (prefixed) *prefixed = in->consumed != name;
    return true;
  }
  logical_restore_position(in, &start);
  return false;
}

static bool expansion_start_before_separator(
  struct LogicalLexer *in,
  const struct Scanner *modifiers
) {
  if (current(in) != '$') return false;
  int32_t next = logical_peek(in);
  if (modifier_separator(modifiers, next)) return false;
  if (prefix_operator_character(next)) {
    struct LogicalPosition saved = logical_position(in);
    advance(in);
    while (
      in_set(current(in), "^=~") && !modifier_separator(modifiers, current(in))
    )
      advance(in);
    bool result = true;
    if (current(in) == '+' && !modifier_separator(modifiers, '+')) {
      advance(in);
      result = name_character(current(in)) &&
        !modifier_separator(modifiers, current(in));
    }
    logical_restore_position(in, &saved);
    return result;
  }
  return next == '\'' ||
    dollar_group(next) ||
    name_character(next) ||
    special_parameter_character(next);
}
static bool expansion_start(struct LogicalLexer *in) {
  return expansion_start_before_separator(in, NULL);
}
static bool
quoted_expansion_start(struct LogicalLexer *in, enum SourceQuoting quoting) {
  return expansion_start(in) && (!quoting || !dollar_quote_start(in));
}
static bool quoted_part_start(int32_t c) {
  return c == '\\' || c == '\'' || c == '"' || c == '`';
}
static bool nested_source_start(struct LogicalLexer *in) {
  int32_t c = current(in);
  return c == '\'' ||
    c == '"' ||
    c == '`' ||
    (c == '$' && (dollar_group(logical_peek(in)) || logical_peek(in) == '\''));
}
enum ProbeKind {
  PROBE_ARITHMETIC,
  PROBE_SUBSCRIPT,
  PROBE_ASSIGNMENT_TARGET,
  PROBE_ARRAY_KEY,
};

static size_t subscript_boundary(
  struct LogicalLexer *in,
  enum ProbeKind purpose,
  bool word_boundary,
  enum SourceQuoting quoting,
  const struct Scanner *owner,
  size_t *word_parentheses
);

static bool
assignment_start(struct LogicalLexer *in, bool element, size_t *value_start) {
  struct LogicalPosition start = logical_position(in);
  bool positional = digit(current(in));
  if (element) {
    if (current(in) != '[') return false;
  } else if (positional) skip_digits(in);
  else if (name_start(current(in))) skip_name(in);
  else if (!in_set(current(in), "+[")) return false;
  bool result = true;
  if (!positional && current(in) == '[') {
    size_t end = subscript_boundary(
      in,
      element ? PROBE_ARRAY_KEY : PROBE_ASSIGNMENT_TARGET,
      true,
      SOURCE_UNQUOTED,
      NULL,
      NULL
    );
    result = end != 0;
    advance_to(in, end);
  }
  if (current(in) == '+') advance(in);
  result = result && current(in) == '=';
  if (result && value_start) {
    advance(in);
    *value_start = in->consumed;
  }
  logical_restore_position(in, &start);
  return result;
}

static bool arithmetic_context(enum Token token) {
  return token == ARITHMETIC_BEGIN ||
    token == ARITHMETIC_SQUARE_OPEN ||
    token == ARITHMETIC_GROUP_OPEN ||
    token == ARITHMETIC_FUNCTION_OPEN;
}

static struct Context *arithmetic_owner(struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    struct Context *context = &s->contexts[i - 1];
    if (!arithmetic_context(context->opener)) break;
    if (
      context->opener == ARITHMETIC_BEGIN ||
      context->opener == ARITHMETIC_SQUARE_OPEN
    )
      return context;
  }
  return NULL;
}

// The header of an arithmetic `for` that still expects a separator. Zsh does
// not split the header inside brackets, escaped ones included.
static struct Context *separated_header(struct Scanner *s) {
  struct Context *owner = arithmetic_owner(s);
  return owner && owner->delimiter == ';' ? owner : NULL;
}

static void count_brackets(struct Context *owner, int32_t c) {
  if (!owner) return;
  if (c == '[') owner->brackets++;
  else if (c == ']' && owner->brackets) owner->brackets--;
}

// The `$[` source that counts the brackets an unbraced modifier writes in it.
static struct Context *
modifier_square(struct Scanner *s, const struct Context *modifier) {
  if (
    modifier->opener != UNBRACED_MODIFIER_BEGIN ||
    modifier->quoting != SOURCE_ARITHMETIC
  )
    return NULL;
  for (size_t i = (size_t)(modifier - s->contexts); i > 0; --i) {
    struct Context *context = &s->contexts[i - 1];
    if (context->opener == ARITHMETIC_SQUARE_OPEN) return context;
    if (!arithmetic_group_context(context->opener)) break;
  }
  return NULL;
}

static bool arithmetic_opening(int32_t c) {
  return c == '(' || c == '[';
}

static bool read_nested_boundary(
  struct LogicalLexer *in,
  bool arithmetic,
  bool *incomplete
);

enum ArithmeticBoundary { ARITHMETIC_PAIR, FOR_HEADER_PAIR, FOR_FIELD_GROUP };

static bool arithmetic_candidate(
  struct LogicalLexer *in,
  enum ArithmeticBoundary boundary,
  size_t *end
);

static bool lookahead_exhausted(struct NativeInput *native) {
  if (native->lookahead_depth < (SOURCE_STATE_CAPACITY - 2) / 2) return false;
  native->depth_exhausted = true;
  return true;
}

static bool
lookahead_fork(struct LogicalLexer *in, struct LogicalLexer *ahead) {
  if (lookahead_exhausted(in->native)) return false;
  if (!logical_fork(ahead, in, in->consumed, in->cursor.stage_count, NULL, 0))
    return false;
  in->native->lookahead_depth++;
  return true;
}

static void
lookahead_release(struct LogicalLexer *in, struct LogicalLexer *ahead) {
  logical_clear(ahead);
  in->native->lookahead_depth--;
}

static bool arithmetic_start(struct LogicalLexer *in, size_t *end) {
  if (end) *end = 0;
  if (current(in) != '(' || logical_peek(in) != '(') return false;
  struct NativeInput *native = in->native;
  size_t position = logical_raw_position(in);
  const struct ProbeMemo *memo =
    probe_memo_find(native, position, PROBE_ARITHMETIC, in);
  if (memo) {
    if (end) *end = memo->end;
    return memo->result;
  }
  bool exhausted = native->depth_exhausted;
  native->depth_exhausted = false;
  size_t found = 0;
  bool result = arithmetic_candidate(in, ARITHMETIC_PAIR, &found);
  if (!native->depth_exhausted)
    probe_memo_store(native, position, PROBE_ARITHMETIC, in, found, result);
  native->depth_exhausted |= exhausted;
  if (end) *end = found;
  return result;
}

static bool arithmetic_candidate(
  struct LogicalLexer *in,
  enum ArithmeticBoundary boundary,
  size_t *end
) {
  struct LogicalPosition saved = logical_position(in);
  size_t nesting = 0, brackets = 0;
  unsigned separators = boundary == FOR_HEADER_PAIR ? 2 : 0;
  bool group = boundary == FOR_FIELD_GROUP;
  bool escaped_close = false;
  bool result = false;
  do {
    int32_t c = current(in);
    bool prefixed = false;
    if (
      c == '$' &&
      read_process_id_prefix(in, NULL, &prefixed) &&
      (!prefixed || logical_peek(in) == '$')
    ) {
      advance(in);
      if (prefixed) advance(in);
      continue;
    }
    if (c == '`' || (c == '$' && dollar_group(logical_peek(in)))) {
      bool incomplete;
      if (!read_nested_boundary(in, true, &incomplete)) {
        result = c == '$' && incomplete;
        break;
      }
      continue;
    }
    advance(in);
    if (c == '\\' && logical_inside(in)) {
      if (current(in) == ')') {
        if (separators) continue;
        escaped_close = true;
      }
      if (!arithmetic_opening(current(in)) && current(in) != ']') advance(in);
    } else if (c == ';' && !brackets) {
      if (group && escaped_close) break;
      if (separators && nesting == 2) --separators;
    } else if (c == '[') brackets++;
    else if (c == ']') {
      if (!brackets) break;
      brackets--;
    } else if (c == '(') nesting++;
    else if (c == ')') {
      if (--nesting == 1 && !group && current(in) != ')') break;
      if (nesting == 0) {
        result = group || brackets == 0;
        if (result && end) *end = in->consumed;
        break;
      }
    }
  } while (logical_inside(in));
  logical_restore_position(in, &saved);
  return result || (group && !escaped_close);
}

static bool arithmetic_for_start(struct LogicalLexer *in, size_t *end) {
  return arithmetic_start(in, end) ||
    (current(in) == '(' &&
      logical_peek(in) == '(' &&
      arithmetic_candidate(in, FOR_HEADER_PAIR, end));
}

static bool arithmetic_group_start(struct LogicalLexer *in, const bool *valid) {
  return !valid[SEMICOLON] || arithmetic_candidate(in, FOR_FIELD_GROUP, NULL);
}

static bool matches(struct LogicalLexer *in, const char *text) {
  struct LogicalPosition saved = logical_position(in);
  for (size_t i = 0; text[i]; ++i) {
    if (current(in) != text[i]) {
      logical_restore_position(in, &saved);
      return false;
    }
    advance(in);
  }
  return true;
}

static bool fork_before_continuations(
  struct LogicalLexer *in,
  size_t position,
  struct LogicalLexer *source
) {
  struct SourceStage stage = in->cursor.stages[in->cursor.stage_count - 1];
  stage.disabled = true;
  return logical_fork(
    source,
    in,
    position,
    in->cursor.stage_count - 1,
    &stage,
    1
  );
}

// Whether the current source removes a line continuation before the character.
static bool continued(struct LogicalLexer *in) {
  size_t position = logical_raw_position(in);
  if (in->consumed == position) return false;
  struct LogicalLexer source;
  if (!fork_before_continuations(in, in->consumed, &source)) return true;
  bool removed = logical_raw_position(&source) < position;
  logical_clear(&source);
  return removed;
}

static int32_t adjacent(struct LogicalLexer *in) {
  return continued(in) ? SOURCE_END_BOUNDARY : current(in);
}

static int32_t peek_before_continuations(struct LogicalLexer *in) {
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  int32_t next = adjacent(in);
  logical_restore_position(in, &saved);
  return next;
}

static bool numeric_range_start(struct LogicalLexer *in) {
  struct LogicalPosition saved = logical_position(in);
  if (current(in) != '<') return false;
  advance(in);
  while (digit(adjacent(in))) advance(in);
  bool found = adjacent(in) == '-';
  if (found) {
    advance(in);
    while (digit(adjacent(in))) advance(in);
    found = adjacent(in) == '>';
  }
  logical_restore_position(in, &saved);
  return found;
}

static bool empty_parentheses(struct LogicalLexer *in) {
  return current(in) == '(' && peek_before_continuations(in) == ')';
}

static bool redirection_angle(struct LogicalLexer *in) {
  int32_t c = current(in);
  return (c == '<' || c == '>') &&
    !process_prefix(in, false) &&
    !numeric_range_start(in);
}

static bool descriptor_end(struct LogicalLexer *in) {
  return redirection_angle(in) ||
    (current(in) == '&' && logical_peek(in) == '>');
}

static bool command_word_end(struct LogicalLexer *in) {
  int32_t c = current(in);
  if (c == '<' || c == '>') return redirection_angle(in);
  return word_boundary(in, WORD_BEGIN) && (c != '(' || empty_parentheses(in));
}

static bool function_brace_start(struct LogicalLexer *in) {
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool result = current(in) != '}' && command_word_end(in);
  logical_restore_position(in, &saved);
  return result;
}

static bool opens_command_word(struct LogicalLexer *in, size_t length) {
  struct LogicalPosition saved = logical_position(in);
  for (size_t i = 0; i < length; ++i) advance(in);
  bool result = command_word_end(in);
  logical_restore_position(in, &saved);
  return result;
}

static bool condition_open_start(struct LogicalLexer *in) {
  return current(in) == '[' &&
    logical_peek(in) == '[' &&
    opens_command_word(in, 2);
}

static bool case_terminator(enum Token token) {
  return token == CASE_BREAK ||
    token == CASE_FALLTHROUGH ||
    token == CASE_CONTINUE;
}

static bool async_separator_start(struct LogicalLexer *in) {
  return current(in) == '&' && !in_set(logical_peek(in), "&>");
}
static bool case_terminator_start(struct LogicalLexer *in) {
  return current(in) == ';' && in_set(peek_before_continuations(in), ";&|");
}

static enum Token read_control_operator(struct LogicalLexer *in) {
  int32_t c = current(in);
  if (!in_set(c, ";&|\n")) return TOKEN_COUNT;
  int32_t next = c == ';' ? peek_before_continuations(in) : logical_peek(in);
  if (c == '&' && next == '>') return TOKEN_COUNT;
  advance(in);
  enum Token token = c == ';' ? SEMICOLON
    : c == '&'                ? AMPERSAND
    : c == '|'                ? PIPE
                              : NEWLINE;
  if (c == ';') {
    if (next == ';') token = CASE_BREAK;
    else if (next == '&') token = CASE_FALLTHROUGH;
    else if (next == '|') token = CASE_CONTINUE;
    else return token;
  } else if (c == '&') {
    if (next == '&') token = AND_IF;
    else if (next == '|' || next == '!') token = ASYNC_DISOWN;
    else return token;
  } else if (c == '|') {
    if (next == '|') token = OR_IF;
    else if (next == '&') token = PIPE_ERR;
    else return token;
  } else return token;
  advance(in);
  return token;
}

static bool condition_close_start(struct LogicalLexer *in) {
  if (current(in) != ']' || logical_peek(in) != ']') return false;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  advance(in);
  bool result = command_word_end(in);
  logical_restore_position(in, &saved);
  return result;
}

static size_t regex_depth(const struct Context *context) {
  return context->arguments + context->parentheses;
}

static bool regex_boundary(
  const struct Scanner *s,
  struct LogicalLexer *in,
  const struct Context *context
) {
  int32_t c = current(in);
  if (c == '<' || c == '>')
    return !(context && context->delimiter == '>') &&
      !process_start(s, in) &&
      !numeric_range_start(in);
  if (c == ';' || c == '&') return true;
  if (c == '}') {
    if (!context) return closing_brace_start(in);
    return !context->braces &&
      (regex_depth(context) ? grouped_word_end(in)
                            : word_boundary(in, WORD_BEGIN));
  }
  if ((context && regex_depth(context)) || c == '(') return false;
  return boundary(c);
}

static bool read_condition_word(struct LogicalLexer *in);
static bool read_condition_comparison(struct LogicalLexer *in);

static enum Token
condition_word_operator(struct LogicalLexer *in, bool unary, size_t *length) {
  struct LogicalPosition saved = logical_position(in);
  enum Token token = TOKEN_COUNT;
  if (matches(in, "=~")) token = CONDITION_REGEX_OPERATOR;
  else if (matches(in, "==") || matches(in, "!=") || matches(in, "="))
    token = CONDITION_PATTERN_OPERATOR;
  else if (current(in) == '-') {
    advance(in);
    if (unary && current(in) != '(' && command_word_end(in)) {
      if (length) *length = 1;
      return CONDITION_UNARY_OPERATOR;
    }
    int32_t second = current(in);
    bool nonempty = !command_word_end(in);
    advance(in);
    size_t count = second >= 0 &&
        second < 128 &&
        second != '\\' &&
        second != '\'' &&
        second != '"' &&
        second != '`' &&
        current(in) != '(' &&
        command_word_end(in)
      ? 2
      : 3;
    logical_restore_position(in, &saved);
    if (nonempty && (unary || count > 2) && read_condition_word(in)) {
      token = unary ? CONDITION_UNARY_OPERATOR : CONDITION_BINARY_OPERATOR;
      if (length) *length = count;
    }
  }
  if (token != TOKEN_COUNT && current(in) != '(' && command_word_end(in))
    return token;
  logical_restore_position(in, &saved);
  return TOKEN_COUNT;
}

static bool
skip_pending_documents(const struct Scanner *s, struct LogicalLexer *in);

// The bodies of `*documents` begin at the first newline and clear it.
static bool skip_layout_and_comments(
  struct LogicalLexer *in,
  const struct Scanner **documents
) {
  for (;;) {
    skip_horizontal(in);
    if (current(in) == '\n') {
      advance(in);
      if (documents && *documents) {
        if (!skip_pending_documents(*documents, in)) return false;
        *documents = NULL;
      }
    } else if (current(in) != '#') return true;
    else if (!read_comment(in)) return false;
  }
}

static bool
condition_operand(struct LogicalLexer *in, const struct Scanner **documents) {
  if (!skip_layout_and_comments(in, documents)) return false;
  int32_t c = current(in), next = logical_peek(in);
  return logical_inside(in) &&
    c != ')' &&
    c != ';' &&
    !condition_close_start(in) &&
    !(c == '&' && next == '&') &&
    !(c == '|' && next == '|');
}

static bool
condition_infix(struct LogicalLexer *in, const struct Scanner **documents) {
  bool binary = false, short_second = false;
  size_t words = 1;
  while (words < 4 && condition_operand(in, documents)) {
    if (words == 1) {
      struct LogicalPosition start = logical_position(in);
      binary = read_condition_comparison(in) ||
        condition_word_operator(in, false, NULL) != TOKEN_COUNT;
      if (binary) {
        words++;
        continue;
      }
      size_t length = 0;
      short_second = condition_word_operator(in, true, &length) ==
          CONDITION_UNARY_OPERATOR &&
        length == 2;
      logical_restore_position(in, &start);
    }
    if (!read_condition_word(in)) break;
    words++;
  }
  return words == 3 && (binary || short_second);
}

static bool brace_expansion_start(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool grouped
);

static bool
nested_pattern_source(struct LogicalLexer *in, const struct Context *owner) {
  return nested_source_start(in) ||
    (process_prefix(in, false) && argument_source(owner));
}

static bool read_pattern_bracket_end(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool grouped,
  size_t limit
) {
  size_t parentheses = 0, braces = 0;
  bool in_class = false;
  while (in->consumed < limit && logical_inside(in)) {
    int32_t c = current(in);
    if (nested_pattern_source(in, owner)) {
      if (!read_nested_boundary(in, false, NULL)) break;
      continue;
    }
    if (c == '<' && numeric_range_start(in)) {
      skip_numeric_range(in);
      continue;
    }
    if (in_class ? pattern_class_end(in) : pattern_class_start(in)) {
      advance(in);
      advance(in);
      in_class = !in_class;
      continue;
    }
    if (c == '(') {
      if (
        word_boundary(in, owner ? owner->opener : WORD_BEGIN) &&
        empty_parentheses(in)
      )
        break;
      parentheses++;
    } else if (c == ')') {
      if (!parentheses) break;
      parentheses--;
    } else if (brace_expansion_start(in, owner, grouped || parentheses)) {
      braces++;
    } else if (c == '}' && braces) {
      braces--;
    } else if (word_source_end(in, owner, grouped || parentheses)) break;
    advance(in);
    if (c == '\\' && logical_inside(in)) advance(in);
    else if (c == ']' && !in_class) {
      if (parentheses || braces) break;
      return true;
    }
  }
  return false;
}

static bool read_pattern_bracket(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool grouped
) {
  struct LogicalPosition saved = logical_position(in);
  if (current(in) != '[') return false;
  advance(in);
  if (current(in) == '!' || current(in) == '^') advance(in);
  if (current(in) == ']') advance(in);
  if (read_pattern_bracket_end(in, owner, grouped, SIZE_MAX)) return true;
  logical_restore_position(in, &saved);
  return false;
}

static bool pattern_bracket_start(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool grouped,
  size_t *end
) {
  struct LogicalPosition saved = logical_position(in);
  bool found = read_pattern_bracket(in, owner, grouped);
  if (end) *end = in->consumed;
  logical_restore_position(in, &saved);
  return found;
}

static bool brace_expansion_start(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool grouped
) {
  if (current(in) != '{') return false;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool result = current(in) == '}' ||
    !word_source_end(in, owner, grouped) ||
    !command_word_end(in);
  logical_restore_position(in, &saved);
  return result;
}

static bool read_pattern_parenthesis(
  struct LogicalLexer *in,
  const struct Context *owner,
  bool *alternative
) {
  size_t parentheses = 0;
  if (alternative) *alternative = false;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (c == '[' && read_pattern_bracket(in, owner, true)) continue;
    if (nested_pattern_source(in, owner)) {
      if (!read_nested_boundary(in, false, NULL)) break;
      continue;
    }
    if (c == '<' && numeric_range_start(in)) {
      skip_numeric_range(in);
      continue;
    }
    if (c != '(' && c != ')' && word_source_end(in, owner, true)) return false;
    advance(in);
    if (c == '\\' && logical_inside(in)) advance(in);
    else if (c == '(') {
      if (parentheses && alternative) *alternative = true;
      parentheses++;
    } else if (c == ')' && --parentheses == 0) {
      return true;
    } else if (c == '|' && alternative) *alternative = true;
  }
  return false;
}

static bool
pattern_word_end(struct LogicalLexer *in, const struct Context *owner) {
  if (current(in) == '}')
    return word_boundary(in, owner ? owner->opener : WORD_BEGIN);
  return current(in) != '(' && command_word_end(in);
}

static bool
bare_qualifier_start(struct LogicalLexer *in, const struct Context *owner) {
  struct LogicalPosition saved = logical_position(in);
  bool alternative = false;
  bool found = read_pattern_parenthesis(in, owner, &alternative) &&
    !alternative &&
    pattern_word_end(in, owner);
  logical_restore_position(in, &saved);
  return found;
}

static bool
case_pattern_prefix(struct LogicalLexer *in, const struct Context *owner) {
  struct LogicalPosition saved = logical_position(in);
  bool prefix = true;
  if (read_pattern_parenthesis(in, owner, NULL)) {
    bool separated = horizontal(current(in));
    skip_horizontal(in);
    int32_t c = current(in);
    prefix = c != ')' &&
      c != '|' &&
      (separated || empty_parentheses(in) || pattern_word_end(in, owner));
  }
  logical_restore_position(in, &saved);
  return prefix;
}

static bool
glob_argument_character(enum GlobArgument kind, int32_t c, bool initial) {
  if (kind == GLOB_NAME) return name_character(c);
  if (kind == GLOB_ORDER) return initial && in_set(c, "nLlamcdN");
  if (digit(c)) return true;
  if (kind == GLOB_RANGE) return c == ',';
  if (kind == GLOB_MODE && (c == '?' || (initial && c == '='))) return true;
  if (c == '+' || c == '-') return initial;
  if (!initial) return false;
  if (kind == GLOB_TIME) return in_set(c, "Mwdhms");
  if (kind == GLOB_SIZE) return in_set(c, "kKmMpPgGtT");
  return false;
}

static bool
arithmetic_character_boundary(struct LogicalLexer *in, bool semicolon) {
  int32_t c = current(in);
  return !logical_inside(in) ||
    c == '(' ||
    c == '[' ||
    c == ')' ||
    c == ']' ||
    (semicolon && c == ';') ||
    c == '`' ||
    expansion_start(in);
}

static size_t escape_digit_count(int32_t c) {
  return c == 'u'                        ? 4
    : c == 'U'                           ? 8
    : c == 'x' || (c >= '0' && c <= '7') ? 2
                                         : 0;
}

static int escape_digit_value(int32_t c, bool octal) {
  int value = digit(c)     ? c - '0'
    : c >= 'a' && c <= 'f' ? c - 'a' + 10
    : c >= 'A' && c <= 'F' ? c - 'A' + 10
                           : -1;
  return value < (octal ? 8 : 16) ? value : -1;
}

static bool arithmetic_character(
  struct LogicalLexer *in,
  bool escaped,
  bool semicolon,
  bool shell_boundaries,
  size_t *prefix
) {
  bool control = false;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (
      shell_boundaries &&
      (arithmetic_opening(c) ||
        (!escaped && arithmetic_character_boundary(in, semicolon)))
    )
      return false;
    escaped = false;
    advance(in);
    if (c == '^' && !control) {
      int32_t next = current(in);
      if (
        !logical_inside(in) ||
        (shell_boundaries &&
          (next == ')' || next == ']' || (semicolon && next == ';')))
      )
        return true;
      control = true;
      if (prefix) *prefix = in->consumed;
      continue;
    }
    if (c != '\\' || !logical_inside(in)) return true;
    c = current(in);
    if (shell_boundaries && arithmetic_opening(c)) return false;
    advance(in);
    if (c == 'M' || c == 'C') {
      control |= c == 'C';
      if (current(in) == '-') advance(in);
      if (prefix) *prefix = in->consumed;
      continue;
    }
    bool octal = c >= '0' && c <= '7';
    size_t remaining = escape_digit_count(c);
    if (
      prefix &&
      remaining &&
      (octal || escape_digit_value(current(in), false) >= 0)
    )
      *prefix = in->consumed - (octal ? 1u : 0u);
    while (
      remaining &&
      in->result == SOURCE_CHARACTER &&
      escape_digit_value(current(in), octal) >= 0
    ) {
      advance(in);
      remaining--;
    }
    return true;
  }
  return false;
}

static enum Token read_arithmetic_number(struct LogicalLexer *in) {
  int32_t c = current(in);
  if (c == '0' && in_set(logical_peek(in), "xXbB")) {
    advance(in);
    advance(in);
    return name_character(current(in)) ? BASE_PREFIX : BARE_BASE_PREFIX;
  }
  if (digit(c)) {
    skip_number_digits(in);
    if (current(in) == '#') {
      advance(in);
      return name_character(current(in)) ? BASE_PREFIX : BARE_BASE_PREFIX;
    }
  } else if (c != '.' || !digit(logical_peek(in))) return TOKEN_COUNT;
  if (current(in) == '.') {
    advance(in);
    skip_number_digits(in);
  }
  return in_set(current(in), "eE") ? SIGNIFICAND : ARITHMETIC_NUMBER;
}

static enum Token read_arithmetic_operator(struct LogicalLexer *in);

static enum Token arithmetic_token(
  struct Scanner *s,
  struct LogicalLexer *in,
  const bool *valid,
  const struct Context *context
) {
  struct LogicalPosition start = logical_position(in);
  int32_t c = current(in);
  bool key = key_context(context->opener);
  if (valid[NUMBER_DIGITS] && name_character(c)) {
    skip_name(in);
    return NUMBER_DIGITS;
  }
  if (valid[EXPONENT_MARKER] && in_set(c, "eE")) {
    advance(in);
    if (in_set(current(in), "+-")) return MARKER_BEFORE_SIGN_BEGIN;
    return digit(current(in)) || current(in) == '_' ? MARKER_BEFORE_DIGITS_BEGIN
                                                    : EXPONENT_MARKER;
  }
  if (valid[EXPONENT_SIGN] && in_set(c, "+-")) {
    advance(in);
    return digit(current(in)) || current(in) == '_' ? SIGN_BEFORE_DIGITS_BEGIN
                                                    : EXPONENT_SIGN;
  }
  if (valid[EXPONENT_DIGITS] && (digit(c) || c == '_')) {
    skip_number_digits(in);
    return EXPONENT_DIGITS;
  }
  if (valid[ARITHMETIC_NUMBER]) {
    enum Token number = read_arithmetic_number(in);
    if (number != TOKEN_COUNT && valid[number]) return number;
    logical_restore_position(in, &start);
  }
  if (
    !key &&
    !context->arguments &&
    c == '[' &&
    (logical_peek(in) == '#' || digit(logical_peek(in)))
  ) {
    struct LogicalPosition saved = logical_position(in);
    advance(in);
    bool output = current(in) == '#';
    while (digit(current(in)) || current(in) == '#' || current(in) == '_')
      advance(in);
    enum Token token = output ? ARITHMETIC_OUTPUT_BASE : ARITHMETIC_NUMBER;
    if (current(in) == ']' && valid[token]) {
      advance(in);
      if (!output)
        token = name_character(current(in)) ? BRACKET_BASE : BARE_BRACKET_BASE;
      return token;
    }
    logical_restore_position(in, &saved);
  }
  if (
    valid[ARITHMETIC_NUMBER] &&
    c == '#' &&
    (logical_peek(in) == '#' || logical_peek(in) == '\\')
  ) {
    bool escaped_prefix = logical_peek(in) == '\\';
    advance(in);
    advance(in);
    size_t marker = in->consumed, prefix = marker;
    if (
      arithmetic_character(in, escaped_prefix, valid[SEMICOLON], true, &prefix)
    ) {
      s->character = marker;
      s->prefix_remaining = prefix;
      return ARITHMETIC_CHARACTER;
    }
    if (
      valid[ARITHMETIC_CHARACTER_OPERATOR] &&
      prefix > marker &&
      in->consumed == prefix
    ) {
      s->character = marker;
      s->prefix_remaining = prefix;
      return ARITHMETIC_CHARACTER_OPERATOR;
    }
    if (valid[ARITHMETIC_OPERATOR]) return ARITHMETIC_OPERATOR;
    logical_restore_position(in, &start);
    return TOKEN_COUNT;
  }
  if (
    name_start(c) &&
    (valid[ARITHMETIC_VARIABLE] ||
      valid[ARITHMETIC_FUNCTION_NAME] ||
      valid[ARITHMETIC_ARRAY_NAME])
  ) {
    skip_name(in);
    enum Token token = ARITHMETIC_VARIABLE;
    if (
      current(in) == '(' &&
      valid[ARITHMETIC_FUNCTION_NAME] &&
      arithmetic_group_start(in, valid)
    )
      token = ARITHMETIC_FUNCTION_NAME;
    else if (
      current(in) == '[' &&
      !key &&
      valid[ARITHMETIC_ARRAY_NAME] &&
      (!arithmetic_context(context->opener) ||
        subscript_boundary(
          in,
          PROBE_SUBSCRIPT,
          false,
          SOURCE_ARITHMETIC,
          s,
          NULL
        ))
    )
      token = ARITHMETIC_ARRAY_NAME;
    if (valid[token]) return token;
    logical_restore_position(in, &start);
  }
  enum Token op = read_arithmetic_operator(in);
  if (op != TOKEN_COUNT) {
    if (valid[op]) return op;
    if (valid[ARITHMETIC_OPERATOR]) return ARITHMETIC_OPERATOR;
  }
  logical_restore_position(in, &start);
  return TOKEN_COUNT;
}

static enum Token read_arithmetic_operator(struct LogicalLexer *in) {
  static const struct {
    const char *spelling;
    enum Token token;
  } operators[] = {
    {"<<=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {">>=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"&&=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"||=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"^^=", ARITHMETIC_XOR_ASSIGNMENT_OPERATOR},
    {"**=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"++", ARITHMETIC_UPDATE_OPERATOR},
    {"--", ARITHMETIC_UPDATE_OPERATOR},
    {"<<", ARITHMETIC_SHIFT_OPERATOR},
    {">>", ARITHMETIC_SHIFT_OPERATOR},
    {"**", ARITHMETIC_POWER_OPERATOR},
    {"<=", ARITHMETIC_COMPARISON_OPERATOR},
    {">=", ARITHMETIC_COMPARISON_OPERATOR},
    {"==", ARITHMETIC_EQUALITY_OPERATOR},
    {"!=", ARITHMETIC_EQUALITY_OPERATOR},
    {"&&", ARITHMETIC_LOGICAL_AND_OPERATOR},
    {"||", ARITHMETIC_LOGICAL_OR_OPERATOR},
    {"^^", ARITHMETIC_LOGICAL_OR_OPERATOR},
    {"+=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"-=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"*=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"/=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"%=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"&=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"^=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"|=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {"+", ARITHMETIC_ADDITIVE_OPERATOR},
    {"-", ARITHMETIC_ADDITIVE_OPERATOR},
    {"!", ARITHMETIC_UNARY_OPERATOR},
    {"~", ARITHMETIC_UNARY_OPERATOR},
    {"&", ARITHMETIC_BITWISE_AND_OPERATOR},
    {"^", ARITHMETIC_BITWISE_XOR_OPERATOR},
    {"|", ARITHMETIC_BITWISE_OR_OPERATOR},
    {"*", ARITHMETIC_MULTIPLICATIVE_OPERATOR},
    {"/", ARITHMETIC_MULTIPLICATIVE_OPERATOR},
    {"%", ARITHMETIC_MULTIPLICATIVE_OPERATOR},
    {"<", ARITHMETIC_COMPARISON_OPERATOR},
    {">", ARITHMETIC_COMPARISON_OPERATOR},
    {"?", ARITHMETIC_QUESTION_OPERATOR},
    {":", ARITHMETIC_COLON_OPERATOR},
    {"=", ARITHMETIC_ASSIGNMENT_OPERATOR},
    {",", ARITHMETIC_COMMA_OPERATOR},
    {"#", ARITHMETIC_UNARY_OPERATOR},
  };
  for (size_t i = 0; i < sizeof(operators) / sizeof(*operators); ++i) {
    if (matches(in, operators[i].spelling)) return operators[i].token;
  }
  return TOKEN_COUNT;
}

static bool
count_subscript_delimiter(int32_t c, size_t *brackets, size_t *parentheses) {
  if (c == '[') (*brackets)++;
  else if (c == ']') {
    if (*parentheses && *brackets == 1) return false;
    (*brackets)--;
  } else if (c == '(') (*parentheses)++;
  else if (c == ')') {
    if (!*parentheses) return false;
    (*parentheses)--;
  }
  return true;
}

static bool repeat_group(struct LogicalLexer *in, int32_t opener) {
  int32_t closer = closing_delimiter(opener);
  size_t depth = 0;
  do {
    int32_t c = current(in);
    advance(in);
    if (c == '\\' && logical_inside(in)) advance(in);
    else if (c == opener) depth++;
    else if (c == closer) depth--;
  } while (depth && logical_inside(in));
  return !depth || opener == '[';
}

static unsigned repeat_base(struct LogicalLexer *in, bool separators) {
  unsigned base = 0;
  while (digit(current(in)) || (separators && current(in) == '_')) {
    if (base <= 36 && digit(current(in))) base = base * 10 + current(in) - '0';
    advance(in);
  }
  return base;
}

static bool
repeat_digits(struct LogicalLexer *in, unsigned base, bool separators) {
  if (base == 1 || base > 36) return false;
  if (!base) base = 10;
  while (name_character(current(in))) {
    int32_t c = current(in);
    unsigned value = digit(c) ? c - '0' : (c | 32) - 'a' + 10;
    if (c == '_' ? !separators : value >= base) return false;
    advance(in);
  }
  return true;
}

static bool repeat_number(struct LogicalLexer *in) {
  if (current(in) == '[') {
    advance(in);
    if (!digit(current(in))) return false;
    unsigned base = repeat_base(in, false);
    if (current(in) != ']') return false;
    advance(in);
    return digit(current(in)) && repeat_digits(in, base, false);
  }
  if (current(in) == '0' && in_set(logical_peek(in), "bBxX")) {
    advance(in);
    unsigned base = in_set(current(in), "bB") ? 2 : 16;
    advance(in);
    return repeat_digits(in, base, true);
  }
  if (digit(current(in))) {
    unsigned base = repeat_base(in, true);
    if (current(in) == '#') {
      advance(in);
      return repeat_digits(in, base, true);
    }
  } else if (current(in) != '.' || !digit(logical_peek(in))) return false;
  if (current(in) == '.') {
    advance(in);
    skip_number_digits(in);
  }
  if (in_set(current(in), "eE")) {
    advance(in);
    if (in_set(current(in), "+-")) advance(in);
    while (current(in) == '_') advance(in);
    if (!digit(current(in))) return false;
    skip_number_digits(in);
  }
  return true;
}

enum RepeatOperator {
  REPEAT_GROUP,
  REPEAT_COMMA,
  REPEAT_ASSIGN,
  REPEAT_XOR_ASSIGN,
  REPEAT_CONDITIONAL,
  REPEAT_QUESTION,
  REPEAT_BINARY,
  REPEAT_PREFIX,
  REPEAT_UPDATE
};

static bool reduce_repeat(
  enum RepeatOperator *ops,
  size_t *count,
  enum RepeatOperator minimum,
  bool *reference
) {
  while (*count && ops[*count - 1] >= minimum) {
    enum RepeatOperator op = ops[--*count];
    if (op == REPEAT_QUESTION || (op == REPEAT_UPDATE && !*reference))
      return false;
    *reference = op == REPEAT_ASSIGN;
  }
  return true;
}

static bool repeat_expression(struct LogicalLexer *in) {
  enum RepeatOperator *ops = NULL;
  size_t count = 0, capacity = 0;
  bool operand = true, reference = false, empty = true, valid = true;
  while (valid && logical_inside(in)) {
    int32_t c = current(in);
    if (horizontal(c) || c == '\n' || c == '"') {
      advance(in);
      continue;
    }
    if (c == '[' && logical_peek(in) == '#') {
      advance(in);
      advance(in);
      if (current(in) == '#') advance(in);
      valid = current(in) == '_';
      if (digit(current(in))) {
        unsigned base = repeat_base(in, false);
        valid = base >= 2 && base <= 36;
      }
      if (current(in) == '_') {
        advance(in);
        while (digit(current(in))) advance(in);
      }
      valid = valid && current(in) == ']';
      advance(in);
      continue;
    }
    empty = false;
    enum RepeatOperator op;
    if (c == '(' && operand) {
      op = REPEAT_GROUP;
      advance(in);
    } else if (c == ')' && !operand) {
      valid = reduce_repeat(ops, &count, REPEAT_COMMA, &reference) && count;
      if (valid) count--;
      advance(in);
      continue;
    } else if (operand && (name_start(c) || in_set(c, "#?$"))) {
      reference = name_start(c);
      if (c == '#') {
        advance(in);
        reference = name_character(current(in));
        if (in_set(current(in), "#\\")) {
          advance(in);
          valid = current(in) < 128 &&
            arithmetic_character(in, false, false, false, NULL);
        }
      } else if (!reference) advance(in);
      if (reference) {
        skip_name(in);
        if (current(in) == '(') {
          valid = repeat_group(in, '(');
          reference = false;
        } else if (current(in) == '[') valid = repeat_group(in, '[');
      }
      operand = false;
      continue;
    } else if (operand && (digit(c) || c == '.' || c == '[')) {
      valid = repeat_number(in);
      operand = reference = false;
      continue;
    } else {
      enum Token token = read_arithmetic_operator(in);
      if (operand) {
        if (token == ARITHMETIC_UPDATE_OPERATOR) op = REPEAT_UPDATE;
        else if (
          token == ARITHMETIC_UNARY_OPERATOR ||
          token == ARITHMETIC_ADDITIVE_OPERATOR
        )
          op = REPEAT_PREFIX;
        else break;
      } else if (token == ARITHMETIC_UPDATE_OPERATOR) {
        valid = reference;
        reference = false;
        continue;
      } else {
        if (token == TOKEN_COUNT || token == ARITHMETIC_UNARY_OPERATOR) {
          valid = false;
          break;
        }
        op = token == ARITHMETIC_COMMA_OPERATOR         ? REPEAT_COMMA
          : token == ARITHMETIC_ASSIGNMENT_OPERATOR     ? REPEAT_ASSIGN
          : token == ARITHMETIC_XOR_ASSIGNMENT_OPERATOR ? REPEAT_XOR_ASSIGN
          : token == ARITHMETIC_QUESTION_OPERATOR       ? REPEAT_QUESTION
          : token == ARITHMETIC_COLON_OPERATOR          ? REPEAT_CONDITIONAL
                                                        : REPEAT_BINARY;
        enum RepeatOperator minimum =
          op == REPEAT_ASSIGN || op == REPEAT_XOR_ASSIGN ? REPEAT_CONDITIONAL
          : op == REPEAT_QUESTION || op == REPEAT_CONDITIONAL ? REPEAT_BINARY
                                                              : op;
        valid = reduce_repeat(ops, &count, minimum, &reference);
        if (op == REPEAT_CONDITIONAL) {
          while (count && ops[count - 1] == REPEAT_CONDITIONAL) count--;
          valid = valid && count && ops[count - 1] == REPEAT_QUESTION;
          if (valid) count--;
        } else if (op == REPEAT_ASSIGN) valid = valid && reference;
        operand = true;
      }
    }
    if (!valid) break;
    enum RepeatOperator *next =
      source_grow(ops, &capacity, count + 1, sizeof(*ops));
    if (!next) {
      valid = false;
      break;
    }
    ops = next;
    ops[count++] = op;
  }
  valid = valid &&
    (empty || !operand) &&
    !logical_inside(in) &&
    reduce_repeat(ops, &count, REPEAT_COMMA, &reference) &&
    !count;
  ts_free(ops);
  return valid;
}

static bool has_variable_descriptor(struct LogicalLexer *in) {
  if (current(in) != '{') return false;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool result = name_start(current(in));
  skip_name(in);
  result = result && current(in) == '}';
  if (result) {
    advance(in);
    skip_horizontal(in);
    result = descriptor_end(in);
  }
  logical_restore_position(in, &saved);
  return result;
}

struct RedirectOperator {
  const char *word;
  enum Token token;
  int32_t incompatible;
};

static const struct RedirectOperator *
read_redirect_operator(struct LogicalLexer *in) {
  static const struct RedirectOperator operators[] = {
    {"&>>|", REDIRECT_OPERATOR, 0},
    {"&>>!", REDIRECT_OPERATOR, 0},
    {">>&|", REDIRECT_OPERATOR, 0},
    {">>&!", REDIRECT_OPERATOR, 0},
    {"<<<", HERE_STRING_OPERATOR, 0},
    {"<<-", DLESSDASH, 0},
    {">>|", REDIRECT_OPERATOR, 0},
    {">>!", REDIRECT_OPERATOR, 0},
    {">&|", REDIRECT_OPERATOR, 0},
    {">&!", REDIRECT_OPERATOR, 0},
    {"&>|", REDIRECT_OPERATOR, 0},
    {"&>!", REDIRECT_OPERATOR, 0},
    {">>&", REDIRECT_OPERATOR, 0},
    {"&>>", REDIRECT_OPERATOR, 0},
    {"<<", DLESS, 0},
    {">>", REDIRECT_OPERATOR, 0},
    {">|", PROCESS_REDIRECT_OPERATOR, '<'},
    {">!", PROCESS_REDIRECT_OPERATOR, '<'},
    {"<&", REDIRECT_OPERATOR, 0},
    {">&", REDIRECT_OPERATOR, 0},
    {"&>", REDIRECT_OPERATOR, 0},
    {"<>", PROCESS_REDIRECT_OPERATOR, 0},
    {"<", PROCESS_REDIRECT_OPERATOR, '>'},
    {">", PROCESS_REDIRECT_OPERATOR, '<'},
  };
  struct LogicalPosition start = logical_position(in);
  for (size_t i = 0; i < sizeof(operators) / sizeof(*operators); ++i) {
    const char *word = operators[i].word;
    size_t j = 0;
    while (word[j] && current(in) == word[j]) {
      advance(in);
      j++;
    }
    bool process_suffix = j <= 2 &&
      (word[0] == '<' || word[0] == '>') &&
      j &&
      word[0] == word[j - 1];
    if (!word[j] && !(process_suffix && adjacent(in) == '('))
      return &operators[i];
    logical_restore_position(in, &start);
  }
  return NULL;
}

static enum Token read_redirect(struct LogicalLexer *in) {
  struct LogicalPosition start = logical_position(in);
  const struct RedirectOperator *op = read_redirect_operator(in);
  if (!op) return TOKEN_COUNT;
  if (op->token != PROCESS_REDIRECT_OPERATOR) return op->token;
  struct LogicalPosition end = logical_position(in);
  skip_horizontal(in);
  int32_t direction = current(in);
  bool process = process_prefix(in, false);
  bool rejected = process && direction == op->incompatible;
  logical_restore_position(in, rejected ? &start : &end);
  if (rejected) return TOKEN_COUNT;
  return process ? PROCESS_REDIRECT_OPERATOR : REDIRECT_OPERATOR;
}

static bool read_condition_comparison(struct LogicalLexer *in) {
  bool numbered = digit(current(in));
  if (numbered ? !in_set(logical_peek(in), "<>") : !redirection_angle(in))
    return false;
  struct LogicalLexer source;
  if (!fork_before_continuations(in, logical_raw_position(in), &source))
    return false;
  if (numbered) advance(&source);
  const struct RedirectOperator *op = !numbered || redirection_angle(&source)
    ? read_redirect_operator(&source)
    : NULL;
  bool comparison = op && !op->word[1];
  if (comparison) advance_to(in, source.consumed);
  logical_clear(&source);
  return comparison;
}

static bool has_descriptor(struct LogicalLexer *in) {
  if (!digit(current(in)) || !in_set(peek_before_continuations(in), "<>&"))
    return false;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool result = descriptor_end(in);
  logical_restore_position(in, &saved);
  return result;
}

static size_t utf8_encode(uint32_t value, uint8_t bytes[4]) {
  if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return 0;
  size_t length = value < 0x80 ? 1
    : value < 0x800            ? 2
    : value < 0x10000          ? 3
                               : 4;
  static const uint8_t prefixes[] = {0, 0, 0xc0, 0xe0, 0xf0};
  for (size_t i = length - 1; i > 0; --i) {
    bytes[i] = 0x80 | (value & 0x3f);
    value >>= 6;
  }
  bytes[0] = prefixes[length] | value;
  return length;
}

static bool delimiter_bytes(
  struct Document *d,
  size_t *capacity,
  const uint8_t *bytes,
  size_t length
) {
  if (!length) return true;
  if (length > SIZE_MAX - d->length) return false;
  uint8_t *next =
    source_grow(d->delimiter, capacity, d->length + length, sizeof(*next));
  if (!next) return false;
  d->delimiter = next;
  memcpy(d->delimiter + d->length, bytes, length);
  d->length += length;
  return true;
}

static bool delimiter_append(struct Document *d, size_t *capacity, int32_t c) {
  uint8_t bytes[4];
  size_t length = utf8_encode((uint32_t)c, bytes);
  return length && delimiter_bytes(d, capacity, bytes, length);
}

static bool
delimiter_matches(const struct Document *d, int32_t c, size_t *position) {
  uint8_t bytes[4];
  size_t length = utf8_encode((uint32_t)c, bytes);
  if (
    !length ||
    *position > d->length ||
    length > d->length - *position ||
    memcmp(d->delimiter + *position, bytes, length) != 0
  )
    return false;
  *position += length;
  return true;
}

static bool delimiter_starts(const struct Document *d, int32_t c) {
  size_t position = 0;
  return d && delimiter_matches(d, c, &position);
}

static bool skip_document(struct LogicalLexer *in, const struct Document *d) {
  size_t count = in->cursor.stage_count;
  struct SourceStage original = in->cursor.stages[count - 1];
  struct SourceStage stages[DOCUMENT_STAGE_COUNT] = {original};
  document_stages(stages, d);
  if (!logical_replace_view(in, count - 1, stages, DOCUMENT_STAGE_COUNT))
    return false;
  size_t length = 0;
  bool matched = true;
  for (;;) {
    if (!logical_inside(in)) {
      if (in->result == SOURCE_FAILURE) return false;
      in->consumed = logical_raw_position(in);
      break;
    }
    int32_t c = current(in);
    advance(in);
    if (c == '\n') {
      if (matched && length == d->length) break;
      length = 0;
      matched = true;
    } else {
      matched = matched && delimiter_matches(d, c, &length);
    }
  }
  return logical_replace_view(in, count - 1, &original, 1);
}

static bool
skip_pending_documents(const struct Scanner *s, struct LogicalLexer *in) {
  size_t current_depth = depth(s);
  for (size_t i = 0; i < s->document_count; ++i)
    if (
      pending(&s->documents[i], current_depth) &&
      !skip_document(in, &s->documents[i])
    )
      return false;
  return true;
}

struct DollarEscape {
  size_t argument_start;
  uint8_t bytes[4];
  size_t length;
  bool valid;
};

static bool
dollar_escape(struct LogicalLexer *in, struct DollarEscape *escape) {
  *escape = (struct DollarEscape){.valid = true};
  uint8_t *modifiers = NULL;
  size_t count = 0, capacity = 0;
  bool success = true, unicode = false;
  for (;;) {
    advance(in);
    if (!logical_inside(in)) {
      success = false;
      break;
    }
    size_t slash_end = in->consumed;
    int32_t c = current(in);
    advance(in);
    if (c == 'M' || c == 'C') {
      if (!count || modifiers[count - 1] != c) {
        uint8_t *next =
          source_grow(modifiers, &capacity, count + 1, sizeof(*next));
        if (!next) {
          success = false;
          break;
        }
        modifiers = next;
        modifiers[count++] = (uint8_t)c;
      }
      if (current(in) == '-') advance(in);
      if (!logical_inside(in) || current(in) == '\'') break;
      escape->argument_start = in->consumed;
      if (current(in) == '\\') continue;
      escape->length = utf8_encode((uint32_t)current(in), escape->bytes);
      escape->valid = escape->length != 0;
      advance(in);
    } else if (escape_digit_count(c)) {
      unicode = c == 'u' || c == 'U';
      bool octal = c >= '0' && c <= '7';
      size_t start = octal ? slash_end : in->consumed;
      size_t remaining = escape_digit_count(c);
      uint32_t value = octal ? (uint32_t)(c - '0') : 0;
      while (remaining && in->result == SOURCE_CHARACTER) {
        int n = escape_digit_value(current(in), octal);
        if (n < 0) break;
        value = value * (octal ? 8 : 16) + (uint32_t)n;
        remaining--;
        advance(in);
      }
      if (in->consumed > start) escape->argument_start = start;
      if (unicode) {
        escape->length = utf8_encode(value, escape->bytes);
        escape->valid = escape->length != 0;
      } else {
        escape->bytes[0] = (uint8_t)value;
        escape->length = 1;
      }
    } else {
      const char *escapes = "abeEfnrtv";
      const uint8_t values[] = {7, 8, 27, 27, 12, 10, 13, 9, 11};
      const char *escaped = c > 0 && c < 128 ? strchr(escapes, (char)c) : NULL;
      escape->length = utf8_encode(
        escaped ? values[escaped - escapes] : (uint32_t)c,
        escape->bytes
      );
      escape->valid = escape->length != 0;
    }
    break;
  }
  if (!unicode && escape->length) {
    while (count) {
      uint8_t value = escape->bytes[0];
      escape->bytes[0] = modifiers[--count] == 'M' ? value | 0x80
        : value == '?'                             ? 0x7f
                                                   : value & 0x9f;
    }
  }
  ts_free(modifiers);
  return success;
}

static bool delimiter_substitution(
  struct LogicalLexer *in,
  const struct LogicalPosition *prefix,
  struct Document *d,
  size_t *capacity
) {
  size_t start = logical_raw_position(in);
  logical_restore_position(in, prefix);
  if (!read_nested_boundary(in, false, NULL)) return false;
  struct SourceStage stage = in->cursor.stages[in->cursor.stage_count - 1];
  stage.disabled = true;
  struct LogicalLexer source;
  if (!logical_fork(&source, in, start, in->cursor.stage_count - 1, &stage, 1))
    return false;
  bool success = true;
  while (source.result == SOURCE_CHARACTER && source.consumed < in->consumed) {
    if (!delimiter_append(d, capacity, current(&source))) {
      success = false;
      break;
    }
    advance(&source);
  }
  success = success && source.result != SOURCE_FAILURE;
  logical_clear(&source);
  return success;
}

struct DelimiterGroup {
  int32_t closer;
  int32_t quote;
  enum SourceQuoting quoting;
  size_t braces;
  size_t brackets;
  size_t base;
  bool pattern;
};

struct DelimiterGroups {
  struct DelimiterGroup *items;
  size_t count;
  size_t capacity;
  size_t base;
  size_t braces;
};

static bool delimiter_group_character(
  struct DelimiterGroups *groups,
  int32_t c,
  bool expansion,
  int32_t *quote,
  enum SourceQuoting *quoting
) {
  struct DelimiterGroup *items = groups->items;
  size_t open = groups->count;
  while (open && in_set(c, "{}") && items[open - 1].pattern) open--;
  struct DelimiterGroup *math =
    groups->base && items[groups->base - 1].closer == ']'
    ? &items[groups->base - 1]
    : NULL;
  if (c == '(' || (expansion && (c == '{' || c == '['))) {
    struct DelimiterGroup *next =
      source_grow(items, &groups->capacity, groups->count + 1, sizeof(*next));
    if (!next) return false;
    groups->items = next;
    next[groups->count++] = (struct DelimiterGroup){
      .closer = closing_delimiter(c),
      .quote = *quote,
      .quoting = *quoting,
      .base = groups->base,
      .pattern = !expansion,
    };
    if (expansion) {
      groups->base = groups->count;
      *quoting = c != '{'    ? SOURCE_ARITHMETIC
        : *quote || *quoting ? SOURCE_PARAMETER_QUOTED
                             : SOURCE_UNQUOTED;
    }
    *quote = 0;
  } else if (math && c == '[') {
    math->brackets++;
  } else if (math && c == ']' && math->brackets) {
    math->brackets--;
  } else if (
    math &&
    ((c == ')' && groups->base == groups->count) ||
      (c == ']' && groups->base != groups->count))
  ) {
    return false;
  } else if (!expansion && c == '{' && open && items[open - 1].closer == '}') {
    items[open - 1].braces++;
  } else if (open && c == '}' && items[open - 1].braces) {
    items[open - 1].braces--;
  } else if (open && c == items[open - 1].closer) {
    groups->count = open - 1;
    groups->base = items[groups->count].base;
    *quote = items[groups->count].quote;
    *quoting = items[groups->count].quoting;
  } else if (!open && c == '}' && groups->braces) {
    groups->braces--;
  } else if (!open && c == '{') groups->braces++;
  return true;
}

struct DelimiterReader {
  struct Document d;
  size_t capacity;
  struct DelimiterGroups groups;
  int32_t quote;
  enum SourceQuoting quoting;
  bool dollar;
  bool saw_source;
  bool range;
};

static bool delimiter_escape(const struct DelimiterReader *r, int32_t c) {
  if (!r->quote && !r->quoting) return true;
  if (r->quoting != SOURCE_ARITHMETIC) return double_quote_escape(c);
  return arithmetic_escape(r->groups.items[r->groups.base - 1].closer, c);
}

enum DelimiterStep {
  DELIMITER_CONTINUE,
  DELIMITER_WORD_END,
  DELIMITER_FAILURE
};

static enum DelimiterStep
delimiter_step(struct DelimiterReader *r, struct LogicalLexer *in) {
  int32_t c = current(in);
  bool process =
    !r->quote && !r->groups.base && process_prefix(in, !r->saw_source);
  if (!r->quote && !r->range && c == '<') r->range = numeric_range_start(in);
  if (
    !r->quote &&
    !r->groups.base &&
    !r->range &&
    !process &&
    !(c == '}' && r->groups.braces) &&
    (r->groups.count ? grouped_word_end(in) : command_word_end(in))
  )
    return DELIMITER_WORD_END;
  r->saw_source = true;
  bool expansion = (!r->quote || r->quote == '"') &&
    c == '$' &&
    dollar_group(logical_peek(in));
  if (expansion || process) {
    struct LogicalPosition prefix = logical_position(in);
    if (!delimiter_append(&r->d, &r->capacity, c)) return DELIMITER_FAILURE;
    advance(in);
    c = current(in);
    if (c == '(' && !(expansion && arithmetic_start(in, NULL)))
      return delimiter_substitution(in, &prefix, &r->d, &r->capacity)
        ? DELIMITER_CONTINUE
        : DELIMITER_FAILURE;
  }
  if (!r->quote && !r->quoting && c == '$' && logical_peek(in) == '\'') {
    advance(in);
    c = current(in);
    r->dollar = true;
  }
  if (
    (!r->quote && (quote_start(r->quoting, c) || c == '`')) ||
    (r->quote && c == r->quote)
  ) {
    if (c != '`') r->d.quoted = true;
    else if (!delimiter_append(&r->d, &r->capacity, c))
      return DELIMITER_FAILURE;
    r->quote = r->quote ? 0 : c;
    advance(in);
    struct SourceStage stage = in->cursor.stages[in->cursor.stage_count - 1];
    stage.disabled = r->quote == '\'';
    if (!logical_replace_view(in, in->cursor.stage_count - 1, &stage, 1))
      return DELIMITER_FAILURE;
    if (!r->quote) r->dollar = false;
    return DELIMITER_CONTINUE;
  }
  if (c == '\\' && (r->quote != '\'' || r->dollar)) {
    if (r->dollar) {
      r->d.quoted = true;
      struct DollarEscape escape;
      return dollar_escape(in, &escape) &&
          escape.valid &&
          delimiter_bytes(&r->d, &r->capacity, escape.bytes, escape.length)
        ? DELIMITER_CONTINUE
        : DELIMITER_FAILURE;
    }
    advance(in);
    if (!logical_inside(in))
      return !r->quote && !r->quoting && in->result != SOURCE_FAILURE
        ? DELIMITER_WORD_END
        : DELIMITER_FAILURE;
    c = current(in);
    if (delimiter_escape(r, c)) r->d.quoted = true;
    else if (!delimiter_append(&r->d, &r->capacity, '\\'))
      return DELIMITER_FAILURE;
  } else if (
    (!r->quote || expansion) &&
    !delimiter_group_character(&r->groups, c, expansion, &r->quote, &r->quoting)
  ) {
    return DELIMITER_FAILURE;
  }
  if (!delimiter_append(&r->d, &r->capacity, c)) return DELIMITER_FAILURE;
  advance(in);
  if (r->range && c == '>') r->range = false;
  return DELIMITER_CONTINUE;
}

static bool read_delimiter(struct Scanner *s, struct LogicalLexer *in) {
  struct DelimiterReader r = {
    .d = {.depth = depth(s), .strip_tabs = s->strip_next},
  };
  enum DelimiterStep step = DELIMITER_CONTINUE;
  while (step == DELIMITER_CONTINUE && logical_inside(in))
    step = delimiter_step(&r, in);
  struct DelimiterGroups *groups = &r.groups;
  while (groups->count && groups->items[groups->count - 1].pattern)
    groups->count--;
  ts_free(groups->items);
  if (step == DELIMITER_FAILURE || !r.saw_source || r.quote || groups->count) {
    ts_free(r.d.delimiter);
    return false;
  }
  struct Document d = r.d;
  d.delimiter_remaining = logical_raw_position(in);
  if (d.strip_tabs) {
    size_t tabs = 0;
    while (tabs < d.length && d.delimiter[tabs] == '\t') tabs++;
    if (tabs) {
      d.length -= tabs;
      memmove(d.delimiter, d.delimiter + tabs, d.length);
    }
  }
  struct Document *documents = source_grow(
    s->documents,
    &s->document_capacity,
    s->document_count + 1,
    sizeof(*documents)
  );
  if (!documents) {
    ts_free(d.delimiter);
    return false;
  }
  s->documents = documents;
  s->documents[s->document_count++] = d;
  return true;
}

struct DocumentBoundary {
  struct LogicalLexer view;
  size_t document;
  bool line_start;
  bool found;
  size_t end;
};

struct DocumentInput {
  const struct Scanner *scanner;
  struct DocumentBoundary *boundaries;
  size_t count;
};

static void document_input_clear(struct DocumentInput *input) {
  for (size_t i = 0; i < input->count; ++i)
    logical_clear(&input->boundaries[i].view);
  ts_free(input->boundaries);
}

static bool document_input_init(
  struct DocumentInput *input,
  struct NativeInput *native,
  struct Scanner *s
) {
  *input = (struct DocumentInput){.scanner = s};
  if (!active_document(s)) return true;
  input->boundaries = ts_calloc(s->document_count, sizeof(*input->boundaries));
  if (!input->boundaries) return false;
  size_t context = 0;
  for (size_t i = 0; i < s->document_count; ++i) {
    const struct Document *d = &s->documents[i];
    if (!d->active || d->finished) continue;
    while (context < s->count && s->contexts[context].opener != DOCUMENT_BEGIN)
      context++;
    if (context == s->count) return false;
    struct SourceSnapshot snapshot = s->source;
    snapshot.stage_count =
      s->contexts[context++].stages + DOCUMENT_STAGE_COUNT - 2;
    if (snapshot.stage_count > s->source.stage_count) return false;
    if (d->ending) continue;
    struct DocumentBoundary *bound = &input->boundaries[input->count++];
    bound->document = i;
    bound->line_start = snapshot.stages[snapshot.stage_count - 1].at_line_start;
    if (!logical_init_at(&bound->view, native, &snapshot, 0, false))
      return false;
  }
  return true;
}

static void document_boundary_advance(struct DocumentBoundary *bound) {
  bound->line_start = current(&bound->view) == '\n';
  advance(&bound->view);
}

static enum SourceResult document_boundary(void *payload, size_t position) {
  struct DocumentInput *input = payload;
  const struct Scanner *s = input->scanner;
  for (size_t i = 0; i < input->count; ++i) {
    struct DocumentBoundary *bound = &input->boundaries[i];
    if (bound->document >= s->document_count) continue;
    const struct Document *document = &s->documents[bound->document];
    if (document->finished) continue;
    struct LogicalLexer *view = &bound->view;
    while (!bound->found && position >= view->consumed) {
      if (view->result == SOURCE_FAILURE) return SOURCE_FAILURE;
      if (bound->line_start) {
        size_t start = view->consumed;
        size_t length = 0;
        bool matches = true;
        while (logical_inside(view) && current(view) != '\n' && matches) {
          matches = delimiter_matches(document, current(view), &length);
          document_boundary_advance(bound);
        }
        if (view->result == SOURCE_FAILURE) return SOURCE_FAILURE;
        if (
          matches &&
          length == document->length &&
          (current(view) == '\n' || view->consumed > start)
        ) {
          bound->found = true;
          bound->end = start;
          break;
        }
        if (position < view->consumed) break;
      }
      if (!logical_inside(view)) break;
      document_boundary_advance(bound);
    }
    if (bound->found && position >= bound->end) return SOURCE_END;
  }
  return SOURCE_CHARACTER;
}

enum BoundaryKind {
  BOUNDARY_CONDITION_WORD,
  BOUNDARY_CONDITION,
  BOUNDARY_SUBSCRIPT,
  BOUNDARY_ASSIGNMENT_TARGET,
  BOUNDARY_KEY,
  BOUNDARY_GROUP,
  BOUNDARY_WORD_GROUP,
  BOUNDARY_PARAMETER,
  BOUNDARY_ARITHMETIC,
  BOUNDARY_SINGLE,
  BOUNDARY_DOLLAR_SINGLE,
  BOUNDARY_DOUBLE,
  BOUNDARY_DOCUMENT_BODY,
  BOUNDARY_COMMAND,
  BOUNDARY_SHELL_GROUP,
  BOUNDARY_FUNCTION_HEADER,
  BOUNDARY_LOOP_WORDS,
  BOUNDARY_BACKQUOTE,
  BOUNDARY_CASE,
  BOUNDARY_COMMAND_LIST,
};

struct BoundaryFrame {
  enum BoundaryKind kind;
  int32_t closer;
  size_t brackets;
  size_t parentheses;
  size_t braces;
  size_t stages;
  bool disabled;
  bool command;
  bool timed;
  bool inherited_timing;
  bool header_scope;
  bool body_ready;
  enum Token terminator;
  bool body_pending;
  bool single_body;
  bool declaration;
  bool word;
  enum Token word_kind;
  bool word_command;
  enum Token header;
  bool named;
  bool in_words;
  bool function_arguments;
  // The anonymous header whose group body precedes arguments: FUNCTION_OPEN,
  // FUNCTION_KEYWORD, or FUNCTION_BODY_BEGIN after redirections of FUNCTION_OPEN.
  enum Token body_header;
  enum Token end_token;
  enum {
    BOUNDARY_NOT_CASE,
    BOUNDARY_CASE_SELECTOR,
    BOUNDARY_CASE_HEADER,
    BOUNDARY_CASE_PATTERN,
    BOUNDARY_CASE_PATTERN_SOURCE,
    BOUNDARY_CASE_BODY,
  } case_part;
  bool brace_case;
  bool key;
  bool condition;
  bool word_boundary;
  bool grouped;
  bool arithmetic;
  enum SourceQuoting quoting;
};

struct BoundaryProbe {
  struct BoundaryFrame *frames;
  size_t count;
  size_t capacity;
  struct Scanner documents;
  const struct Scanner *owner;
  const struct Scanner *parameter_source;
};

static struct BoundaryFrame *boundary_top(struct BoundaryProbe *probe) {
  return &probe->frames[probe->count - 1];
}

static void probe_clear(struct BoundaryProbe *probe) {
  ts_free(probe->frames);
  clear(&probe->documents);
}

static bool boundary_condition_header(enum Token token) {
  return token == IF_KEYWORD ||
    token == ELIF_KEYWORD ||
    token == WHILE_KEYWORD ||
    token == UNTIL_KEYWORD;
}

static bool boundary_words_header(enum Token token) {
  return token == FOR_KEYWORD ||
    token == SELECT_KEYWORD ||
    token == FOREACH_KEYWORD;
}

static bool boundary_loop_header(enum Token token) {
  return boundary_words_header(token) || token == REPEAT_KEYWORD;
}

static bool boundary_compound_header(enum Token token) {
  return boundary_loop_header(token) ||
    token == FUNCTION_KEYWORD ||
    (boundary_condition_header(token) && token != ELIF_KEYWORD);
}

static bool boundary_within_backquote(const struct BoundaryProbe *probe) {
  for (size_t i = probe->count; i > 0; --i)
    if (probe->frames[i - 1].kind == BOUNDARY_BACKQUOTE) return true;
  return false;
}

static bool boundary_backquote_quoted(const struct BoundaryProbe *probe) {
  bool quoted =
    probe->count && probe->frames[0].quoting == SOURCE_DOUBLE_QUOTED;
  const struct Scanner *source =
    probe->parameter_source ? probe->parameter_source : probe->owner;
  for (size_t i = probe->count; i > 0; --i) {
    enum BoundaryKind kind = probe->frames[i - 1].kind;
    if (kind == BOUNDARY_COMMAND || kind == BOUNDARY_BACKQUOTE) return false;
    if (kind == BOUNDARY_DOUBLE) {
      source = probe->parameter_source;
      quoted = true;
      break;
    }
  }
  if (source && source->parameter_count) {
    const struct ParameterSourceFrame *frame =
      &source->parameter_frames[source->parameter_count - 1];
    if (
      !frame->escaped &&
      (frame->opener == DQ_OPEN || frame->opener == PARAMETER_OPEN)
    )
      return frame->quoting == SOURCE_DOUBLE_QUOTED;
  }
  return quoted;
}

static size_t boundary_depth(const struct BoundaryProbe *probe) {
  size_t depth = 0;
  for (size_t i = 0; i < probe->count; ++i)
    if (
      probe->frames[i].kind == BOUNDARY_COMMAND ||
      probe->frames[i].kind == BOUNDARY_BACKQUOTE
    )
      depth++;
  return depth;
}

static bool boundary_push(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  enum BoundaryKind kind,
  int32_t closer
) {
  struct BoundaryFrame *frames = source_grow(
    probe->frames,
    &probe->capacity,
    probe->count + 1,
    sizeof(*frames)
  );
  if (!frames) return false;
  probe->frames = frames;
  size_t count = in->cursor.stage_count;
  bool key = kind == BOUNDARY_KEY ||
    (kind == BOUNDARY_GROUP && probe->count && frames[probe->count - 1].key);
  bool condition = kind == BOUNDARY_CONDITION ||
    kind == BOUNDARY_CONDITION_WORD ||
    (kind == BOUNDARY_GROUP &&
      probe->count &&
      frames[probe->count - 1].condition);
  bool nested = kind == BOUNDARY_SUBSCRIPT || kind == BOUNDARY_GROUP;
  const struct BoundaryFrame *outer =
    nested && probe->count ? boundary_top(probe) : NULL;
  bool word_boundary =
    kind == BOUNDARY_CONDITION_WORD || (outer && outer->word_boundary);
  bool grouped = (kind == BOUNDARY_GROUP && closer == ')') ||
    (outer && (outer->grouped || outer->parentheses));
  enum SourceQuoting quoting = outer ? outer->quoting : SOURCE_UNQUOTED;
  if (kind == BOUNDARY_PARAMETER && probe->count) {
    const struct BoundaryFrame *parent = boundary_top(probe);
    quoting = parameter_quoting(
      parent->kind == BOUNDARY_DOUBLE ? SOURCE_DOUBLE_QUOTED
        : parent->arithmetic          ? SOURCE_ARITHMETIC
                                      : parent->quoting
    );
  }
  bool arithmetic = kind == BOUNDARY_ARITHMETIC ||
    (probe->count &&
      frames[probe->count - 1].arithmetic &&
      (kind == BOUNDARY_PARAMETER ||
        kind == BOUNDARY_SUBSCRIPT ||
        kind == BOUNDARY_GROUP));
  bool timed = probe->count &&
    kind != BOUNDARY_COMMAND &&
    kind != BOUNDARY_BACKQUOTE &&
    frames[probe->count - 1].timed;
  bool quoted = kind == BOUNDARY_BACKQUOTE && boundary_backquote_quoted(probe);
  frames[probe->count++] = (struct BoundaryFrame){
    .kind = kind,
    .closer = closer,
    .stages = count,
    .disabled = in->cursor.stages[count - 1].disabled,
    .command = true,
    .timed = timed,
    .inherited_timing = timed,
    .terminator = TOKEN_COUNT,
    .word = true,
    .word_kind = WORD_BEGIN,
    .word_command = true,
    .header = TOKEN_COUNT,
    .body_header = TOKEN_COUNT,
    .end_token = TOKEN_COUNT,
    .case_part =
      kind == BOUNDARY_CASE ? BOUNDARY_CASE_SELECTOR : BOUNDARY_NOT_CASE,
    .key = key,
    .condition = condition,
    .word_boundary = word_boundary,
    .grouped = grouped,
    .arithmetic = arithmetic,
    .quoting = quoting,
  };
  if (kind == BOUNDARY_SINGLE || kind == BOUNDARY_DOLLAR_SINGLE) {
    struct SourceStage stage = in->cursor.stages[count - 1];
    stage.disabled = true;
    return logical_replace_view(in, count - 1, &stage, 1);
  }
  if (kind == BOUNDARY_COMMAND || kind == BOUNDARY_BACKQUOTE) {
    struct SourceStage stages[] = {
      in->cursor.stages[count - 1],
      source_stage(SOURCE_BACKQUOTE_DECODE),
      source_stage(SOURCE_REMOVE_CONTINUATIONS),
    };
    if (kind == BOUNDARY_COMMAND) {
      stages[0].disabled = true;
      stages[1] = stages[2];
    } else stages[1].quoted = quoted;
    return logical_replace_view(
      in,
      count - 1,
      stages,
      kind == BOUNDARY_COMMAND ? 2 : 3
    );
  }
  return true;
}

static void boundary_finish_word(struct BoundaryFrame *frame) {
  if (frame->word) return;
  frame->command = !word_only_after_context(
    frame->word_kind,
    !frame->word_command,
    !frame->command
  );
  if (frame->header == FUNCTION_KEYWORD || boundary_words_header(frame->header))
    frame->named = true;
  if (frame->word_kind == COUNT_WORD_BEGIN) frame->body_ready = true;
  frame->word_kind =
    frame->function_arguments ? FUNCTION_ARGUMENT_BEGIN : WORD_BEGIN;
  frame->word = true;
}

static bool boundary_pop(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct BoundaryFrame frame = probe->frames[--probe->count];
  struct SourceStage stage = in->cursor.stages[frame.stages - 1];
  stage.disabled = frame.disabled;
  enum Token end = frame.end_token != TOKEN_COUNT ? frame.end_token
    : frame.kind == BOUNDARY_FUNCTION_HEADER      ? FUNCTION_BODY_BEGIN
    : frame.kind == BOUNDARY_LOOP_WORDS           ? RIGHT_PAREN
    : frame.kind == BOUNDARY_SHELL_GROUP
    ? (frame.closer == ')' ? RIGHT_PAREN : RIGHT_BRACE)
    : frame.kind == BOUNDARY_CASE      ? ESAC_KEYWORD
    : frame.kind == BOUNDARY_CONDITION ? CONDITION_CLOSE
                                       : TOKEN_COUNT;
  bool open_list = end == TOKEN_COUNT && frame.kind == BOUNDARY_COMMAND_LIST;
  if ((end != TOKEN_COUNT || open_list) && probe->count) {
    struct BoundaryFrame *parent = boundary_top(probe);
    if (end == ASSIGNMENT_END) boundary_finish_word(parent);
    parent->command =
      open_list ? frame.command : !word_only_after(end, !parent->command);
    parent->word = true;
    if (
      end != FUNCTION_ARGUMENTS_BEGIN &&
      (frame.header_scope ||
        frame.kind == BOUNDARY_CASE ||
        frame.kind == BOUNDARY_CONDITION ||
        frame.kind == BOUNDARY_SHELL_GROUP) &&
      boundary_condition_header(parent->header)
    )
      parent->body_ready = true;
  }
  if (frame.kind == BOUNDARY_COMMAND || frame.kind == BOUNDARY_BACKQUOTE)
    finish_pending_documents(&probe->documents, boundary_depth(probe) + 1);
  if (!logical_replace_view(in, frame.stages - 1, &stage, 1)) return false;
  if (probe->count) {
    struct BoundaryFrame *parent = boundary_top(probe);
    if (
      (parent->single_body ||
        (parent->header_scope && parent->header == TOKEN_COUNT)) &&
      (frame.kind == BOUNDARY_SHELL_GROUP ||
        frame.kind == BOUNDARY_COMMAND_LIST)
    ) {
      parent->end_token = end;
      return boundary_pop(probe, in);
    }
    if (
      frame.kind == BOUNDARY_LOOP_WORDS ||
      (frame.kind == BOUNDARY_FUNCTION_HEADER &&
        frame.header == FUNCTION_KEYWORD)
    ) {
      parent->header = frame.header;
      parent->body_ready = true;
    }
  }
  return true;
}

static bool
boundary_documents(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct Scanner *documents = &probe->documents;
  for (size_t i = 0; i < documents->document_count; ++i) {
    struct Document *d = &documents->documents[i];
    if (d->finished || d->depth != boundary_depth(probe)) continue;
    if (!skip_document(in, d)) return false;
    d->finished = true;
  }
  return true;
}

static bool boundary_word(struct LogicalLexer *in, const char *word) {
  struct LogicalPosition saved = logical_position(in);
  if (matches(in, word) && command_word_end(in)) return true;
  logical_restore_position(in, &saved);
  return false;
}

static enum Token read_keyword(struct LogicalLexer *in, bool timed);

// A subscript opened in a here-document body runs across the lines of the
// body. After a subscript that the body leaves open, the closer of a later one
// is sought on its own line only, so that the remaining body is read once.
static bool spans_document_lines(const struct Scanner *s) {
  if (!s || !s->count) return false;
  const struct Context *top = &s->contexts[s->count - 1];
  return top->opener == DOCUMENT_BEGIN && !top->unclosed_subscript;
}

static bool boundary_word_end(
  const struct BoundaryProbe *probe,
  const struct BoundaryFrame *frame,
  struct LogicalLexer *in
) {
  if (current(in) == '(') return false;
  enum BoundaryKind kind = frame->kind;
  bool enclosed = probe->owner &&
    (frame->key ||
      (kind == BOUNDARY_SUBSCRIPT &&
        probe->frames[0].kind == BOUNDARY_SUBSCRIPT));
  if (!enclosed && !frame->word_boundary) return false;
  if (kind == BOUNDARY_SUBSCRIPT && spans_document_lines(probe->owner))
    return false;
  bool grouped = frame->grouped || frame->parentheses;
  return probe->owner
    ? enclosing_source_end(probe->owner, in, probe->owner->count, grouped)
    : word_source_end(in, NULL, grouped);
}

static struct BoundaryFrame *
boundary_subscript_owner(struct BoundaryProbe *probe) {
  for (size_t i = probe->count; i > 0; --i) {
    struct BoundaryFrame *frame = &probe->frames[i - 1];
    if (
      frame->kind == BOUNDARY_SUBSCRIPT ||
      frame->kind == BOUNDARY_ASSIGNMENT_TARGET
    )
      return frame;
    if (frame->kind != BOUNDARY_GROUP) break;
  }
  return NULL;
}

static bool boundary_command_kind(enum BoundaryKind kind) {
  return kind == BOUNDARY_COMMAND ||
    kind == BOUNDARY_BACKQUOTE ||
    kind == BOUNDARY_CASE ||
    kind == BOUNDARY_COMMAND_LIST ||
    kind == BOUNDARY_SHELL_GROUP;
}

static bool boundary_word_list(const struct BoundaryFrame *frame) {
  return frame->kind == BOUNDARY_LOOP_WORDS ||
    (frame->kind == BOUNDARY_GROUP && frame->end_token == ASSIGNMENT_END);
}

static bool boundary_word_part(enum BoundaryKind kind) {
  return kind == BOUNDARY_GROUP ||
    kind == BOUNDARY_WORD_GROUP ||
    kind == BOUNDARY_SUBSCRIPT ||
    kind == BOUNDARY_KEY;
}

enum BoundaryStep {
  BOUNDARY_STEP_PASS,
  BOUNDARY_STEP_NEXT,
  BOUNDARY_STEP_FAIL
};

static enum BoundaryStep boundary_result(bool ok) {
  return ok ? BOUNDARY_STEP_NEXT : BOUNDARY_STEP_FAIL;
}

static bool boundary_word_break(int32_t c) {
  return horizontal(c) || in_set(c, "\n;&|");
}

static bool boundary_word_start(const struct BoundaryFrame *frame, int32_t c) {
  return frame->word && !boundary_word_break(c);
}

static enum BoundaryStep
boundary_short_body(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct BoundaryFrame *frame = boundary_top(probe);
  int32_t c = current(in);
  bool loop_or_function =
    boundary_loop_header(frame->header) || frame->header == FUNCTION_KEYWORD;
  if (
    !frame->body_ready ||
    !(loop_or_function ||
      (frame->word_kind != REDIRECT_WORD_BEGIN &&
        !boundary_word_break(c) &&
        !redirection_angle(in) &&
        !has_descriptor(in)))
  )
    return BOUNDARY_STEP_PASS;
  struct LogicalPosition start = logical_position(in);
  bool short_body = loop_or_function ||
    (!boundary_word(in, "then") &&
      !boundary_word(in, "do") &&
      !boundary_word(in, "always"));
  logical_restore_position(in, &start);
  frame->body_ready = false;
  if (!short_body) {
    frame->command = true;
    return BOUNDARY_STEP_PASS;
  }
  enum Token terminator =
    frame->header == FOREACH_KEYWORD ? END_KEYWORD : TOKEN_COUNT;
  enum Token body_header = frame->body_header;
  bool function_arguments = frame->function_arguments;
  if (frame->kind == BOUNDARY_COMMAND_LIST && frame->header == ELIF_KEYWORD)
    frame->single_body = true;
  frame->header = TOKEN_COUNT;
  frame->timed = frame->inherited_timing;
  if (!boundary_push(probe, in, BOUNDARY_COMMAND_LIST, 0))
    return BOUNDARY_STEP_FAIL;
  struct BoundaryFrame *body = boundary_top(probe);
  body->terminator = terminator;
  body->body_header = body_header;
  body->function_arguments = function_arguments;
  if (function_arguments) body->word_kind = FUNCTION_ARGUMENT_BEGIN;
  body->body_pending = true;
  return BOUNDARY_STEP_NEXT;
}

static enum BoundaryStep
boundary_command_word(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct BoundaryFrame *frame = boundary_top(probe);
  int32_t c = current(in);
  frame->word_command = frame->command;
  if (
    frame->header == FUNCTION_KEYWORD && c == '{' && function_brace_start(in)
  ) {
    frame->body_header = frame->named ? TOKEN_COUNT : FUNCTION_KEYWORD;
    frame->function_arguments = !frame->named;
    frame->header = TOKEN_COUNT;
    frame->command = true;
  }
  if (frame->body_pending && c == '{') frame->single_body = true;
  if (c != '{' && c != '(') frame->body_header = TOKEN_COUNT;
  size_t value = 0;
  if (
    !(frame->command || frame->declaration) ||
    frame->word_kind != WORD_BEGIN ||
    !assignment_start(in, false, &value)
  )
    return BOUNDARY_STEP_PASS;
  frame->word_kind =
    frame->declaration ? DECLARATION_ASSIGNMENT_BEGIN : ASSIGNMENT_BEGIN;
  frame->word = false;
  advance_to(in, value);
  bool process = process_prefix(in, true);
  if (!process && adjacent(in) != '(') return BOUNDARY_STEP_NEXT;
  advance(in);
  if (process) {
    advance(in);
    return boundary_result(boundary_push(probe, in, BOUNDARY_COMMAND, ')'));
  }
  if (!boundary_push(probe, in, BOUNDARY_GROUP, ')')) return BOUNDARY_STEP_FAIL;
  boundary_top(probe)->end_token = ASSIGNMENT_END;
  return BOUNDARY_STEP_NEXT;
}

// The value of a keyed array element begins a word, where `=(` starts a
// process substitution.
static enum BoundaryStep
boundary_element_value(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  size_t value = 0;
  if (!assignment_start(in, true, &value)) return BOUNDARY_STEP_PASS;
  boundary_top(probe)->word = false;
  advance_to(in, value);
  if (!process_prefix(in, true)) return BOUNDARY_STEP_NEXT;
  advance(in);
  advance(in);
  return boundary_result(boundary_push(probe, in, BOUNDARY_COMMAND, ')'));
}

static enum BoundaryStep boundary_expansion(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  bool arithmetic_text
) {
  struct BoundaryFrame *frame = boundary_top(probe);
  enum BoundaryKind kind = frame->kind;
  bool prefixed = false;
  bool process_id = read_process_id_prefix(in, NULL, &prefixed);
  advance(in);
  frame->word = false;
  bool quoted = kind == BOUNDARY_DOUBLE || frame->quoting || arithmetic_text;
  int32_t c = current(in);
  if (
    process_id &&
    quoted &&
    (!prefixed ||
      c == '$' ||
      (c == '{' && frame->quoting == SOURCE_HERE_DOCUMENT))
  ) {
    if (prefixed && c == '$') advance(in);
    return BOUNDARY_STEP_NEXT;
  }
  size_t end = 0;
  bool arithmetic = c == '(' && arithmetic_start(in, &end);
  if (arithmetic) {
    if (!end) return BOUNDARY_STEP_FAIL;
    advance_to(in, end);
    return BOUNDARY_STEP_NEXT;
  }
  enum BoundaryKind next = c == '[' ? BOUNDARY_ARITHMETIC
    : c == '('                      ? BOUNDARY_COMMAND
    : c == '{'                      ? BOUNDARY_PARAMETER
    : c == '\'' &&
      kind != BOUNDARY_DOUBLE &&
      !frame->quoting &&
      !arithmetic_text
    ? BOUNDARY_DOLLAR_SINGLE
    : BOUNDARY_GROUP;
  if (next == BOUNDARY_GROUP) return BOUNDARY_STEP_NEXT;
  advance(in);
  return boundary_result(boundary_push(probe, in, next, closing_delimiter(c)));
}

static enum BoundaryStep boundary_keyword(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  enum Token token,
  const struct LogicalPosition *start
) {
  struct BoundaryFrame *frame = boundary_top(probe);
  enum BoundaryKind kind = frame->kind;
  if (frame->body_pending && token == DO_KEYWORD) {
    frame->body_pending = false;
    frame->terminator = DONE_KEYWORD;
    return BOUNDARY_STEP_NEXT;
  }
  frame->body_pending = false;
  if (
    kind == BOUNDARY_COMMAND_LIST &&
    frame->terminator == TOKEN_COUNT &&
    (token == FI_KEYWORD ||
      token == ELSE_KEYWORD ||
      token == ELIF_KEYWORD ||
      token == DONE_KEYWORD ||
      token == END_KEYWORD ||
      token == ESAC_KEYWORD ||
      (!frame->header_scope && (token == THEN_KEYWORD || token == DO_KEYWORD)))
  ) {
    logical_restore_position(in, start);
    return boundary_result(boundary_pop(probe, in));
  }
  if (kind == BOUNDARY_COMMAND_LIST && token == frame->terminator) {
    frame->end_token = token;
    return boundary_result(boundary_pop(probe, in));
  }
  bool elif_body = token == THEN_KEYWORD && frame->header == ELIF_KEYWORD;
  if ((token == THEN_KEYWORD && !elif_body) || token == DO_KEYWORD) {
    frame->header = TOKEN_COUNT;
    frame->timed = frame->inherited_timing;
    if (!boundary_push(probe, in, BOUNDARY_COMMAND_LIST, 0))
      return BOUNDARY_STEP_FAIL;
    boundary_top(probe)->terminator =
      token == THEN_KEYWORD ? FI_KEYWORD : DONE_KEYWORD;
    return BOUNDARY_STEP_NEXT;
  }
  if (boundary_compound_header(token)) {
    if (!boundary_push(probe, in, BOUNDARY_COMMAND_LIST, 0))
      return BOUNDARY_STEP_FAIL;
    struct BoundaryFrame *header = boundary_top(probe);
    header->header_scope = true;
    header->header = token;
    header->command = !word_only_after(token, false);
    if (token == REPEAT_KEYWORD) header->word_kind = COUNT_WORD_BEGIN;
    return BOUNDARY_STEP_NEXT;
  }
  if (token == TIME_KEYWORD) frame->timed = true;
  if (elif_body) frame->timed = frame->inherited_timing;
  frame->declaration = declaration_keyword(token);
  frame->command = !word_only_after(token, !frame->command);
  frame->function_arguments = false;
  if (token == ELIF_KEYWORD) frame->header = token;
  if (token == THEN_KEYWORD || token == FI_KEYWORD) frame->header = TOKEN_COUNT;
  return BOUNDARY_STEP_NEXT;
}

static bool
boundary_loop_name(const struct BoundaryFrame *frame, struct LogicalLexer *in) {
  int32_t c = current(in);
  if (!name_character(c) || has_descriptor(in)) return false;
  struct LogicalPosition start = logical_position(in);
  enum Token keyword = read_keyword(in, frame->timed);
  logical_restore_position(in, &start);
  if (keyword != TOKEN_COUNT && keyword != ALWAYS_KEYWORD) return false;
  if (digit(c)) skip_digits(in);
  else skip_name(in);
  bool name = command_word_end(in);
  logical_restore_position(in, &start);
  return name;
}

static enum BoundaryStep boundary_loop_header_word(
  struct BoundaryFrame *frame,
  struct LogicalLexer *in
) {
  if (!boundary_words_header(frame->header) || frame->in_words)
    return BOUNDARY_STEP_PASS;
  if (!frame->named) {
    size_t end = 0;
    if (frame->header != FOR_KEYWORD || !arithmetic_for_start(in, &end))
      return BOUNDARY_STEP_PASS;
    if (!end) return BOUNDARY_STEP_FAIL;
    advance_to(in, end);
    frame->command = frame->body_ready = true;
    return BOUNDARY_STEP_NEXT;
  }
  if (boundary_word(in, "in")) {
    frame->in_words = true;
    return BOUNDARY_STEP_NEXT;
  }
  int32_t c = current(in);
  if (
    boundary_word_break(c) ||
    (c == '('
        ? !empty_parentheses(in) && !arithmetic_start(in, NULL)
        : frame->header != SELECT_KEYWORD && boundary_loop_name(frame, in))
  )
    return BOUNDARY_STEP_PASS;
  frame->body_ready = true;
  return BOUNDARY_STEP_NEXT;
}

static enum BoundaryStep
boundary_command_start(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct BoundaryFrame *frame = boundary_top(probe);
  enum BoundaryKind kind = frame->kind;
  int32_t c = current(in);
  if (
    kind == BOUNDARY_CASE &&
    (frame->case_part == BOUNDARY_CASE_PATTERN ||
      (frame->case_part == BOUNDARY_CASE_BODY &&
        frame->command &&
        !frame->brace_case)) &&
    boundary_word(in, "esac")
  )
    return boundary_result(boundary_pop(probe, in));
  if (
    kind == BOUNDARY_CASE &&
    frame->case_part == BOUNDARY_CASE_HEADER &&
    (boundary_word(in, "in") || c == '{')
  ) {
    frame->brace_case = c == '{';
    if (frame->brace_case) advance(in);
    frame->case_part = BOUNDARY_CASE_PATTERN;
    return BOUNDARY_STEP_NEXT;
  }
  if (!frame->command) return BOUNDARY_STEP_PASS;
  if (boundary_word(in, "case")) {
    frame->command = false;
    return boundary_result(boundary_push(probe, in, BOUNDARY_CASE, 0));
  }
  struct LogicalPosition start = logical_position(in);
  enum Token token = read_keyword(in, frame->timed);
  if (token == ALWAYS_KEYWORD) {
    logical_restore_position(in, &start);
    return BOUNDARY_STEP_PASS;
  }
  if (token == TOKEN_COUNT && boundary_word(in, "!")) token = NEGATION;
  if (token == TOKEN_COUNT && boundary_word(in, "nocorrect"))
    token = PRECOMMAND_NOCORRECT_NAME;
  if (token != TOKEN_COUNT) return boundary_keyword(probe, in, token, &start);
  if (condition_open_start(in)) {
    advance(in);
    advance(in);
    frame->word = false;
    return boundary_result(boundary_push(probe, in, BOUNDARY_CONDITION, ']'));
  }
  size_t end = 0;
  if (c != '(' || !arithmetic_start(in, &end)) return BOUNDARY_STEP_PASS;
  if (!end) return BOUNDARY_STEP_FAIL;
  frame->body_header = TOKEN_COUNT;
  advance_to(in, end);
  frame->command = !word_only_after(ARITHMETIC_END, !frame->command);
  if (boundary_condition_header(frame->header)) frame->body_ready = true;
  return BOUNDARY_STEP_NEXT;
}

// `body_header` is the one the frame had before the word began.
static enum BoundaryStep boundary_redirection(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  enum Token body_header
) {
  struct BoundaryFrame *frame = boundary_top(probe);
  int32_t c = current(in);
  bool descriptor = frame->word && has_descriptor(in);
  bool variable = frame->word && !frame->command && has_variable_descriptor(in);
  if (!in_set(c, "<>&") && !descriptor && !variable) return BOUNDARY_STEP_PASS;
  struct LogicalPosition start = logical_position(in);
  if (descriptor) advance(in);
  if (variable) {
    advance(in);
    skip_name(in);
    advance(in);
    skip_horizontal(in);
  }
  enum Token token = read_redirect(in);
  if (token == TOKEN_COUNT) {
    logical_restore_position(in, &start);
    return BOUNDARY_STEP_PASS;
  }
  boundary_finish_word(frame);
  if (frame->header == FUNCTION_KEYWORD) {
    logical_restore_position(in, &start);
    frame->body_ready = true;
    return BOUNDARY_STEP_NEXT;
  }
  frame->body_header =
    body_header == FUNCTION_OPEN || body_header == FUNCTION_BODY_BEGIN
    ? FUNCTION_BODY_BEGIN
    : TOKEN_COUNT;
  if (token == DLESS || token == DLESSDASH) {
    probe->documents.strip_next = token == DLESSDASH;
    skip_horizontal(in);
    if (!read_delimiter(&probe->documents, in)) return BOUNDARY_STEP_FAIL;
    probe->documents.documents[probe->documents.document_count - 1].depth =
      boundary_depth(probe);
  } else if (frame->word_kind != REDIRECT_WORD_BEGIN) {
    frame->word_kind = REDIRECT_WORD_BEGIN;
    frame->word_command = frame->command;
    frame->command = false;
  }
  return BOUNDARY_STEP_NEXT;
}

static enum BoundaryStep
boundary_separator(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct BoundaryFrame *frame = boundary_top(probe);
  int32_t c = current(in);
  if (!frame->word) {
    if (frame->case_part == BOUNDARY_CASE_SELECTOR)
      frame->case_part = BOUNDARY_CASE_HEADER;
    boundary_finish_word(frame);
  }
  frame->word = true;
  bool blank = frame->kind == BOUNDARY_CONDITION && c == '\n';
  enum Token separator = blank ? TOKEN_COUNT : read_control_operator(in);
  if (separator == TOKEN_COUNT) advance(in);
  if (
    (separator == SEMICOLON || separator == NEWLINE) &&
    (boundary_words_header(frame->header) || frame->header == FUNCTION_KEYWORD)
  )
    frame->body_ready = true;
  if (
    separator == SEMICOLON ||
    separator == NEWLINE ||
    separator == AMPERSAND ||
    separator == ASYNC_DISOWN ||
    separator == AND_IF ||
    separator == OR_IF ||
    case_terminator(separator)
  )
    frame->timed = frame->inherited_timing;
  frame->command = !word_only_after(
    case_terminator(separator) ? SEMICOLON : separator,
    !frame->command
  );
  if (separator != TOKEN_COUNT) {
    if (boundary_condition_header(frame->header)) frame->body_ready = false;
    frame->declaration = false;
    if (!boundary_condition_header(frame->header) && !frame->body_ready)
      frame->header = TOKEN_COUNT;
    frame->function_arguments = false;
    frame->word_kind = WORD_BEGIN;
    if (frame->body_header == FUNCTION_BODY_BEGIN)
      frame->body_header = TOKEN_COUNT;
  }
  if (
    frame->kind == BOUNDARY_CASE &&
    frame->case_part == BOUNDARY_CASE_BODY &&
    case_terminator(separator)
  )
    frame->case_part = BOUNDARY_CASE_PATTERN;
  if (c == '\n' && !boundary_documents(probe, in)) return BOUNDARY_STEP_FAIL;
  return BOUNDARY_STEP_NEXT;
}

static enum BoundaryStep boundary_function_parentheses(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in
) {
  size_t base = probe->count;
  while (
    base &&
    boundary_word_part(probe->frames[base - 1].kind) &&
    probe->frames[base - 1].end_token == TOKEN_COUNT
  )
    base--;
  if (!base)
    return probe->frames[0].quoting == SOURCE_UNQUOTED &&
        !(probe->owner && braced_source(probe->owner))
      ? BOUNDARY_STEP_FAIL
      : BOUNDARY_STEP_PASS;
  if (!boundary_command_kind(probe->frames[base - 1].kind))
    return BOUNDARY_STEP_PASS;
  while (probe->count > base)
    if (!boundary_pop(probe, in)) return BOUNDARY_STEP_FAIL;
  return BOUNDARY_STEP_NEXT;
}

static bool boundary_opener(
  const struct BoundaryFrame *frame,
  int32_t c,
  bool command,
  bool arithmetic_text
) {
  enum BoundaryKind kind = frame->kind;
  return (c == '(' && kind != BOUNDARY_PARAMETER) ||
    (c == '[' && (kind == BOUNDARY_SUBSCRIPT || arithmetic_text)) ||
    (c == '{' &&
      ((kind == BOUNDARY_PARAMETER && !frame->arithmetic && !frame->quoting) ||
        kind == BOUNDARY_SUBSCRIPT ||
        (command && frame->command && frame->word)));
}

static enum BoundaryStep boundary_open_group(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  bool command
) {
  struct BoundaryFrame *frame = boundary_top(probe);
  int32_t c = current(in);
  bool loop_words = command &&
    c == '(' &&
    boundary_words_header(frame->header) &&
    !frame->in_words;
  enum Token header = frame->header;
  enum Token word_kind = frame->word_kind;
  bool function_header = command && empty_parentheses(in);
  if (loop_words && function_header) {
    frame->body_ready = true;
    return BOUNDARY_STEP_NEXT;
  }
  if (function_header) boundary_finish_word(frame);
  bool shell_word = command ||
    frame->kind == BOUNDARY_CONDITION ||
    frame->kind == BOUNDARY_WORD_GROUP ||
    frame->kind == BOUNDARY_LOOP_WORDS ||
    frame->end_token == ASSIGNMENT_END;
  enum BoundaryKind next = loop_words          ? BOUNDARY_LOOP_WORDS
    : function_header                          ? BOUNDARY_FUNCTION_HEADER
    : command && frame->command && frame->word ? BOUNDARY_SHELL_GROUP
    : c == '['                                 ? BOUNDARY_SUBSCRIPT
    : c == '{'                                 ? BOUNDARY_PARAMETER
    : shell_word                               ? BOUNDARY_WORD_GROUP
                                               : BOUNDARY_GROUP;
  enum Token end_token = TOKEN_COUNT;
  if (
    next == BOUNDARY_SHELL_GROUP &&
    (frame->body_header == FUNCTION_OPEN ||
      frame->body_header == FUNCTION_BODY_BEGIN ||
      (frame->body_header == FUNCTION_KEYWORD && c == '{'))
  ) {
    end_token = FUNCTION_ARGUMENTS_BEGIN;
    frame->body_header = TOKEN_COUNT;
  }
  if (loop_words || function_header) {
    bool anonymous = function_header &&
      (frame->header == FUNCTION_KEYWORD ? !frame->named
                                         : frame->command && frame->word);
    frame->body_header = anonymous
      ? (frame->header == FUNCTION_KEYWORD ? FUNCTION_KEYWORD : FUNCTION_OPEN)
      : TOKEN_COUNT;
    frame->function_arguments = anonymous && frame->header == FUNCTION_KEYWORD;
    frame->word_kind =
      frame->function_arguments ? FUNCTION_ARGUMENT_BEGIN : WORD_BEGIN;
    frame->header = TOKEN_COUNT;
  }
  frame->word = false;
  advance(in);
  if (!boundary_push(probe, in, next, closing_delimiter(c)))
    return BOUNDARY_STEP_FAIL;
  if (next == BOUNDARY_WORD_GROUP) boundary_top(probe)->word_kind = word_kind;
  boundary_top(probe)->end_token = end_token;
  if (loop_words || function_header) boundary_top(probe)->header = header;
  return BOUNDARY_STEP_NEXT;
}

static enum BoundaryStep
boundary_backslash(struct BoundaryFrame *frame, struct LogicalLexer *in) {
  if (frame->kind == BOUNDARY_DOLLAR_SINGLE) {
    struct DollarEscape escape;
    if (!dollar_escape(in, &escape)) return BOUNDARY_STEP_FAIL;
  } else {
    advance(in);
    if (logical_inside(in) && !literal_backslash(frame->quoting, current(in)))
      advance(in);
  }
  frame->word = false;
  return BOUNDARY_STEP_NEXT;
}

static bool boundary_quote_start(
  const struct BoundaryFrame *frame,
  int32_t c,
  bool arithmetic_text
) {
  if (c == '`') return true;
  if (frame->kind == BOUNDARY_DOUBLE || arithmetic_text) return false;
  return quote_start(frame->quoting, c);
}

static bool boundary_subscript_brace(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  int32_t c
) {
  if (c != '{' && c != '}') return false;
  struct BoundaryFrame *subscript = boundary_subscript_owner(probe);
  if (!subscript || (c == '}' && !subscript->braces)) return false;
  if (c == '{') subscript->braces++;
  else subscript->braces--;
  advance(in);
  return true;
}

static bool boundary_process_start(
  const struct BoundaryProbe *probe,
  const struct BoundaryFrame *frame,
  struct LogicalLexer *in,
  bool command
) {
  enum BoundaryKind kind = frame->kind;
  bool allow_equals = frame->word &&
    (command || kind == BOUNDARY_CONDITION || kind == BOUNDARY_CONDITION_WORD);
  bool word = frame->key ||
    (kind == BOUNDARY_SUBSCRIPT && frame->closer == SOURCE_END_BOUNDARY);
  return process_prefix(in, allow_equals) &&
    (command ||
      kind == BOUNDARY_ASSIGNMENT_TARGET ||
      kind == BOUNDARY_WORD_GROUP ||
      frame->condition ||
      (word && (!probe->owner || process_start(probe->owner, in))));
}

static bool boundary_list_end(
  const struct BoundaryFrame *frame,
  struct LogicalLexer *in,
  bool closing_brace
) {
  int32_t c = current(in);
  if (frame->kind != BOUNDARY_COMMAND_LIST) return false;
  if (c == ')' || closing_brace) return true;
  if (frame->terminator == TOKEN_COUNT && case_terminator_start(in))
    return true;
  if (frame->body_pending)
    return in_set(c, "|&") && !(c == '&' && logical_peek(in) == '>');
  return frame->terminator == TOKEN_COUNT &&
    !frame->header_scope &&
    !frame->single_body &&
    (in_set(c, ";\n") || async_separator_start(in));
}

static enum BoundaryStep
boundary_case_pattern(struct BoundaryFrame *frame, struct LogicalLexer *in) {
  int32_t c = current(in);
  if (c == ')') {
    advance(in);
    frame->case_part = BOUNDARY_CASE_BODY;
    frame->command = frame->word = true;
    return BOUNDARY_STEP_NEXT;
  }
  if (c != '(' || !frame->word || !case_pattern_prefix(in, NULL))
    return BOUNDARY_STEP_PASS;
  advance(in);
  frame->word = false;
  return BOUNDARY_STEP_NEXT;
}

// In conditions, command means a primary can start here.
static enum BoundaryStep
boundary_condition_group(struct BoundaryFrame *frame, struct LogicalLexer *in) {
  int32_t c = current(in);
  if (c == ')' && frame->parentheses) {
    frame->parentheses--;
    frame->word = true;
    frame->command = false;
    advance(in);
    return BOUNDARY_STEP_NEXT;
  }
  if (!frame->word || !frame->command) return BOUNDARY_STEP_PASS;
  if (c == '(') {
    frame->parentheses++;
    advance(in);
    return BOUNDARY_STEP_NEXT;
  }
  return boundary_word(in, "!") ? BOUNDARY_STEP_NEXT : BOUNDARY_STEP_PASS;
}

static enum BoundaryStep
boundary_bracket(struct BoundaryFrame *frame, struct LogicalLexer *in) {
  int32_t c = current(in);
  bool target = frame->kind == BOUNDARY_ASSIGNMENT_TARGET;
  if (!target && frame->kind != BOUNDARY_ARITHMETIC) return BOUNDARY_STEP_PASS;
  if (c == '[') frame->brackets++;
  else if (c == ']' && frame->brackets) frame->brackets--;
  else if (c == '(') {
    if (target && empty_parentheses(in)) return BOUNDARY_STEP_FAIL;
    frame->parentheses++;
  } else if (c == ')') {
    if (!frame->parentheses) return BOUNDARY_STEP_FAIL;
    frame->parentheses--;
  } else if (c == ']' && !target && frame->parentheses)
    return BOUNDARY_STEP_FAIL;
  else return BOUNDARY_STEP_PASS;
  advance(in);
  return BOUNDARY_STEP_NEXT;
}

static bool boundary_closer(
  const struct BoundaryFrame *frame,
  int32_t c,
  bool closing_brace
) {
  return frame->closer &&
    c == frame->closer &&
    frame->kind != BOUNDARY_BACKQUOTE &&
    frame->kind != BOUNDARY_CONDITION &&
    (frame->kind != BOUNDARY_SHELL_GROUP || c != '}' || closing_brace);
}

static void boundary_always(struct LogicalLexer *in) {
  struct LogicalPosition start = logical_position(in);
  while (horizontal(current(in))) advance(in);
  if (!boundary_word(in, "always")) logical_restore_position(in, &start);
}

static enum BoundaryStep
boundary_step(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  struct BoundaryFrame *frame = boundary_top(probe);
  enum BoundaryKind kind = frame->kind;
  bool case_pattern = frame->case_part == BOUNDARY_CASE_PATTERN ||
    frame->case_part == BOUNDARY_CASE_PATTERN_SOURCE;
  if (case_pattern && !frame->word)
    frame->case_part = BOUNDARY_CASE_PATTERN_SOURCE;
  if (kind == BOUNDARY_CASE && frame->case_part != BOUNDARY_CASE_BODY)
    frame->command = false;
  int32_t c = current(in);
  bool arithmetic_text = kind == BOUNDARY_ARITHMETIC ||
    (frame->arithmetic &&
      (kind == BOUNDARY_SUBSCRIPT || kind == BOUNDARY_GROUP));
  bool command = boundary_command_kind(kind);
  bool words = boundary_word_list(frame);
  if (frame->quoting == SOURCE_DOUBLE_QUOTED && c == '"')
    return BOUNDARY_STEP_FAIL;
  if (logical_backquote_end(in)) {
    if (kind == BOUNDARY_BACKQUOTE) {
      if (logical_backquote_close(in)) advance(in);
    } else if (!boundary_within_backquote(probe)) return BOUNDARY_STEP_FAIL;
    return boundary_result(boundary_pop(probe, in));
  }
  if (
    (command || words || kind == BOUNDARY_CONDITION) &&
    frame->case_part != BOUNDARY_CASE_PATTERN_SOURCE &&
    frame->word &&
    c == '#'
  )
    return boundary_result(read_comment(in));
  enum BoundaryStep step;
  if (command && (step = boundary_short_body(probe, in)) != BOUNDARY_STEP_PASS)
    return step;
  enum Token body_header = frame->body_header;
  if (
    command &&
    frame->word_kind != REDIRECT_WORD_BEGIN &&
    boundary_word_start(frame, c) &&
    (step = boundary_command_word(probe, in)) != BOUNDARY_STEP_PASS
  )
    return step;
  if (
    frame->end_token == ASSIGNMENT_END &&
    frame->word &&
    (step = boundary_element_value(probe, in)) != BOUNDARY_STEP_PASS
  )
    return step;
  if (c == '\\' && kind != BOUNDARY_SINGLE)
    return boundary_backslash(frame, in);
  if (kind == BOUNDARY_SINGLE || kind == BOUNDARY_DOLLAR_SINGLE) {
    advance(in);
    return c == '\'' ? boundary_result(boundary_pop(probe, in))
                     : BOUNDARY_STEP_NEXT;
  }
  if (kind == BOUNDARY_DOUBLE && c == '"') {
    advance(in);
    return boundary_result(boundary_pop(probe, in));
  }
  if (c == '$') return boundary_expansion(probe, in, arithmetic_text);
  if (boundary_quote_start(frame, c, arithmetic_text)) {
    frame->word = false;
    advance(in);
    return boundary_result(boundary_push(
      probe,
      in,
      c == '`'      ? BOUNDARY_BACKQUOTE
        : c == '\'' ? BOUNDARY_SINGLE
                    : BOUNDARY_DOUBLE,
      c
    ));
  }
  if (kind == BOUNDARY_DOUBLE || kind == BOUNDARY_DOCUMENT_BODY) {
    advance(in);
    return BOUNDARY_STEP_NEXT;
  }
  if (boundary_subscript_brace(probe, in, c)) return BOUNDARY_STEP_NEXT;
  if (kind == BOUNDARY_GROUP && quoted_parameter(frame->quoting) && c == '}')
    return BOUNDARY_STEP_FAIL;
  if (frame->key && c == ']' && kind == BOUNDARY_GROUP)
    return BOUNDARY_STEP_FAIL;
  if (boundary_process_start(probe, frame, in, command || words)) {
    frame->word = false;
    advance(in);
    advance(in);
    return boundary_result(boundary_push(probe, in, BOUNDARY_COMMAND, ')'));
  }
  bool closing_brace = c == '}' &&
    (frame->word ? closing_brace_start(in)
                 : word_boundary(in, frame->word_kind));
  if (
    kind == BOUNDARY_CASE &&
    (frame->case_part == BOUNDARY_CASE_PATTERN ||
      (frame->case_part == BOUNDARY_CASE_BODY && frame->brace_case)) &&
    closing_brace
  ) {
    advance(in);
    return boundary_result(boundary_pop(probe, in));
  }
  if (
    command &&
    frame->word &&
    ((step = boundary_loop_header_word(frame, in)) != BOUNDARY_STEP_PASS ||
      (step = boundary_command_start(probe, in)) != BOUNDARY_STEP_PASS)
  )
    return step;
  bool numeric_range = c == '<' && numeric_range_start(in);
  if (
    command &&
    !numeric_range &&
    (step = boundary_redirection(probe, in, body_header)) != BOUNDARY_STEP_PASS
  )
    return step;
  if (command && boundary_word_start(frame, c)) frame->body_pending = false;
  if (boundary_list_end(frame, in, closing_brace))
    return boundary_result(boundary_pop(probe, in));
  if ((command || kind == BOUNDARY_CONDITION) && boundary_word_break(c))
    return boundary_separator(probe, in);
  if (words && (horizontal(c) || in_set(c, "\n;"))) {
    frame->word = true;
    advance(in);
    return boundary_result(c != '\n' || boundary_documents(probe, in));
  }
  if (
    case_pattern &&
    (step = boundary_case_pattern(frame, in)) != BOUNDARY_STEP_PASS
  )
    return step;
  if (kind == BOUNDARY_CONDITION && frame->word && condition_close_start(in)) {
    advance(in);
    advance(in);
    return boundary_result(boundary_pop(probe, in));
  }
  if (
    kind == BOUNDARY_CONDITION &&
    (step = boundary_condition_group(frame, in)) != BOUNDARY_STEP_PASS
  )
    return step;
  if ((step = boundary_bracket(frame, in)) != BOUNDARY_STEP_PASS) return step;
  if (
    arithmetic_text &&
    kind != BOUNDARY_ARITHMETIC &&
    ((c == ']' && frame->closer != ']') || (c == ')' && frame->closer != ')'))
  )
    return BOUNDARY_STEP_FAIL;
  if (kind == BOUNDARY_SUBSCRIPT && c == ')' && frame->parentheses) {
    frame->parentheses--;
    advance(in);
    return BOUNDARY_STEP_NEXT;
  }
  if (boundary_closer(frame, c, closing_brace)) {
    bool brace_group = kind == BOUNDARY_SHELL_GROUP && c == '}';
    advance(in);
    if (!boundary_pop(probe, in)) return BOUNDARY_STEP_FAIL;
    if (brace_group) boundary_always(in);
    return BOUNDARY_STEP_NEXT;
  }
  if (numeric_range) {
    skip_numeric_range(in);
    frame->word = false;
    return BOUNDARY_STEP_NEXT;
  }
  bool shell_word_group = kind == BOUNDARY_WORD_GROUP && in_set(c, ";&<>}");
  if (shell_word_group || boundary_word_end(probe, frame, in)) {
    if (!shell_word_group) return BOUNDARY_STEP_FAIL;
    if (
      !(c == '}' && scalar_assignment_context(frame->word_kind)) &&
      grouped_word_end(in)
    )
      return boundary_result(boundary_pop(probe, in));
  }
  if (
    c == '(' &&
    boundary_word_part(kind) &&
    empty_parentheses(in) &&
    (step = boundary_function_parentheses(probe, in)) != BOUNDARY_STEP_PASS
  )
    return step;
  if (kind == BOUNDARY_SUBSCRIPT && !arithmetic_text && c == '(')
    frame->parentheses++;
  else if (boundary_opener(frame, c, command, arithmetic_text))
    return boundary_open_group(probe, in, command);
  frame->word = false;
  advance(in);
  return BOUNDARY_STEP_NEXT;
}

static bool
read_boundary(struct BoundaryProbe *probe, struct LogicalLexer *in) {
  while (probe->count && in->result == SOURCE_CHARACTER)
    if (boundary_step(probe, in) == BOUNDARY_STEP_FAIL) return false;
  return probe->count == 0;
}

static bool read_condition_word(struct LogicalLexer *in) {
  struct LogicalLexer ahead;
  if (!logical_fork(&ahead, in, in->consumed, in->cursor.stage_count, NULL, 0))
    return false;
  struct BoundaryProbe probe = {0};
  bool found =
    boundary_push(&probe, &ahead, BOUNDARY_CONDITION_WORD, SOURCE_END_BOUNDARY);
  if (found) {
    read_boundary(&probe, &ahead);
    found = probe.count == 1 &&
      ahead.result != SOURCE_FAILURE &&
      ahead.consumed > in->consumed &&
      word_boundary(&ahead, WORD_BEGIN);
  }
  size_t end = ahead.consumed;
  probe_clear(&probe);
  logical_clear(&ahead);
  if (found) advance_to(in, end);
  return found;
}

static bool read_subscript_boundary(
  struct BoundaryProbe *probe,
  struct LogicalLexer *in,
  enum ProbeKind purpose,
  bool word_boundary,
  enum SourceQuoting quoting
) {
  advance(in);
  enum BoundaryKind kind = purpose == PROBE_ARRAY_KEY ? BOUNDARY_KEY
    : purpose == PROBE_ASSIGNMENT_TARGET ? BOUNDARY_ASSIGNMENT_TARGET
                                         : BOUNDARY_SUBSCRIPT;
  if (!boundary_push(probe, in, kind, ']')) return false;
  probe->frames[0].word_boundary = word_boundary;
  probe->frames[0].quoting = quoting;
  probe->frames[0].arithmetic = quoting == SOURCE_ARITHMETIC;
  return read_boundary(probe, in);
}

static size_t nested_boundary_end(
  struct LogicalLexer *in,
  bool arithmetic_source,
  bool *incomplete
) {
  if (incomplete) *incomplete = true;
  struct LogicalLexer ahead;
  if (!lookahead_fork(in, &ahead)) return 0;
  bool expansion = current(&ahead) == '$';
  bool process = process_prefix(&ahead, true);
  if (expansion || process) advance(&ahead);
  int32_t c = current(&ahead);
  size_t end = 0;
  bool arithmetic = !process && c == '(' && arithmetic_start(&ahead, &end);
  struct BoundaryProbe probe = {0};
  bool found = end != 0;
  if (!arithmetic) {
    enum BoundaryKind kind = c == '`' ? BOUNDARY_BACKQUOTE
      : c == '"'                      ? BOUNDARY_DOUBLE
      : c == '{'                      ? BOUNDARY_PARAMETER
      : c == '\'' ? expansion ? BOUNDARY_DOLLAR_SINGLE : BOUNDARY_SINGLE
      : !process && c == '[' ? BOUNDARY_ARITHMETIC
                             : BOUNDARY_COMMAND;
    advance(&ahead);
    found = boundary_push(&probe, &ahead, kind, closing_delimiter(c));
    if (found) {
      if (arithmetic_source && kind == BOUNDARY_PARAMETER) {
        probe.frames[0].arithmetic = true;
        probe.frames[0].quoting = SOURCE_PARAMETER_IMPLICIT;
      }
      found = read_boundary(&probe, &ahead);
    }
    end = ahead.consumed;
  }
  probe_clear(&probe);
  if (incomplete && !found && !arithmetic)
    *incomplete = ahead.result != SOURCE_CHARACTER;
  lookahead_release(in, &ahead);
  return found ? end : 0;
}

static bool read_nested_boundary(
  struct LogicalLexer *in,
  bool arithmetic_source,
  bool *incomplete
) {
  size_t end = nested_boundary_end(in, arithmetic_source, incomplete);
  if (end) advance_to(in, end);
  return end != 0;
}

static size_t subscript_boundary(
  struct LogicalLexer *in,
  enum ProbeKind purpose,
  bool word_boundary,
  enum SourceQuoting quoting,
  const struct Scanner *owner,
  size_t *word_parentheses
) {
  struct NativeInput *native = in->native;
  if (lookahead_exhausted(native)) return 0;
  size_t position = logical_raw_position(in);
  uint8_t kind =
    (uint8_t)(purpose | word_boundary << 2 | (unsigned)quoting << 3);
  bool memoize = !owner && !word_parentheses;
  if (memoize) {
    const struct ProbeMemo *memo = probe_memo_find(native, position, kind, in);
    if (memo) return memo->end;
  }
  struct LogicalLexer ahead;
  if (!lookahead_fork(in, &ahead)) return 0;
  bool exhausted = native->depth_exhausted;
  native->depth_exhausted = false;
  struct BoundaryProbe probe = {.owner = owner};
  bool result =
    read_subscript_boundary(&probe, &ahead, purpose, word_boundary, quoting);
  size_t end = result ? ahead.consumed : 0;
  if (result && word_boundary && word_parentheses)
    *word_parentheses = probe.frames[0].parentheses;
  probe_clear(&probe);
  lookahead_release(in, &ahead);
  if (memoize && !native->depth_exhausted)
    probe_memo_store(native, position, kind, in, end, result);
  native->depth_exhausted |= exhausted;
  return end;
}

static enum Token read_keyword(struct LogicalLexer *in, bool timed) {
  static const struct {
    const char *word;
    enum Token token;
  } words[] = {
    {"if", IF_KEYWORD},
    {"case", CASE_KEYWORD},
    {"esac", ESAC_KEYWORD},
    {"then", THEN_KEYWORD},
    {"elif", ELIF_KEYWORD},
    {"else", ELSE_KEYWORD},
    {"fi", FI_KEYWORD},
    {"for", FOR_KEYWORD},
    {"in", IN_KEYWORD},
    {"do", DO_KEYWORD},
    {"done", DONE_KEYWORD},
    {"while", WHILE_KEYWORD},
    {"until", UNTIL_KEYWORD},
    {"repeat", REPEAT_KEYWORD},
    {"select", SELECT_KEYWORD},
    {"foreach", FOREACH_KEYWORD},
    {"end", END_KEYWORD},
    {"function", FUNCTION_KEYWORD},
    {"always", ALWAYS_KEYWORD},
    {"time", TIME_KEYWORD},
    {"coproc", COPROC_KEYWORD},
    {"declare", DECLARE_KEYWORD},
    {"export", EXPORT_KEYWORD},
    {"float", FLOAT_KEYWORD},
    {"integer", INTEGER_KEYWORD},
    {"local", LOCAL_KEYWORD},
    {"readonly", READONLY_KEYWORD},
    {"typeset", TYPESET_KEYWORD},
  };
  struct LogicalPosition start = logical_position(in);
  char word[32];
  size_t length = 0;
  while (
    in->result == SOURCE_CHARACTER &&
    name_character(current(in)) &&
    length + 1 < sizeof(word)
  ) {
    word[length++] = (char)current(in);
    advance(in);
  }
  word[length] = '\0';
  if (command_word_end(in))
    for (size_t i = 0; i < sizeof(words) / sizeof(*words); ++i) {
      if (strcmp(word, words[i].word) != 0) continue;
      enum Token token = words[i].token;
      if (token == TIME_KEYWORD && timed) break;
      return token;
    }
  logical_restore_position(in, &start);
  return TOKEN_COUNT;
}

static bool
read_precommand_option(struct LogicalLexer *in, bool *end, bool *operand) {
  size_t stage_index = in->cursor.stage_count - 1;
  bool disabled = in->cursor.stages[stage_index].disabled;
  int32_t quote = 0;
  bool dollar = false;
  size_t count = 0;
  bool option = false, letters = true, argument = false, terminator = false;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (!quote && boundary(c)) break;
    if (!quote && dollar_quote_start(in)) {
      advance(in);
      c = current(in);
      dollar = true;
    }
    if ((c == '\'' || c == '"') && (!quote || quote == c)) {
      quote = quote ? 0 : c;
      advance(in);
      if (c == '\'') {
        struct SourceStage stage = source_stage(SOURCE_REMOVE_CONTINUATIONS);
        stage.disabled = disabled || quote != 0;
        if (!logical_replace_view(in, stage_index, &stage, 1)) return false;
      }
      if (!quote) dollar = false;
      continue;
    }
    if (c == '\\' && dollar) {
      struct DollarEscape escape;
      if (!dollar_escape(in, &escape) || !escape.valid) return false;
      if (!escape.length) continue;
      c = escape.bytes[0];
    } else {
      advance(in);
      if (
        c == '\\' &&
        logical_inside(in) &&
        (!quote || (quote == '"' && double_quote_escape(current(in))))
      ) {
        c = current(in);
        advance(in);
      }
    }
    if (count == 0) {
      option = c == '-';
      if (!option) break;
    } else {
      terminator = count == 1 && c == '-';
      argument = letters && c == 'a';
      letters = letters && (c == 'c' || c == 'l');
    }
    count++;
  }
  bool complete = !quote && command_word_end(in);
  *end = terminator && count == 2 && complete;
  *operand = argument && complete;
  return option && count > 1;
}

static bool
precommand_option(struct LogicalLexer *in, bool *end, bool *operand) {
  if (!in_set(current(in), "-'\"\\$")) return false;
  struct LogicalLexer ahead;
  if (!logical_fork(&ahead, in, in->consumed, in->cursor.stage_count, NULL, 0))
    return false;
  bool option = read_precommand_option(&ahead, end, operand);
  logical_clear(&ahead);
  return option;
}

static enum Token
precommand_name(struct LogicalLexer *in, const bool *valid, bool word_only) {
  static const struct {
    const char *name;
    enum Token token;
  } names[] = {
    {"builtin", PRECOMMAND_PLAIN_NAME},
    {"noglob", PRECOMMAND_PLAIN_NAME},
    {"nocorrect", PRECOMMAND_NOCORRECT_NAME},
    {"-", PRECOMMAND_PLAIN_NAME},
    {"exec", PRECOMMAND_EXEC_NAME},
    {"command", PRECOMMAND_COMMAND_NAME},
  };
  struct LogicalPosition saved = logical_position(in);
  for (size_t i = 0; i < sizeof(names) / sizeof(*names); ++i) {
    if (
      valid[names[i].token] &&
      (!valid[NAME] || names[i].token == PRECOMMAND_NOCORRECT_NAME) &&
      !(word_only && names[i].token == PRECOMMAND_NOCORRECT_NAME) &&
      matches(in, names[i].name) &&
      command_word_end(in)
    )
      return names[i].token;
    logical_restore_position(in, &saved);
  }
  return TOKEN_COUNT;
}

struct Scan {
  struct Scanner *s;
  struct LogicalLexer *in;
  const bool *valid;
  int32_t c;
  struct Document *doc;
  struct Context outside;
  struct Context *top;
  enum Token context;
  const struct Context *owner;
  enum SourceQuoting quoting;
  bool opens_condition;
  bool opens_negation;
  bool process;
  bool numeric_range;
  bool pattern_parenthesis;
  bool key_group;
  bool array_open;
  bool continues;
  bool in_body;
  bool in_word;
  bool quoted;
  bool grouped;
  bool subscript_prefix;
  bool subscript_start;
  size_t subscript_end;
  size_t word_parentheses;
  const struct Context *source_modifier;
  bool special_parameter;
  bool reference_name;
  bool rejected;
  bool raw_scanned;
};

static const struct Context *operand_modifier(const struct Scan *scan) {
  return modifier_operand(scan->owner) ? scan->owner : scan->source_modifier;
}

static bool word_part_context(enum Token token) {
  return token == UNEXPANDED_WORD_BEGIN ||
    token == UNEXPANDED_BRACE_OPEN ||
    token == UNEXPANDED_SQUARE_OPEN ||
    token == UNEXPANDED_ARITHMETIC_OPEN ||
    token == UNEXPANDED_PAREN_OPEN ||
    word_context(token) ||
    assignment_context(token) ||
    subscript_context(token) ||
    pattern_context(token) ||
    modifier_context(token) ||
    key_context(token) ||
    token == SUBSCRIPT_PREFIX_OPEN ||
    token == PARAMETER_FLAGS_OPEN ||
    token == SUBSCRIPT_FLAGS_OPEN ||
    token == FLAG_ARGUMENT_OPEN ||
    token == PARAMETER_OPEN ||
    token == PROCESS_ID_BRACE_OPEN ||
    token == PARAMETER_REPLACEMENT_OPERATOR ||
    token == PARAMETER_SUBSTRING_OPERATOR ||
    token == REGEX_BEGIN ||
    token == CASE_PATTERN_BEGIN ||
    token == NUMERIC_RANGE_OPEN;
}

static bool here_escape(const struct Document *doc, int32_t next) {
  return next == '$' ||
    next == '`' ||
    next == '\\' ||
    delimiter_starts(doc, next);
}

static bool flag_argument_boundary(
  const struct Scanner *s,
  struct LogicalLexer *in,
  const struct Context *top,
  enum SourceQuoting quoting
) {
  int32_t c = current(in);
  if (enclosing_source_end(s, in, s->count - 1, top->delimiter == ')'))
    return true;
  if (quoting == SOURCE_DOUBLE_QUOTED) return c == '"';
  if (quoting == SOURCE_HERE_DOCUMENT) return c == '\n';
  return top->delimiter != ')' && boundary(c);
}

static bool subscript_word_bounded(const struct Scan *scan) {
  enum Token context = scan->context;
  return !scan->quoting &&
    !scan->quoted &&
    context != PARAMETER_OPEN &&
    context != PROCESS_ID_BRACE_OPEN &&
    !subscript_context(context) &&
    context != FLAG_ARGUMENT_OPEN &&
    !arithmetic_context(context) &&
    context != PARAMETER_REPLACEMENT_OPERATOR &&
    context != PARAMETER_SUBSTRING_OPERATOR &&
    !modifier_context(context) &&
    context != PATTERN_GROUP_OPEN &&
    context != PATTERN_FLAGS_OPEN &&
    context != GLOB_QUALIFIER_OPEN &&
    context != ARRAY_KEY_GROUP_OPEN;
}

static enum Token reject(struct Scan *scan) {
  scan->rejected = true;
  return TOKEN_COUNT;
}

static enum Token control_keyword(struct LogicalLexer *in) {
  struct LogicalPosition start = logical_position(in);
  skip_horizontal(in);
  enum Token token = read_keyword(in, false);
  logical_restore_position(in, &start);
  switch (token) {
    case THEN_KEYWORD:
    case DO_KEYWORD:
    case FI_KEYWORD:
    case ELSE_KEYWORD:
    case ELIF_KEYWORD:
    case DONE_KEYWORD:
    case ESAC_KEYWORD:
    case END_KEYWORD:
      return token;
    default:
      return TOKEN_COUNT;
  }
}

static enum Token scan_documents(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  if (valid[LAYOUT_END]) return LAYOUT_END;
  if (valid[ARITHMETIC_BASE_END]) return ARITHMETIC_BASE_END;
  if (valid[FUNCTION_ARGUMENTS_BEGIN]) return FUNCTION_ARGUMENTS_BEGIN;
  if (valid[FUNCTION_ARGUMENTS_RESUME]) return FUNCTION_ARGUMENTS_RESUME;
  if (!s->word_only && (valid[CONTROL_END] || valid[FUNCTION_ARGUMENTS_END])) {
    enum Token control = control_keyword(in);
    if (control != TOKEN_COUNT && !valid[control]) {
      if (valid[CONTROL_END]) return CONTROL_END;
      if (valid[FUNCTION_ARGUMENTS_END]) return FUNCTION_ARGUMENTS_END;
    }
  }
  if (valid[DELIMITER_END]) {
    struct Document *d = declaring_document(s);
    if (d && d->delimiter_remaining == 0) return DELIMITER_END;
  }
  if (
    valid[DELIMITER_BEGIN] &&
    !horizontal(c) &&
    c != '\n' &&
    in->result == SOURCE_CHARACTER
  ) {
    if (read_delimiter(s, in)) {
      in->consumed = 0;
      return DELIMITER_BEGIN;
    }
    return reject(scan);
  }
  if (
    valid[HERE_SEQUENCE_BEGIN] &&
    pending_document(s) &&
    (c == '\n' || (c == '#' && comment_kind(in) == COMMENT_TEXT))
  )
    return HERE_SEQUENCE_BEGIN;
  if (valid[HERE_SEQUENCE_END] && !pending_document(s))
    return HERE_SEQUENCE_END;
  if (valid[DOCUMENT_BEGIN]) {
    struct Document *d = pending_document(s);
    if (d) {
      in->consumed = 0;
      d->active = true;
      return DOCUMENT_BEGIN;
    }
  }
  struct Document *doc = active_document(s);
  if (!doc) return TOKEN_COUNT;
  if (!doc->ending) {
    struct DocumentInput *documents = in->native->boundary_payload;
    for (size_t i = 0; i < documents->count; ++i) {
      const struct DocumentBoundary *bound = &documents->boundaries[i];
      if (
        bound->document == (size_t)(doc - s->documents) &&
        bound->found &&
        bound->end == 0
      )
        doc->found = true;
    }
    if (
      !doc->found &&
      in->result == SOURCE_CHARACTER &&
      !document_backquote_end(s, in)
    )
      return TOKEN_COUNT;
  }
  if (valid[HERE_END_BEGIN] && doc->found && !doc->ending)
    return HERE_END_BEGIN;
  if (valid[DOCUMENT_FINISH] && !doc->found) return DOCUMENT_FINISH;
  if (!doc->ending) return TOKEN_COUNT;
  if (
    valid[HERE_END_FINISH] &&
    (doc->end_line ||
      in->result != SOURCE_CHARACTER ||
      document_backquote_end(s, in) ||
      (doc->length == 0 && c != '\n'))
  )
    return HERE_END_FINISH;
  if (
    valid[HERE_DOCUMENT_END_TEXT] &&
    c != '\n' &&
    in->result == SOURCE_CHARACTER &&
    !document_backquote_end(s, in)
  ) {
    skip_line(in);
    return HERE_DOCUMENT_END_TEXT;
  }
  if (valid[NEWLINE] && c == '\n') {
    advance(in);
    return NEWLINE;
  }
  if (valid[HERE_END_FINISH]) return HERE_END_FINISH;
  return TOKEN_COUNT;
}

static bool group_closes(const struct Scan *scan);
static bool group_cut(const struct Scan *scan);

static void scan_prepare(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  scan->doc = active_document(s);
  scan->opens_condition = condition_open_start(in);
  scan->opens_negation = c == '!' && opens_command_word(in, 1);
  scan->process = process_start(s, in);
  scan->owner = word_source_owner(s);
  scan->numeric_range = c == '<' && numeric_range_start(in);
  scan->pattern_parenthesis = c == '(' && !empty_parentheses(in);
  scan->continues = scan->process ||
    scan->numeric_range ||
    scan->pattern_parenthesis ||
    (c == '(' && valid[COMMAND_OPEN]) ||
    (c == ')' && closed_source_group(s, c));
  scan->top = s->count ? &s->contexts[s->count - 1] : &scan->outside;
  scan->context = scan->top->opener;
  scan->source_modifier = modifier_source_owner(s, false);
  scan->in_body =
    scan->doc && !scan->doc->ending && scan->context == DOCUMENT_BEGIN;
  scan->in_word = word_part_context(scan->context);
  scan->quoted = quote_context(scan->context);
  scan->quoting = source_quoting(s);
  if (
    scan->quoting == SOURCE_PARAMETER_IMPLICIT &&
    s->parameter_count &&
    !parameter_source_delegated(s) &&
    s->parameter_frames[s->parameter_count - 1].quoting == SOURCE_DOUBLE_QUOTED
  )
    scan->quoting = SOURCE_PARAMETER_QUOTED;
  scan->grouped = word_source_grouped(s);
  scan->array_open = c == '(' && valid[ARRAY_OPEN] && !s->continued;
  scan->key_group = c == '(' &&
    valid[ARRAY_KEY_GROUP_OPEN] &&
    !subscript_context(scan->context) &&
    !arithmetic_context(scan->context) &&
    group_closes(scan);
  bool bracket = c == '[' &&
    !modifier_separator(s, c) &&
    !(s->positional && valid[UNBRACED_SUBSCRIPT_OPEN]);
  bool prefix_context = scan->context == ARRAY_KEY_OPEN ||
    scan->context == PATTERN_BRACKET_OPEN ||
    scan->context == SUBSCRIPT_PREFIX_OPEN;
  bool subscript_valid =
    valid[SUBSCRIPT_OPEN] || valid[UNBRACED_SUBSCRIPT_OPEN];
  bool arithmetic_bracket =
    scan->quoting == SOURCE_ARITHMETIC || s->paired_process_id;
  bool prefix = valid[SUBSCRIPT_PREFIX_OPEN] && !arithmetic_bracket;
  bool delimited =
    (valid[SUBSCRIPT_OPEN] &&
      (!arithmetic_context(scan->context) || scan->top->arguments)) ||
    (valid[UNBRACED_SUBSCRIPT_OPEN] && arithmetic_bracket);
  bool probe = bracket &&
    !(prefix && prefix_context) &&
    (prefix || (subscript_valid && !key_context(scan->context) && !delimited));
  scan->subscript_end = probe ? subscript_boundary(
                                  in,
                                  PROBE_SUBSCRIPT,
                                  subscript_word_bounded(scan),
                                  scan->quoting,
                                  s,
                                  &scan->word_parentheses
                                )
                              : 0;
  scan->subscript_prefix =
    prefix && bracket && (prefix_context || !scan->subscript_end);
  scan->subscript_start = subscript_valid &&
    bracket &&
    !key_context(scan->context) &&
    !scan->subscript_prefix &&
    (delimited || scan->subscript_end);
  scan->special_parameter =
    valid[SPECIAL_PARAMETER] && special_parameter_character(c);
  scan->reference_name =
    scan->special_parameter || (valid[SPECIAL_PARAMETER] && name_character(c));
}

static bool glob_source_start(const struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  int32_t c = current(in);
  return quoted_part_start(c) ||
    c == '(' ||
    brace_expansion_start(in, scan->owner, scan->grouped) ||
    expansion_start(in);
}

static bool source_part_start(const struct Scan *scan) {
  return glob_source_start(scan) || process_start(scan->s, scan->in);
}

static bool signed_sequence_tail(struct LogicalLexer *in, bool initial) {
  for (unsigned i = 0; i < 3; ++i) {
    if (in_set(current(in), "+-")) advance(in);
    if (!digit(current(in))) return false;
    skip_digits(in);
    if (current(in) == '}') return !initial || i > 0;
    if (current(in) != '.' || logical_peek(in) != '.') return false;
    advance(in);
    advance(in);
  }
  return false;
}

static enum Token brace_separator_token(const struct Scan *scan) {
  int32_t c = current(scan->in);
  if (c != ',' && (c != '.' || logical_peek(scan->in) != '.'))
    return TOKEN_COUNT;
  if (scan->context == BRACE_EXPANSION_OPEN) {
    enum Token token = c == ',' ? BRACE_COMMA : BRACE_SEQUENCE_SEPARATOR;
    if (scan->valid[token]) return token;
  }
  return scan->valid[BRACE_SEPARATOR] ? BRACE_SEPARATOR : TOKEN_COUNT;
}

static enum Token brace_source_token(struct Scan *scan) {
  if (scan->quoting) return TOKEN_COUNT;
  int32_t c = current(scan->in);
  if (c == '}')
    return scan->valid[BRACE_SOURCE_CLOSE] &&
        !modifier_separator(scan->s, c) &&
        closed_source_group(scan->s, c)
      ? BRACE_SOURCE_CLOSE
      : TOKEN_COUNT;
  enum Token token = brace_separator_token(scan);
  return token != TOKEN_COUNT &&
      group_source_owner(scan->s, BRACE_EXPANSION_OPEN)
    ? token
    : TOKEN_COUNT;
}

static enum Token advance_brace_token(struct Scan *scan, enum Token token) {
  advance(scan->in);
  if (scan->c == '.') advance(scan->in);
  return token;
}

static enum Token scan_brace_source(struct Scan *scan) {
  enum Token token = brace_source_token(scan);
  return token == TOKEN_COUNT ? TOKEN_COUNT : advance_brace_token(scan, token);
}

static enum Token scan_expansion_open(struct Scan *scan, enum Token token);

static enum Token scan_structure(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  bool assignment = valid[ASSIGNMENT_BEGIN] && !s->word_only;
  if (
    (assignment ||
      valid[DECLARATION_ASSIGNMENT_BEGIN] ||
      valid[DECLARATION_WORD_BEGIN]) &&
    assignment_start(in, false, NULL)
  ) {
    if (valid[DECLARATION_ASSIGNMENT_BEGIN])
      return DECLARATION_ASSIGNMENT_BEGIN;
    return assignment ? ASSIGNMENT_BEGIN : reject(scan);
  }
  if (valid[ARRAY_ELEMENT_BEGIN] && assignment_start(in, true, NULL))
    return ARRAY_ELEMENT_BEGIN;
  if (scan->subscript_prefix) {
    advance(in);
    return SUBSCRIPT_PREFIX_OPEN;
  }
  if (valid[ARITHMETIC_FOR_BEGIN] && arithmetic_for_start(in, NULL))
    return ARITHMETIC_FOR_BEGIN;
  if (
    (valid[ARITHMETIC_EXPRESSION_BEGIN] ||
      (valid[ARITHMETIC_BEGIN] && !s->word_only)) &&
    arithmetic_start(in, NULL)
  )
    return valid[ARITHMETIC_EXPRESSION_BEGIN]
      ? scan_expansion_open(scan, ARITHMETIC_EXPRESSION_BEGIN)
      : ARITHMETIC_BEGIN;
  if (valid[ARITHMETIC_END]) return ARITHMETIC_END;
  if (
    valid[CASE_PATTERN_OPEN] && c == '(' && case_pattern_prefix(in, scan->owner)
  ) {
    if (!scan->pattern_parenthesis) return reject(scan);
    advance(in);
    return CASE_PATTERN_OPEN;
  }
  if (
    valid[FOR_WORDS_OPEN] &&
    c == '(' &&
    !empty_parentheses(in) &&
    !arithmetic_start(in, NULL)
  ) {
    advance(in);
    return FOR_WORDS_OPEN;
  }
  if (valid[CONDITION_BEGIN] && !s->word_only && scan->opens_condition)
    return CONDITION_BEGIN;
  if (
    valid[REGEX_BEGIN] &&
    c != '#' &&
    in->result == SOURCE_CHARACTER &&
    !regex_boundary(s, in, NULL) &&
    !condition_close_start(in)
  )
    return REGEX_BEGIN;
  return TOKEN_COUNT;
}

static enum Token scan_word_end(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  bool ends =
    word_source_end(in, scan->owner, scan->grouped) && !scan->continues;
  if (
    (valid[ASSIGNMENT_END] || valid[ARRAY_ELEMENT_END]) &&
    (in->result != SOURCE_CHARACTER || (ends && !scan->array_open))
  )
    return valid[ARRAY_ELEMENT_END] ? ARRAY_ELEMENT_END : ASSIGNMENT_END;
  if (valid[WORD_END] && (!logical_inside(in) || ends)) return WORD_END;
  return TOKEN_COUNT;
}

static struct Context *unexpanded_owner(struct Scan *scan) {
  struct Scanner *s = scan->s;
  size_t i = s->count;
  while (i > 1 && s->contexts[i - 1].opener == UNEXPANDED_PAREN_OPEN) i--;
  if (i > 1 && s->contexts[i - 1].opener == UNEXPANDED_WORD_BEGIN) i--;
  return i ? &s->contexts[i - 1] : scan->top;
}

static struct Context *unexpanded_square(struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    struct Context *context = &s->contexts[i - 1];
    if (context->opener == UNEXPANDED_SQUARE_OPEN) return context;
    if (context->opener != UNEXPANDED_PAREN_OPEN) break;
  }
  return NULL;
}

static bool unexpanded_group_end(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  int32_t c = current(in);
  if (c == '(') {
    struct Document *d = declaring_document(scan->s);
    return d && !d->delimiter_remaining;
  }
  return c != ')' &&
    !(c == '}' && unexpanded_owner(scan)->braces) &&
    !unexpanded_square(scan->s) &&
    scan->s->count &&
    enclosing_source_end(scan->s, in, scan->s->count - 1, true);
}

static bool unexpanded_word_end(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  if (!logical_inside(in)) return true;
  struct Context *owner = unexpanded_owner(scan);
  int32_t c = current(in);
  bool grouped = scan->grouped;
  switch (owner->opener) {
    case SUBSCRIPT_OPEN:
    case ARRAY_KEY_OPEN:
      return c == ']' && !scan->top->brackets;
    case ARITHMETIC_BEGIN:
      return c == ')' || c == ';';
    case REGEX_BEGIN:
      return c != '(' && regex_boundary(scan->s, in, owner);
    case CASE_PATTERN_BEGIN:
      if (c == '|') return true;
      grouped = owner->delimiter == '(';
      break;
    default:
      break;
  }
  if (c == '}' && owner->braces) return false;
  return word_source_end(in, owner, grouped) && command_word_end(in);
}

static enum Token scan_unexpanded(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  if (
    valid[UNEXPANDED_WORD_BEGIN] &&
    within_here_delimiter(scan->s) &&
    !scan->array_open &&
    !unexpanded_word_end(scan)
  )
    return UNEXPANDED_WORD_BEGIN;
  if (valid[UNEXPANDED_WORD_END] && unexpanded_word_end(scan))
    return UNEXPANDED_WORD_END;
  if (
    valid[UNEXPANDED_GROUP_END] &&
    !scan->continues &&
    unexpanded_group_end(scan)
  )
    return UNEXPANDED_GROUP_END;
  if (c == '$') {
    int32_t next = logical_peek(in);
    enum Token token = TOKEN_COUNT;
    if (next == '{' || next == '[') token = UNEXPANDED_DOLLAR;
    else if (next == '(' && valid[UNEXPANDED_ARITHMETIC_DOLLAR]) {
      struct LogicalPosition saved = logical_position(in);
      advance(in);
      bool arithmetic = arithmetic_start(in, NULL);
      logical_restore_position(in, &saved);
      if (arithmetic) token = UNEXPANDED_ARITHMETIC_DOLLAR;
    }
    if (token != TOKEN_COUNT && valid[token]) {
      advance(in);
      return token;
    }
  }
  return TOKEN_COUNT;
}

static enum Token scan_here_body(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  if (scan->in_body) {
    enum Token text =
      scan->doc->quoted ? QUOTED_HERE_DOCUMENT_TEXT : HERE_DOCUMENT_TEXT;
    if (valid[text] && (scan->doc->quoted || within_here_delimiter(scan->s))) {
      while (logical_inside(in)) advance(in);
      return in->consumed ? text : reject(scan);
    }
  }
  if (
    declaring_document(scan->s) &&
    scan->c == '`' &&
    valid[HERE_DOCUMENT_DELIMITER_QUOTED]
  ) {
    advance(in);
    while (logical_inside(in) && current(in) != '`') {
      bool escaped = current(in) == '\\';
      advance(in);
      if (escaped && logical_inside(in)) advance(in);
    }
    if (!logical_inside(in)) return reject(scan);
    advance(in);
    return HERE_DOCUMENT_DELIMITER_QUOTED;
  }
  return TOKEN_COUNT;
}

static bool key_source_end(const struct Scan *scan, size_t count) {
  if (current(scan->in) == '}' && scan->top->braces) return false;
  if (group_cut(scan)) return false;
  if (
    current(scan->in) == ']' &&
    scan->context == SUBSCRIPT_PREFIX_OPEN &&
    scan->top->brackets > 1 &&
    count == scan->s->count
  )
    count--;
  return enclosing_source_end(scan->s, scan->in, count, false);
}

static bool deferred_subscript_command(const struct Scanner *s) {
  bool command = false;
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    if (substitution_context(context->opener)) command = true;
    if (
      command &&
      context->opener == SUBSCRIPT_OPEN &&
      context->subscript_form == DEFERRED_SUBSCRIPT
    )
      return true;
  }
  return false;
}

static bool word_completes_subscript(const struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  struct Scanner outer = *scan->s;
  outer.count--;
  struct LogicalLexer ahead;
  if (!lookahead_fork(in, &ahead)) return false;
  if (current(&ahead) == '"') {
    if (outer.count) outer.count--;
    advance(&ahead);
  }
  size_t brackets = scan->top->brackets, parentheses = scan->top->parentheses;
  size_t braces = scan->top->braces;
  struct BoundaryProbe probe = {.owner = &outer};
  if (boundary_push(&probe, &ahead, BOUNDARY_SUBSCRIPT, SOURCE_END_BOUNDARY)) {
    probe.frames[0].parentheses = parentheses;
    while (brackets && probe.count && logical_inside(&ahead)) {
      int32_t c = current(&ahead);
      enum BoundaryKind kind = boundary_top(&probe)->kind;
      bool text = probe.count == 1 ||
        (probe.count == 2 &&
          (kind == BOUNDARY_SINGLE ||
            kind == BOUNDARY_DOUBLE ||
            kind == BOUNDARY_DOLLAR_SINGLE));
      if (
        text &&
        c == '\\' &&
        kind == BOUNDARY_SINGLE &&
        in_set(logical_peek(&ahead), "\\[]()")
      ) {
        advance(&ahead);
        advance(&ahead);
        continue;
      }
      if (text && c == '}' && braces) {
        braces--;
        advance(&ahead);
        continue;
      }
      if (text && in_set(c, "[]()")) {
        if (!count_subscript_delimiter(c, &brackets, &parentheses)) break;
        if (c == '[' || c == ']') {
          advance(&ahead);
          continue;
        }
      }
      if (boundary_step(&probe, &ahead) == BOUNDARY_STEP_FAIL) break;
    }
  }
  probe_clear(&probe);
  lookahead_release(in, &ahead);
  return !brackets;
}

static struct Context *subscript_group_source_owner(const struct Scan *scan) {
  int32_t c = current(scan->in);
  if (
    !scan->owner ||
    !subscript_context(scan->owner->opener) ||
    (c != ')' && c != '}')
  )
    return NULL;
  return group_source_owner(
    scan->s,
    c == '}' ? BRACE_EXPANSION_OPEN : PATTERN_GROUP_OPEN
  );
}

static bool read_subscript_parameter_text(struct LogicalLexer *in) {
  struct LogicalPosition start = logical_position(in);
  advance(in);
  advance(in);
  size_t parentheses = 0;
  bool unmatched = false;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (c == '}') {
      if (!unmatched && !parentheses) break;
      advance(in);
      return true;
    }
    if (
      in_set(c, "{[") ||
      quoted_part_start(c) ||
      expansion_start(in) ||
      process_prefix(in, true)
    )
      break;
    if (c == '(') parentheses++;
    else if (c == ')') {
      if (parentheses) parentheses--;
      else unmatched = true;
    }
    advance(in);
  }
  logical_restore_position(in, &start);
  return false;
}

static enum Token subscript_text_token(const struct Scan *scan) {
  if (scan->valid[LITERAL] && subscript_pattern(scan->s)) return LITERAL;
  return scan->valid[SUBSCRIPT_TEXT] ? SUBSCRIPT_TEXT : TOKEN_COUNT;
}

static enum Token scan_subscript_group_source(struct Scan *scan) {
  struct Context *owner = subscript_group_source_owner(scan);
  if (!owner) return TOKEN_COUNT;
  enum Token token = subscript_text_token(scan);
  if (token == TOKEN_COUNT) return TOKEN_COUNT;
  if (scan->c == '}') owner->braces--;
  else owner->parentheses--;
  advance(scan->in);
  return token;
}

static enum Token scan_source_end(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  bool prefix_continues =
    scan->numeric_range || (scan->pattern_parenthesis && scan->key_group);
  if (
    scan->context == SUBSCRIPT_PREFIX_OPEN &&
    valid[SUBSCRIPT_PREFIX_END] &&
    (!scan->top->brackets ||
      (!prefix_continues && key_source_end(scan, s->count)))
  ) {
    if (scan->top->braces && !scan->process) return reject(scan);
    if (
      !scan->top->brackets ||
      (c == ']' && enclosing_source_end(s, in, s->count - 1, false)) ||
      (((c == '"' && scan->quoting == SOURCE_DOUBLE_QUOTED) || scan->process) &&
        word_completes_subscript(scan)) ||
      deferred_subscript_command(s)
    )
      return SUBSCRIPT_PREFIX_END;
    if (c == ']' && scan->top->brackets == 1 && !scan->top->parentheses)
      advance(in);
    return SUBSCRIPT_CLOSE;
  }
  enum Token group_end = valid[PATTERN_GROUP_END] && c != ')'
    ? PATTERN_GROUP_END
    : valid[SUBSCRIPT_PAREN_END] && c == '}'               ? SUBSCRIPT_PAREN_END
    : valid[SUBSCRIPT_BRACE_END] && (c == ')' || c == ']') ? SUBSCRIPT_BRACE_END
    : valid[BRACE_EXPANSION_END] && c != '}'               ? BRACE_EXPANSION_END
                                                           : TOKEN_COUNT;
  if (
    group_end != TOKEN_COUNT &&
    !(group_end == PATTERN_GROUP_END &&
      c == ']' &&
      assignment_subscript_closer(s) != TOKEN_COUNT) &&
    !scan->continues &&
    enclosing_source_end(s, in, s->count, scan->grouped)
  )
    return group_end;
  if (
    scan->context == REGEX_BEGIN &&
    valid[REGEX_END] &&
    (in->result != SOURCE_CHARACTER || regex_boundary(s, in, scan->top))
  )
    return REGEX_END;
  return TOKEN_COUNT;
}

// NUL is a valid delimiter, so it cannot signal absence.
static bool glob_delimited(const struct Context *owner) {
  return owner->opener == GLOB_ARGUMENT_BEGIN
    ? owner->arguments == GLOB_DELIMITED
    : modifier_operand(owner);
}

static enum Token scan_glob_argument(struct Scan *scan) {
  if (scan->context != GLOB_ARGUMENT_BEGIN) return TOKEN_COUNT;
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  int32_t c = scan->c;
  bool delimited = glob_delimited(top);
  if (top->initial && delimited && valid[GLOB_ARGUMENT_OPEN]) {
    advance(in);
    return GLOB_ARGUMENT_OPEN;
  }
  bool at_end =
    !scan->continues && enclosing_source_end(s, in, s->count - 1, true);
  if (
    !at_end && delimited && c == top->delimiter && valid[GLOB_ARGUMENT_CLOSE]
  ) {
    advance(in);
    return GLOB_ARGUMENT_CLOSE;
  }
  if (
    valid[GLOB_ARGUMENT_END] &&
    (at_end ||
      (top->arguments == GLOB_SOURCE && !top->initial) ||
      (!delimited &&
        !glob_source_start(scan) &&
        !glob_argument_character(
          (enum GlobArgument)top->arguments,
          c,
          top->initial
        )))
  )
    return GLOB_ARGUMENT_END;
  return TOKEN_COUNT;
}

static enum Token scan_glob_qualifier(struct Scan *scan) {
  if (
    scan->context != PATTERN_FLAGS_OPEN && scan->context != GLOB_QUALIFIER_OPEN
  )
    return TOKEN_COUNT;
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  int32_t c = scan->c;
  if (
    valid[PATTERN_FLAGS_PREFIX] &&
    top->initial &&
    c == '#' &&
    extended_replacement_pattern(s)
  ) {
    top->delimiter = '#';
    advance(in);
    return PATTERN_FLAGS_PREFIX;
  }
  if (valid[GLOB_ARGUMENT_BEGIN] && top->delimiter == 'q' && c == '[')
    top->arguments = GLOB_DELIMITED;
  if (
    valid[GLOB_ARGUMENT_BEGIN] &&
    top->arguments &&
    (glob_source_start(scan) ||
      scan->process ||
      !enclosing_source_end(s, in, s->count, true))
  ) {
    enum GlobArgument kind = (enum GlobArgument)top->arguments;
    bool source = source_part_start(scan);
    if (
      kind == GLOB_DELIMITED || source || glob_argument_character(kind, c, true)
    ) {
      if (kind == GLOB_DELIMITED && source) top->arguments = GLOB_SOURCE;
      s->argument_delimiter = c;
      return GLOB_ARGUMENT_BEGIN;
    }
    top->arguments = 0;
  }
  if (valid[GLOB_QUALIFIER_SEPARATOR] && top->delimiter == 'q' && c == ',') {
    advance(in);
    return GLOB_QUALIFIER_SEPARATOR;
  }
  bool qualifier = top->delimiter == 'q';
  enum Token name =
    top->delimiter == '#' && c == 'q' && valid[GLOB_QUALIFIER_FLAG_NAME]
    ? GLOB_QUALIFIER_FLAG_NAME
    : GLOB_FLAG_NAME;
  if (
    !valid[name] ||
    !(top->delimiter == '#' ? in_set(c, "ilIbBmMacsequU")
                            : qualifier &&
          in_set(c, "/F.@=p*%rwxAIERWXSstfe+dlUGugamcL^-MTNDnYoOP"))
  )
    return TOKEN_COUNT;
  advance(in);
  int32_t next = current(in);
  enum GlobArgument kind = GLOB_NO_ARGUMENT;
  if (!qualifier) {
    if (c == 'q') top->delimiter = 'q';
    else if (c == 'a') kind = GLOB_INTEGER;
    else if (c == 'c') kind = GLOB_RANGE;
  } else if (c == '%' && (next == 'b' || next == 'c')) {
    advance(in);
  } else if (c == 'o' || c == 'O') {
    if (next == 'e' || next == '+') {
      kind = next == 'e' ? GLOB_DELIMITED : GLOB_NAME;
      advance(in);
    } else kind = GLOB_ORDER;
  } else if (c == '+') kind = GLOB_NAME;
  else if (c == 'a' || c == 'm' || c == 'c') kind = GLOB_TIME;
  else if (c == 'L') kind = GLOB_SIZE;
  else if (c == 'd' || c == 'l' || c == 'Y') kind = GLOB_INTEGER;
  else if (c == 'u' || c == 'g')
    kind = digit(next) ? GLOB_INTEGER : GLOB_DELIMITED;
  else if (c == 'f')
    kind =
      digit(next) || next == '+' || next == '-' || next == '=' || next == '?'
      ? GLOB_MODE
      : GLOB_DELIMITED;
  else if (c == 'e' || c == 'P') kind = GLOB_DELIMITED;
  top->arguments = kind;
  return name;
}

static size_t pending_width(const struct LogicalLexer *in) {
  return in->base + (size_t)in->character.origin.end - in->consumed;
}

static bool parameter_source_character(
  struct Scanner *s,
  struct LogicalLexer *in,
  enum Token token
) {
  int32_t c = current(in);
  if (!s->parameter_count) return false;
  if (parameter_source_delegated(s)) return true;
  struct ParameterSourceFrame *top =
    &s->parameter_frames[s->parameter_count - 1];
  enum Token opener = top->opener;
  size_t opened = s->count + 1;
  if (top->remaining) {
    size_t consumed = pending_width(in);
    if (consumed > top->remaining) return false;
    top->remaining -= consumed;
    if (!top->remaining) s->parameter_count--;
    return true;
  }
  if (opener == SQ_OPEN) {
    if (c == '\'') s->parameter_count--;
    return true;
  }
  if (top->escaped) {
    top->escaped = false;
    if (opener != DQ_OPEN || double_quote_escape(c)) return true;
  }
  if (c == '\\') {
    top->dollar = false;
    top->escaped = opener != PARAMETER_OPEN ||
      !literal_backslash(top->quoting, logical_peek(in));
    return true;
  }
  if (opener == DOLLAR_SQ_OPEN || opener == BACKQUOTE_OPEN) {
    if (c == (opener == DOLLAR_SQ_OPEN ? '\'' : '`')) s->parameter_count--;
    return true;
  }
  bool dollar = top->dollar;
  top->dollar = c == '$';
  if (dollar) {
    if (c == '{')
      return parameter_source_push(
        s,
        PARAMETER_OPEN,
        top->quoting,
        token == PARAMETER_OPEN ? opened : 0
      );
    if (c == '[' || c == '(') {
      enum Token substitution =
        c == '[' ? ARITHMETIC_SQUARE_OPEN : COMMAND_OPEN;
      size_t context = token == substitution   ? opened
        : c == '(' && token == ARITHMETIC_OPEN ? s->count
                                               : 0;
      size_t remaining = 0;
      if (!context) {
        struct Context *owner = s->count ? &s->contexts[s->count - 1] : NULL;
        if (
          token == UNRECOGNIZED_SOURCE ||
          (owner && owner->operand == PARAMETER_UNCLOSED_ARRAY_SUBSTITUTION)
        )
          return true;
        struct LogicalPosition saved = logical_position(in);
        bool found = read_nested_boundary(in, false, NULL);
        if (found)
          remaining =
            in->consumed - in->base - (size_t)saved.character.origin.end;
        logical_restore_position(in, &saved);
        if (!found) {
          if (!owner || owner->operand != PARAMETER_INVALID_ARRAY_NAME)
            return false;
          owner->operand = PARAMETER_UNCLOSED_ARRAY_SUBSTITUTION;
          return true;
        }
      }
      if (!parameter_source_push(s, substitution, SOURCE_UNQUOTED, context))
        return false;
      s->parameter_frames[s->parameter_count - 1].remaining = remaining;
      return true;
    }
    if (c == '\'' && !top->quoting)
      return parameter_source_push(s, DOLLAR_SQ_OPEN, SOURCE_UNQUOTED, 0);
  }
  if (c == '`')
    return parameter_source_push(
      s,
      BACKQUOTE_OPEN,
      top->quoting,
      token == BACKQUOTE_OPEN ? opened : 0
    );
  if (opener == DQ_OPEN) {
    if (c == '"') s->parameter_count--;
    return true;
  }
  if (c == '"')
    return parameter_source_push(s, DQ_OPEN, SOURCE_DOUBLE_QUOTED, 0);
  if (c == '\'' && !top->quoting)
    return parameter_source_push(s, SQ_OPEN, SOURCE_UNQUOTED, 0);
  if (c == '{' && !top->quoting)
    return parameter_source_push(s, PARAMETER_OPEN, SOURCE_UNQUOTED, 0);
  if (c == '}') {
    bool outermost =
      s->parameter_count == 1 || parameter_frame_delegated(top - 1);
    if (outermost && (token != PARAMETER_CLOSE || top->context != s->count))
      return false;
    if (top->context && top->context <= s->count)
      s->contexts[top->context - 1].source_depth = 0;
    s->parameter_count--;
  }
  return true;
}

static enum ParameterCharacter parameter_character_kind(
  const struct Scanner *s,
  const struct LogicalLexer *in
) {
  int32_t c = current(in);
  if (!s->parameter_count) return PARAMETER_LITERAL;
  const struct ParameterSourceFrame *top =
    &s->parameter_frames[s->parameter_count - 1];
  enum Token opener = top->opener;
  if (top->remaining)
    return top->remaining == pending_width(in) ? PARAMETER_SPECIAL
                                               : PARAMETER_LITERAL;
  if (top->escaped) return PARAMETER_LITERAL;
  if (opener == SQ_OPEN || opener == DOLLAR_SQ_OPEN)
    return c == '\'' ? PARAMETER_SPECIAL : PARAMETER_LITERAL;
  if (opener == BACKQUOTE_OPEN)
    return c == '`' ? PARAMETER_SPECIAL : PARAMETER_LITERAL;
  if (c == '$')
    return top->quoting ? PARAMETER_QUOTED_DOLLAR : PARAMETER_SPECIAL;
  if (c == '"' || c == '`' || c == '\\' || (c == '\'' && !top->quoting))
    return PARAMETER_SPECIAL;
  if (
    !top->quoting &&
    (in_set(c, "*?[]^~#(){}=|-") || (c == ',' && s->parameter_count > 1))
  )
    return PARAMETER_SPECIAL;
  return PARAMETER_LITERAL;
}

static bool parameter_delimiter(const struct Scan *scan) {
  return current(scan->in) == scan->top->delimiter &&
    parameter_character_kind(scan->s, scan->in) == scan->top->delimiter_kind;
}

static bool advance_parameter_source(struct Scan *scan) {
  scan->raw_scanned = true;
  if (!parameter_source_character(scan->s, scan->in, TOKEN_COUNT)) {
    scan->rejected = true;
    return false;
  }
  advance(scan->in);
  return true;
}

static bool advance_operand_probe(
  const struct Scan *scan,
  struct Scanner *source,
  struct LogicalLexer *in
) {
  if (
    !logical_inside(in) ||
    (source->parameter_count == 1 &&
      !source->parameter_frames[0].escaped &&
      enclosing_source_end(scan->s, in, scan->s->count, scan->grouped))
  )
    return false;
  bool literal = parameter_source_literal(source);
  if (!parameter_source_character(source, in, TOKEN_COUNT)) return false;
  advance(in);
  if (literal == parameter_source_literal(source)) return true;
  size_t index = in->cursor.stage_count - 1;
  struct SourceStage stage = in->cursor.stages[index];
  stage.disabled = !literal;
  return logical_replace_view(in, index, &stage, 1);
}

static bool parameter_group_fits(
  struct Scan *scan,
  size_t depth,
  enum BoundaryKind kind,
  int32_t opener
) {
  struct LogicalLexer *in = scan->in;
  struct LogicalLexer raw, group;
  if (!lookahead_fork(in, &raw)) return false;
  bool fits =
    logical_fork(&group, in, in->consumed, in->cursor.stage_count, NULL, 0);
  size_t count = scan->s->parameter_count - depth + 1;
  struct Scanner source = {
    .parameter_capacity = count,
    .parameter_count = count
  };
  source.parameter_frames = ts_malloc(count * sizeof(*source.parameter_frames));
  struct BoundaryProbe probe = {.parameter_source = &source};
  fits = fits && source.parameter_frames;
  if (fits) {
    memcpy(
      source.parameter_frames,
      &scan->s->parameter_frames[depth - 1],
      count * sizeof(*source.parameter_frames)
    );
    if (scan->c == '$') advance(&group);
    advance(&group);
    fits = boundary_push(&probe, &group, kind, closing_delimiter(opener));
  }
  while (fits) {
    if (raw.consumed < group.consumed)
      fits = advance_operand_probe(scan, &source, &raw);
    else if (probe.count)
      fits = group.result == SOURCE_CHARACTER &&
        boundary_step(&probe, &group) != BOUNDARY_STEP_FAIL;
    else break;
  }
  probe_clear(&probe);
  ts_free(source.parameter_frames);
  logical_clear(&group);
  lookahead_release(in, &raw);
  return fits;
}

static enum Token scan_text(struct Scan *scan, size_t start);

static bool array_name_end(const struct Scan *scan) {
  size_t depth = scan->top->source_depth;
  return current(scan->in) == '}' &&
    (!depth ||
      (scan->s->parameter_count == depth &&
        !scan->s->parameter_frames[depth - 1].escaped));
}

static enum Token scan_invalid_array_name(struct Scan *scan) {
  if (
    scan->context != PARAMETER_OPEN ||
    scan->top->operand < PARAMETER_INVALID_ARRAY_NAME ||
    array_name_end(scan)
  )
    return TOKEN_COUNT;
  if (!scan->valid[UNRECOGNIZED_SOURCE]) return reject(scan);
  struct Scanner *s = scan->s;
  if (!scan->top->source_depth) {
    if (!parameter_source_push(s, PARAMETER_OPEN, scan->quoting, s->count))
      return reject(scan);
    scan->top->source_depth = s->parameter_count;
  }
  size_t start = scan->in->consumed;
  bool literal = parameter_source_literal(s);
  while (logical_inside(scan->in) && !array_name_end(scan)) {
    if (!advance_parameter_source(scan)) break;
    if (literal != parameter_source_literal(s)) break;
  }
  return scan->in->consumed > start ? UNRECOGNIZED_SOURCE : reject(scan);
}

static size_t parameter_operand_depth(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *owner = &s->contexts[i - 1];
    enum Token opener = owner->opener;
    if (opener == PARAMETER_OPEN)
      return !owner->source_tail && owner->source_depth < s->parameter_count
        ? owner->source_depth
        : 0;
    if (
      !subscript_context(opener) &&
      !pattern_context(opener) &&
      !modifier_operand(owner) &&
      opener != PARAMETER_REPLACEMENT_OPERATOR &&
      opener != PARAMETER_SUBSTRING_OPERATOR
    )
      break;
  }
  return 0;
}

static enum ParameterCharacter
subscript_backslash_kind(enum SourceQuoting quoting, int32_t next) {
  bool double_quoted =
    quoting == SOURCE_DOUBLE_QUOTED || quoting == SOURCE_PARAMETER_QUOTED;
  return in_set(next, "\\$`()[]{}") || (double_quoted && next == '"')
    ? PARAMETER_SPECIAL
    : PARAMETER_LITERAL;
}

static bool double_quote_text_end(struct LogicalLexer *in) {
  int32_t c = current(in);
  return c == '"' ||
    (c == '\\' && double_quote_escape(logical_peek(in))) ||
    quoted_expansion_start(in, SOURCE_DOUBLE_QUOTED) ||
    c == '`';
}

static enum Token scan_parameter_operand(struct Scan *scan) {
  struct Scanner *s = scan->s;
  if (!scan->valid[PARAMETER_QUOTE_CLOSE] || !s->parameter_count)
    return TOKEN_COUNT;
  const struct ParameterSourceFrame *frame =
    &s->parameter_frames[s->parameter_count - 1];
  if (
    !quote_context(frame->opener) ||
    (frame->escaped &&
      (frame->opener != DQ_OPEN || double_quote_escape(scan->c)))
  )
    return TOKEN_COUNT;
  size_t depth = parameter_operand_depth(s);
  if (!depth) return TOKEN_COUNT;
  size_t start = scan->in->consumed;
  if (frame->reference_quote && modifier_quote(scan->c) == frame->opener) {
    advance(scan->in);
    return PARAMETER_QUOTE_CLOSE;
  }
  if (frame->reference_quote && scan->valid[LITERAL]) {
    bool single = frame->opener == SQ_OPEN;
    bool replacement = scan->context == PARAMETER_REPLACEMENT_OPERATOR;
    bool pattern = replacement
      ? !scan->top->arguments
      : scan->top->operand == PARAMETER_PATTERN_OPERAND;
    if (
      (replacement || scan->context == PARAMETER_OPEN) && (single || !pattern)
    ) {
      while (logical_inside(scan->in)) {
        int32_t c = current(scan->in);
        if (
          single ? c == '\'' || (replacement && pattern && c == '/')
                 : double_quote_text_end(scan->in)
        )
          break;
        advance(scan->in);
      }
      return scan->in->consumed > start ? LITERAL : TOKEN_COUNT;
    }
  }
  if (scan->c == '\\') {
    int32_t next = logical_peek(scan->in);
    if (
      (scan->owner &&
        subscript_context(scan->owner->opener) &&
        subscript_backslash_kind(scan->quoting, next) == PARAMETER_SPECIAL) ||
      (frame->opener != SQ_OPEN &&
        (frame->opener != DQ_OPEN || double_quote_escape(next)))
    )
      return TOKEN_COUNT;
    advance(scan->in);
    return scan_text(scan, start);
  }
  bool single = frame->opener != DQ_OPEN;
  bool dollar = scan->c == '$';
  int32_t c = dollar ? logical_peek(scan->in) : scan->c;
  enum BoundaryKind kind;
  if (dollar) {
    if (c == '\'' && !scan->quoting) kind = BOUNDARY_DOLLAR_SINGLE;
    else if (!single || !dollar_group(c)) return TOKEN_COUNT;
    else
      kind = c == '(' ? BOUNDARY_COMMAND
        : c == '['    ? BOUNDARY_ARITHMETIC
                      : BOUNDARY_PARAMETER;
  } else if (quote_start(scan->quoting, c))
    kind = c == '"' ? BOUNDARY_DOUBLE : BOUNDARY_SINGLE;
  else if (c == '`' && single) kind = BOUNDARY_BACKQUOTE;
  else if (c == '{' && !scan->quoting && scan->valid[BRACE_EXPANSION_OPEN])
    kind = BOUNDARY_PARAMETER;
  else if (c == '(' && scan->valid[PATTERN_GROUP_OPEN]) kind = BOUNDARY_GROUP;
  else if (c == '[' && scan->valid[PATTERN_BRACKET_OPEN])
    kind = BOUNDARY_SUBSCRIPT;
  else return TOKEN_COUNT;
  int32_t closer = single ? '\'' : '"';
  if (parameter_group_fits(scan, depth, kind, c)) return TOKEN_COUNT;
  advance(scan->in);
  if (!dollar && c == closer) return PARAMETER_QUOTE_CLOSE;
  if (dollar && c != closer) advance(scan->in);
  return scan_text(scan, start);
}

static enum Token scan_parameter_source(struct Scan *scan) {
  struct Context *top = scan->top;
  if (
    scan->valid[PARAMETER_QUOTE_CONTINUE] &&
    (scan->context == SQ_OPEN || scan->context == DQ_OPEN) &&
    modifier_quote(scan->c) != scan->context &&
    !(scan->context == DQ_OPEN &&
      scan->c == '$' &&
      in_set(logical_peek(scan->in), "{("))
  )
    return PARAMETER_QUOTE_CONTINUE;
  if (
    scan->context != PARAMETER_OPEN ||
    !top->source_depth ||
    !scan->valid[PARAMETER_CLOSING_TEXT]
  )
    return TOKEN_COUNT;
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  if (
    !top->source_tail &&
    (scan->c != '}' || s->parameter_count == top->source_depth)
  )
    return TOKEN_COUNT;
  size_t start = in->consumed;
  bool literal = parameter_source_literal(s);
  while (logical_inside(in)) {
    if (current(in) == '}' && s->parameter_count == top->source_depth) break;
    top->source_tail = true;
    if (!advance_parameter_source(scan)) return TOKEN_COUNT;
    if (literal != parameter_source_literal(s)) break;
  }
  return in->consumed > start ? PARAMETER_CLOSING_TEXT : TOKEN_COUNT;
}

static bool advance_flag_source(struct Scan *scan, bool parameter) {
  if (parameter) return advance_parameter_source(scan);
  advance(scan->in);
  return true;
}

static bool read_subscript_backslash_delimiter(
  struct LogicalLexer *in,
  enum SourceQuoting quoting,
  enum ParameterCharacter opening
) {
  if (current(in) != '\\') return false;
  int32_t next = logical_peek(in);
  if (subscript_backslash_kind(quoting, next) != opening) {
    if (next != '\\') return false;
    advance(in);
  }
  advance(in);
  return true;
}

static enum Token scan_parameter_flags(struct Scan *scan) {
  enum Token context = scan->context;
  if (context != PARAMETER_FLAGS_OPEN && context != SUBSCRIPT_FLAGS_OPEN)
    return TOKEN_COUNT;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  int32_t c = scan->c;
  bool parameter = context == PARAMETER_FLAGS_OPEN;
  if (
    valid[FLAG_ARGUMENT_OPEN] &&
    top->arguments &&
    (top->initial ||
      (parameter ? parameter_delimiter(scan) : c == top->delimiter)) &&
    logical_inside(in)
  ) {
    scan->s->argument_delimiter = c;
    top->delimiter = c;
    top->initial = false;
    top->arguments--;
    if (parameter) top->delimiter_kind = parameter_character_kind(scan->s, in);
    if (!advance_flag_source(scan, parameter)) return TOKEN_COUNT;
    return FLAG_ARGUMENT_OPEN;
  }
  enum Token name = parameter ? PARAMETER_FLAG_NAME : SUBSCRIPT_FLAG_NAME;
  if (
    parameter &&
    !(c == ')' && (!top->arguments || !top->initial)) &&
    !in_set(c, "#%@AabcCDefFgikLn-oOPqQtuUvVwWXz0p~jlmrsZ_SI*BEMNR")
  )
    return reject(scan);
  if (valid[name] && logical_inside(in) && c != ')' && c != '}') {
    struct Context *owner =
      scan->s->count > 1 ? &scan->s->contexts[scan->s->count - 2] : NULL;
    if (parameter) {
      top->flag_name = c;
      if (c == '*' && owner) owner->extended_pattern = true;
    } else if (owner) {
      if (in_set(c, "rRiIkK")) owner->subscript_flags |= SUBSCRIPT_MATCH;
      if (c == 'e') owner->subscript_flags |= SUBSCRIPT_LITERAL_MATCH;
    }
    bool with_argument = in_set(c, parameter ? "gjlsrZ_I" : "snb");
    top->arguments = !with_argument         ? 0
      : parameter && (c == 'l' || c == 'r') ? 3
                                            : 1;
    top->initial = true;
    if (!advance_flag_source(scan, parameter)) return TOKEN_COUNT;
    if (
      c == 'q' &&
      (current(in) == '-' || current(in) == '+') &&
      !advance_flag_source(scan, parameter)
    )
      return TOKEN_COUNT;
    return name;
  }
  return TOKEN_COUNT;
}

static enum Token
control_atom(struct LogicalLexer *in, enum SourceQuoting quoting) {
  int32_t c = current(in);
  if (quote_start(quoting, c)) return modifier_quote(c);
  if (c == '`') return BACKQUOTE_OPEN;
  if (c != '$') return TOKEN_COUNT;
  int32_t next = logical_peek(in);
  if (next == '{') return PARAMETER_OPEN;
  if (next == '[') return ARITHMETIC_OPEN;
  if (next == '(') {
    struct LogicalPosition start = logical_position(in);
    advance(in);
    bool arithmetic = logical_peek(in) == '(' && arithmetic_start(in, NULL);
    logical_restore_position(in, &start);
    return arithmetic ? ARITHMETIC_OPEN : COMMAND_OPEN;
  }
  if (next == '\'' && !quoting) return DOLLAR_SQ_OPEN;
  return name_character(next) ? VARIABLE_NAME : TOKEN_COUNT;
}

// Zsh matches a metacharacter delimiter as a token. An unquoted one keeps its
// class in a braced parameter, and inside double quotes every nested source is
// read as written, so the delimiter cuts there like an ordinary character.
static bool control_cuts_atom(
  int32_t delimiter,
  enum Token opener,
  enum SourceQuoting opening,
  enum SourceQuoting quoting
) {
  if (!modifier_metacharacter(delimiter)) return true;
  if (opening == SOURCE_DOUBLE_QUOTED)
    return quoting == SOURCE_DOUBLE_QUOTED && in_set(delimiter, "*?^~#=|-");
  if (opening || quoting) return false;
  return opener == PARAMETER_OPEN ? in_set(delimiter, "*?^~#=|-}")
                                  : opener == COMMAND_OPEN && delimiter == ')';
}

static bool read_control_atom(
  struct LogicalLexer *in,
  enum Token opener,
  int32_t delimiter,
  bool cuts,
  size_t *end
) {
  struct LogicalPosition start = logical_position(in);
  if (opener == VARIABLE_NAME) {
    advance(in);
    skip_name(in);
  } else if (!read_nested_boundary(in, false, NULL)) {
    // The cut leaves a braced parameter that need not be valid as a whole.
    if (!cuts || opener != PARAMETER_OPEN) return false;
    logical_restore_position(in, &start);
    size_t braces = 0;
    while (logical_inside(in)) {
      int32_t c = current(in);
      advance(in);
      if (c == '\\' && logical_inside(in)) advance(in);
      else if (c == '{') braces++;
      else if (c == '}' && !--braces) break;
    }
    if (braces) return false;
  }
  *end = in->consumed;
  if (cuts) {
    logical_restore_position(in, &start);
    // Only the parenthesis that closes a command substitution is a token.
    if (opener == COMMAND_OPEN && delimiter == ')')
      while (in->consumed + 1 < *end) advance(in);
    else
      while (in->consumed < *end && current(in) != delimiter) advance(in);
  }
  return true;
}

static bool remember_control_tail(
  struct Scanner *s,
  enum Token opener,
  size_t owner,
  size_t end
) {
  struct ControlTail *tails = source_grow(
    s->control_tails,
    &s->control_capacity,
    s->control_count + 1,
    sizeof(*tails)
  );
  if (!tails) return false;
  s->control_tails = tails;
  tails[s->control_count++] = (struct ControlTail){opener, owner, end};
  return true;
}

struct ControlFragment {
  enum Token opener;
  struct LogicalPosition start;
  struct LogicalPosition cut;
  size_t end;
  bool subscript;
};

static bool read_unbraced_reference_head(
  struct LogicalLexer *in,
  const struct Scanner *modifiers
);

static bool read_subscripted_head(struct LogicalLexer *in) {
  struct LogicalPosition start = logical_position(in);
  bool subscripted = expansion_start(in) &&
    !dollar_group(logical_peek(in)) &&
    logical_peek(in) != '\'' &&
    !read_process_id_prefix(in, NULL, NULL) &&
    read_unbraced_reference_head(in, NULL) &&
    current(in) == '[';
  if (!subscripted) logical_restore_position(in, &start);
  return subscripted;
}

// Skips a backslash that quotes in a control argument and the character after
// it, except an ordinary delimiter, which still closes the argument.
static bool skip_control_escape(
  const struct Scanner *s,
  struct LogicalLexer *in,
  enum SourceQuoting quoting,
  int32_t delimiter
) {
  if (current(in) != '\\' || (quoting && !quoted_escape(s, quoting, in)))
    return false;
  advance(in);
  if (
    logical_inside(in) &&
    (current(in) != delimiter || modifier_metacharacter(delimiter))
  )
    advance(in);
  return true;
}

// Whether the delimiter of the control argument cuts the subscript that the
// unbraced reference at the lexer opens, leaving the lexer at the cut.
static bool control_cuts_subscript(const struct Scan *scan, bool outer_double) {
  struct LogicalLexer *in = scan->in;
  const struct Scanner *s = scan->s;
  int32_t delimiter = scan->top->delimiter;
  bool braced = scan->top[-1].opener == MODIFIER_BEGIN;
  enum SourceQuoting quoting = scan->quoting;
  struct LogicalPosition start = logical_position(in);
  if (!read_subscripted_head(in)) return false;
  size_t depth = 0;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (control_delimiter(c, delimiter, scan->top[-1].quoting, quoting))
      return true;
    if (c == '"' && outer_double) {
      quoting = modifier_quoting_after(quoting, c);
      advance(in);
      continue;
    }
    if (skip_control_escape(s, in, quoting, delimiter)) continue;
    if (!quoting && control_process_start(s, in)) {
      if (!read_nested_boundary(in, false, NULL)) break;
      continue;
    }
    enum Token opener = control_atom(in, quoting);
    if (opener != TOKEN_COUNT) {
      struct LogicalPosition atom = logical_position(in);
      size_t end;
      bool cuts =
        control_cuts_atom(delimiter, opener, scan->top[-1].quoting, quoting);
      if (!read_control_atom(in, opener, delimiter, cuts, &end)) break;
      if (in->consumed < end) {
        logical_restore_position(in, &atom);
        return true;
      }
      continue;
    }
    if (c == '}' && braced) break;
    if (c == '[') depth++;
    else if (c == ']' && !--depth) break;
    advance(in);
  }
  logical_restore_position(in, &start);
  return false;
}

static bool inspect_control_fragment(
  struct LogicalLexer *in,
  const struct ControlFragment *fragment,
  struct Scanner *s,
  size_t owner,
  bool repeat,
  bool *invalid
) {
  struct LogicalPosition start = fragment->start;
  size_t end = fragment->end;
  enum Token opener = fragment->opener;
  bool braced = s && s->contexts[owner].opener == MODIFIER_BEGIN;
  logical_restore_position(in, &fragment->cut);
  int32_t delimiter = current(in);
  while (opener != VARIABLE_NAME) {
    if (opener == BACKQUOTE_OPEN) {
      *invalid = true;
      opener = COMMAND_OPEN;
    }
    if (repeat && !quote_context(opener)) *invalid = true;
    if (opener == DOLLAR_SQ_OPEN) opener = PROCESS_ID_QUOTE_OPEN;
    if (
      s &&
      !remember_control_tail(s, braced ? MODIFIER_BEGIN : opener, owner, end)
    )
      return false;
    if (opener != DQ_OPEN && opener != PARAMETER_OPEN) break;
    enum SourceQuoting quoting =
      opener == DQ_OPEN ? SOURCE_DOUBLE_QUOTED : SOURCE_UNQUOTED;
    logical_restore_position(in, &start);
    if (opener == PARAMETER_OPEN) advance(in);
    advance(in);
    opener = TOKEN_COUNT;
    while (in->consumed < fragment->cut.consumed) {
      opener = control_atom(in, quoting);
      if (opener != TOKEN_COUNT) {
        start = logical_position(in);
        if (!read_control_atom(in, opener, delimiter, true, &end)) return false;
        if (in->consumed < end) break;
      } else {
        if (current(in) == '\\' && logical_peek(in) != delimiter) advance(in);
        advance(in);
      }
      opener = TOKEN_COUNT;
    }
    if (opener == TOKEN_COUNT) break;
  }
  logical_restore_position(in, &fragment->cut);
  return true;
}

// The lexer pairs `$$` in a quoted source, so a `$` directly after a `$`
// delimiter is text.
static bool
paired_dollar(const struct Scan *scan, int32_t delimiter, bool first) {
  return first && delimiter == '$' && scan->c == '$' && scan->quoting;
}

// A quote spanning the delimiter pairs in the enclosing braced parameter.
static bool quote_spans_delimiter(struct LogicalLexer *in, int32_t delimiter) {
  struct LogicalPosition start = logical_position(in);
  int32_t quote = current(in);
  advance(in);
  while (
    logical_inside(in) && current(in) != quote && current(in) != delimiter
  ) {
    if (current(in) == '\\' && quote == '"') advance(in);
    if (logical_inside(in)) advance(in);
  }
  bool spans = logical_inside(in) && current(in) == delimiter;
  logical_restore_position(in, &start);
  return spans;
}

static enum Token scan_flag_argument(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  enum Token context = scan->context;
  int32_t c = scan->c;
  bool argument = context == FLAG_ARGUMENT_OPEN;
  if (
    argument &&
    s->count > 1 &&
    s->contexts[s->count - 2].opener == PARAMETER_FLAGS_OPEN
  ) {
    if (parameter_delimiter(scan) && valid[FLAG_ARGUMENT_CLOSE])
      return advance_parameter_source(scan) ? FLAG_ARGUMENT_CLOSE : TOKEN_COUNT;
    if (!valid[FLAG_ARGUMENT_TEXT]) return TOKEN_COUNT;
    if (!s->parameter_count) return reject(scan);
    size_t start = in->consumed;
    bool literal = parameter_source_literal(s);
    int32_t flag = s->contexts[s->count - 2].flag_name;
    const char *options = flag == '_' ? ""
      : flag == 'g'                   ? "oce"
      : flag == 'Z'                   ? "cCn"
                                      : NULL;
    while (logical_inside(in) && !parameter_delimiter(scan)) {
      if (options && !in_set(current(in), options)) break;
      size_t depth = s->parameter_count;
      struct ParameterSourceFrame saved = s->parameter_frames[depth - 1];
      if (!advance_parameter_source(scan)) {
        s->parameter_count = depth;
        s->parameter_frames[depth - 1] = saved;
        scan->rejected = false;
        break;
      }
      if (literal != parameter_source_literal(s)) break;
    }
    return in->consumed > start ? FLAG_ARGUMENT_TEXT : reject(scan);
  }
  bool replacement = context == PARAMETER_REPLACEMENT_OPERATOR;
  bool substring = context == PARAMETER_SUBSTRING_OPERATOR;
  bool subscript_backslash = argument &&
    s->count > 1 &&
    top[-1].opener == SUBSCRIPT_FLAGS_OPEN &&
    top->delimiter == '\\';
  if (
    argument &&
    top->initial &&
    top->delimiter == '\\' &&
    top->arguments != MODIFIER_INVALID_CONTROL &&
    (subscript_backslash || !scan->quoting) &&
    valid[FLAG_ARGUMENT_TEXT] &&
    logical_inside(in)
  ) {
    if (subscript_backslash)
      top->delimiter_kind = subscript_backslash_kind(scan->quoting, c);
    size_t start = in->consumed;
    advance(in);
    return scan_text(scan, start);
  }
  if (
    argument &&
    paired_dollar(scan, top->delimiter, top->initial) &&
    top->arguments != MODIFIER_INVALID_CONTROL &&
    valid[FLAG_ARGUMENT_TEXT]
  ) {
    size_t start = in->consumed;
    advance(in);
    return scan_text(scan, start);
  }
  if (subscript_backslash && valid[FLAG_ARGUMENT_CLOSE])
    return read_subscript_backslash_delimiter(
             in,
             scan->quoting,
             top->delimiter_kind
           )
      ? FLAG_ARGUMENT_CLOSE
      : TOKEN_COUNT;
  if (
    argument &&
    s->count > 1 &&
    top[-1].opener == SUBSCRIPT_FLAGS_OPEN &&
    s->parameter_count &&
    valid[FLAG_ARGUMENT_TEXT] &&
    quote_start(scan->quoting, c) &&
    quote_spans_delimiter(in, top->delimiter)
  ) {
    advance(in);
    return FLAG_ARGUMENT_TEXT;
  }
  bool control = argument && unbraced_control_argument(s);
  bool literal_argument = control && top->delimiter == '\'' && !top[-1].quoting;
  bool outer_double = control && s->count >= 3 && top[-2].opener == DQ_OPEN;
  if (
    argument &&
    valid[FLAG_ARGUMENT_CLOSE] &&
    (control ? control_argument_close(s, top, c) : c == top->delimiter) &&
    !(c == '}' && quoted_parameter(scan->quoting)) &&
    !quoted_pair(s, scan->quoting, in) &&
    !paired_square(in, scan->quoting)
  ) {
    bool inner = false;
    for (size_t i = 0; control && i < s->control_count; ++i)
      inner |= (s->control_tails[i].opener == PARAMETER_OPEN ||
                 s->control_tails[i].opener == COMMAND_OPEN) &&
        s->control_tails[i].owner + 2 == s->count &&
        s->control_tails[i].remaining == in->consumed + 1;
    if (control && pairs_groups(top->quoting) && !inner)
      track_control_group(s, top - 1, c);
    if (outer_double)
      set_modifier_quoting(top - 1, modifier_quoting_after(top->quoting, c));
    if (quoted_escape(s, scan->quoting, in)) advance(in);
    advance(in);
    return FLAG_ARGUMENT_CLOSE;
  }
  if (argument && top->arguments == MODIFIER_INVALID_CONTROL)
    return reject(scan);
  // The lexer reads an argument between backquotes as written.
  if (
    argument &&
    s->count > 1 &&
    modifier_context(top[-1].opener) &&
    top->delimiter == '`' &&
    valid[FLAG_ARGUMENT_TEXT]
  ) {
    while (logical_inside(in) && current(in) != '`') {
      if (current(in) == '\\') advance(in);
      if (logical_inside(in)) advance(in);
    }
    return FLAG_ARGUMENT_TEXT;
  }
  // A quote that delimits the argument of a braced parameter quotes it: a
  // single quote all of it, a double quote the `'` and the `}`.
  if (
    argument &&
    s->count > 1 &&
    top[-1].opener == MODIFIER_BEGIN &&
    !top[-1].quoting &&
    valid[FLAG_ARGUMENT_TEXT]
  ) {
    if (top->delimiter == '\'') {
      while (logical_inside(in) && current(in) != '\'') advance(in);
      return FLAG_ARGUMENT_TEXT;
    }
    if (top->delimiter == '"' && in_set(c, "'}")) {
      advance(in);
      return FLAG_ARGUMENT_TEXT;
    }
  }
  if (
    unquoted_control_argument(s, scan->quoting) && control_process_start(s, in)
  ) {
    enum Token token = c == '<' ? PROCESS_IN
      : c == '>'                ? PROCESS_OUT
                                : PROCESS_FILE;
    if (!valid[token]) return reject(scan);
    advance(in);
    return token;
  }
  if (
    argument &&
    s->count > 1 &&
    (control || top[-1].opener == MODIFIER_BEGIN) &&
    valid[FLAG_ARGUMENT_TEXT] &&
    !(outer_double && c == '"')
  ) {
    // An ordinary delimiter closes after a backslash, and so does any
    // delimiter that the quoted source does not let the backslash quote.
    if (
      c == '\\' &&
      logical_peek(in) == top->delimiter &&
      (!modifier_metacharacter(top->delimiter) ||
        (scan->quoting && !quoted_escape(s, scan->quoting, in)))
    ) {
      advance(in);
      return FLAG_ARGUMENT_TEXT;
    }
    enum Token opener = top->arguments == MODIFIER_SPLIT_CONTROL
      ? control_atom(in, scan->quoting)
      : TOKEN_COUNT;
    if (opener != TOKEN_COUNT) {
      struct ControlFragment fragment = {
        .opener = opener,
        .start = logical_position(in)
      };
      if (
        read_control_atom(
          in,
          opener,
          top->delimiter,
          control_cuts_atom(
            top->delimiter,
            opener,
            top[-1].quoting,
            scan->quoting
          ),
          &fragment.end
        ) &&
        in->consumed < fragment.end
      ) {
        fragment.cut = logical_position(in);
        bool invalid = false;
        return inspect_control_fragment(
                 in,
                 &fragment,
                 s,
                 s->count - 2,
                 false,
                 &invalid
               ) &&
            !invalid
          ? FLAG_ARGUMENT_TEXT
          : reject(scan);
      }
      logical_restore_position(in, &fragment.start);
    }
    if (
      top->arguments == MODIFIER_SPLIT_CONTROL &&
      control_cuts_subscript(scan, outer_double)
    )
      return FLAG_ARGUMENT_TEXT;
  }
  if (control) {
    if (literal_argument && valid[FLAG_ARGUMENT_TEXT]) {
      size_t start = in->consumed;
      while (logical_inside(in) && current(in) != '\'') advance(in);
      return in->consumed > start ? FLAG_ARGUMENT_TEXT : TOKEN_COUNT;
    }
    if (c == '"' && outer_double && valid[FLAG_ARGUMENT_TEXT]) {
      top->quoting = modifier_quoting_after(top->quoting, c);
      advance(in);
      return FLAG_ARGUMENT_TEXT;
    }
    return TOKEN_COUNT;
  }
  if (
    argument &&
    valid[FLAG_ARGUMENT_END] &&
    (in->result != SOURCE_CHARACTER ||
      flag_argument_boundary(s, in, top, scan->quoting))
  )
    return FLAG_ARGUMENT_END;
  if (replacement && valid[PARAMETER_REPLACEMENT_END] && c == '}')
    return PARAMETER_REPLACEMENT_END;
  if (
    substring &&
    valid[PARAMETER_SUBSTRING_END] &&
    (c == '}' ||
      (c == ':' && (top->arguments || modifier_initial(logical_peek(in)))))
  )
    return PARAMETER_SUBSTRING_END;
  if (replacement && valid[PARAMETER_REPLACEMENT_SEPARATOR] && c == '/') {
    top->arguments = 1;
    advance(in);
    return PARAMETER_REPLACEMENT_SEPARATOR;
  }
  if (substring && valid[PARAMETER_SUBSTRING_SEPARATOR] && c == ':') {
    top->arguments = 1;
    advance(in);
    return PARAMETER_SUBSTRING_SEPARATOR;
  }
  return TOKEN_COUNT;
}

static void read_backquote_operand(struct LogicalLexer *in) {
  while (logical_inside(in) && current(in) != '`') {
    int32_t c = current(in);
    advance(in);
    if (c == '\\' && logical_inside(in)) advance(in);
  }
}

static bool read_modifier_backquote_pair(struct LogicalLexer *in) {
  advance(in);
  read_backquote_operand(in);
  if (current(in) != '`') return false;
  advance(in);
  return true;
}

static bool check_modifier_backquotes(struct Scan *scan) {
  struct Scanner *s = scan->s;
  if (s->backquote_word_remaining) return true;
  struct LogicalLexer ahead;
  if (!lookahead_fork(scan->in, &ahead)) return false;
  struct BoundaryProbe probe = {0};
  enum BoundaryKind root = scan->quoting == SOURCE_HERE_DOCUMENT
    ? BOUNDARY_DOCUMENT_BODY
    : BOUNDARY_CONDITION_WORD;
  bool ok = boundary_push(&probe, &ahead, root, SOURCE_END_BOUNDARY);
  if (ok) {
    probe.frames[0].word_boundary = false;
    probe.frames[0].quoting = scan->quoting;
  }
  while (ok && probe.count && logical_inside(&ahead)) {
    int32_t c = current(&ahead);
    enum BoundaryKind kind = boundary_top(&probe)->kind;
    if (c == '`' && kind != BOUNDARY_SINGLE && kind != BOUNDARY_DOLLAR_SINGLE) {
      ok = read_modifier_backquote_pair(&ahead);
    } else if (
      probe.count == 1 &&
      c != '(' &&
      !process_start(s, &ahead) &&
      enclosing_source_end(s, &ahead, s->count - 1, scan->grouped)
    )
      break;
    else ok = boundary_step(&probe, &ahead) != BOUNDARY_STEP_FAIL;
  }
  ok = ok && probe.count == 1 && ahead.result != SOURCE_FAILURE;
  if (ok) s->backquote_word_remaining = ahead.consumed;
  probe_clear(&probe);
  lookahead_release(scan->in, &ahead);
  return ok;
}

static enum ModifierProgress
prepare_control(const struct Scan *scan, int32_t control);

static bool unbraced_modifier_boundary(
  const struct Scan *scan,
  size_t count,
  bool grouped
) {
  struct LogicalLexer *in = scan->in;
  int32_t c = current(in);
  return enclosing_source_end(scan->s, in, count, grouped) &&
    !process_start(scan->s, in) &&
    !(c == '<' && numeric_range_start(in)) &&
    !(c == '(' && !empty_parentheses(in));
}

// Zsh removes quoting before it reads a glob qualifier, so a quoting character
// is no modifier delimiter there.
static bool quoted_glob_delimiter(const struct Scan *scan) {
  int32_t c = current(scan->in);
  return scan->context == GLOB_MODIFIER_BEGIN &&
    (c == '\\' ||
      quote_start(scan->quoting, c) ||
      dollar_quote_start(scan->in));
}

static enum Token scan_modifier(struct Scan *scan) {
  enum Token context = scan->context;
  if (!modifier_context(context)) return TOKEN_COUNT;
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  int32_t c = scan->c;
  bool count_allowed = top->initial || context == GLOB_MODIFIER_BEGIN;
  bool parameter = context != GLOB_MODIFIER_BEGIN;
  if (modifier_expansion_boundary(top)) {
    if (!valid[MODIFIER_EXPANSION_SEPARATOR]) return reject(scan);
    top->arguments = top->arguments == MODIFIER_EXPANSION_SPLIT
      ? MODIFIER_REPLACEMENT
      : top->arguments == MODIFIER_EXPANSION_TAIL ? MODIFIER_WORD_TAIL
                                                  : MODIFIER_CLOSED;
    return MODIFIER_EXPANSION_SEPARATOR;
  }
  if (parameter && top->arguments == MODIFIER_PATTERN && logical_inside(in)) {
    if (top->delimiter == '`' && c != '`' && valid[LITERAL]) {
      read_backquote_operand(in);
      return LITERAL;
    }
    if (top->delimiter == '\\' && top->word_start && valid[LITERAL]) {
      advance(in);
      if (c == '\\') {
        while (current(in) == '\\' && logical_peek(in) == '\\') {
          advance(in);
          advance(in);
        }
        if (
          !logical_inside(in) ||
          (current(in) == '\\' && source_end(logical_peek(in)))
        )
          return reject(scan);
      }
      return LITERAL;
    }
  }
  if (
    parameter &&
    modifier_operand(top) &&
    paired_dollar(scan, top->delimiter, top->word_start) &&
    valid[LITERAL]
  ) {
    size_t start = in->consumed;
    advance(in);
    return scan_text(scan, start);
  }
  if (
    context == UNBRACED_MODIFIER_BEGIN &&
    c == '"' &&
    top->delimiter != c &&
    modifier_operand(top) &&
    valid[LITERAL] &&
    s->count >= 2 &&
    top[-1].opener == DQ_OPEN
  ) {
    struct LogicalPosition saved = logical_position(in);
    advance(in);
    if (
      !top->quoting ||
      !unbraced_modifier_boundary(scan, s->count - 2, scan->grouped)
    ) {
      set_modifier_quoting(top, modifier_quoting_after(top->quoting, c));
      return LITERAL;
    }
    logical_restore_position(in, &saved);
  }
  bool takes_separator = context == UNBRACED_MODIFIER_BEGIN &&
    (valid[MODIFIER_SUBSTITUTION_OPEN] ||
      (modifier_operand(top) && c == top->delimiter));
  bool pairs = pairs_groups(scan->quoting);
  struct Context *square = modifier_square(s, top);
  struct Context *group = !pairs || (c != ')' && c != '}') ? NULL
    : takes_separator                                      ? find_group_owner(
                                                               s,
                                                               s->count,
                                                               c == ')' ? PATTERN_GROUP_OPEN : BRACE_EXPANSION_OPEN,
                                                               true
                                                             )
                      : closed_source_group(s, c);
  bool at_end = !logical_inside(in) ||
    (!s->suspended &&
      !group &&
      (top->initial
          ? c == '}'
          : enclosing_source_end(s, in, s->count - 1, scan->grouped) &&
            !scan->continues)) ||
    (valid[MODIFIER_SUBSTITUTION_OPEN] && quoted_glob_delimiter(scan));
  if (
    context == UNBRACED_MODIFIER_BEGIN &&
    top->quoting == SOURCE_DOUBLE_QUOTED &&
    c == '"' &&
    (valid[MODIFIER_SUBSTITUTION_OPEN] || top->delimiter == '"')
  )
    at_end = false;
  if (
    context == UNBRACED_MODIFIER_BEGIN &&
    top->arguments >= MODIFIER_CONTROLLED &&
    valid[FLAG_ARGUMENT_OPEN] &&
    logical_inside(in)
  )
    at_end = false;
  if (!top->initial && at_end && valid[MODIFIER_END]) return MODIFIER_END;
  if (
    context == UNBRACED_MODIFIER_BEGIN &&
    at_end &&
    top->arguments <= MODIFIER_PATTERN
  )
    return reject(scan);
  if (
    valid[FLAG_ARGUMENT_OPEN] &&
    top->arguments >= MODIFIER_CONTROLLED &&
    !at_end
  ) {
    if (quoted_escape(s, scan->quoting, in)) return reject(scan);
    s->argument_delimiter = c;
    advance(in);
    return FLAG_ARGUMENT_OPEN;
  }
  if (valid[MODIFIER_CONTROL_NAME] && in_set(c, "fFwWg")) {
    top->arguments =
      c == 'F' || c == 'W' ? prepare_control(scan, c) : MODIFIER_PENDING;
    advance(in);
    return MODIFIER_CONTROL_NAME;
  }
  bool unnamed = context == GLOB_MODIFIER_BEGIN &&
    top->arguments == MODIFIER_PENDING &&
    !valid[MODIFIER_SUBSTITUTION_OPEN] &&
    !modifier_initial(c);
  if (
    valid[MODIFIER_END] &&
    (modifier_closed(top) ||
      (top->arguments == MODIFIER_NAMED &&
        !(top->delimiter && count_allowed && digit(c))) ||
      (top->arguments == MODIFIER_REPLACEMENT && at_end) ||
      unnamed)
  )
    return MODIFIER_END;
  enum Token separator = TOKEN_COUNT;
  if (valid[MODIFIER_SUBSTITUTION_OPEN] && !at_end) {
    if (
      parameter &&
      c == '`' &&
      pending_modifier_source(s) != SQ_OPEN &&
      !check_modifier_backquotes(scan)
    )
      return reject(scan);
    if (parameter && paired_square(in, scan->quoting)) return reject(scan);
    top->delimiter = c;
    top->paired_brace_separator =
      context == UNBRACED_MODIFIER_BEGIN && c == '}' && group;
    top->arguments = MODIFIER_PATTERN;
    separator = MODIFIER_SUBSTITUTION_OPEN;
  } else if (
    matches_modifier_delimiter(s, top, c) &&
    !(parameter && c == '\\' && !source_end(logical_peek(in)))
  ) {
    separator = top->arguments == MODIFIER_PATTERN
      ? MODIFIER_SUBSTITUTION_SEPARATOR
      : MODIFIER_SUBSTITUTION_CLOSE;
    if (valid[separator]) top->arguments++;
    else separator = TOKEN_COUNT;
  }
  if (separator != TOKEN_COUNT) {
    if (!s->suspended && pairs) {
      if (c == '(') top->parentheses++;
      else if (c == '{') top->braces++;
      else if (group) close_modifier_group(group, top, c);
      else if (square && c == ')') return reject(scan);
      else if (square) count_brackets(square, c);
    }
    advance(in);
    return separator;
  }
  if (
    (valid[MODIFIER_NAME] || valid[MODIFIER_SUBSTITUTION_NAME]) &&
    modifier_initial(c)
  ) {
    if (context == MODIFIER_BEGIN && !modifier_name(c)) return reject(scan);
    enum Token name = c == 's' ? MODIFIER_SUBSTITUTION_NAME : MODIFIER_NAME;
    if (valid[name]) {
      top->arguments = c == 's' ? MODIFIER_PENDING : MODIFIER_NAMED;
      top->delimiter = c == 'h' || c == 't';
      advance(in);
      return name;
    }
  }
  if (valid[MODIFIER_COUNT] && top->delimiter && count_allowed && digit(c)) {
    skip_digits(in);
    top->delimiter = 0;
    return MODIFIER_COUNT;
  }
  return TOKEN_COUNT;
}

static enum Token scan_parenthesis_source(struct Scan *scan) {
  if (!pairs_groups(scan->quoting) || scan->c != ')' || !scan->valid[LITERAL])
    return TOKEN_COUNT;
  struct Context *owner = closed_source_group(scan->s, scan->c);
  if (!owner)
    return modifier_square(scan->s, scan->top) ? reject(scan) : TOKEN_COUNT;
  close_modifier_group(owner, scan->top, scan->c);
  advance(scan->in);
  if (word_context(scan->context) || assignment_context(scan->context))
    scan->top->delimiter = ')';
  return LITERAL;
}

static enum Token scan_layout(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  bool arithmetic = arithmetic_layout(scan->s);
  if ((scan->in_word && !arithmetic) || scan->quoted) return TOKEN_COUNT;
  bool vertical = arithmetic ||
    (condition_context(scan->context) && !pending_document(scan->s));
  if (
    !scan->in_body &&
    valid[LAYOUT] &&
    (horizontal(c) || (vertical && c == '\n'))
  ) {
    do {
      advance(in);
    } while (horizontal(current(in)) || (vertical && current(in) == '\n'));
    return LAYOUT;
  }
  if (valid[NEWLINE] && c == '\n') {
    advance(in);
    return NEWLINE;
  }
  return TOKEN_COUNT;
}

static enum Token scan_redirect(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  if (
    valid[IO_VARIABLE_OPEN] &&
    scan->s->word_only &&
    !valid[FUNCTION_BODY_BEGIN] &&
    !valid[FUNCTION_ARGUMENTS_END] &&
    !valid[NAME] &&
    has_variable_descriptor(in)
  ) {
    advance(in);
    return IO_VARIABLE_OPEN;
  }
  if (valid[IO_VARIABLE_CLOSE] && c == '}') {
    advance(in);
    return IO_VARIABLE_CLOSE;
  }
  if ((valid[IO_NUMBER] || valid[FUNCTION_BODY_BEGIN]) && has_descriptor(in)) {
    if (valid[FUNCTION_BODY_BEGIN]) return FUNCTION_BODY_BEGIN;
    advance(in);
    return IO_NUMBER;
  }
  if (
    !scan->quoted &&
    !scan->in_body &&
    !scan->numeric_range &&
    (c == '<' || c == '>' || c == '&')
  ) {
    struct LogicalPosition start = logical_position(in);
    enum Token token = read_redirect(in);
    if (token != TOKEN_COUNT) {
      if (valid[FUNCTION_BODY_BEGIN]) {
        logical_restore_position(in, &start);
        return FUNCTION_BODY_BEGIN;
      }
      if (valid[token]) return token;
    }
    logical_restore_position(in, &start);
  }
  return TOKEN_COUNT;
}

static enum Token scan_precommand(struct Scan *scan) {
  enum Token context = scan->context;
  if (!precommand_context(context)) return TOKEN_COUNT;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  if (
    top->arguments &&
    valid[PRECOMMAND_OPERAND_BEGIN] &&
    in->result == SOURCE_CHARACTER &&
    (!word_boundary(in, WORD_BEGIN) || scan->continues) &&
    scan->c != '#'
  ) {
    top->arguments = 0;
    return PRECOMMAND_OPERAND_BEGIN;
  }
  bool ended, operand;
  if (
    context != PRECOMMAND_PLAIN_NAME &&
    top->initial &&
    valid[PRECOMMAND_OPTION_BEGIN] &&
    precommand_option(in, &ended, &operand)
  ) {
    top->initial = !ended;
    top->arguments = context == PRECOMMAND_EXEC_NAME && operand;
    return PRECOMMAND_OPTION_BEGIN;
  }
  if (valid[PRECOMMAND_END]) return PRECOMMAND_END;
  return TOKEN_COUNT;
}

static enum Token scan_command_word(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  enum Token context = scan->context;
  int32_t c = scan->c;
  if (context == CASE_PATTERN_BEGIN && !top->delimiter && horizontal(c)) {
    struct LogicalPosition saved = logical_position(in);
    skip_horizontal(in);
    if (valid[LAYOUT] && (top->initial || in_set(current(in), "|)\n")))
      return LAYOUT;
    logical_restore_position(in, &saved);
  }
  bool arithmetic = arithmetic_context(context);
  bool condition = condition_context(context);
  if (
    !scan->in_word &&
    !scan->quoted &&
    !scan->in_body &&
    !arithmetic &&
    !condition &&
    context != ARRAY_OPEN &&
    !valid[REDIRECT_WORD_BEGIN] &&
    !valid[COUNT_WORD_BEGIN]
  ) {
    enum Token modifier_name = precommand_name(in, valid, s->word_only);
    if (modifier_name < TOKEN_COUNT) return modifier_name;
    if (valid[COMMAND_PREFIX_END]) return TOKEN_COUNT;
    if (
      !s->word_only &&
      !valid[CASE_PATTERN_BEGIN] &&
      ((scan->opens_negation && !valid[NEGATION]) ||
        (scan->opens_condition && !valid[CONDITION_BEGIN]) ||
        (c == '{' && !valid[LEFT_BRACE] && !valid[HEADER_BRACE_OPEN]) ||
        (c == '(' &&
          !valid[LEFT_PAREN] &&
          !(valid[FUNCTION_OPEN] && empty_parentheses(in))))
    )
      return reject(scan);
    struct LogicalPosition start = logical_position(in);
    enum Token token = read_keyword(in, timing_context(s));
    if (token != TOKEN_COUNT) {
      bool word_only = s->word_only || valid[CASE_PATTERN_BEGIN];
      bool contextual = token == IN_KEYWORD || token == ALWAYS_KEYWORD;
      bool header = token == DO_KEYWORD || token == ESAC_KEYWORD;
      if (valid[token] && (!word_only || contextual || header)) return token;
      logical_restore_position(in, &start);
      if (!word_only && !contextual) return reject(scan);
    }
  }
  if (
    valid[CASE_PATTERN_BEGIN] &&
    logical_inside(in) &&
    !horizontal(c) &&
    c != '\n' &&
    c != ';' &&
    c != ')' &&
    !closing_brace_start(in) &&
    (c != '#' || !(valid[COMMENT_TEXT] || valid[TRAILING_COMMENT_TEXT]))
  )
    return CASE_PATTERN_BEGIN;
  if (
    !scan->in_word &&
    !scan->quoted &&
    !arithmetic &&
    !subscript_context(context) &&
    !condition &&
    !scan->in_body &&
    c == ';'
  ) {
    struct LogicalPosition start = logical_position(in);
    enum Token token = read_control_operator(in);
    if (case_terminator(token)) {
      if (!valid[token]) return reject(scan);
      return token;
    }
    logical_restore_position(in, &start);
  }
  return TOKEN_COUNT;
}

static bool subscript_source_end(const struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  int32_t c = scan->c;
  if (c == '(' || (c == '<' && numeric_range_start(in))) return false;
  return enclosing_source_end(scan->s, in, scan->s->count, false);
}

static enum Token scan_arithmetic(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  enum Token context = scan->context;
  if (scan->reference_name) return TOKEN_COUNT;
  if (scan->subscript_start && valid[UNBRACED_SUBSCRIPT_OPEN])
    return TOKEN_COUNT;
  if (
    valid[SUBSCRIPT_PATTERN_BEGIN] &&
    subscript_pattern(scan->s) &&
    scan->c != ',' &&
    !subscript_source_end(scan)
  )
    return SUBSCRIPT_PATTERN_BEGIN;
  if (
    valid[SUBSCRIPT_LITERAL_BEGIN] &&
    subscript_flags(scan->s) == (SUBSCRIPT_MATCH | SUBSCRIPT_LITERAL_MATCH) &&
    scan->c != ',' &&
    !subscript_source_end(scan)
  )
    return SUBSCRIPT_LITERAL_BEGIN;
  if (
    scan->c == '$' &&
    logical_peek(in) == '{' &&
    scan->quoting != SOURCE_ARITHMETIC &&
    unbraced_subscript(scan->s)
  ) {
    enum Token text = subscript_text_token(scan);
    if (text != TOKEN_COUNT && read_subscript_parameter_text(in)) return text;
  }
  if (arithmetic_context(context)) {
    if (
      valid[ARITHMETIC_SOURCE_FRAGMENT] &&
      scan->c == ')' &&
      scan->top->parentheses
    ) {
      scan->top->parentheses--;
      advance(in);
      return ARITHMETIC_SOURCE_FRAGMENT;
    }
    if (
      valid[ARITHMETIC_SOURCE_FRAGMENT] &&
      scan->c == '(' &&
      !arithmetic_group_start(in, valid)
    ) {
      advance(in);
      return ARITHMETIC_SOURCE_FRAGMENT;
    }
    if (
      valid[ARITHMETIC_SOURCE_FRAGMENT] &&
      scan->c == '\\' &&
      arithmetic_opening(logical_peek(in))
    ) {
      struct Context *owner = arithmetic_owner(scan->s);
      if (owner && owner->opener == ARITHMETIC_BEGIN) {
        advance(in);
        return ARITHMETIC_SOURCE_FRAGMENT;
      }
    }
  } else if (subscript_context(context)) {
    unsigned flags = subscript_flags(scan->s);
    if (
      (context == SUBSCRIPT_OPEN && scan->c == ',') ||
      (flags & SUBSCRIPT_MATCH) ||
      scan->process
    )
      return TOKEN_COUNT;
    if (
      valid[SUBSCRIPT_ALL_ELEMENTS] &&
      context == SUBSCRIPT_OPEN &&
      scan->top->word_start &&
      !(flags & SUBSCRIPT_LITERAL_MATCH) &&
      (scan->c == '*' || scan->c == '@') &&
      logical_peek(in) == ']'
    ) {
      advance(in);
      return SUBSCRIPT_ALL_ELEMENTS;
    }
    if (valid[ARITHMETIC_OPERATOR] && scan->c == '@') {
      advance(in);
      return ARITHMETIC_OPERATOR;
    }
  } else if (scan->process || !arithmetic_key_context(scan->s))
    return TOKEN_COUNT;
  return arithmetic_token(scan->s, in, valid, scan->top);
}

static bool
regex_shell_start(const struct Scanner *s, struct LogicalLexer *in) {
  if (
    current(in) == '>' &&
    s->count &&
    s->contexts[s->count - 1].opener == REGEX_BEGIN &&
    s->contexts[s->count - 1].delimiter == '>'
  )
    return false;
  return quoted_part_start(current(in)) ||
    expansion_start(in) ||
    process_start(s, in);
}

static void regex_count(struct Context *context, int32_t c) {
  if (c == '(') context->parentheses++;
  else if (c == ')' && context->parentheses) context->parentheses--;
  else if (c == ')' && context->arguments) context->arguments--;
  else if (c == '{') context->braces++;
  else if (c == '}' && context->braces) context->braces--;
}

static void regex_advance(struct LogicalLexer *in, struct Context *context) {
  int32_t c = current(in);
  regex_count(context, c);
  if (c == '<' && numeric_range_start(in)) context->delimiter = '>';
  else if (c == '>' && context->delimiter == '>') context->delimiter = 0;
  advance(in);
}

static bool skip_reference_name(
  struct LogicalLexer *in,
  const struct Scanner *modifiers,
  bool numeric
) {
  bool positional = false;
  while (
    (numeric ? digit(current(in)) : name_character(current(in))) &&
    !modifier_separator(modifiers, current(in))
  ) {
    positional = positional || (numeric && current(in) != '0');
    advance(in);
  }
  return positional;
}

static bool read_unbraced_reference_head(
  struct LogicalLexer *in,
  const struct Scanner *modifiers
) {
  advance(in);
  while (
    prefix_operator_character(current(in)) &&
    !modifier_separator(modifiers, current(in))
  )
    advance(in);
  if (
    current(in) == '#' &&
    parameter_length_target(logical_peek(in), modifiers) &&
    !modifier_separator(modifiers, current(in))
  )
    advance(in);
  bool numeric = digit(current(in));
  bool positional = false;
  if (numeric || name_start(current(in)))
    positional = skip_reference_name(in, modifiers, numeric);
  else if (
    special_parameter_character(current(in)) &&
    !modifier_separator(modifiers, current(in))
  )
    advance(in);
  return !positional;
}

static enum Token read_modifier_dollar_escape(
  struct LogicalLexer *in,
  int32_t delimiter,
  unsigned *separators,
  size_t *argument_start
) {
  struct LogicalPosition start = logical_position(in);
  struct DollarEscape escape;
  if (!dollar_escape(in, &escape)) return TOKEN_COUNT;
  if (argument_start) *argument_start = escape.argument_start;
  if (delimiter < 0) return DOLLAR_SINGLE_QUOTE_ESCAPE;
  size_t end = in->consumed;
  logical_restore_position(in, &start);
  while (in->consumed < end) {
    int32_t c = current(in);
    if (c == delimiter && in->consumed > start.consumed) {
      if (!separators) return DOLLAR_SINGLE_QUOTE_TEXT;
      if (*separators < 3) ++*separators;
    }
    advance(in);
    if (c == '\\' && in->consumed < end) advance(in);
  }
  return DOLLAR_SINGLE_QUOTE_ESCAPE;
}

static bool modifier_process_id_source(struct LogicalLexer *in) {
  if (current(in) != '$') return false;
  struct LogicalPosition start = logical_position(in);
  bool source =
    read_process_id_prefix(in, NULL, NULL) && in_set(logical_peek(in), "({'");
  logical_restore_position(in, &start);
  return source;
}

static bool read_modifier_nested(
  struct LogicalLexer *in,
  const struct Context *modifier,
  unsigned *separators,
  bool *closing
) {
  int32_t delimiter = modifier->delimiter;
  int32_t opener = current(in) == '$' ? logical_peek(in) : current(in);
  bool backquote = current(in) == '`' && delimiter != '`';
  if (
    !parameter_modifier_context(modifier->opener) ||
    !(arithmetic_opening(opener) || backquote)
  )
    return read_nested_boundary(in, false, NULL);
  if (current(in) == '$') advance(in);
  size_t end = nested_boundary_end(in, false, NULL);
  if (!end) return false;
  if (!modifier->quoting && modifier_metacharacter(delimiter)) {
    int32_t closer = closing_delimiter(opener);
    if (
      (delimiter == opener || delimiter == closer) &&
      !arithmetic_start(in, NULL)
    ) {
      if (*separators < 3) ++*separators;
      if (closing) *closing = delimiter == closer;
    }
    advance_to(in, end);
    return true;
  }
  advance(in);
  while (in->consumed < end && logical_inside(in)) {
    int32_t c = current(in);
    advance(in);
    if (in->consumed == end) break;
    if (c == '\\') advance(in);
    else if (c == delimiter && *separators < 3) ++*separators;
  }
  return true;
}

static bool read_modifier_atom(
  struct LogicalLexer *in,
  enum SourceQuoting quoting,
  const struct Context *modifier,
  unsigned *separators
) {
  int32_t delimiter = modifier->delimiter;
  bool process_id = read_process_id_prefix(in, NULL, NULL);
  int32_t c = current(in);
  bool dollar = c == '$';
  int32_t opener = dollar ? logical_peek(in) : c;
  bool quote = opener == '\'' || opener == '"';
  if (!quote && !(dollar && opener == '{'))
    return read_modifier_nested(in, modifier, separators, NULL);

  struct LogicalLexer ahead;
  if (!lookahead_fork(in, &ahead)) return false;
  if (dollar) advance(&ahead);
  advance(&ahead);
  enum BoundaryKind kind = opener == '{' ? BOUNDARY_PARAMETER
    : opener == '"'                      ? BOUNDARY_DOUBLE
    : dollar && !process_id              ? BOUNDARY_DOLLAR_SINGLE
                                         : BOUNDARY_SINGLE;
  struct BoundaryProbe probe = {0};
  bool complete =
    boundary_push(&probe, &ahead, kind, closing_delimiter(opener));
  if (complete && kind == BOUNDARY_PARAMETER)
    probe.frames[0].quoting = parameter_quoting(quoting);
  bool quote_protects_delimiter = !quoting && modifier_metacharacter(delimiter);
  bool escaped = false;
  while (complete && probe.count && ahead.result == SOURCE_CHARACTER) {
    const struct BoundaryFrame *frame = boundary_top(&probe);
    kind = frame->kind;
    bool single = kind == BOUNDARY_SINGLE || kind == BOUNDARY_DOLLAR_SINGLE;
    bool quoted = single || kind == BOUNDARY_DOUBLE || frame->quoting;
    c = current(&ahead);
    if (!quoted && modifier_process_id_source(&ahead)) {
      complete = read_modifier_atom(&ahead, quoting, modifier, separators);
      escaped = false;
      continue;
    }
    if (
      !single &&
      (c == '`' ||
        (c == '$' && in_set(logical_peek(&ahead), "([")) ||
        (!quoted && process_prefix(&ahead, false)))
    ) {
      complete = read_modifier_nested(&ahead, modifier, separators, NULL);
      escaped = false;
      continue;
    }
    if (
      !escaped &&
      c == delimiter &&
      (!quoted ||
        !quote_protects_delimiter ||
        (probe.count == 1 && quote && c == opener && !dollar && !process_id)) &&
      *separators < 3
    )
      ++*separators;
    if (c == '\\' && kind == BOUNDARY_DOLLAR_SINGLE) {
      complete = read_modifier_dollar_escape(
                   &ahead,
                   quote_protects_delimiter ? -1 : delimiter,
                   separators,
                   NULL
                 ) != TOKEN_COUNT;
      escaped = false;
      continue;
    }
    if (
      c == '\\' &&
      process_id &&
      opener == '\'' &&
      probe.count == 1 &&
      in_set(logical_peek(&ahead), "\\\\'")
    ) {
      advance(&ahead);
      advance(&ahead);
      escaped = false;
      continue;
    }
    size_t after = ahead.consumed + pending_width(&ahead);
    complete = boundary_step(&probe, &ahead) != BOUNDARY_STEP_FAIL;
    escaped = c == '\\' && !escaped && ahead.consumed == after;
  }
  complete = complete && !probe.count;
  size_t end = ahead.consumed;
  probe_clear(&probe);
  lookahead_release(in, &ahead);
  if (complete) advance_to(in, end);
  return complete;
}

static bool modifier_ends_before(
  const struct Scan *scan,
  int32_t closer,
  size_t *open_subscripts,
  size_t limit
) {
  struct LogicalLexer *in = scan->in;
  const struct Context *modifier = operand_modifier(scan);
  size_t brackets = 0, parentheses = 0;
  while (logical_inside(in)) {
    if (in->consumed >= limit) return false;
    int32_t c = current(in);
    if (modifier_separator(scan->s, c)) return true;
    if (c == closer && !brackets) {
      if (!open_subscripts || --*open_subscripts == 0) return false;
      advance(in);
      continue;
    }
    if (c == '\\') {
      advance(in);
      if (logical_inside(in)) advance(in);
    } else if (
      (c == '$' && dollar_group(logical_peek(in))) ||
      c == '`' ||
      quote_start(scan->quoting, c) ||
      (!scan->quoting &&
        (dollar_quote_start(in) ||
          process_start(scan->s, in) ||
          modifier_process_id_source(in)))
    ) {
      unsigned separators = 0;
      if (!read_modifier_atom(in, scan->quoting, modifier, &separators))
        return false;
      if (separators) return true;
    } else if (c == '<' && numeric_range_start(in)) {
      skip_numeric_range(in);
    } else {
      if (open_subscripts && c == '[') brackets++;
      else if (open_subscripts && c == ']') brackets--;
      else if (c == '(' && !empty_parentheses(in)) parentheses++;
      else if (c == ')' && parentheses) parentheses--;
      else if (
        enclosing_source_end(
          scan->s,
          in,
          scan->s->count,
          scan->grouped || parentheses
        )
      )
        return modifier->arguments == MODIFIER_REPLACEMENT;
      advance(in);
    }
  }
  return in->result != SOURCE_FAILURE &&
    modifier->arguments == MODIFIER_REPLACEMENT;
}

static bool pattern_bracket_opens(const struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  size_t end = 0;
  if (!pattern_bracket_start(in, scan->owner, scan->grouped, &end))
    return false;
  if (!operand_modifier(scan)) return true;
  struct LogicalPosition start = logical_position(in);
  bool cut = modifier_ends_before(scan, -1, NULL, end);
  logical_restore_position(in, &start);
  return !cut;
}

enum ModifierPrefix {
  MODIFIER_UNRECOGNIZED,
  MODIFIER_RECOGNIZED,
  MODIFIER_SPLIT
};

struct ControlWord {
  size_t enclosing;
  size_t parentheses;
  size_t braces;
  enum SourceQuoting quoting;
  bool grouped;
  bool outer_double;
};

static struct ControlWord
control_word(const struct Scan *scan, size_t enclosing, bool grouped) {
  const struct Scanner *s = scan->s;
  struct ControlWord word = {
    .enclosing = enclosing,
    .quoting = scan->quoting,
    .grouped = grouped,
    .outer_double = enclosing && s->contexts[enclosing - 1].opener == DQ_OPEN
  };
  if (word.outer_double) word.enclosing--;
  if (pending_modifier_source(s) == DQ_OPEN) {
    word.quoting = SOURCE_DOUBLE_QUOTED;
    word.outer_double = true;
  }
  if (pending_modifier_source(s) == PROCESS_ID_BRACE_OPEN)
    word.enclosing = s->count + s->suspended;
  while (word.enclosing) {
    const struct Context *outer = &s->contexts[word.enclosing - 1];
    if (outer->opener == REGEX_BEGIN) {
      word.parentheses += regex_depth(outer);
      word.braces += outer->braces;
      break;
    }
    if (arithmetic_context(outer->opener)) {
      word.parentheses += outer->parentheses +
        (arithmetic_group_context(outer->opener) && !outer->end_pending);
      if (!arithmetic_group_context(outer->opener)) break;
      word.enclosing--;
      continue;
    }
    bool paren = parenthesized_pattern_context(outer->opener);
    bool brace = outer->opener == BRACE_EXPANSION_OPEN;
    if (!paren && !brace && outer->opener != PATTERN_BRACKET_OPEN) break;
    word.parentheses += outer->parentheses + (paren && !outer->end_pending);
    word.braces += outer->braces + (brace && !outer->end_pending);
    word.enclosing--;
  }
  if (word.enclosing < s->count) {
    struct Scanner outside = *s;
    outside.count = word.enclosing;
    word.grouped = word_source_grouped(&outside);
  }
  return word;
}

static bool control_word_end(
  const struct Scan *scan,
  const struct ControlWord *word,
  enum SourceQuoting quoting
) {
  int32_t c = current(scan->in);
  if (
    quoting == SOURCE_DOUBLE_QUOTED ||
    (c == ')' && word->parentheses) ||
    (c == '}' && word->braces)
  )
    return false;
  return unbraced_modifier_boundary(
    scan,
    word->enclosing,
    word->grouped || word->parentheses
  );
}

static bool
unpaired_parenthesis(const struct Scanner *s, const struct ControlWord *word) {
  if (!word->enclosing) return false;
  switch (s->contexts[word->enclosing - 1].opener) {
    case PARAMETER_OPEN:
    case PROCESS_ID_BRACE_OPEN:
    case PARAMETER_REPLACEMENT_OPERATOR:
    case PARAMETER_SUBSTRING_OPERATOR:
      return true;
    default:
      return false;
  }
}

// An unquoted `$[` is a delimiter and the text after it, but the lexer has to
// find the `]` of the arithmetic expansion that it reads there.
static bool open_square(struct LogicalLexer *in) {
  if (current(in) != '$' || logical_peek(in) != '[') return false;
  struct LogicalPosition start = logical_position(in);
  bool closed = read_nested_boundary(in, false, NULL);
  logical_restore_position(in, &start);
  return !closed;
}

static bool read_control_delimiters(
  const struct Scan *scan,
  struct ControlWord *word,
  struct ControlFragment *fragment,
  bool glob,
  bool *substituted
) {
  struct LogicalLexer *in = scan->in;
  const struct Scanner *s = scan->s;
  int32_t opening = current(in);
  int32_t delimiter = closing_delimiter(opening);
  enum SourceQuoting quoting = modifier_quoting_after(word->quoting, opening);
  bool paired_brace = opening == '{' || (opening == '}' && word->braces);
  enum Token pending = pending_modifier_source(s);
  bool single = (opening == '\'' && !word->quoting) ||
    (quote_context(pending) && pending != DQ_OPEN);
  if (
    !logical_inside(in) ||
    (delimiter == '}' && quoted_parameter(word->quoting)) ||
    (!single && control_word_end(scan, word, word->quoting)) ||
    paired_square(in, word->quoting) ||
    open_square(in)
  )
    return false;
  if (opening == '`') return read_nested_boundary(in, false, NULL);
  if (quoted_escape(s, word->quoting, in)) return false;
  if (pairs_groups(word->quoting))
    count_control_group(opening, &word->parentheses, &word->braces);
  advance(in);
  if (opening == '\\' && !word->quoting && logical_inside(in)) advance(in);
  if (opening == '$' && word->quoting && current(in) == '$') advance(in);
  struct LogicalPosition reference = {0};
  size_t head = 0, subscripts = 0;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (
      control_delimiter(c, delimiter, word->quoting, quoting) &&
      !quoted_pair(s, quoting, in) &&
      !paired_square(in, quoting) &&
      !open_square(in) &&
      (quoting || c != '}' || paired_brace == (word->braces != 0)) &&
      (!pairs_groups(quoting) ||
        c != ')' ||
        word->parentheses ||
        unpaired_parenthesis(s, word))
    ) {
      if (subscripts && !fragment->end)
        *fragment = (struct ControlFragment){
          .opener = VARIABLE_NAME,
          .start = reference,
          .cut = logical_position(in),
          .end = in->consumed + 1
        };
      fragment->subscript = subscripts != 0;
      // The closer of a cut parameter or command substitution pairs with
      // its opener.
      bool inner = (fragment->opener == PARAMETER_OPEN ||
                     fragment->opener == COMMAND_OPEN) &&
        in->consumed + 1 == fragment->end;
      if (pairs_groups(quoting) && !inner)
        count_control_group(c, &word->parentheses, &word->braces);
      word->quoting = modifier_quoting_after(quoting, delimiter);
      if (quoted_escape(s, quoting, in)) advance(in);
      advance(in);
      return true;
    }
    if (!single) {
      if (c == '"' && word->outer_double) {
        quoting = modifier_quoting_after(quoting, c);
        advance(in);
        continue;
      }
      if (skip_control_escape(s, in, quoting, delimiter)) continue;
      if (!quoting && control_process_start(s, in)) {
        if (!read_nested_boundary(in, false, NULL)) break;
        *substituted = true;
        continue;
      }
      if (!glob && !subscripts && c == '$') {
        struct LogicalPosition start = logical_position(in);
        if (read_subscripted_head(in)) {
          reference = start;
          head = in->consumed;
          logical_restore_position(in, &start);
        }
      }
      enum Token opener = control_atom(in, quoting);
      if (opener != TOKEN_COUNT) {
        struct LogicalPosition start = logical_position(in);
        size_t end;
        bool cuts =
          control_cuts_atom(delimiter, opener, word->quoting, quoting);
        if (!read_control_atom(in, opener, delimiter, cuts, &end)) break;
        if (in->consumed < end) {
          if (glob) advance_to(in, end);
          else
            *fragment = (struct ControlFragment){
              .opener = opener,
              .start = start,
              .cut = logical_position(in),
              .end = end
            };
        }
        continue;
      }
      if (control_word_end(scan, word, quoting)) break;
      if (pairs_groups(quoting))
        count_control_group(c, &word->parentheses, &word->braces);
      if (c == '[' && (subscripts || (head && in->consumed == head)))
        subscripts++;
      else if (c == ']' && subscripts) subscripts--;
    }
    advance(in);
  }
  return false;
}

static bool decoded_operand(const struct Scanner *s) {
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    enum Token opener = context->opener;
    if (
      opener == PARAMETER_REPLACEMENT_OPERATOR ? !context->arguments
                                               : opener == PARAMETER_OPEN &&
          context->operand == PARAMETER_PATTERN_OPERAND
    )
      return true;
    if (
      quote_context(opener) ||
      substitution_context(opener) ||
      arithmetic_context(opener)
    )
      break;
  }
  return false;
}

// Whether each `:s` of the modifiers at the lexer finds the delimiter that ends
// its pattern before the end.
static bool closed_substitutions(struct LogicalLexer *in, size_t end) {
  while (in->consumed < end && current(in) == ':') {
    advance(in);
    if (current(in) == 'g') advance(in);
    int32_t name = current(in);
    if (in->consumed >= end || !modifier_name(name)) break;
    advance(in);
    if (name != 's') continue;
    if (in->consumed >= end) return false;
    int32_t delimiter = current(in);
    size_t found = 0;
    for (advance(in); found < 2 && in->consumed < end; advance(in)) {
      if (current(in) == delimiter) found++;
      else if (current(in) == '\\' && in->consumed + 1 < end) advance(in);
    }
    if (!found) return false;
  }
  return true;
}

// Zsh expands the argument of `F`, so an expansion that the closing delimiter
// at the end cuts is an error. Leaves the lexer at the end.
static bool closed_expansions(struct LogicalLexer *in, size_t end) {
  bool closed = true;
  while (closed && in->consumed < end) {
    enum Token opener = control_atom(in, SOURCE_DOUBLE_QUOTED);
    if (current(in) == '\\') {
      advance(in);
      if (in->consumed < end) advance(in);
    } else if (opener == TOKEN_COUNT || quote_context(opener)) advance(in);
    else if (opener != VARIABLE_NAME)
      closed = read_nested_boundary(in, false, NULL) && in->consumed <= end;
    else {
      if (!read_subscripted_head(in)) {
        advance(in);
        skip_name(in);
      }
      size_t depth = 0;
      while (in->consumed < end && (current(in) == '[' || depth)) {
        int32_t c = current(in);
        advance(in);
        if (c == '[') depth++;
        else if (c == ']') depth--;
      }
      closed = !depth && closed_substitutions(in, end);
    }
  }
  return closed;
}

static bool valid_repeat_range(
  const struct LogicalLexer *in,
  size_t begin,
  bool glob,
  bool decoded_quotes
) {
  size_t after = in->cursor.logical_position - (in->result == SOURCE_CHARACTER);
  if (after <= begin) return false;
  size_t length = after - 1 - begin;
  struct SourceCharacter *source = in->cursor.logical + begin;
  int32_t closing = source[length].value;
  if (glob && in_set(closing, "'\"\\")) return true;
  struct SourceCharacter *decoded = NULL;
  struct LogicalLexer body = {
    .cursor = {.logical = source, .logical_count = length, .ended = true}
  };
  logical_load(&body);
  bool decode = false, quoted = false;
  for (; logical_inside(&body); advance(&body)) {
    int32_t c = current(&body);
    if (
      (glob || !quoted) &&
      (c == '`' ||
        (c == '$' &&
          (glob ||
            (expansion_start(&body) &&
              (decoded_quotes || !dollar_quote_start(&body))))))
    )
      return true;
    decode |= (glob && in_set(c, "'\"\\")) ||
      (c == '\\' && in_set(logical_peek(&body), "\\$"));
    quoted = c == '\\' && !quoted;
  }
  if (decode) {
    decoded = ts_malloc(length * sizeof(*decoded));
    if (!decoded) return false;
    int32_t quote = 0;
    size_t kept = 0;
    for (size_t i = 0; i < length; ++i) {
      int32_t c = source[i].value;
      if (glob && in_set(c, "'\"") && (!quote || quote == c)) {
        quote = quote ? 0 : c;
        continue;
      }
      bool escaped = false;
      if (c == '\\' && i + 1 < length) {
        int32_t next = source[i + 1].value;
        escaped = glob ? !quote || (quote == '"' && double_quote_escape(next))
                       : next == '\\' || next == '$';
        if (escaped) i++;
      } else if (c == '\\' && glob) continue;
      if (glob && (quote || escaped) && source[i].value == closing) {
        ts_free(decoded);
        return true;
      }
      decoded[kept++] = source[i];
    }
    source = decoded;
    length = kept;
  }
  body = (struct LogicalLexer){
    .cursor = {.logical = source, .logical_count = length, .ended = true}
  };
  logical_load(&body);
  bool valid = repeat_expression(&body);
  ts_free(decoded);
  return valid;
}

static enum ModifierProgress read_control_argument(
  const struct Scan *scan,
  struct ControlWord *word,
  int32_t control,
  bool remember
) {
  struct LogicalLexer *in = scan->in;
  size_t begin = in->cursor.logical_position;
  bool glob = scan->context == GLOB_MODIFIER_BEGIN;
  struct ControlFragment fragment = {0};
  bool substituted = false;
  struct LogicalPosition opening = logical_position(in);
  struct ControlWord before = *word;
  if (!read_control_delimiters(scan, word, &fragment, glob, &substituted)) {
    if (control != 'F' || glob) return MODIFIER_PENDING;
    logical_restore_position(in, &opening);
    *word = before;
    return MODIFIER_NO_ARGUMENT;
  }
  enum ModifierProgress progress =
    fragment.end ? MODIFIER_SPLIT_CONTROL : MODIFIER_CONTROLLED;
  bool repeat = control == 'F';
  if (
    !remember &&
    (!repeat ||
      (modifier_name(current(in)) &&
        !unbraced_modifier_boundary(scan, scan->s->count, scan->grouped)))
  )
    return progress;
  bool invalid = repeat &&
    (fragment.subscript ||
      (!substituted &&
        !valid_repeat_range(in, begin, glob, decoded_operand(scan->s))));
  if (repeat && !glob && !invalid && !fragment.end) {
    struct LogicalPosition after = logical_position(in);
    logical_restore_position(in, &opening);
    advance(in);
    invalid = !closed_expansions(in, after.consumed - 1);
    logical_restore_position(in, &after);
  }
  if (fragment.end) {
    struct LogicalPosition after = logical_position(in);
    if (!inspect_control_fragment(in, &fragment, NULL, 0, repeat, &invalid))
      return MODIFIER_PENDING;
    if (
      remember &&
      invalid &&
      !inspect_control_fragment(
        in,
        &fragment,
        scan->s,
        scan->s->count - 1,
        repeat,
        &invalid
      )
    )
      return MODIFIER_PENDING;
    logical_restore_position(in, &after);
  }
  return invalid ? MODIFIER_INVALID_CONTROL : progress;
}

static enum ModifierProgress
prepare_control(const struct Scan *scan, int32_t control) {
  struct LogicalLexer *in = scan->in;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  enum ModifierProgress progress;
  if (quoted_glob_delimiter(scan)) progress = MODIFIER_NO_ARGUMENT;
  else if (control == 'W' && scan->context == GLOB_MODIFIER_BEGIN)
    progress = MODIFIER_CONTROLLED;
  else {
    struct ControlWord word =
      control_word(scan, scan->s->count - 1, scan->grouped);
    progress = read_control_argument(scan, &word, control, true);
  }
  logical_restore_position(in, &saved);
  if (progress == MODIFIER_NO_ARGUMENT) return MODIFIER_PENDING;
  return progress == MODIFIER_PENDING ? MODIFIER_SPLIT_CONTROL : progress;
}

static enum ModifierPrefix
read_unbraced_modifier_prefix(const struct Scan *scan, bool grouped) {
  struct LogicalLexer *in = scan->in;
  struct LogicalPosition start = logical_position(in);
  bool complete = true;
  bool invalid_repeat = false;
  advance(in);
  if (in_set(current(in), "fFwWg")) {
    struct ControlWord word = control_word(scan, scan->s->count, grouped);
    do {
      int32_t control = current(in);
      advance(in);
      if (control == 'F' || control == 'W') {
        enum ModifierProgress progress =
          read_control_argument(scan, &word, control, false);
        if (progress == MODIFIER_PENDING) {
          complete = false;
          break;
        }
        invalid_repeat |= progress == MODIFIER_INVALID_CONTROL;
      }
    } while (in_set(current(in), "fFwWg"));
  }
  bool recognized = complete &&
    !unbraced_modifier_boundary(scan, scan->s->count, grouped) &&
    modifier_name(current(in));
  if (operand_modifier(scan)) {
    struct LogicalPosition name = logical_position(in);
    logical_restore_position(in, &start);
    while (
      in->consumed < name.consumed && !modifier_separator(scan->s, current(in))
    )
      advance(in);
    bool split = modifier_separator(scan->s, current(in));
    if (!split && recognized && current(in) == 's') {
      advance(in);
      int32_t delimiter = current(in);
      split = modifier_separator(scan->s, delimiter);
      if (!split) {
        if (logical_inside(in)) advance(in);
        split = modifier_ends_before(scan, delimiter, NULL, SIZE_MAX);
      }
    }
    logical_restore_position(in, &name);
    if (split) return MODIFIER_SPLIT;
  }
  return recognized || invalid_repeat ? MODIFIER_RECOGNIZED
                                      : MODIFIER_UNRECOGNIZED;
}

static bool unbraced_modifier_follows(const struct Scan *scan) {
  struct LogicalPosition start = logical_position(scan->in);
  bool recognized =
    read_unbraced_modifier_prefix(scan, scan->grouped) == MODIFIER_RECOGNIZED;
  size_t name = scan->in->consumed;
  logical_restore_position(scan->in, &start);
  if (
    recognized &&
    scan->context == PATTERN_BRACKET_OPEN &&
    !scan->top->end_pending
  ) {
    scan->top->end_pending =
      read_pattern_bracket_end(scan->in, scan->owner, scan->grouped, name);
    logical_restore_position(scan->in, &start);
  }
  return recognized;
}

static size_t read_following_subscripts(const struct Scan *scan, size_t limit) {
  struct LogicalLexer *in = scan->in;
  size_t count = 0;
  while (count < limit) {
    struct LogicalPosition start = logical_position(in);
    skip_reference_name(in, scan->s, false);
    if (
      !modifier_separator(scan->s, current(in)) &&
      expansion_start_before_separator(in, scan->s) &&
      !dollar_group(logical_peek(in)) &&
      read_unbraced_reference_head(in, scan->s) &&
      current(in) == '[' &&
      !modifier_separator(scan->s, '[')
    ) {
      advance(in);
      count++;
    } else {
      logical_restore_position(in, &start);
      break;
    }
  }
  return count;
}

static bool
read_split_modifier_reference(const struct Scan *scan, int32_t next) {
  struct LogicalLexer *in = scan->in;
  if (next == '{') {
    const struct Context *modifier = operand_modifier(scan);
    unsigned separators = 0;
    return scan->valid[DOLLAR] &&
      modifier->opener != GLOB_MODIFIER_BEGIN &&
      read_modifier_atom(in, scan->quoting, modifier, &separators) &&
      separators != 0;
  }
  if (!expansion_start_before_separator(in, scan->s)) {
    advance(in);
    return true;
  }
  bool subscript = read_unbraced_reference_head(in, scan->s);
  int32_t c = current(in);
  if (modifier_separator(scan->s, c)) return false;
  struct LogicalPosition suffix = logical_position(in);
  if (subscript && c == '[') {
    advance(in);
    struct LogicalPosition content = logical_position(in);
    size_t pending = 1 + read_following_subscripts(scan, SIZE_MAX);
    bool split = modifier_ends_before(scan, ']', &pending, SIZE_MAX);
    logical_restore_position(in, &content);
    if (split) read_following_subscripts(scan, pending - 1);
    return split;
  }
  if (c == ':' && modifier_initial(logical_peek(in))) {
    bool split =
      read_unbraced_modifier_prefix(scan, scan->grouped) == MODIFIER_SPLIT;
    logical_restore_position(in, &suffix);
    return split;
  }
  return false;
}

static bool
regex_skip_modifiers(const struct Scan *scan, struct Context *context) {
  struct LogicalLexer *in = scan->in;
  struct Context word = *context;
  while (current(in) == ':') {
    struct LogicalPosition start = logical_position(in);
    if (
      read_unbraced_modifier_prefix(scan, regex_depth(&word) != 0) !=
      MODIFIER_RECOGNIZED
    ) {
      logical_restore_position(in, &start);
      break;
    }
    int32_t name = current(in);
    advance(in);
    if (name != 's') continue;
    int32_t delimiter = current(in);
    bool paired_brace = delimiter == '}' && word.braces;
    const struct Context modifier = {
      .opener = UNBRACED_MODIFIER_BEGIN,
      .delimiter = delimiter,
      .quoting = word.quoting,
    };
    unsigned separators = 0;
    while (logical_inside(in)) {
      int32_t c = current(in);
      if (
        (c == '(' && empty_parentheses(in)) ||
        (c == ')' && !regex_depth(&word)) ||
        regex_boundary(scan->s, in, &word)
      )
        break;
      if (c == delimiter && modifier_quote(c) != TOKEN_COUNT) {
        ++separators;
        if (!read_modifier_atom(in, word.quoting, &modifier, &separators))
          return false;
        if (separators >= 3) break;
      } else if (c == delimiter && c == '`') {
        if (!read_modifier_backquote_pair(in)) return false;
        separators += 2;
        if (separators >= 3) break;
      } else if (
        c == delimiter &&
        (c != '}' || !separators || paired_brace == (word.braces != 0))
      ) {
        regex_advance(in, &word);
        if (++separators == 3) break;
      } else if (c == '\\') {
        advance(in);
        if (logical_inside(in)) advance(in);
      } else if (
        nested_source_start(in) ||
        process_start(scan->s, in) ||
        modifier_process_id_source(in)
      ) {
        if (!read_modifier_atom(in, word.quoting, &modifier, &separators))
          return false;
        if (separators == 3) break;
      } else if (numeric_range_start(in)) skip_numeric_range(in);
      else regex_advance(in, &word);
    }
    if (separators < 2) return false;
  }
  context->arguments = word.arguments;
  context->parentheses = word.parentheses;
  context->braces = word.braces;
  return true;
}

static bool regex_skip_shell(const struct Scan *scan, struct Context *context) {
  struct LogicalLexer *in = scan->in;
  if (current(in) == '\\') {
    advance(in);
    if (!logical_inside(in)) return false;
    advance(in);
    return true;
  }
  if (nested_source_start(in) || process_start(scan->s, in))
    return read_nested_boundary(in, false, NULL);
  if (current(in) != '$' || !expansion_start(in)) return false;
  struct LogicalPosition start = logical_position(in);
  if (read_process_id_prefix(in, NULL, NULL) && in_set(logical_peek(in), "({'"))
    return read_nested_boundary(in, false, NULL);
  logical_restore_position(in, &start);
  bool subscript = read_unbraced_reference_head(in, NULL);
  if (subscript && current(in) == '[') {
    size_t end = subscript_boundary(
      in,
      PROBE_SUBSCRIPT,
      true,
      SOURCE_UNQUOTED,
      NULL,
      NULL
    );
    if (!end) return false;
    advance_to(in, end);
  }
  return regex_skip_modifiers(scan, context);
}

static bool regex_compound_start(struct LogicalLexer *in) {
  return current(in) == '[' && in_set(logical_peek(in), ":.=");
}

static bool regex_delimited(const struct Scan *scan, int32_t kind) {
  struct LogicalLexer *in = scan->in;
  struct LogicalPosition saved = logical_position(in);
  struct Context context = *scan->top;
  bool first = kind == '[', content = false, minimum = false, comma = false,
       found = false;
  regex_advance(in, &context);
  if (kind == '[' && current(in) == '^') advance(in);
  if (kind != '[' && kind != '{') advance(in);
  int32_t marker = 0;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (regex_shell_start(scan->s, in)) {
      if (!regex_skip_shell(scan, &context)) break;
      content = true;
      first = false;
      if (!comma) minimum = true;
      continue;
    }
    if (regex_boundary(scan->s, in, &context)) break;
    if (numeric_range_start(in)) {
      skip_numeric_range(in);
      content = true;
      first = false;
      if (kind == '{') break;
      continue;
    }
    if (kind == '{') {
      if (c == '}') {
        found = minimum;
        break;
      }
      if (digit(c)) {
        if (!comma) minimum = true;
      } else if (c == ',' && minimum && !comma) comma = true;
      else break;
    } else if (kind == '[') {
      if (marker) {
        if (c == marker && logical_peek(in) == ']') {
          advance(in);
          advance(in);
          marker = 0;
          continue;
        }
      } else {
        if (c == ']' && !first) {
          found = content;
          break;
        }
        if (regex_compound_start(in)) {
          advance(in);
          marker = current(in);
        }
      }
    } else if (c == kind && logical_peek(in) == ']') {
      found = content;
      break;
    }
    regex_advance(in, &context);
    first = false;
    content = true;
  }
  logical_restore_position(in, &saved);
  return found;
}

static enum Token regex_character(struct Scan *scan, enum Token token) {
  regex_advance(scan->in, scan->top);
  return token;
}

static enum Token regex_marker(struct Scan *scan, bool payload) {
  static const struct {
    int32_t character;
    enum Token token;
  } markers[] = {
    {':', ERE_COLON},
    {'.', ERE_DOT},
    {'=', ERE_EQUAL},
    {']', ERE_COMPOUND_CLOSE},
    {']', ERE_BRACKET_CLOSE},
    {'}', ERE_INTERVAL_CLOSE},
    {',', ERE_COMMA},
    {'^', ERE_NEGATION},
  };
  int32_t c = current(scan->in);
  for (size_t i = 0; i < sizeof(markers) / sizeof(*markers); ++i)
    if (
      scan->valid[markers[i].token] &&
      c == markers[i].character &&
      (!in_set(c, ":.=") || !payload || logical_peek(scan->in) == ']')
    )
      return regex_character(scan, markers[i].token);
  return TOKEN_COUNT;
}

static enum Token
regex_bracket_open(struct Scan *scan, bool *compound_fragment) {
  int32_t next = logical_peek(scan->in);
  enum Token compound = next == ':' ? ERE_CLASS_OPEN
    : next == '.'                   ? ERE_COLLATING_OPEN
                                    : ERE_EQUIVALENCE_OPEN;
  if (regex_compound_start(scan->in) && scan->valid[compound]) {
    if (regex_delimited(scan, next)) return regex_character(scan, compound);
    *compound_fragment = true;
  }
  if (scan->valid[ERE_BRACKET_OPEN] && regex_delimited(scan, '['))
    return regex_character(scan, ERE_BRACKET_OPEN);
  return TOKEN_COUNT;
}

static enum Token regex_hyphen(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  if (valid[ERE_INITIAL_HYPHEN])
    return regex_character(scan, ERE_INITIAL_HYPHEN);
  if (valid[ERE_RANGE_END_HYPHEN])
    return regex_character(scan, ERE_RANGE_END_HYPHEN);
  if (valid[ERE_LITERAL_HYPHEN] && logical_peek(in) == ']')
    return regex_character(scan, ERE_LITERAL_HYPHEN);
  if (!valid[ERE_HYPHEN] || logical_peek(in) == ']') return TOKEN_COUNT;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool endpoint = !regex_shell_start(scan->s, in);
  if (regex_compound_start(in))
    endpoint = logical_peek(in) == '.' && regex_delimited(scan, '.');
  logical_restore_position(in, &saved);
  return endpoint ? regex_character(scan, ERE_HYPHEN) : TOKEN_COUNT;
}

static enum Token regex_payload(struct Scan *scan, int32_t c) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  bool equivalence = valid[ERE_EQUIVALENCE_CHARACTER_BEGIN] ||
    valid[ERE_EQUIVALENCE_MULTI_BEGIN];
  int32_t marker = equivalence ? '=' : '.';
  size_t count = 0;
  while (
    logical_inside(in) &&
    !regex_boundary(scan->s, in, top) &&
    !regex_shell_start(scan->s, in) &&
    !empty_parentheses(in)
  ) {
    if (current(in) == marker && logical_peek(in) == ']') break;
    regex_advance(in, top);
    if (count < 2) count++;
  }
  if (!count) return TOKEN_COUNT;
  enum Token token = equivalence
    ? count == 1 ? ERE_EQUIVALENCE_CHARACTER_BEGIN : ERE_EQUIVALENCE_MULTI_BEGIN
    : count == 1 ? ERE_COMPOUND_CHARACTER_BEGIN
                 : ERE_COMPOUND_MULTI_BEGIN;
  enum Token alone =
    equivalence ? ERE_FRAGMENT_BEGIN : ERE_META_CHARACTER_BEGIN;
  if (
    count == 1 &&
    in_set(c, "-]") &&
    current(in) == marker &&
    logical_peek(in) == ']' &&
    valid[alone]
  )
    token = alone;
  return valid[token] ? token : TOKEN_COUNT;
}

static enum Token regex_parenthesis(struct Scan *scan, int32_t c) {
  const bool *valid = scan->valid;
  enum Token member = c == '(' ? ERE_MEMBER_OPEN_BEGIN : ERE_MEMBER_CLOSE_BEGIN;
  if (valid[member]) return regex_character(scan, member);
  enum Token group = c == '(' ? REGEX_OPEN : REGEX_CLOSE;
  if (valid[group]) {
    struct Context *top = scan->top;
    if (c == '(') top->arguments++;
    else if (top->arguments) top->arguments--;
    else if (top->parentheses) top->parentheses--;
    advance(scan->in);
    return group;
  }
  if (c == ')' && valid[ERE_ORDINARY_CLOSE])
    return regex_character(scan, ERE_ORDINARY_CLOSE);
  return TOKEN_COUNT;
}

static enum Token regex_bar(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool empty =
    regex_boundary(scan->s, in, scan->top) || in_set(current(in), ")|");
  logical_restore_position(in, &saved);
  enum Token token = scan->valid[ERE_BAR] && !empty ? ERE_BAR : ERE_SOURCE_BAR;
  return scan->valid[token] ? regex_character(scan, token) : TOKEN_COUNT;
}

static bool regex_class_name(const bool *valid) {
  return valid[ERE_CLASS_NAME_BEGIN] ||
    (valid[ERE_COLON] && valid[ERE_FRAGMENT_BEGIN]);
}

static enum Token regex_fragment(struct Scan *scan, int32_t c) {
  struct LogicalLexer *in = scan->in;
  struct Context *top = scan->top;
  int32_t closing = c == '[' ? ']' : c == '{' ? '}' : 0;
  if (regex_class_name(scan->valid)) closing = 0;
  do {
    int32_t consumed = current(in);
    regex_advance(in, top);
    if (!closing || consumed == closing) break;
  } while (
    logical_inside(in) &&
    !regex_boundary(scan->s, in, top) &&
    !in_set(current(in), "()") &&
    !regex_shell_start(scan->s, in)
  );
  return ERE_FRAGMENT_BEGIN;
}

static enum Token scan_regex(struct Scan *scan) {
  if (scan->context != REGEX_BEGIN) return TOKEN_COUNT;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  int32_t c = current(in);
  if (
    valid[REGEX_SOURCE_GROUP_END] &&
    (!logical_inside(in) || regex_boundary(scan->s, in, top))
  ) {
    if (top->arguments) top->arguments--;
    return REGEX_SOURCE_GROUP_END;
  }
  if (!logical_inside(in) || regex_boundary(scan->s, in, top))
    return TOKEN_COUNT;
  if (
    regex_shell_start(scan->s, in) ||
    scan->subscript_start ||
    scan->subscript_prefix ||
    scan->reference_name
  )
    return TOKEN_COUNT;
  if (!valid[COMMAND_OPEN] && empty_parentheses(in)) return reject(scan);
  bool compound = valid[ERE_COMPOUND_CHARACTER_BEGIN] ||
    valid[ERE_COMPOUND_MULTI_BEGIN] ||
    valid[ERE_EQUIVALENCE_CHARACTER_BEGIN] ||
    valid[ERE_EQUIVALENCE_MULTI_BEGIN];
  enum Token token = regex_marker(scan, compound || regex_class_name(valid));
  if (token != TOKEN_COUNT) return token;
  bool compound_fragment = false;
  if (
    c == '[' &&
    (token = regex_bracket_open(scan, &compound_fragment)) != TOKEN_COUNT
  )
    return token;
  if (c == ']' && valid[ERE_INITIAL_CLOSE_BEGIN])
    return regex_character(scan, ERE_INITIAL_CLOSE_BEGIN);
  if (c == '-' && (token = regex_hyphen(scan)) != TOKEN_COUNT) return token;
  if (compound) return regex_payload(scan, c);
  if (
    (c == '(' || c == ')') &&
    (token = regex_parenthesis(scan, c)) != TOKEN_COUNT
  )
    return token;
  if (valid[ERE_CLASS_NAME_BEGIN] && name_start(c) && c != '_') {
    do {
      advance(in);
    } while (name_character(current(in)) && current(in) != '_');
    return ERE_CLASS_NAME_BEGIN;
  }
  if (valid[ERE_COUNT_BEGIN] && digit(c)) {
    skip_digits(in);
    return ERE_COUNT_BEGIN;
  }
  if (
    valid[ERE_COLLATING_CHARACTER_BEGIN] &&
    !compound_fragment &&
    !in_set(c, "-]")
  )
    return regex_character(scan, ERE_COLLATING_CHARACTER_BEGIN);
  if (valid[ERE_MODIFIER_BEGIN] && c == '?')
    return regex_character(scan, ERE_MODIFIER_BEGIN);
  if (valid[ERE_INTERVAL_OPEN] && c == '{' && regex_delimited(scan, '{'))
    return regex_character(scan, ERE_INTERVAL_OPEN);
  static const struct {
    int32_t character;
    enum Token token;
  } operators[] = {
    {'*', ERE_STAR},
    {'+', ERE_PLUS},
    {'?', ERE_QUESTION},
    {'.', ERE_WILDCARD_BEGIN},
    {'^', ERE_LEFT_ANCHOR_BEGIN},
    {'$', ERE_RIGHT_ANCHOR_BEGIN},
  };
  for (size_t i = 0; i < sizeof(operators) / sizeof(*operators); ++i)
    if (valid[operators[i].token] && c == operators[i].character)
      return regex_character(scan, operators[i].token);
  if (c == '|' && (token = regex_bar(scan)) != TOKEN_COUNT) return token;
  if (c == '}' && valid[ERE_ORDINARY_BRACE])
    return regex_character(scan, ERE_ORDINARY_BRACE);
  if (valid[ERE_CHARACTER_BEGIN] && !in_set(c, "([{*+?|.^$"))
    return regex_character(scan, ERE_CHARACTER_BEGIN);
  return valid[ERE_FRAGMENT_BEGIN] ? regex_fragment(scan, c) : TOKEN_COUNT;
}

static enum Token scan_condition(struct Scan *scan) {
  if (!condition_context(scan->context)) return TOKEN_COUNT;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  if (read_condition_comparison(in))
    return valid[CONDITION_BINARY_OPERATOR] ? CONDITION_BINARY_OPERATOR
                                            : reject(scan);
  if (
    valid[CONDITION_BRACE] && scan->c == '}' && word_boundary(in, WORD_BEGIN)
  ) {
    advance(in);
    return CONDITION_BRACE;
  }
  if (valid[CONDITION_NOT] && scan->opens_negation) {
    advance(in);
    return CONDITION_NOT;
  }
  struct LogicalPosition saved = logical_position(in);
  size_t length = 0;
  enum Token token =
    condition_word_operator(in, valid[CONDITION_UNARY_OPERATOR], &length);
  if (token != TOKEN_COUNT && valid[token]) {
    if (token != CONDITION_UNARY_OPERATOR) return token;
    struct LogicalLexer ahead;
    if (!lookahead_fork(in, &ahead)) return reject(scan);
    const struct Scanner *documents = scan->s;
    bool operand = condition_operand(&ahead, &documents);
    bool binary = condition_infix(&ahead, &documents);
    lookahead_release(in, &ahead);
    if (!binary && length == 1) return reject(scan);
    if (!binary && (length == 2 || operand)) return token;
  }
  logical_restore_position(in, &saved);
  return TOKEN_COUNT;
}

static enum Token scan_modifier_prefix(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  if (scan->c != ':' || !modifier_initial(logical_peek(in))) return TOKEN_COUNT;
  enum Token token;
  if (valid[UNBRACED_MODIFIER_BEGIN]) {
    if (!unbraced_modifier_follows(scan)) return TOKEN_COUNT;
    token = UNBRACED_MODIFIER_BEGIN;
  } else if (valid[MODIFIER_BEGIN]) {
    token = MODIFIER_BEGIN;
  } else if (
    valid[GLOB_MODIFIER_BEGIN] &&
    (scan->context == PATTERN_FLAGS_OPEN ||
      scan->context == GLOB_QUALIFIER_OPEN) &&
    (scan->top->delimiter == 'q' || scan->top->delimiter == ':')
  ) {
    scan->top->delimiter = ':';
    token = GLOB_MODIFIER_BEGIN;
  } else return TOKEN_COUNT;
  advance(in);
  return token;
}

static enum Token scan_parameter_operator(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  enum Token context = scan->context;
  int32_t c = scan->c;
  if (
    valid[ASSIGNMENT_OPERATOR] &&
    (c == '=' || (c == '+' && logical_peek(in) == '='))
  ) {
    advance(in);
    if (c == '+') advance(in);
    return ASSIGNMENT_OPERATOR;
  }
  if (valid[PARAMETER_LENGTH_OPERATOR] && c == '#') {
    struct LogicalPosition start = logical_position(in);
    advance(in);
    int32_t next = current(in);
    bool braced_header =
      context == PARAMETER_OPEN && valid[PARAMETER_VALUE_OPERATOR];
    if (
      parameter_length_target(next, scan->s) ||
      (braced_header &&
        ((next == '#' && logical_peek(in) == '}') ||
          (next == ':' && logical_peek(in) == '-')))
    )
      return PARAMETER_LENGTH_OPERATOR;
    logical_restore_position(in, &start);
  }
  if (valid[PARAMETER_PREFIX_OPERATOR] && prefix_operator_character(c)) {
    advance(in);
    if (c != '+' && current(in) == c) advance(in);
    if (c == '+' && !name_character(current(in))) return reject(scan);
    return PARAMETER_PREFIX_OPERATOR;
  }
  if (
    valid[PARAMETER_REPLACEMENT_OPERATOR] &&
    (c == '/' || (c == ':' && logical_peek(in) == '/'))
  ) {
    advance(in);
    if (current(in) == '/') advance(in);
    return PARAMETER_REPLACEMENT_OPERATOR;
  }
  enum Token modifier = scan_modifier_prefix(scan);
  if (modifier != TOKEN_COUNT) return modifier;
  bool special = scan->special_parameter;
  if (
    valid[PARAMETER_PATTERN_OPERATOR] &&
    !special &&
    (c == '#' || c == '%' || (c == ':' && logical_peek(in) == '#'))
  ) {
    advance(in);
    if (current(in) == c || (c == ':' && current(in) == '#')) advance(in);
    if (context == PARAMETER_OPEN) top->operand = PARAMETER_PATTERN_OPERAND;
    return PARAMETER_PATTERN_OPERATOR;
  }
  if (valid[PARAMETER_VALUE_OPERATOR] && !special && matches(in, "::="))
    return PARAMETER_VALUE_OPERATOR;
  if (
    valid[PARAMETER_VALUE_OPERATOR] &&
    !special &&
    (c == '-' ||
      c == '+' ||
      c == '=' ||
      c == '?' ||
      (c == ':' && in_set(logical_peek(in), "-+=?|*^")))
  ) {
    advance(in);
    if (c == ':' && in_set(current(in), "-+=?|*^")) {
      int32_t second = current(in);
      advance(in);
      if (second == '^' && current(in) == '^') advance(in);
      if (context == PARAMETER_OPEN && in_set(second, "|*^")) {
        struct LogicalPosition operand = logical_position(in);
        skip_name(in);
        if (logical_inside(in) && !array_name_end(scan))
          top->operand = PARAMETER_INVALID_ARRAY_NAME;
        logical_restore_position(in, &operand);
      }
    }
    return PARAMETER_VALUE_OPERATOR;
  }
  if (valid[PARAMETER_SUBSTRING_OPERATOR] && c == ':') {
    advance(in);
    return PARAMETER_SUBSTRING_OPERATOR;
  }
  return TOKEN_COUNT;
}

static enum Token scan_word_start(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  bool descriptor = has_descriptor(in);
  if (valid[NAME] && name_character(c) && !descriptor) {
    struct LogicalPosition start = logical_position(in);
    if (digit(c)) skip_digits(in);
    else skip_name(in);
    if (command_word_end(in)) return NAME;
    logical_restore_position(in, &start);
  }
  if ((valid[FUNCTION_OPTION] || valid[FUNCTION_OPTIONS_END]) && c == '-') {
    struct LogicalPosition saved = logical_position(in);
    if (valid[FUNCTION_OPTION] && matches(in, "-T") && command_word_end(in))
      return FUNCTION_OPTION;
    logical_restore_position(in, &saved);
    if (
      valid[FUNCTION_OPTIONS_END] && matches(in, "--") && command_word_end(in)
    )
      return FUNCTION_OPTIONS_END;
    logical_restore_position(in, &saved);
  }
  if (valid[NEGATION] && !s->word_only && scan->opens_negation) {
    advance(in);
    return NEGATION;
  }
  if (valid[COMMAND_PREFIX_END]) return COMMAND_PREFIX_END;
  enum Token word_begin = valid[REDIRECT_WORD_BEGIN] ? REDIRECT_WORD_BEGIN
    : valid[FUNCTION_ARGUMENT_BEGIN]                 ? FUNCTION_ARGUMENT_BEGIN
    : valid[COUNT_WORD_BEGIN]                        ? COUNT_WORD_BEGIN
    : valid[DECLARATION_WORD_BEGIN]                  ? DECLARATION_WORD_BEGIN
                                                     : WORD_BEGIN;
  bool condition = condition_context(scan->context);
  if (
    valid[word_begin] &&
    !valid[NAME] &&
    (!(c == '}' ? closing_brace_start(in) : word_boundary(in, WORD_BEGIN)) ||
      scan->process ||
      scan->numeric_range ||
      (scan->pattern_parenthesis &&
        (!valid[LEFT_PAREN] || s->word_only) &&
        !valid[CONDITION_GROUP_OPEN])) &&
    !((valid[IO_NUMBER] || word_begin == COUNT_WORD_BEGIN) && descriptor) &&
    !(c == '{' &&
      ((valid[HEADER_BRACE_OPEN] &&
         (valid[FUNCTION_BODY_BEGIN] ? function_brace_start(in)
                                     : boundary(logical_peek(in)))) ||
        (valid[LEFT_BRACE] && !s->word_only))) &&
    c != '#' &&
    !(condition && condition_close_start(in)) &&
    c != SOURCE_BACKQUOTE_BOUNDARY
  )
    return word_begin;
  if (valid[FUNCTION_OPEN] && empty_parentheses(in)) {
    advance(in);
    return FUNCTION_OPEN;
  }
  return TOKEN_COUNT;
}

static bool pattern_range_character(const struct Scan *scan) {
  return logical_inside(scan->in) &&
    current(scan->in) != ']' &&
    !pattern_class_start(scan->in) &&
    !source_part_start(scan);
}

static bool pattern_range_start(const struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  if (
    !pattern_range_character(scan) &&
    !(current(in) == ']' && scan->top->initial)
  )
    return false;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  bool result = current(in) == '-';
  if (result) {
    advance(in);
    result = pattern_range_character(scan);
  }
  logical_restore_position(in, &saved);
  return result;
}

static enum Token scan_bracket(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  int32_t c = scan->c;
  if (scan->context == PATTERN_BRACKET_OPEN) {
    if (valid[PATTERN_NEGATION] && top->initial && (c == '!' || c == '^')) {
      advance(in);
      return PATTERN_NEGATION;
    }
    if (valid[PATTERN_BRACKET_CLOSE] && !top->initial && c == ']') {
      advance(in);
      return PATTERN_BRACKET_CLOSE;
    }
    if (valid[PATTERN_RANGE_END] && pattern_range_character(scan)) {
      advance(in);
      return PATTERN_RANGE_END;
    }
    if (valid[PATTERN_RANGE_START] && pattern_range_start(scan)) {
      advance(in);
      return PATTERN_RANGE_START;
    }
    if (
      valid[PATTERN_RANGE_OPERATOR] &&
      !top->initial &&
      c == '-' &&
      logical_peek(in) != ']'
    ) {
      advance(in);
      return PATTERN_RANGE_OPERATOR;
    }
    if (valid[PATTERN_CLASS_OPEN] && pattern_class_start(in)) {
      advance(in);
      advance(in);
      return PATTERN_CLASS_OPEN;
    }
  }
  if (
    scan->context == PATTERN_CLASS_OPEN &&
    valid[PATTERN_CLASS_CLOSE] &&
    pattern_class_end(in)
  ) {
    advance(in);
    advance(in);
    return PATTERN_CLASS_CLOSE;
  }
  return TOKEN_COUNT;
}

static enum Token scan_tilde(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  enum Token context = scan->context;
  int32_t c = scan->c;
  if (scan->quoting) return TOKEN_COUNT;
  bool colon = assignment_context(context) && top->delimiter == ':';
  if (!top->word_start && !colon) return TOKEN_COUNT;
  bool tilde = (valid[TILDE_SOURCE] || valid[DYNAMIC_TILDE_SOURCE]) && c == '~';
  bool equals = valid[EQUALS_SOURCE] && c == '=' && !scan->process;
  if (!tilde && !equals) return TOKEN_COUNT;
  advance(in);
  if (tilde && current(in) == '[') {
    if (
      valid[DYNAMIC_TILDE_SOURCE] &&
      subscript_boundary(in, PROBE_ARRAY_KEY, true, SOURCE_UNQUOTED, s, NULL)
    )
      return DYNAMIC_TILDE_SOURCE;
    return TILDE_SOURCE;
  }
  bool alternation =
    context == PATTERN_GROUP_OPEN || context == CASE_PATTERN_BEGIN;
  bool brace = context == BRACE_EXPANSION_OPEN;
  while (logical_inside(in)) {
    int32_t d = current(in);
    if (
      word_source_end(in, scan->owner, scan->grouped) ||
      (tilde && d == '/') ||
      in_set(d, "*?^#~{[") ||
      (alternation && d == '|') ||
      d == '(' ||
      (d == '<' && valid[NUMERIC_RANGE_OPEN] && numeric_range_start(in)) ||
      (brace &&
        (d == '}' || d == ',' || (d == '.' && logical_peek(in) == '.'))) ||
      brace_source_token(scan) != TOKEN_COUNT ||
      (d == ':' && (tilde || assignment_context(context))) ||
      quoted_part_start(d) ||
      expansion_start(in)
    )
      break;
    advance(in);
  }
  return tilde ? TILDE_SOURCE : EQUALS_SOURCE;
}

static enum Token extended_pattern_token(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  enum Token token = c == '^' ? PATTERN_NEGATION_OPERATOR
    : c == '~'                ? PATTERN_EXCLUSION_OPERATOR
    : c == '#'                ? PATTERN_REPETITION
                              : TOKEN_COUNT;
  if (token != TOKEN_COUNT && !valid[token]) token = PATTERN_OPERATOR_SOURCE;
  if (token != TOKEN_COUNT && valid[token]) {
    advance(in);
    if (c == '#' && current(in) == '#') advance(in);
    return token;
  }
  if (
    valid[PATTERN_REPEAT_CHARACTER] &&
    logical_peek(in) == '#' &&
    !word_source_end(in, scan->owner, scan->grouped) &&
    !source_part_start(scan) &&
    !in_set(c, "*?^~#()[]")
  ) {
    advance(in);
    return PATTERN_REPEAT_CHARACTER;
  }
  return TOKEN_COUNT;
}

static enum Token pattern_group_opener(const struct Scan *scan, bool extended) {
  struct LogicalLexer *in = scan->in;
  enum Token context = scan->context;
  bool bracket =
    context == PATTERN_BRACKET_OPEN || context == PATTERN_CLASS_OPEN;
  bool nested = context == PATTERN_FLAGS_OPEN ||
    context == GLOB_QUALIFIER_OPEN ||
    context == GLOB_ARGUMENT_BEGIN;
  bool flags = extended && logical_peek(in) == '#';
  bool qualifier = false;
  if (flags) {
    struct LogicalPosition saved = logical_position(in);
    advance(in);
    advance(in);
    qualifier = current(in) == 'q';
    logical_restore_position(in, &saved);
  }
  return bracket ? PATTERN_GROUP_OPEN
    : flags      ? (qualifier ? GLOB_QUALIFIER_OPEN : PATTERN_FLAGS_OPEN)
    : nested     ? PATTERN_FLAGS_OPEN
    : filename_pattern(scan->s) &&
      context != PATTERN_GROUP_OPEN &&
      bare_qualifier_start(in, scan->owner)
    ? GLOB_QUALIFIER_OPEN
    : PATTERN_GROUP_OPEN;
}

static enum Token scan_pattern(struct Scan *scan) {
  if (!pattern_syntax(scan->s) || scan->reference_name) return TOKEN_COUNT;
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  enum Token context = scan->context;
  int32_t c = scan->c;
  if (valid[CASE_PATTERN_END] && c == ')') {
    advance(in);
    return CASE_PATTERN_END;
  }
  if (valid[CASE_PATTERN_END] && c == '\n' && !scan->grouped) {
    struct LogicalLexer ahead;
    if (!lookahead_fork(in, &ahead)) return reject(scan);
    bool end =
      skip_layout_and_comments(&ahead, NULL) && !in_set(current(&ahead), "|)");
    lookahead_release(in, &ahead);
    if (end) return CASE_PATTERN_END;
    if (valid[UNRECOGNIZED_SOURCE])
      return skip_layout_and_comments(in, NULL) ? UNRECOGNIZED_SOURCE
                                                : reject(scan);
  }
  if (valid[PATTERN_STAR] && c == '*') {
    advance(in);
    return PATTERN_STAR;
  }
  if (valid[PATTERN_QUESTION] && c == '?') {
    advance(in);
    return PATTERN_QUESTION;
  }
  if (
    valid[PATTERN_BRACKET_OPEN] &&
    !scan->subscript_start &&
    c == '[' &&
    pattern_bracket_opens(scan)
  ) {
    advance(in);
    return PATTERN_BRACKET_OPEN;
  }
  if (valid[NUMERIC_RANGE_OPEN] && scan->numeric_range) {
    advance(in);
    return NUMERIC_RANGE_OPEN;
  }
  if (context == NUMERIC_RANGE_OPEN) {
    if (valid[PATTERN_NUMBER] && digit(c)) {
      skip_digits(in);
      return PATTERN_NUMBER;
    }
    if (valid[PATTERN_RANGE_OPERATOR] && c == '-') {
      advance(in);
      return PATTERN_RANGE_OPERATOR;
    }
  }
  bool extended = extended_replacement_pattern(s);
  if (extended) {
    enum Token token = extended_pattern_token(scan);
    if (token != TOKEN_COUNT) return token;
  }
  if (
    c == '(' &&
    !scan->array_open &&
    (valid[PATTERN_GROUP_OPEN] ||
      valid[PATTERN_FLAGS_OPEN] ||
      valid[GLOB_QUALIFIER_OPEN])
  ) {
    enum Token opener = pattern_group_opener(scan, extended);
    if (valid[opener]) {
      advance(in);
      return opener;
    }
  }
  if (valid[PATTERN_ALTERNATION] && c == '|') {
    advance(in);
    return PATTERN_ALTERNATION;
  }
  // A word that starts with `#` is a comment, which no alternative can follow.
  if (
    c == '#' &&
    context == CASE_PATTERN_BEGIN &&
    scan->top->initial &&
    !scan->top->delimiter
  )
    return reject(scan);
  if (
    valid[BRACE_EXPANSION_OPEN] &&
    !scan->quoting &&
    brace_expansion_start(in, scan->owner, scan->grouped)
  ) {
    advance(in);
    return BRACE_EXPANSION_OPEN;
  }
  if (context == BRACE_EXPANSION_OPEN) {
    if (valid[BRACE_DIGITS] && digit(c)) {
      skip_digits(in);
      return BRACE_DIGITS;
    }
    if (valid[BRACE_SIGN] && in_set(c, "+-")) {
      struct LogicalPosition start = logical_position(in);
      bool numeric =
        signed_sequence_tail(in, s->emission == BRACE_EXPANSION_OPEN);
      logical_restore_position(in, &start);
      if (numeric) {
        advance(in);
        return BRACE_SIGN;
      }
    }
  }
  enum Token separator = brace_separator_token(scan);
  if (context == BRACE_EXPANSION_OPEN && separator != TOKEN_COUNT)
    return advance_brace_token(scan, separator);
  return TOKEN_COUNT;
}

static const struct {
  enum Token token;
  int32_t value;
} punctuation[] = {
  {PATTERN_GROUP_CLOSE, ')'},
  {PATTERN_FLAGS_CLOSE, ')'},
  {GLOB_QUALIFIER_CLOSE, ')'},
  {NUMERIC_RANGE_CLOSE, '>'},
  {BRACE_EXPANSION_CLOSE, '}'},
  {CONDITION_OPEN, '['},
  {CONDITION_CLOSE_FIRST, ']'},
  {CONDITION_CLOSE, ']'},
  {CONDITION_GROUP_OPEN, '('},
  {CONDITION_GROUP_CLOSE, ')'},
  {ARITHMETIC_OPEN, '('},
  {ARITHMETIC_CLOSE_FIRST, ')'},
  {ARITHMETIC_CLOSE, ')'},
  {ARITHMETIC_SQUARE_OPEN, '['},
  {ARITHMETIC_SQUARE_CLOSE, ']'},
  {ARITHMETIC_GROUP_OPEN, '('},
  {ARITHMETIC_GROUP_CLOSE, ')'},
  {ARITHMETIC_FUNCTION_OPEN, '('},
  {ARITHMETIC_FUNCTION_CLOSE, ')'},
  {PARAMETER_FLAGS_OPEN, '('},
  {PARAMETER_FLAGS_CLOSE, ')'},
  {SUBSCRIPT_FLAGS_OPEN, '('},
  {ARRAY_KEY_GROUP_OPEN, '('},
  {ARRAY_KEY_GROUP_CLOSE, ')'},
  {ARRAY_KEY_OPEN, '['},
  {ARRAY_KEY_CLOSE, ']'},
  {SUBSCRIPT_FLAGS_CLOSE, ')'},
  {SUBSCRIPT_PAREN_OPEN, '('},
  {SUBSCRIPT_PAREN_CLOSE, ')'},
  {SUBSCRIPT_BRACKET_OPEN, '['},
  {SUBSCRIPT_BRACKET_CLOSE, ']'},
  {SUBSCRIPT_BRACE_OPEN, '{'},
  {SUBSCRIPT_BRACE_CLOSE, '}'},
  {UNEXPANDED_BRACE_OPEN, '{'},
  {UNEXPANDED_BRACE_CLOSE, '}'},
  {UNEXPANDED_SQUARE_OPEN, '['},
  {UNEXPANDED_SQUARE_CLOSE, ']'},
  {UNEXPANDED_ARITHMETIC_OPEN, '('},
  {UNEXPANDED_PAREN_OPEN, '('},
  {UNEXPANDED_PAREN_CLOSE, ')'},
  {PARAMETER_OPEN, '{'},
  {PROCESS_ID_BRACE_OPEN, '{'},
  {PARAMETER_CLOSE, '}'},
  {ARRAY_OPEN, '('},
  {ARRAY_CLOSE, ')'},
  {UNBRACED_SUBSCRIPT_OPEN, '['},
  {SUBSCRIPT_OPEN, '['},
  {SUBSCRIPT_CLOSE, ']'},
  {DOLLAR_SQ_QUOTE, '\''},
  {SQ_CLOSE, '\''},
  {DQ_CLOSE, '"'},
  {DOLLAR_SQ_CLOSE, '\''},
  {COMMAND_CLOSE, ')'},
  {SQ_OPEN, '\''},
  {PROCESS_ID_QUOTE_OPEN, '\''},
  {DQ_OPEN, '"'},
  {BACKQUOTE_OPEN, '`'},
  {COMMAND_OPEN, '('},
  {LEFT_PAREN, '('},
  {RIGHT_PAREN, ')'},
  {HEADER_BRACE_OPEN, '{'},
  {LEFT_BRACE, '{'},
  {RIGHT_BRACE, '}'},
  {SEMICOLON, ';'},
};

static bool read_subscript_flag_argument(
  const struct Scan *scan,
  bool braced,
  size_t *brackets,
  size_t *parentheses
) {
  struct LogicalLexer *in = scan->in;
  enum SourceQuoting quoting = scan->quoting;
  int32_t delimiter = current(in);
  if (
    !logical_inside(in) ||
    in_set(delimiter, ")]") ||
    (delimiter == '}' &&
      enclosing_source_end(scan->s, in, scan->s->count, false))
  )
    return false;
  int32_t closer = closing_delimiter(delimiter);
  advance(in);
  enum ParameterCharacter kind = PARAMETER_LITERAL;
  if (delimiter == '\\') {
    if (!logical_inside(in) || literal_backslash(quoting, current(in)))
      return false;
    kind = subscript_backslash_kind(quoting, current(in));
    advance(in);
  }
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (closer == '\\') {
      if (read_subscript_backslash_delimiter(in, quoting, kind)) {
        if (kind == PARAMETER_SPECIAL && current(in) == ')')
          return braced && group_closes(scan);
        return true;
      }
    } else if (c == closer) {
      advance(in);
      return true;
    }
    if (c == ')' || (c == ']' && !*brackets)) break;
    if (c == '(') ++*parentheses;
    else if (c == '[') ++*brackets;
    else if (c == ']') --*brackets;
    if (c == '\\') advance(in);
    if (logical_inside(in)) advance(in);
  }
  return false;
}

static bool subscript_flags_start(const struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const struct Scanner *s = scan->s;
  bool braced = scan->top->subscript_form == BRACED_SUBSCRIPT &&
    s->count > 1 &&
    s->contexts[s->count - 2].opener == PARAMETER_OPEN;
  struct LogicalPosition saved = logical_position(in);
  advance(in);
  size_t brackets = 0, parentheses = 0;
  bool found = false;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (c == ')') {
      found = !brackets && (!parentheses || (braced && group_closes(scan)));
      break;
    }
    if (!in_set(c, "wefprRiIkKsnb")) break;
    advance(in);
    if (
      in_set(c, "snb") &&
      !read_subscript_flag_argument(scan, braced, &brackets, &parentheses)
    )
      break;
  }
  logical_restore_position(in, &saved);
  return found;
}

// Reads the group that opens at the lexer. A process substitution in an
// unquoted unbraced subscript ends the subscript, so it cuts the groups still
// open around it.
static bool read_group(const struct Scan *scan, bool *cut) {
  struct LogicalLexer *in = scan->in;
  struct LogicalLexer ahead;
  if (!lookahead_fork(in, &ahead)) return false;
  advance(&ahead);
  struct BoundaryProbe probe = {.owner = scan->s};
  bool cuts = !scan->quoting && scan->context == SUBSCRIPT_PREFIX_OPEN;
  bool found = boundary_push(&probe, &ahead, BOUNDARY_GROUP, ')');
  if (found) {
    probe.frames[0].word_boundary = true;
    probe.frames[0].quoting = scan->quoting;
    probe.frames[0].arithmetic = scan->quoting == SOURCE_ARITHMETIC;
  }
  while (found && probe.count && ahead.result == SOURCE_CHARACTER) {
    if (
      cuts &&
      boundary_top(&probe)->kind == BOUNDARY_GROUP &&
      process_prefix(&ahead, false)
    ) {
      *cut = true;
      break;
    }
    found = boundary_step(&probe, &ahead) != BOUNDARY_STEP_FAIL;
  }
  found = found && !probe.count;
  probe_clear(&probe);
  lookahead_release(in, &ahead);
  return found;
}

static bool group_closes(const struct Scan *scan) {
  bool cut = false;
  return read_group(scan, &cut);
}

static bool group_cut(const struct Scan *scan) {
  bool cut = false;
  return current(scan->in) == '(' && !read_group(scan, &cut) && cut;
}

static bool punctuation_allowed(const struct Scan *scan, enum Token token) {
  struct LogicalLexer *in = scan->in;
  enum SourceQuoting quoting = scan->quoting;
  switch (token) {
    case UNEXPANDED_BRACE_CLOSE:
      return !scan->top->braces;
    case UNEXPANDED_SQUARE_CLOSE:
      return !scan->top->brackets;
    case UNEXPANDED_PAREN_OPEN:
      return quoting != SOURCE_DOUBLE_QUOTED;
    case PARAMETER_CLOSE:
      return !group_source_owner(scan->s, BRACE_EXPANSION_OPEN);
    case RIGHT_BRACE:
      return closing_brace_start(in);
    case ARRAY_OPEN:
      return scan->array_open;
    case SUBSCRIPT_OPEN:
    case UNBRACED_SUBSCRIPT_OPEN:
      return scan->subscript_start;
    case SUBSCRIPT_BRACKET_OPEN:
      return subscript_context(scan->context) && !scan->subscript_start;
    case SUBSCRIPT_BRACE_OPEN:
      return scan->owner && subscript_context(scan->owner->opener);
    case SUBSCRIPT_PAREN_OPEN:
      return subscript_context(scan->context);
    case SUBSCRIPT_PAREN_CLOSE:
      return scan->context == SUBSCRIPT_PAREN_OPEN;
    case SUBSCRIPT_BRACE_CLOSE:
      return scan->context == SUBSCRIPT_BRACE_OPEN;
    case SUBSCRIPT_CLOSE:
    case SUBSCRIPT_BRACKET_CLOSE:
      return (!scan->top->braces ||
               scan->quoting ||
               unbraced_subscript(scan->s)) &&
        !scan->top->parentheses &&
        !(scan->context == SUBSCRIPT_PREFIX_OPEN && scan->top->brackets > 1);
    case ARRAY_KEY_GROUP_OPEN:
      return scan->key_group;
    case ARRAY_KEY_GROUP_CLOSE:
      return scan->context == ARRAY_KEY_GROUP_OPEN;
    case ARITHMETIC_GROUP_OPEN:
    case ARITHMETIC_FUNCTION_OPEN:
      return arithmetic_context(scan->context);
    case ARITHMETIC_GROUP_CLOSE:
      return scan->context == ARITHMETIC_GROUP_OPEN && !scan->top->parentheses;
    case ARITHMETIC_FUNCTION_CLOSE:
      return scan->context == ARITHMETIC_FUNCTION_OPEN &&
        !scan->top->parentheses;
    case SQ_OPEN:
      return !quoting || scan->context == DQ_OPEN;
    case DQ_OPEN:
      return !quoting || scan->context == DQ_OPEN || quoted_parameter(quoting);
    case LEFT_BRACE:
    case LEFT_PAREN:
      return !scan->s->word_only;
    case SEMICOLON:
      return scan->context != ARITHMETIC_BEGIN || !scan->top->brackets;
    case ARITHMETIC_CLOSE_FIRST:
      return logical_peek(in) == ')' && !scan->top->parentheses;
    case ARITHMETIC_SQUARE_CLOSE:
      return !scan->top->brackets && !scan->top->parentheses;
    case CONDITION_CLOSE_FIRST:
      return condition_close_start(in);
    case CONDITION_CLOSE:
      return scan->top->delimiter == ']';
    case SUBSCRIPT_FLAGS_OPEN:
      return scan->context == SUBSCRIPT_OPEN &&
        scan->top->initial &&
        subscript_flags_start(scan);
    default:
      return true;
  }
}

static enum Token backquote_close(struct LogicalLexer *in) {
  if (logical_backquote_close(in)) advance(in);
  return BACKQUOTE_CLOSE;
}

static bool balanced_subscript_source(struct LogicalLexer *in, size_t end) {
  struct LogicalPosition saved = logical_position(in);
  int64_t brackets = 0, parentheses = 0;
  while (
    brackets >= 0 &&
    parentheses >= 0 &&
    in->consumed < end &&
    logical_inside(in)
  ) {
    int32_t c = current(in);
    advance(in);
    if (c == '\\' && in->consumed < end) advance(in);
    else if (c == '(') parentheses++;
    else if (c == '[') brackets++;
    else if (c == ')') parentheses--;
    else if (c == ']') brackets--;
  }
  logical_restore_position(in, &saved);
  return !brackets && !parentheses;
}

static bool split_modifier_expansion(
  struct Scan *scan,
  struct Context *modifier,
  bool backquote
) {
  struct LogicalLexer *in = scan->in;
  struct LogicalPosition saved = logical_position(in);
  unsigned separators = 0;
  bool closing = false;
  bool fits = true;
  if (read_modifier_nested(in, modifier, &separators, &closing) && separators) {
    if (modifier->arguments == MODIFIER_PATTERN) {
      modifier->arguments = MODIFIER_EXPANSION_SPLIT;
      --separators;
    } else if (closing) {
      modifier->arguments = MODIFIER_EXPANSION_CLOSE;
      --separators;
    }
    if (separators) {
      fits = modifier->opener != MODIFIER_BEGIN && !backquote;
      if (fits) modifier->arguments = MODIFIER_EXPANSION_TAIL;
    }
  }
  logical_restore_position(in, &saved);
  return fits;
}

static enum Token scan_expansion_open(struct Scan *scan, enum Token token) {
  bool backquote = token == BACKQUOTE_OPEN;
  enum Token dollar = token == COMMAND_OPEN ? DOLLAR : ARITHMETIC_DOLLAR;
  struct Context *modifier =
    backquote || scan->s->emission == dollar || token == UNBRACED_SUBSCRIPT_OPEN
    ? modifier_source_owner(scan->s, true)
    : NULL;
  // Zsh does not run a backquote pair in the pattern of `:s`.
  if (
    backquote &&
    modifier &&
    parameter_modifier_context(modifier->opener) &&
    modifier->arguments == MODIFIER_PATTERN
  ) {
    struct LogicalLexer *in = scan->in;
    struct LogicalPosition saved = logical_position(in);
    advance(in);
    while (
      logical_inside(in) &&
      current(in) != '`' &&
      current(in) != modifier->delimiter
    ) {
      if (current(in) == '\\') advance(in);
      if (logical_inside(in)) advance(in);
    }
    if (current(in) == '`') {
      advance(in);
      return scan_text(scan, saved.consumed);
    }
    logical_restore_position(in, &saved);
  }
  if (modifier && !split_modifier_expansion(scan, modifier, backquote))
    return scan->valid[UNRECOGNIZED_SOURCE] ? UNRECOGNIZED_SOURCE
                                            : reject(scan);
  if (token != ARITHMETIC_EXPRESSION_BEGIN) advance(scan->in);
  return token;
}

static enum Token scan_punctuation(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  if (valid[BACKQUOTE_CLOSE] && logical_backquote_end(in))
    return backquote_close(in);
  for (size_t i = 0; i < sizeof(punctuation) / sizeof(*punctuation); ++i) {
    enum Token token = punctuation[i].token;
    if (
      valid[token] &&
      c == punctuation[i].value &&
      punctuation_allowed(scan, token)
    ) {
      if (token == UNBRACED_SUBSCRIPT_OPEN && scan->subscript_end) {
        scan->top->parentheses += scan->word_parentheses;
        if (
          valid[DEFERRED_SUBSCRIPT_OPEN] &&
          !balanced_subscript_source(in, scan->subscript_end)
        )
          token = DEFERRED_SUBSCRIPT_OPEN;
      }
      if (
        token == COMMAND_OPEN ||
        token == ARITHMETIC_SQUARE_OPEN ||
        token == BACKQUOTE_OPEN ||
        (token == UNBRACED_SUBSCRIPT_OPEN && scan->s->paired_process_id)
      )
        return scan_expansion_open(scan, token);
      advance(in);
      return token;
    }
  }
  if (valid[SUBSCRIPT_COMMA] && c == ',') {
    advance(in);
    return SUBSCRIPT_COMMA;
  }
  if (
    !scan->in_word &&
    !scan->quoted &&
    !scan->in_body &&
    !arithmetic_context(scan->context) &&
    (c == '&' || c == '|')
  ) {
    enum Token token = read_control_operator(in);
    if (token != TOKEN_COUNT && valid[token]) return token;
    return reject(scan);
  }
  return TOKEN_COUNT;
}

static void pair_arithmetic_operand(const struct Scan *scan, int32_t c) {
  if (
    scan->context != UNBRACED_MODIFIER_BEGIN ||
    scan->quoting != SOURCE_ARITHMETIC
  )
    return;
  if (c == '(') scan->top->parentheses++;
  else count_brackets(modifier_square(scan->s, scan->top), c);
}

static bool process_id_brace_crosses_operand(const struct Scan *scan) {
  const struct Context *owner = scan->owner;
  if (!owner) return false;
  if (
    owner->opener == UNBRACED_MODIFIER_BEGIN || owner->opener == MODIFIER_BEGIN
  )
    return false;
  int32_t separator;
  if (modifier_operand(owner)) separator = owner->delimiter;
  else if (owner->opener == PARAMETER_REPLACEMENT_OPERATOR && !owner->arguments)
    separator = '/';
  else if (owner->opener == PARAMETER_SUBSTRING_OPERATOR && !owner->arguments)
    separator = ':';
  else return false;

  struct LogicalLexer ahead;
  if (!lookahead_fork(scan->in, &ahead)) return false;
  advance(&ahead);
  advance(&ahead);
  struct BoundaryProbe probe = {0};
  bool complete = boundary_push(&probe, &ahead, BOUNDARY_PARAMETER, '}');
  bool split = false;
  while (complete && probe.count) {
    if (probe.count == 1 && current(&ahead) == separator) split = true;
    complete = ahead.result == SOURCE_CHARACTER &&
      boundary_step(&probe, &ahead) != BOUNDARY_STEP_FAIL;
  }
  probe_clear(&probe);
  lookahead_release(scan->in, &ahead);
  return complete && split;
}

// The `:s` modifier whose pattern holds the source at the top, also through
// its groups and the quotes and braces that a separator can cut.
static const struct Context *unexpanded_pattern(const struct Scanner *s) {
  size_t i = s->count;
  while (
    i &&
    (modifier_resume_token(s->contexts[i - 1].opener) != TOKEN_COUNT ||
      pattern_context(s->contexts[i - 1].opener))
  )
    --i;
  if (!i) return NULL;
  const struct Context *context = &s->contexts[i - 1];
  return parameter_modifier_context(context->opener) &&
      context->arguments == MODIFIER_PATTERN
    ? context
    : NULL;
}

// Whether the expansion read from the start to the lexer holds a source that
// the lexer parses as commands. Leaves the lexer at its end.
static bool holds_command_source(
  struct LogicalLexer *in,
  const struct LogicalPosition *start
) {
  size_t end = in->consumed;
  bool found = false;
  logical_restore_position(in, start);
  for (advance(in); !found && in->consumed < end; advance(in))
    found = current(in) == '`' ||
      (in_set(current(in), "$<>=") && logical_peek(in) == '(');
  advance_to(in, end);
  return found;
}

static enum Token scan_expansion(struct Scan *scan) {
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  int32_t next = logical_peek(in);
  const struct Scanner *modifiers = operand_modifier(scan) ? scan->s : NULL;
  bool document = scan->quoting == SOURCE_HERE_DOCUMENT;
  if (
    c == '$' &&
    scan->quoting &&
    scan->s->paired_process_id &&
    !scan->special_parameter
  ) {
    size_t start = in->consumed;
    advance(in);
    return scan_text(scan, start);
  }
  bool nested = next == '(' || (next == '{' && !document);
  if (scan->special_parameter && nested && scan->s->parameter_count) {
    const struct ParameterSourceFrame *frame =
      &scan->s->parameter_frames[scan->s->parameter_count - 1];
    if (frame->reference_quote && frame->opener == SQ_OPEN) nested = false;
  }
  if (
    expansion_start(in) &&
    (!scan->special_parameter || nested) &&
    (!scan->quoting || next != '\'')
  ) {
    struct LogicalPosition saved = logical_position(in);
    bool prefixed = false;
    // In quotes zsh pairs the group after a process ID only behind a prefix.
    bool pairing = read_process_id_prefix(in, modifiers, &prefixed) &&
      (!scan->quoting || prefixed);
    int32_t opener = pairing ? logical_peek(in) : 0;
    bool grouped = valid[PROCESS_ID_BEGIN] &&
      in_set(opener, scan->quoting ? "({" : "({'") &&
      !modifier_separator(scan->s, opener) &&
      (opener != '{' || (!document && !process_id_brace_crosses_operand(scan)));
    logical_restore_position(in, &saved);
    if (grouped) return PROCESS_ID_BEGIN;
    advance(in);
    bool arithmetic_expansion = next == '[' || arithmetic_start(in, NULL);
    logical_restore_position(in, &saved);
    enum Token token = next == '\'' ? DOLLAR_SQ_OPEN
      : arithmetic_expansion        ? ARITHMETIC_DOLLAR
      : next == '('                 ? DOLLAR
                                    : PARAMETER_DOLLAR;
    const struct Context *pattern = unexpanded_pattern(scan->s);
    // Zsh does not expand the pattern of `:s`: an expansion there is text that
    // the lexer only pairs. It still parses a command substitution.
    if (
      pattern &&
      parameter_modifier_context(pattern->opener) &&
      pattern->arguments == MODIFIER_PATTERN &&
      token != DOLLAR_SQ_OPEN &&
      token != DOLLAR &&
      !pairing
    ) {
      unsigned separators = 0;
      if (token == PARAMETER_DOLLAR && next != '{') {
        if (!modifiers || !read_split_modifier_reference(scan, next)) {
          logical_restore_position(in, &saved);
          advance(in);
        }
        size_t end = in->consumed;
        logical_restore_position(in, &saved);
        while (in->consumed < end) {
          pair_arithmetic_operand(scan, current(in));
          advance(in);
        }
      } else if (
        !read_modifier_atom(in, scan->quoting, pattern, &separators) ||
        (modifiers && separators) ||
        holds_command_source(in, &saved)
      )
        logical_restore_position(in, &saved);
      if (in->consumed > saved.consumed) return scan_text(scan, saved.consumed);
    }
    if (valid[token]) {
      // Zsh pairs the bracket after a process ID before it cuts the operand.
      if (token == PARAMETER_DOLLAR && modifiers && opener != '[') {
        enum Token owner = operand_modifier(scan)->opener;
        // The `:` of `${name:offset:length}` leaves a braced parameter whole.
        bool whole = owner == PARAMETER_SUBSTRING_OPERATOR && next == '{';
        if (!whole && read_split_modifier_reference(scan, next)) {
          // Zsh expands these operands, so a reference that the separator cuts
          // is an error. A double quote hides the cut braced parameter.
          if (
            owner == PARAMETER_SUBSTRING_OPERATOR ||
            (owner == PARAMETER_REPLACEMENT_OPERATOR &&
              next == '{' &&
              scan->context != DQ_OPEN)
          )
            return reject(scan);
          if (next != '{') {
            size_t end = in->consumed;
            logical_restore_position(in, &saved);
            while (in->consumed < end) {
              pair_arithmetic_operand(scan, current(in));
              advance(in);
            }
            return scan_text(scan, saved.consumed);
          }
          token = DOLLAR;
        }
        logical_restore_position(in, &saved);
      }
      scan->s->paired_process_id = token == PARAMETER_DOLLAR && pairing;
      advance(in);
      return token;
    }
  }
  if (scan->process) {
    enum Token token = c == '<' ? PROCESS_IN
      : c == '>'                ? PROCESS_OUT
                                : PROCESS_FILE;
    if (valid[token]) {
      advance(in);
      return token;
    }
  }
  if (
    valid[VARIABLE_NAME] &&
    (name_start(c) ||
      (scalar_assignment_context(scan->context) && in_set(c, "+[")))
  ) {
    skip_reference_name(in, modifiers, false);
    return VARIABLE_NAME;
  }
  if (valid[POSITIONAL_PARAMETER] && digit(c)) {
    scan->s->positional = skip_reference_name(in, modifiers, true);
    return POSITIONAL_PARAMETER;
  }
  if (scan->special_parameter) {
    advance(in);
    return SPECIAL_PARAMETER;
  }
  if (
    c == '\\' &&
    !literal_backslash(scan->quoting, next) &&
    (!valid[DOUBLE_QUOTE_TEXT] || double_quote_escape(next)) &&
    (scan->context != PROCESS_ID_QUOTE_OPEN || in_set(next, "\\'"))
  ) {
    enum Token token = valid[DOUBLE_QUOTE_ESCAPE] ? DOUBLE_QUOTE_ESCAPE
      : valid[DOLLAR_SINGLE_QUOTE_ESCAPE]         ? DOLLAR_SINGLE_QUOTE_ESCAPE
                                                  : ESCAPED_CHARACTER;
    if (valid[token]) {
      if (token == DOLLAR_SINGLE_QUOTE_ESCAPE) {
        int32_t delimiter =
          scan->source_modifier && valid[DOLLAR_SINGLE_QUOTE_TEXT]
          ? scan->source_modifier->delimiter
          : -1;
        enum Token part = read_modifier_dollar_escape(
          in,
          delimiter,
          NULL,
          &scan->s->prefix_remaining
        );
        return part != TOKEN_COUNT ? part : reject(scan);
      }
      advance(in);
      if (
        token == ESCAPED_CHARACTER &&
        (in->result == SOURCE_END || logical_backquote_end(in))
      )
        return token;
      if (in->result != SOURCE_CHARACTER) return reject(scan);
      if (token == ESCAPED_CHARACTER)
        count_brackets(separated_header(scan->s), current(in));
      advance(in);
      return token;
    }
  }
  if (
    !scan->quoted &&
    !scan->in_word &&
    (valid[COMMENT_TEXT] || valid[TRAILING_COMMENT_TEXT]) &&
    c == '#'
  ) {
    enum Token token = comment_kind(in);
    if (token == TOKEN_COUNT) return reject(scan);
    if (!valid[token]) return TOKEN_COUNT;
    return read_comment(in) ? token : reject(scan);
  }
  if (
    valid[HERE_DOCUMENT_ESCAPE] && c == '\\' && here_escape(scan->doc, next)
  ) {
    advance(in);
    advance(in);
    return HERE_DOCUMENT_ESCAPE;
  }
  return TOKEN_COUNT;
}

static const char arithmetic_operator_characters[] = "+-!~&^|*/%<>?:=,#";

static enum Token text_kind(const struct Scan *scan) {
  const bool *valid = scan->valid;
  if (key_context(scan->context) && valid[ARRAY_KEY_TEXT])
    return ARRAY_KEY_TEXT;
  if (subscript_context(scan->context) && valid[SUBSCRIPT_TEXT])
    return subscript_pattern(scan->s) && valid[LITERAL] ? LITERAL
                                                        : SUBSCRIPT_TEXT;
  bool quoted_body = scan->in_body && scan->doc->quoted;
  if (valid[HERE_END_TEXT]) return HERE_END_TEXT;
  return valid[PATTERN_BRACKET_TEXT]               ? PATTERN_BRACKET_TEXT
    : valid[GLOB_ARGUMENT_TEXT]                    ? GLOB_ARGUMENT_TEXT
    : valid[PATTERN_CLASS_TEXT]                    ? PATTERN_CLASS_TEXT
    : valid[GLOB_TEXT]                             ? GLOB_TEXT
    : valid[FLAG_ARGUMENT_TEXT]                    ? FLAG_ARGUMENT_TEXT
    : valid[ERE_FRAGMENT_BEGIN]                    ? ERE_FRAGMENT_BEGIN
    : valid[ARITHMETIC_SOURCE_FRAGMENT]            ? ARITHMETIC_SOURCE_FRAGMENT
    : subscript_pattern(scan->s) && valid[LITERAL] ? LITERAL
    : valid[SUBSCRIPT_TEXT]                        ? SUBSCRIPT_TEXT
    : valid[ARRAY_KEY_TEXT]                        ? ARRAY_KEY_TEXT
    : quoted_body && valid[QUOTED_HERE_DOCUMENT_TEXT]
    ? QUOTED_HERE_DOCUMENT_TEXT
    : scan->in_body && valid[HERE_DOCUMENT_TEXT] ? HERE_DOCUMENT_TEXT
    : valid[SINGLE_QUOTE_CONTENT]                ? SINGLE_QUOTE_CONTENT
    : valid[DOUBLE_QUOTE_TEXT]                   ? DOUBLE_QUOTE_TEXT
    : valid[DOLLAR_SINGLE_QUOTE_TEXT]            ? DOLLAR_SINGLE_QUOTE_TEXT
                                                 : LITERAL;
}

static bool literal_end(const struct Scan *scan, size_t start) {
  const struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  const struct Context *top = scan->top;
  enum Token context = scan->context;
  enum SourceQuoting quoting = scan->quoting;
  int32_t c = current(in);
  if (
    c == ')' &&
    pairs_groups(quoting) &&
    (closed_source_group(scan->s, c) || modifier_square(scan->s, scan->top))
  )
    return true;
  bool pattern = pattern_context(context) || context == CASE_PATTERN_BEGIN;
  bool alternation =
    context == PATTERN_GROUP_OPEN || context == CASE_PATTERN_BEGIN;
  bool brace = context == BRACE_EXPANSION_OPEN;
  bool braced = context == PARAMETER_OPEN ||
    context == PARAMETER_REPLACEMENT_OPERATOR ||
    context == PARAMETER_SUBSTRING_OPERATOR ||
    (modifier_context(context) && top->initial);
  bool subscript = scan->owner && subscript_context(scan->owner->opener);
  bool end = subscript ? in_set(c, "[](){") ||
      (c == '}' && enclosing_source_end(s, in, s->count, false)) ||
      (subscript_context(context) && c == ',') ||
      (alternation && c == '|')
    : braced                          ? c == '}'
    : quoting == SOURCE_DOUBLE_QUOTED ? c == '"'
    : context == UNBRACED_MODIFIER_BEGIN || context == GLOB_MODIFIER_BEGIN
    ? enclosing_source_end(s, in, s->count - 1, scan->grouped)
    : quoting == SOURCE_HERE_DOCUMENT ? c == '\n'
    : pattern ? (c == '(' ||
                  c == ')' ||
                  (alternation && c == '|') ||
                  (brace && c == '}') ||
                  enclosing_source_end(s, in, s->count, scan->grouped))
              : word_source_end(in, scan->owner, scan->grouped);
  if (end) return true;
  if (
    pattern_syntax(s) &&
    (c == '*' ||
      (c == '(' &&
        (valid[PATTERN_GROUP_OPEN] ||
          valid[PATTERN_FLAGS_OPEN] ||
          valid[GLOB_QUALIFIER_OPEN])) ||
      (c == '<' && valid[NUMERIC_RANGE_OPEN] && numeric_range_start(in)) ||
      c == '?' ||
      (extended_replacement_pattern(s) &&
        (c == '^' ||
          c == '~' ||
          c == '#' ||
          (logical_peek(in) == '#' && in->consumed > start))) ||
      (!quoting && brace_expansion_start(in, scan->owner, scan->grouped)) ||
      (c == '[' && pattern_bracket_opens(scan)) ||
      (brace && (c == ',' || (c == '.' && logical_peek(in) == '.'))))
  )
    return true;
  if (
    (context == PARAMETER_REPLACEMENT_OPERATOR &&
      top->arguments == 0 &&
      c == '/') ||
    (context == PARAMETER_SUBSTRING_OPERATOR && c == ':') ||
    (modifier_context(context) && matches_modifier_delimiter(s, top, c)) ||
    quote_start(quoting, c) ||
    c == '\\' ||
    c == '`' ||
    quoted_expansion_start(in, quoting)
  )
    return true;
  return in->consumed > start &&
    assignment_context(context) &&
    top->delimiter == ':' &&
    c == '=';
}

static bool here_end_text_end(struct Scan *scan) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  struct Context *top = scan->top;
  enum Token context = scan->context;
  enum SourceQuoting quoting = scan->quoting;
  struct Context *owner = unexpanded_owner(scan);
  struct Context *square = unexpanded_square(s);
  int32_t c = current(in);
  bool end = (context == UNEXPANDED_WORD_BEGIN && unexpanded_word_end(scan)) ||
    (context == UNEXPANDED_BRACE_OPEN && c == '}' && !top->braces) ||
    (square && c == ']' && !square->brackets) ||
    (context == UNEXPANDED_SQUARE_OPEN && c == ')') ||
    ((context == UNEXPANDED_PAREN_OPEN ||
       context == UNEXPANDED_ARITHMETIC_OPEN) &&
      c == ')') ||
    (context == UNEXPANDED_PAREN_OPEN && unexpanded_group_end(scan)) ||
    (context == DQ_OPEN && c == '"') ||
    (c == '(' && quoting != SOURCE_DOUBLE_QUOTED) ||
    quote_start(quoting, c) ||
    c == '`' ||
    (c == '\\' &&
      (context != DQ_OPEN || double_quote_escape(logical_peek(in)))) ||
    (c == '$' &&
      (dollar_group(logical_peek(in)) ||
        (logical_peek(in) == '\'' && !quoting))) ||
    (!quoting && process_start(s, in));
  if (end || context == DQ_OPEN) return end;
  if (square) {
    if (c == '[') square->brackets++;
    else if (c == ']') square->brackets--;
  }
  if (c == '{') owner->braces++;
  else if (c == '}' && owner->braces) owner->braces--;
  if (
    context == UNEXPANDED_WORD_BEGIN &&
    (owner->opener == SUBSCRIPT_OPEN || owner->opener == ARRAY_KEY_OPEN)
  ) {
    if (c == '[') top->brackets++;
    else if (c == ']' && top->brackets) top->brackets--;
  }
  return false;
}

static bool quoted_subscript_parenthesis(
  struct Scanner *s,
  struct Context *owner,
  int32_t c
) {
  struct Context *source = owner;
  while (source > s->contexts && source->opener == PATTERN_GROUP_OPEN) source--;
  if (!subscript_context(source->opener)) return true;
  if (c == '(') {
    owner->parentheses++;
    return true;
  }
  struct Context *group =
    find_group_owner(s, s->count - 1, SUBSCRIPT_PAREN_OPEN, true);
  if (!group) return false;
  if (group->parentheses) group->parentheses--;
  else group->end_pending = true;
  return true;
}

static enum Token scan_text(struct Scan *scan, size_t start) {
  struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  struct Context *top = scan->top;
  enum Token context = scan->context;
  enum SourceQuoting quoting = scan->quoting;
  enum Token text = text_kind(scan);
  struct Context *owner = scan->quoted && s->count > 1 ? top - 1 : top;
  bool replacement = valid[MODIFIER_REPLACEMENT_REFERENCE] &&
    modifier_operand(owner) &&
    owner->arguments == MODIFIER_REPLACEMENT &&
    owner->delimiter != '&';
  if (replacement && current(in) == '&' && in->consumed == start) {
    advance(in);
    return MODIFIER_REPLACEMENT_REFERENCE;
  }
  if (!valid[text]) return reject(scan);
  struct Context *prefix =
    owner->opener == SUBSCRIPT_PREFIX_OPEN ? owner : NULL;
  struct Context *square =
    text == ARITHMETIC_SOURCE_FRAGMENT ? arithmetic_owner(s) : NULL;
  struct Context *header = square ? separated_header(s) : NULL;
  if (square && square->opener != ARITHMETIC_SQUARE_OPEN) square = NULL;
  if (text == GLOB_TEXT) {
    top->delimiter = 0;
    top->arguments = 0;
  }
  bool glob = context == GLOB_ARGUMENT_BEGIN;
  enum GlobArgument glob_kind =
    glob ? (enum GlobArgument)top->arguments : GLOB_NO_ARGUMENT;
  bool glob_initial = glob && top->initial;
  bool delimited = text == GLOB_ARGUMENT_TEXT && glob_delimited(top);
  bool ranged = text == ARRAY_KEY_TEXT ||
    text == GLOB_TEXT ||
    text == GLOB_ARGUMENT_TEXT ||
    text == ERE_FRAGMENT_BEGIN ||
    (text == HERE_END_TEXT &&
      (context == UNEXPANDED_WORD_BEGIN || context == UNEXPANDED_PAREN_OPEN));
  bool escaped = false;
  while (logical_inside(in)) {
    int32_t c = current(in);
    if (replacement && c == '&' && !escaped) break;
    if (scan->source_modifier) {
      if (matches_modifier_delimiter(s, scan->source_modifier, c) && !escaped)
        break;
      if (
        context == SQ_OPEN && c == '\'' && c == scan->source_modifier->delimiter
      )
        top->arguments = QUOTE_END_ESCAPED_SEPARATOR;
    }
    if (text != HERE_END_TEXT && brace_source_token(scan) != TOKEN_COUNT) break;
    if (subscript_group_source_owner(scan)) break;
    if (c == '\\' && literal_backslash(quoting, logical_peek(in))) {
      advance(in);
      break;
    }
    if (ranged && c == '<' && numeric_range_start(in)) {
      skip_numeric_range(in);
      continue;
    }
    bool end = false;
    switch (text) {
      case GLOB_ARGUMENT_TEXT:
        end = source_part_start(scan) ||
          enclosing_source_end(s, in, s->count, true) ||
          (delimited ? c == top->delimiter
                     : !glob_argument_character(glob_kind, c, glob_initial));
        if (!end && !delimited) {
          bool unit = !digit(c) &&
            !in_set(c, "+-=") &&
            (glob_kind == GLOB_TIME || glob_kind == GLOB_SIZE);
          if (unit) glob_kind = GLOB_INTEGER;
          else glob_initial = false;
        }
        break;
      case PATTERN_BRACKET_TEXT:
        end = in->consumed > start ||
          (!top->initial &&
            (c == ']' || (c == '-' && logical_peek(in) != ']'))) ||
          pattern_class_start(in) ||
          source_part_start(scan) ||
          (valid[PATTERN_RANGE_START] && pattern_range_start(scan));
        break;
      case GLOB_TEXT:
        end = c == ')' ||
          source_part_start(scan) ||
          (enclosing_source_end(s, in, s->count, true) && c != '(' && c != ')');
        break;
      case PATTERN_CLASS_TEXT:
        end = pattern_class_end(in) || source_part_start(scan);
        break;
      case ERE_FRAGMENT_BEGIN:
        end = expansion_start(in) ||
          quoted_part_start(c) ||
          ((c != '=' || in->consumed == start) && process_start(s, in)) ||
          regex_boundary(s, in, top) ||
          empty_parentheses(in);
        if (!end) regex_count(top, c);
        break;
      case ARITHMETIC_SOURCE_FRAGMENT:
        end = horizontal(c) ||
          c == '\n' ||
          name_character(c) ||
          (expansion_start(in) && !dollar_quote_start(in)) ||
          c == '(' ||
          c == ')' ||
          (c == '[' && (scan->subscript_start || in->consumed > start)) ||
          (c == ']' &&
            (square ? !square->brackets : valid[ARITHMETIC_SQUARE_CLOSE])) ||
          (c == ';' && valid[SEMICOLON] && !(header && header->brackets)) ||
          c == '\\' ||
          c == '`' ||
          in_set(c, arithmetic_operator_characters);
        if (!end) count_brackets(square ? square : header, c);
        break;
      case FLAG_ARGUMENT_TEXT: {
        bool control = unbraced_control_argument(s);
        end =
          (control ? control_argument_close(s, top, c) : c == top->delimiter) ||
          (unquoted_control_argument(s, quoting) &&
            control_process_start(s, in)) ||
          (c == '"' && control && s->count >= 3 && top[-2].opener == DQ_OPEN) ||
          (!control &&
            (quoting == SOURCE_UNQUOTED || quoted_parameter(quoting)) &&
            c == '}' &&
            !top->braces &&
            closes_parameter(s)) ||
          (context == FLAG_ARGUMENT_OPEN &&
            valid[FLAG_ARGUMENT_END] &&
            !control &&
            flag_argument_boundary(s, in, top, quoting)) ||
          quoted_expansion_start(in, quoting) ||
          c == '\\' ||
          quote_start(quoting, c) ||
          c == '`';
        if (end || quoting) break;
        if (!control) {
          if (c == '{') top->braces++;
          else if (c == '}' && top->braces) top->braces--;
        } else if (
          unquoted_control_argument(s, quoting) || quoting == SOURCE_ARITHMETIC
        )
          track_control_group(s, top - 1, c);
        break;
      }
      case ARRAY_KEY_TEXT:
        end = (c == '(' && group_closes(scan)) ||
          (c == ')' && context == ARRAY_KEY_GROUP_OPEN) ||
          key_source_end(scan, s->count) ||
          quoted_expansion_start(in, quoting) ||
          c == '\\' ||
          c == '`' ||
          quote_start(quoting, c);
        if (arithmetic_key_context(s))
          end = end ||
            name_character(c) ||
            (c == '.' && digit(logical_peek(in))) ||
            in_set(c, arithmetic_operator_characters);
        if (end) break;
        if (c == '{') top->braces++;
        else if (c == '}' && top->braces) top->braces--;
        break;
      case SUBSCRIPT_TEXT:
        end = (!(subscript_flags(s) & SUBSCRIPT_MATCH) &&
                (name_character(c) ||
                  (c == '.' && digit(logical_peek(in))) ||
                  in_set(c, arithmetic_operator_characters) ||
                  c == '@')) ||
          in_set(c, "[](){") ||
          (c == '}' && enclosing_source_end(s, in, s->count, false)) ||
          c == ',' ||
          quoted_expansion_start(in, quoting) ||
          c == '\\' ||
          quote_start(quoting, c) ||
          c == '`';
        break;
      case HERE_END_TEXT:
        end = here_end_text_end(scan);
        break;
      case HERE_DOCUMENT_TEXT:
        end = (expansion_start(in) && !dollar_quote_start(in)) ||
          c == '`' ||
          (c == '\\' && here_escape(scan->doc, logical_peek(in)));
        break;
      case SINGLE_QUOTE_CONTENT:
        end = c == '\'' ||
          (context == PROCESS_ID_QUOTE_OPEN &&
            c == '\\' &&
            in_set(logical_peek(in), "\\'"));
        break;
      case DOUBLE_QUOTE_TEXT:
        end = double_quote_text_end(in);
        break;
      case DOLLAR_SINGLE_QUOTE_TEXT:
        end = c == '\'' || c == '\\';
        break;
      case LITERAL:
        end = literal_end(scan, start);
        if (
          !end &&
          (word_context(context) ||
            assignment_context(context) ||
            context == PARAMETER_OPEN)
        )
          top->delimiter = c;
        break;
      default:
        break;
    }
    if (end) break;
    if (
      !escaped &&
      prefix &&
      prefix->brackets &&
      !count_subscript_delimiter(c, &prefix->brackets, &prefix->parentheses)
    )
      return reject(scan);
    if (
      !escaped &&
      scan->quoted &&
      owner != top &&
      (c == '(' || c == ')') &&
      !quoted_subscript_parenthesis(s, owner, c)
    )
      return reject(scan);
    if (!escaped && text == LITERAL) pair_arithmetic_operand(scan, c);
    escaped = c == '\\' && !escaped;
    advance(in);
  }
  return in->consumed > start ? text : TOKEN_COUNT;
}

static enum Token scan_zero_width_end(const struct Scan *scan) {
  const struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  const bool *valid = scan->valid;
  int32_t c = scan->c;
  if (valid[LOGICAL_LAYOUT_END]) return LOGICAL_LAYOUT_END;
  if (valid[HEADER_SEPARATOR_END]) return HEADER_SEPARATOR_END;
  bool word_follows = c != '#' &&
    (s->word_only || c != '{') &&
    (horizontal(c) || !word_boundary(in, WORD_BEGIN) || scan->continues);
  if (valid[NAME] && word_follows) return TOKEN_COUNT;
  if (valid[TIME_END] && scan->context == TIME_KEYWORD) return TIME_END;
  if (valid[FUNCTION_ARGUMENTS_END] && !word_follows)
    return FUNCTION_ARGUMENTS_END;
  if (valid[CLOSED_BODY_END]) return CLOSED_BODY_END;
  if (
    valid[IF_BRACE_END] &&
    (c == '\n' || c == '#' || (c == ';' && !case_terminator_start(in)))
  )
    return IF_BRACE_END;
  if (
    valid[SHORT_IF_END] && (s->word_only || control_keyword(in) != ELSE_KEYWORD)
  )
    return SHORT_IF_END;
  if (valid[FUNCTION_BODY_END]) return FUNCTION_BODY_END;
  if (
    valid[SHORT_CONDITION_END] &&
    !async_separator_start(in) &&
    (!s->word_only || c != '{' || !boundary(logical_peek(in))) &&
    !((valid[WORD_BEGIN] || valid[DECLARATION_WORD_BEGIN]) &&
      empty_parentheses(in))
  )
    return SHORT_CONDITION_END;
  return TOKEN_COUNT;
}

// A substitution operand takes the rest of a quote or expansion that a control
// argument cut as text.
static enum Token scan_operand_tail(struct Scan *scan) {
  const struct Scanner *s = scan->s;
  struct LogicalLexer *in = scan->in;
  if (!modifier_operand(scan->top) || !scan->valid[LITERAL]) return TOKEN_COUNT;
  size_t remaining = 0;
  for (size_t i = 0; i < s->control_count; ++i)
    if (
      s->control_tails[i].owner + 1 == s->count &&
      s->control_tails[i].remaining > remaining
    )
      remaining = s->control_tails[i].remaining;
  size_t start = in->consumed;
  while (
    logical_inside(in) &&
    in->consumed < remaining &&
    current(in) != scan->top->delimiter
  ) {
    int32_t c = current(in);
    advance(in);
    if (c == '\\' && logical_inside(in) && in->consumed < remaining)
      advance(in);
  }
  return in->consumed > start ? LITERAL : TOKEN_COUNT;
}

// Quotes can span operands. A slash cutting a braced parameter or backquote
// and a colon cutting an unbraced subscript leave them unterminated.
static int32_t cut_operand_separator(const struct Scanner *s) {
  enum Token inner = TOKEN_COUNT;
  bool subscript = true;
  for (size_t i = s->count; i > 0; --i) {
    const struct Context *context = &s->contexts[i - 1];
    enum Token opener = context->opener;
    if (
      opener == PARAMETER_REPLACEMENT_OPERATOR &&
      !context->arguments &&
      (inner == PARAMETER_OPEN || inner == BACKQUOTE_OPEN)
    )
      return '/';
    if (
      opener == PARAMETER_SUBSTRING_OPERATOR &&
      inner != TOKEN_COUNT &&
      subscript
    )
      return ':';
    if (modifier_resume_token(opener) != TOKEN_COUNT) continue;
    inner = opener;
    subscript = subscript &&
      (opener == SUBSCRIPT_PREFIX_OPEN ||
        opener == SUBSCRIPT_FLAGS_OPEN ||
        opener == FLAG_ARGUMENT_OPEN ||
        opener == ARRAY_KEY_GROUP_OPEN ||
        (subscript_context(opener) &&
          context->subscript_form != BRACED_SUBSCRIPT));
  }
  return 0;
}

static enum Token scan_control_tail(struct Scan *scan) {
  struct Scanner *s = scan->s;
  if (!s->control_count) return TOKEN_COUNT;
  const struct ControlTail *tail = &s->control_tails[s->control_count - 1];
  if (tail->owner + 1 == s->count) return scan_operand_tail(scan);
  if (tail->owner != s->count) return TOKEN_COUNT;
  if (tail->opener == MODIFIER_BEGIN) return reject(scan);
  size_t quote = control_quote_to_resume(s);
  if (quote < s->control_count) {
    enum Token resume = modifier_resume_token(s->control_tails[quote].opener);
    if (scan->valid[resume]) return resume;
    if (
      resume == MODIFIER_RESUME_PROCESS_ID_QUOTE &&
      scan->valid[MODIFIER_RESUME_PROCESS_ID]
    )
      return MODIFIER_RESUME_PROCESS_ID;
    return reject(scan);
  }
  enum Token text = text_kind(scan);
  if (!scan->valid[text]) return TOKEN_COUNT;
  struct LogicalLexer *in = scan->in;
  size_t start = in->consumed;
  if (
    tail->opener != COMMAND_OPEN &&
    scan->c == '[' &&
    scan->valid[UNBRACED_SUBSCRIPT_OPEN] &&
    scan->subscript_end
  )
    return TOKEN_COUNT;
  while (logical_inside(in) && in->consumed < tail->remaining) {
    if (
      tail->opener != COMMAND_OPEN &&
      (expansion_start(in) ||
        current(in) == '`' ||
        current(in) == '\\' ||
        quote_start(scan->quoting, current(in)))
    )
      break;
    advance(in);
  }
  if (in->consumed == start) return TOKEN_COUNT;
  if (
    in->consumed == tail->remaining &&
    (s->control_count == 1 || tail[-1].owner != s->count) &&
    (text == LITERAL || text == DOUBLE_QUOTE_TEXT)
  )
    return scan_text(scan, start);
  return text;
}

static enum Token
classify(struct Scanner *s, struct LogicalLexer *in, const bool *valid) {
  static enum Token (*const families[])(struct Scan *) = {
    scan_invalid_array_name,
    scan_control_tail,
    scan_brace_source,
    scan_subscript_group_source,
    scan_condition,
    scan_structure,
    scan_word_end,
    scan_unexpanded,
    scan_here_body,
    scan_source_end,
    scan_parameter_operand,
    scan_parameter_source,
    scan_glob_qualifier,
    scan_parameter_flags,
    scan_flag_argument,
    scan_modifier,
    scan_parenthesis_source,
    scan_layout,
    scan_redirect,
    scan_precommand,
    scan_command_word,
    scan_parameter_operator,
    scan_glob_argument,
    scan_arithmetic,
    scan_regex,
    scan_word_start,
    scan_bracket,
    scan_tilde,
    scan_pattern,
    scan_punctuation,
    scan_expansion,
  };
  bool attached[TOKEN_COUNT];
  if (s->detached) {
    static const enum Token continuations[] = {
      PARAMETER_PREFIX_OPERATOR,
      PARAMETER_LENGTH_OPERATOR,
      VARIABLE_NAME,
      POSITIONAL_PARAMETER,
      SPECIAL_PARAMETER,
      UNBRACED_SUBSCRIPT_OPEN,
      DEFERRED_SUBSCRIPT_OPEN,
      SUBSCRIPT_PREFIX_OPEN,
      UNBRACED_MODIFIER_BEGIN,
    };
    memcpy(attached, valid, sizeof(attached));
    for (size_t i = 0; i < sizeof(continuations) / sizeof(*continuations); ++i)
      attached[continuations[i]] = false;
    valid = attached;
  }
  struct Scan scan = {
    .s = s,
    .in = in,
    .valid = valid,
    .c = current(in),
    .outside = {.opener = TOKEN_COUNT},
  };
  struct LogicalPosition start = logical_position(in);
  enum Token token = scan_documents(&scan);
  if (token != TOKEN_COUNT || scan.rejected) return token;
  scan_prepare(&scan);
  bool consumed_quote = scan.context == DQ_OPEN &&
    scan.top->arguments == QUOTE_END_CONSUMED_SEPARATOR;
  enum Token group_end = deferred_group_end(scan.top);
  if (
    consumed_quote ||
    group_end != TOKEN_COUNT ||
    s->resuming ||
    (s->control_count &&
      s->control_tails[s->control_count - 1].owner == s->count)
  ) {
    token = scan_modifier_prefix(&scan);
    if (token != TOKEN_COUNT) return token;
  }
  if (consumed_quote)
    return valid[MODIFIER_SOURCE_BREAK] ? MODIFIER_SOURCE_BREAK : reject(&scan);
  if (group_end == REGEX_SOURCE_GROUP_END) {
    if (valid[group_end]) {
      scan.top->closed_groups--;
      return group_end;
    }
  } else if (group_end != TOKEN_COUNT)
    return valid[group_end] ? group_end : reject(&scan);
  if (s->resuming) {
    if (
      modifier_context(scan.context) &&
      modifier_closed(scan.top) &&
      valid[MODIFIER_END]
    )
      return MODIFIER_END;
    bool delimiter =
      (modifier_operand(scan.top) || scan.context == FLAG_ARGUMENT_OPEN) &&
      scan.c == scan.top->delimiter;
    bool invalid = scan.context == FLAG_ARGUMENT_OPEN &&
      scan.top->arguments == MODIFIER_INVALID_CONTROL;
    if (!delimiter && !invalid) {
      enum Token resume = modifier_resume_token(s->contexts[s->count].opener);
      if (valid[resume]) return resume;
      if (
        (resume == MODIFIER_RESUME_PROCESS_ID_QUOTE ||
          resume == MODIFIER_RESUME_PROCESS_ID_BRACE) &&
        valid[MODIFIER_RESUME_PROCESS_ID]
      )
        return MODIFIER_RESUME_PROCESS_ID;
      if (!modifier_context(scan.context)) return reject(&scan);
    }
  }
  const struct Context *modifier = scan.source_modifier;
  if (
    !modifier &&
    (scan.c == ')' || scan.c == '}') &&
    modifier_operand(scan.owner) &&
    scan.owner->opener == UNBRACED_MODIFIER_BEGIN
  )
    modifier = scan.owner;
  if (
    modifier &&
    (modifier_expansion_boundary(modifier) ||
      matches_modifier_delimiter(s, modifier, scan.c))
  ) {
    if (
      valid[MODIFIER_SOURCE_BREAK] &&
      modifier_resume_token(scan.context) != TOKEN_COUNT
    )
      return MODIFIER_SOURCE_BREAK;
    if (scan.context == BRACE_EXPANSION_OPEN && valid[BRACE_EXPANSION_END])
      return BRACE_EXPANSION_END;
    if (parenthesized_pattern_context(scan.context) && valid[PATTERN_GROUP_END])
      return PATTERN_GROUP_END;
  }
  for (size_t i = 0; i < sizeof(families) / sizeof(*families); ++i) {
    token = families[i](&scan);
    if (token != TOKEN_COUNT || scan.rejected) break;
  }
  if (token == TOKEN_COUNT && !scan.rejected)
    token = scan_text(&scan, in->consumed);
  if (token == TOKEN_COUNT) {
    logical_restore_position(in, &start);
    token = scan_zero_width_end(&scan);
  }
  if (
    token == TOKEN_COUNT && valid[BACKQUOTE_CLOSE] && logical_backquote_end(in)
  )
    token = backquote_close(in);
  // A raw source scan already read its token as zsh pairs it.
  bool checked = token != TOKEN_COUNT && !scan.raw_scanned;
  int32_t separator = checked ? cut_operand_separator(s) : 0;
  bool tracked = checked && s->parameter_count;
  if (separator || tracked) {
    struct LogicalLexer source;
    if (!logical_init(&source, in->native, &s->source)) return TOKEN_COUNT;
    bool kept = true, escaped = false;
    while (
      kept &&
      source.result == SOURCE_CHARACTER &&
      logical_raw_position(&source) < in->consumed
    ) {
      int32_t c = current(&source);
      kept = escaped || c != separator;
      escaped = !escaped && c == '\\';
      if (kept && tracked) kept = parameter_source_character(s, &source, token);
      advance(&source);
    }
    logical_clear(&source);
    if (!kept) return TOKEN_COUNT;
  }
  return token;
}

void *tree_sitter_zsh_external_scanner_create(void) {
  return ts_calloc(1, sizeof(struct Scanner));
}
void tree_sitter_zsh_external_scanner_destroy(void *payload) {
  if (payload) {
    clear(payload);
    ts_free(payload);
  }
}
unsigned
tree_sitter_zsh_external_scanner_serialize(void *payload, char *buffer) {
  size_t length;
  return payload && encode(payload, (uint8_t *)buffer, &length)
    ? (unsigned)length
    : 0;
}
void tree_sitter_zsh_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  struct Scanner *s = payload;
  if (!s) return;
  clear(s);
  if (length && !decode(s, (const uint8_t *)buffer, length)) {
    clear(s);
    s->failed = true;
  }
}

static void select_recovery_symbols(const struct Scanner *s, bool *valid) {
  static const bool source_symbols[TOKEN_COUNT] = {
    [CHARACTER_STAR] = true,
    [CHARACTER_PLUS] = true,
    [CHARACTER_QUESTION] = true,
    [CHARACTER_CARET] = true,
    [CHARACTER_COMMA] = true,
    [CHARACTER_DOT] = true,
    [CHARACTER_COLON] = true,
    [CHARACTER_HYPHEN] = true,
    [PIECE] = true,
    [COMMENT_MARKER] = true,
    [PATTERN_CLASS_FIRST] = true,
    [CHARACTER_PREFIX_PIECE] = true,
    [BASE_OPEN] = true,
    [BASE_CLOSE] = true,
    [BASE_HASH] = true,
    [BASE_SEPARATOR] = true,
    [NUMBER_POINT] = true,
    [EXPANSION_MARKER] = true,
    [ARITHMETIC_BASE_PIECE] = true,
    [ESCAPE_INTRODUCER_START] = true,
    [ESCAPE_INTRODUCER_PIECE] = true,
    [CHARACTER_SINGLE_QUOTE] = true,
    [CHARACTER_DOUBLE_QUOTE] = true,
    [CHARACTER_DOLLAR] = true,
    [CHARACTER_LEFT_PAREN] = true,
    [CHARACTER_RIGHT_PAREN] = true,
    [CHARACTER_BACKQUOTE] = true,
    [CHARACTER_LESS] = true,
    [CHARACTER_GREATER] = true,
    [CHARACTER_EQUALS] = true,
    [CHARACTER_SEMICOLON] = true,
    [CHARACTER_AMPERSAND] = true,
    [CHARACTER_PIPE] = true,
    [CHARACTER_BANG] = true,
    [CHARACTER_LEFT_BRACE] = true,
    [CHARACTER_RIGHT_BRACE] = true,
    [CHARACTER_LEFT_BRACKET] = true,
    [CHARACTER_RIGHT_BRACKET] = true,
    [PREFIX] = true,
    [LINE_CONTINUATION] = true,
    [REMOVED_NEWLINE] = true,
    [REMOVED_SOURCE] = true,
    [UNRECOGNIZED_SOURCE] = true,
  };
  static const enum Token command_symbols[] = {
    NEWLINE,
    SEMICOLON,
    CASE_BREAK,
    CASE_FALLTHROUGH,
    CASE_CONTINUE,
    AMPERSAND,
    PIPE,
    AND_IF,
    OR_IF,
    RIGHT_PAREN,
    RIGHT_BRACE,
    THEN_KEYWORD,
    ELIF_KEYWORD,
    ELSE_KEYWORD,
    FI_KEYWORD,
    DO_KEYWORD,
    DONE_KEYWORD,
    ESAC_KEYWORD,
    END_KEYWORD,
    ALWAYS_KEYWORD,
  };
  memcpy(valid, source_symbols, sizeof(source_symbols));
  for (size_t i = 0; i < s->document_count; ++i)
    if (s->documents[i].declaring) return;
  enum Token context =
    s->count ? s->contexts[s->count - 1].opener : TOKEN_COUNT;
  const struct Document *doc = active_document(s);
  valid[HERE_END_BEGIN] = doc != NULL;
  valid[HERE_END_FINISH] = doc && doc->ending;
  valid[DOCUMENT_FINISH] = doc != NULL;
  valid[HERE_SEQUENCE_END] = context == HERE_SEQUENCE_BEGIN;
  bool quoted = quote_context(context);
  enum Token group_end =
    s->count ? deferred_group_end(&s->contexts[s->count - 1]) : TOKEN_COUNT;
  valid[MODIFIER_SOURCE_BREAK] =
    (modifier_resume_token(context) != TOKEN_COUNT &&
      modifier_source_owner(s, false)) ||
    (context == DQ_OPEN &&
      s->contexts[s->count - 1].arguments == QUOTE_END_CONSUMED_SEPARATOR);
  if (group_end != TOKEN_COUNT) valid[group_end] = true;
  if (parameter_modifier_context(context)) {
    const struct Context *modifier = &s->contexts[s->count - 1];
    valid[MODIFIER_EXPANSION_SEPARATOR] = modifier_expansion_boundary(modifier);
    valid[MODIFIER_END] = modifier->arguments == MODIFIER_REPLACEMENT &&
      s->emission == UNRECOGNIZED_SOURCE;
  }
  if (s->suspended) {
    if (s->resuming)
      valid[modifier_resume_token(s->contexts[s->count].opener)] = true;
    if (modifier_context(context)) {
      const struct Context *modifier = &s->contexts[s->count - 1];
      valid[MODIFIER_SUBSTITUTION_SEPARATOR] =
        modifier->arguments == MODIFIER_PATTERN;
      valid[MODIFIER_SUBSTITUTION_CLOSE] =
        modifier->arguments == MODIFIER_REPLACEMENT;
      valid[MODIFIER_END] = modifier_closed(modifier);
    }
  }
  if (context == DOCUMENT_BEGIN) {
    valid[HERE_DOCUMENT_TEXT] = true;
    valid[QUOTED_HERE_DOCUMENT_TEXT] = true;
    valid[HERE_DOCUMENT_ESCAPE] = true;
    valid[HERE_DOCUMENT_END_TEXT] = true;
    valid[NEWLINE] = doc && doc->ending;
  }
  if (!word_part_context(context) && !quoted && context != DOCUMENT_BEGIN) {
    for (
      size_t i = 0; i < sizeof(command_symbols) / sizeof(*command_symbols); ++i
    )
      valid[command_symbols[i]] = true;
  }
  valid[WORD_END] = word_context(context);
  valid[ASSIGNMENT_END] = scalar_assignment_context(context);
  if (scalar_assignment_context(context)) {
    valid[SUBSCRIPT_OPEN] = s->emission == VARIABLE_NAME;
    valid[ASSIGNMENT_OPERATOR] =
      valid[SUBSCRIPT_OPEN] || s->emission == SUBSCRIPT_CLOSE;
  }
  enum Token closer = assignment_subscript_closer(s);
  if (closer != TOKEN_COUNT) valid[closer] = true;
  if (
    context == SUBSCRIPT_OPEN &&
    s->count > 1 &&
    s->contexts[s->count - 2].opener == PARAMETER_OPEN
  )
    valid[SUBSCRIPT_CLOSE] = true;
  valid[ARRAY_ELEMENT_END] = context == ARRAY_ELEMENT_BEGIN;
  valid[CASE_PATTERN_END] = context == CASE_PATTERN_BEGIN;
  valid[COMMAND_OPEN] = s->emission == DOLLAR && modifier_source_owner(s, true);
  if (s->emission == ARITHMETIC_DOLLAR && modifier_source_owner(s, true)) {
    valid[ARITHMETIC_EXPRESSION_BEGIN] = true;
    valid[ARITHMETIC_SQUARE_OPEN] = true;
  }
  valid[COMMAND_CLOSE] = context == COMMAND_OPEN;
  valid[BACKQUOTE_CLOSE] = within_backquote(s);
  valid[SQ_CLOSE] = context == SQ_OPEN || context == PROCESS_ID_QUOTE_OPEN;
  valid[SINGLE_QUOTE_CONTENT] = valid[SQ_CLOSE];
  valid[ESCAPED_CHARACTER] = context == PROCESS_ID_QUOTE_OPEN;
  valid[DQ_CLOSE] = context == DQ_OPEN;
  valid[DOUBLE_QUOTE_TEXT] = context == DQ_OPEN;
  valid[DOUBLE_QUOTE_ESCAPE] = context == DQ_OPEN;
  valid[DOLLAR_SQ_CLOSE] = context == DOLLAR_SQ_OPEN;
  valid[DOLLAR_SINGLE_QUOTE_TEXT] = context == DOLLAR_SQ_OPEN;
  valid[DOLLAR_SINGLE_QUOTE_ESCAPE] = context == DOLLAR_SQ_OPEN;
  valid[PARAMETER_CLOSE] =
    context == PARAMETER_OPEN || context == PROCESS_ID_BRACE_OPEN;
  valid[PARAMETER_FLAGS_CLOSE] = context == PARAMETER_FLAGS_OPEN;
  valid[SUBSCRIPT_FLAGS_CLOSE] = context == SUBSCRIPT_FLAGS_OPEN;
  valid[FLAG_ARGUMENT_CLOSE] = context == FLAG_ARGUMENT_OPEN;
  valid[FLAG_ARGUMENT_TEXT] = doc && context == FLAG_ARGUMENT_OPEN;
  valid[UNEXPANDED_BRACE_CLOSE] = context == UNEXPANDED_BRACE_OPEN;
  valid[UNEXPANDED_SQUARE_CLOSE] = context == UNEXPANDED_SQUARE_OPEN;
  valid[UNEXPANDED_PAREN_CLOSE] =
    context == UNEXPANDED_PAREN_OPEN || context == UNEXPANDED_ARITHMETIC_OPEN;
  valid[UNEXPANDED_WORD_END] = context == UNEXPANDED_WORD_BEGIN;
  valid[HERE_END_TEXT] = valid[UNEXPANDED_BRACE_CLOSE] ||
    valid[UNEXPANDED_SQUARE_CLOSE] ||
    valid[UNEXPANDED_PAREN_CLOSE] ||
    valid[UNEXPANDED_WORD_END];
  valid[SUBSCRIPT_TEXT] = doc && subscript_context(context);
  valid[REGEX_OPEN] = context == REGEX_BEGIN;
  valid[REGEX_CLOSE] = context == REGEX_BEGIN;
  valid[REGEX_END] = context == REGEX_BEGIN;
  valid[CONDITION_CLOSE_FIRST] = condition_context(context);
  valid[CONDITION_CLOSE] = valid[CONDITION_CLOSE_FIRST];
  valid[CONDITION_GROUP_CLOSE] = context == CONDITION_GROUP_OPEN;
}

bool tree_sitter_zsh_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  struct Scanner *s = payload;
  if (!s || s->failed) return false;
  bool recovery_symbols[TOKEN_COUNT];
  if (valid[RECOVERY]) {
    select_recovery_symbols(s, recovery_symbols);
    valid = recovery_symbols;
  }
  uint8_t saved[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  size_t saved_length;
  if (!encode(s, saved, &saved_length)) return false;
  bool result = false;
  size_t unrecognized = 0;
  if (!init_source(s)) return false;
  if (s->remaining) result = emit(s, lexer, valid);
  else {
    lexer->mark_end(lexer);
    struct NativeInput native = {.lexer = lexer};
    struct DocumentInput documents;
    struct LogicalLexer input;
    if (document_input_init(&documents, &native, s)) {
      native.boundary = document_boundary;
      native.boundary_payload = &documents;
      if (logical_init(&input, &native, &s->source)) {
        struct LogicalPosition start = logical_position(&input);
        size_t prefix = logical_raw_position(&input);
        size_t character = input.result == SOURCE_CHARACTER &&
            input.character.origin.character > 0
          ? (size_t)input.character.origin.character
          : 0;
        enum Token token;
        if (
          prefix && valid[REMOVED_SOURCE] && !document_boundary_due(s, valid)
        ) {
          s->continued = continued(&input);
          input.consumed = prefix;
          token = REMOVED_SOURCE;
        } else token = classify(s, &input, valid);
        if (token == TOKEN_COUNT && valid[UNRECOGNIZED_SOURCE]) {
          logical_restore_position(&input, &start);
          if (logical_inside(&input)) {
            clear(s);
            bool restored = decode(s, saved, saved_length) && init_source(s);
            if (
              restored &&
              s->parameter_count &&
              !parameter_source_character(s, &input, UNRECOGNIZED_SOURCE)
            ) {
              clear(s);
              restored = decode(s, saved, saved_length) && init_source(s);
            }
            if (restored) {
              advance(&input);
              unrecognized = input.consumed;
            }
          }
        }
        if (token < TOKEN_COUNT && valid[token]) {
          extend_lookahead(&input);
          lexer->result_symbol = token;
          if (token == TRAILING_COMMENT_TEXT) token = COMMENT_TEXT;
          s->emission = token;
          s->remaining = input.consumed;
          s->physical = physical(token);
          if (
            token == COMMENT_TEXT ||
            token == PATTERN_CLASS_OPEN ||
            token == PATTERN_CLASS_CLOSE
          )
            s->prefix_remaining = character + 1;
          else if (
            token != DOLLAR_SINGLE_QUOTE_ESCAPE &&
            token != ARITHMETIC_CHARACTER &&
            token != ARITHMETIC_CHARACTER_OPERATOR
          )
            s->prefix_remaining = 0;
          if (token == TILDE_SOURCE || token == EQUALS_SOURCE)
            s->character = character + 1;
          else if (
            token != ARITHMETIC_CHARACTER &&
            token != ARITHMETIC_CHARACTER_OPERATOR
          )
            s->character = s->physical ? character : 0;
          result = token == COMMENT_TEXT ? push(s, token)
            : s->remaining               ? true
                                         : commit(s, token);
        }
        logical_clear(&input);
      }
    }
    document_input_clear(&documents);
    native_input_clear(&native);
  }
  if (unrecognized) {
    lexer->result_symbol = UNRECOGNIZED_SOURCE;
    s->emission = UNRECOGNIZED_SOURCE;
    s->remaining = unrecognized;
    s->physical = false;
    s->character = 0;
    result = true;
  }
  uint8_t next[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  size_t next_length;
  if (!result || !encode(s, next, &next_length)) {
    clear(s);
    if (!decode(s, saved, saved_length)) {
      clear(s);
      s->failed = true;
    }
    return false;
  }
  return true;
}
