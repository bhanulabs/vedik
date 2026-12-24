/**
 * Text objects for Dart. See queries/typescript.ts for the capture conventions.
 *
 * tree-sitter-dart splits some constructs into siblings: a method is a signature followed by a
 * \`function_body\`, and \`final x = …\` at the top level is \`final\` followed by the declaration
 * list. Capturing both siblings under one name makes them one range.
 */
export default String.raw`
; ---------------------------------------------------------------- function
(_
  [(method_signature) (function_signature) (getter_signature) (setter_signature)
   (constructor_signature) (factory_constructor_signature) (operator_signature)] @function.outer @function.jump
  .
  (function_body) @function.outer @function.inner)
; Declarations without a body: constructors with initializers only, abstract methods.
(declaration
  [(constructor_signature) (constant_constructor_signature) (factory_constructor_signature)
   (redirecting_factory_constructor_signature) (function_signature) (getter_signature)
   (setter_signature)] @function.outer @function.jump)
(function_expression (function_expression_body) @function.inner) @function.outer
; Named closures are jump targets; callbacks (\`onPressed: () {…}\`) aren't.
(program
  [(final_builtin) (const_builtin) (inferred_type)] @function.jump
  .
  [(static_final_declaration_list (static_final_declaration (function_expression)))
   (initialized_identifier_list (initialized_identifier (function_expression)))] @function.jump)
(declaration
  [(static_final_declaration_list (static_final_declaration (function_expression)))
   (initialized_identifier_list (initialized_identifier (function_expression)))]) @function.jump
(local_variable_declaration (initialized_variable_definition (function_expression))) @function.jump

; ---------------------------------------------------------------- class
[(class_definition (class_body) @class.inner)
 (mixin_declaration (class_body) @class.inner)
 (enum_declaration (enum_body) @class.inner)
 (extension_declaration (extension_body) @class.inner)] @class.outer

; ---------------------------------------------------------------- parameter
((arguments (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((formal_parameter_list (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((optional_formal_parameters (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((type_arguments (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((type_parameters (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((list_literal (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))

; ---------------------------------------------------------------- block
(block) @block.outer @block.inner
(class_body) @block.outer @block.inner

; ---------------------------------------------------------------- variable
; Dart flattens an expression into siblings: the value is everything after \`=\`.
(program
  [(final_builtin) (const_builtin) (inferred_type) (type_identifier)] @variable.outer
  .
  [(static_final_declaration_list (static_final_declaration "=" . (_)+ @variable.inner))
   (initialized_identifier_list (initialized_identifier "=" . (_)+ @variable.inner))] @variable.outer
  .
  ";"? @variable.outer)
(declaration
  [(static_final_declaration_list (static_final_declaration "=" . (_)+ @variable.inner))
   (initialized_identifier_list (initialized_identifier "=" . (_)+ @variable.inner))]) @variable.outer
(declaration
  [(static_final_declaration_list) (initialized_identifier_list)]) @variable.outer
(local_variable_declaration (initialized_variable_definition "=" . (_)+ @variable.inner)) @variable.outer
(local_variable_declaration) @variable.outer
(expression_statement (assignment_expression (assignable_expression) . (_)+ @variable.inner)) @variable.outer

; ---------------------------------------------------------------- conditional
(if_statement (block) @conditional.inner) @conditional.outer
(switch_statement (switch_block) @conditional.inner) @conditional.outer
(conditional_expression) @conditional.outer

; ---------------------------------------------------------------- loop
[(for_statement (block) @loop.inner)
 (while_statement (block) @loop.inner)
 (do_statement (block) @loop.inner)] @loop.outer

; ---------------------------------------------------------------- call
(_ (identifier) @call.outer . (selector (argument_part (arguments) @call.inner)) @call.outer)
(_ (selector (unconditional_assignable_selector)) @call.outer . (selector (argument_part (arguments) @call.inner)) @call.outer)

; ---------------------------------------------------------------- comment
[(comment) (documentation_comment)]+ @comment.outer @comment.inner
`;
