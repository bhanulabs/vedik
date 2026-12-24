/**
 * Text objects for TypeScript, TSX and JavaScript (the TSX grammar parses JavaScript).
 * Captures: `@<kind>.outer` / `@<kind>.inner` (text objects), `@<kind>.jump` (where `]` / `[` land;
 * `.outer` when a kind has none). See docs/editing/text-objects.
 */
export default String.raw`
; ---------------------------------------------------------------- function
; Declarations own their \`export\`: \`af\` takes it, \`]f\` lands on it.
(([(function_declaration body: (_) @function.inner)
   (generator_function_declaration body: (_) @function.inner)] @function.outer @function.jump)
  (#not-has-parent? @function.outer export_statement))
(export_statement
  declaration: [(function_declaration body: (_) @function.inner)
                (generator_function_declaration body: (_) @function.inner)]) @function.outer @function.jump
(method_definition body: (_) @function.inner) @function.outer @function.jump

; Anonymous functions are text objects everywhere, but jump targets only when named.
[(arrow_function body: (_) @function.inner)
 (function_expression body: (_) @function.inner)
 (generator_function body: (_) @function.inner)] @function.outer
((lexical_declaration (variable_declarator value: [(arrow_function) (function_expression) (generator_function)])) @function.jump
  (#not-has-parent? @function.jump export_statement))
((variable_declaration (variable_declarator value: [(arrow_function) (function_expression) (generator_function)])) @function.jump
  (#not-has-parent? @function.jump export_statement))
(export_statement (lexical_declaration (variable_declarator value: [(arrow_function) (function_expression) (generator_function)]))) @function.jump
(public_field_definition value: [(arrow_function) (function_expression) (generator_function)]) @function.jump
(pair value: [(arrow_function) (function_expression) (generator_function)]) @function.jump
(expression_statement (assignment_expression right: [(arrow_function) (function_expression) (generator_function)])) @function.jump

; ---------------------------------------------------------------- class
(([(class_declaration body: (_) @class.inner)
   (abstract_class_declaration body: (_) @class.inner)
   (interface_declaration body: (_) @class.inner)
   (enum_declaration body: (_) @class.inner)] @class.outer)
  (#not-has-parent? @class.outer export_statement))
(export_statement
  declaration: [(class_declaration body: (_) @class.inner)
                (abstract_class_declaration body: (_) @class.inner)
                (interface_declaration body: (_) @class.inner)
                (enum_declaration body: (_) @class.inner)]) @class.outer
(class body: (_) @class.inner) @class.outer

; ---------------------------------------------------------------- parameter
; One per argument, parameter or element; \`aa\` adds its separator.
((formal_parameters (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((arguments (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((type_arguments (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((type_parameters (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((array (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((object (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))

; ---------------------------------------------------------------- block
(statement_block) @block.outer @block.inner
(class_body) @block.outer @block.inner

; ---------------------------------------------------------------- variable
; \`av\` is the declaration, \`iv\` its value.
(([(lexical_declaration (variable_declarator value: (_)? @variable.inner))
   (variable_declaration (variable_declarator value: (_)? @variable.inner))] @variable.outer)
  (#not-has-parent? @variable.outer export_statement))
(export_statement
  declaration: [(lexical_declaration (variable_declarator value: (_)? @variable.inner))
                (variable_declaration (variable_declarator value: (_)? @variable.inner))]) @variable.outer
(public_field_definition value: (_)? @variable.inner) @variable.outer
(expression_statement [(assignment_expression right: (_) @variable.inner)
                       (augmented_assignment_expression right: (_) @variable.inner)]) @variable.outer

; ---------------------------------------------------------------- conditional
(if_statement consequence: (_) @conditional.inner) @conditional.outer
(switch_statement body: (_) @conditional.inner) @conditional.outer
(ternary_expression) @conditional.outer

; ---------------------------------------------------------------- loop
[(for_statement body: (_) @loop.inner)
 (for_in_statement body: (_) @loop.inner)
 (while_statement body: (_) @loop.inner)
 (do_statement body: (_) @loop.inner)] @loop.outer

; ---------------------------------------------------------------- call
(call_expression arguments: (_) @call.inner) @call.outer
(new_expression arguments: (_) @call.inner) @call.outer

; ---------------------------------------------------------------- comment
(comment)+ @comment.outer @comment.inner
`;
