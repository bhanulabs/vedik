/** Text objects for Python. See queries/typescript.ts for the capture conventions. */
export default String.raw`
; ---------------------------------------------------------------- function
; Decorators belong to the definition.
(((function_definition body: (_) @function.inner) @function.outer @function.jump)
  (#not-has-parent? @function.outer decorated_definition))
(decorated_definition definition: (function_definition body: (_) @function.inner)) @function.outer @function.jump
(lambda body: (_) @function.inner) @function.outer
(expression_statement (assignment right: (lambda))) @function.jump

; ---------------------------------------------------------------- class
(((class_definition body: (_) @class.inner) @class.outer)
  (#not-has-parent? @class.outer decorated_definition))
(decorated_definition definition: (class_definition body: (_) @class.inner)) @class.outer

; ---------------------------------------------------------------- parameter
((parameters (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((lambda_parameters (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((argument_list (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((list (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((tuple (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))
((dictionary (_) @parameter.inner) (#not-kind-eq? @parameter.inner comment))

; ---------------------------------------------------------------- block
(block) @block.outer @block.inner

; ---------------------------------------------------------------- variable
(expression_statement [(assignment right: (_)? @variable.inner)
                       (augmented_assignment right: (_) @variable.inner)]) @variable.outer

; ---------------------------------------------------------------- conditional
(if_statement consequence: (_) @conditional.inner) @conditional.outer
(match_statement body: (_) @conditional.inner) @conditional.outer
(conditional_expression) @conditional.outer

; ---------------------------------------------------------------- loop
[(for_statement body: (_) @loop.inner)
 (while_statement body: (_) @loop.inner)] @loop.outer

; ---------------------------------------------------------------- call
(call arguments: (_) @call.inner) @call.outer

; ---------------------------------------------------------------- comment
(comment)+ @comment.outer @comment.inner
`;
