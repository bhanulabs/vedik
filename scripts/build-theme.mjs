// Generates Vedik's default color theme: extensions/vedik-core/themes/vedik-color-theme.json.
//
//   node scripts/build-theme.mjs          write the theme and print the contrast table
//
// The palette is defined in OKLCH, where L is perceived lightness: every syntax color shares one
// lightness band, so no token outshines another, and hues alone tell the roles apart. Colors are
// soft (moderate chroma) on a dim slate background: no pure black, no pure white. The script checks
// each text color's WCAG contrast against the editor background and fails if one is out of range.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'extensions', 'vedik-core', 'themes', 'vedik-color-theme.json');

// OKLCH → sRGB hex, reducing chroma until the color is in gamut.
function oklch(L, C, h, alpha = 1) {
	for (let c = C; ; c -= 0.002) {
		const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
		const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
		const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
		const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
		const lin = [
			4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
			-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
			-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
		];
		if (c > 0 && lin.some((x) => x < -1e-4 || x > 1 + 1e-4)) continue;
		const enc = (x) => {
			x = Math.min(1, Math.max(0, x));
			return Math.round((x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255);
		};
		const hex = (n) => n.toString(16).padStart(2, '0');
		return '#' + lin.map((x) => hex(enc(x))).join('') + (alpha < 1 ? hex(Math.round(alpha * 255)) : '');
	}
}
const alpha = (hex, a) => hex.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, '0');
const luminance = (hex) => {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
	const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
	return (x + 0.05) / (y + 0.05);
};

// Surfaces: a cool slate, the editor lightest, the chrome around it a step darker.
const H = 255; // the slate hue
const s = {
	editor: oklch(0.275, 0.018, H),
	chrome: oklch(0.248, 0.016, H),
	deep: oklch(0.225, 0.014, H),
	raised: oklch(0.335, 0.02, H),
	hover: oklch(0.305, 0.018, H),
	border: oklch(0.21, 0.012, H),
	line: oklch(0.3, 0.018, H),
	peek: oklch(0.255, 0.02, H),
};

// Text. One lightness band (0.80) for syntax hues; the foreground a little above it.
const SYN = 0.8;
const c = {
	fg: oklch(0.885, 0.012, H),
	fgMuted: oklch(0.72, 0.018, H),
	fgFaint: oklch(0.56, 0.02, H),
	punct: oklch(0.7, 0.02, H),
	comment: oklch(0.67, 0.028, H),
	keyword: oklch(SYN, 0.105, 305), // lavender: control flow and declarations
	func: oklch(SYN, 0.095, 245), // sky blue: functions and methods
	funcDef: oklch(0.83, 0.085, 200), // aqua: where a function is defined
	string: oklch(SYN, 0.1, 145), // sage green
	type: oklch(0.84, 0.095, 85), // wheat: types, classes, interfaces
	number: oklch(SYN, 0.11, 55), // apricot: numbers and constants
	param: oklch(0.84, 0.06, 40), // peach: parameters
	operator: oklch(0.78, 0.07, 215), // soft cyan, quieter than words
	builtin: oklch(SYN, 0.1, 15), // rose: this/self/super and language constants
	property: oklch(0.85, 0.035, 230), // a hint of blue over the foreground
	tag: oklch(SYN, 0.1, 15),
	attribute: oklch(0.82, 0.08, 305),
	escape: oklch(0.82, 0.08, 185),
	regex: oklch(0.8, 0.09, 165),
	error: oklch(0.7, 0.15, 25),
	warning: oklch(0.8, 0.12, 75),
	info: oklch(0.76, 0.1, 245),
	added: oklch(0.76, 0.11, 150),
	modified: oklch(0.8, 0.1, 75),
	deleted: oklch(0.7, 0.13, 25),
	accent: oklch(0.72, 0.11, 245),
	accentStrong: oklch(0.62, 0.13, 250),
	caret: oklch(0.86, 0.12, 80),
	white: oklch(0.97, 0.005, H),
};

// Each text color, the contrast range it must meet on the editor background.
const checks = [
	['fg', c.fg, 10, 13.5],
	['comment', c.comment, 4.5, 5.5],
	['punct', c.punct, 4.5, 8],
	...['keyword', 'func', 'funcDef', 'string', 'type', 'number', 'param', 'operator', 'builtin', 'property', 'attribute', 'escape', 'regex'].map((k) => [k, c[k], 7, 12]),
];
let bad = false;
console.log(`editor ${s.editor}`);
for (const [name, color, min, max] of checks) {
	const r = contrast(color, s.editor);
	const ok = r >= min && r <= max;
	bad ||= !ok;
	console.log(`${ok ? ' ' : '!'} ${name.padEnd(10)} ${color}  ${r.toFixed(2)}:1`);
}
if (bad) {
	console.error('build-theme: a color is outside its contrast range');
	process.exit(1);
}

const colors = {
	'focusBorder': alpha(c.accent, 0.55),
	'foreground': c.fgMuted,
	'disabledForeground': c.fgFaint,
	'descriptionForeground': c.fgMuted,
	'errorForeground': c.error,
	'icon.foreground': c.fgMuted,
	'widget.shadow': '#0000004d',
	'widget.border': s.border,
	'selection.background': alpha(c.accent, 0.35),
	'sash.hoverBorder': alpha(c.accent, 0.6),
	'textLink.foreground': c.accent,
	'textLink.activeForeground': c.func,
	'textPreformat.foreground': c.type,
	'textPreformat.background': s.raised,
	'textBlockQuote.background': s.chrome,
	'textBlockQuote.border': s.raised,
	'textCodeBlock.background': s.deep,

	'button.background': c.accentStrong,
	'button.hoverBackground': c.accent,
	'button.foreground': c.white,
	'button.secondaryBackground': s.raised,
	'button.secondaryHoverBackground': s.hover,
	'button.secondaryForeground': c.fg,
	'badge.background': s.raised,
	'badge.foreground': c.fg,
	'activityBarBadge.background': c.accentStrong,
	'activityBarBadge.foreground': c.white,
	'progressBar.background': c.accent,

	'input.background': s.deep,
	'input.border': s.border,
	'input.foreground': c.fg,
	'input.placeholderForeground': c.fgFaint,
	'inputOption.activeBorder': alpha(c.accent, 0.8),
	'inputOption.activeBackground': alpha(c.accent, 0.2),
	'inputValidation.errorBackground': s.deep,
	'inputValidation.errorBorder': c.error,
	'inputValidation.warningBackground': s.deep,
	'inputValidation.warningBorder': c.warning,
	'inputValidation.infoBackground': s.deep,
	'inputValidation.infoBorder': c.info,
	'dropdown.background': s.deep,
	'dropdown.border': s.border,
	'dropdown.foreground': c.fg,
	'checkbox.background': s.deep,
	'checkbox.border': s.raised,
	'keybindingLabel.background': s.raised,
	'keybindingLabel.foreground': c.fg,
	'keybindingLabel.border': s.border,
	'keybindingLabel.bottomBorder': s.border,

	'scrollbar.shadow': '#00000033',
	'scrollbarSlider.background': alpha(c.fgFaint, 0.25),
	'scrollbarSlider.hoverBackground': alpha(c.fgFaint, 0.4),
	'scrollbarSlider.activeBackground': alpha(c.fgFaint, 0.5),

	'list.activeSelectionBackground': s.raised,
	'list.activeSelectionForeground': c.fg,
	'list.activeSelectionIconForeground': c.fg,
	'list.inactiveSelectionBackground': s.hover,
	'list.hoverBackground': alpha(s.raised, 0.6),
	'list.focusOutline': alpha(c.accent, 0.5),
	'list.focusAndSelectionOutline': alpha(c.accent, 0.5),
	'list.highlightForeground': c.accent,
	'list.focusHighlightForeground': c.func,
	'list.errorForeground': c.error,
	'list.warningForeground': c.warning,
	'tree.indentGuidesStroke': alpha(c.fgFaint, 0.5),
	'tree.inactiveIndentGuidesStroke': alpha(c.fgFaint, 0.25),

	'activityBar.background': s.deep,
	'activityBar.foreground': c.fg,
	'activityBar.inactiveForeground': c.fgFaint,
	'activityBar.activeBorder': c.accent,
	'activityBar.border': s.border,
	'sideBar.background': s.chrome,
	'sideBar.foreground': c.fgMuted,
	'sideBar.border': s.border,
	'sideBarTitle.foreground': c.fgMuted,
	'sideBarSectionHeader.background': s.chrome,
	'sideBarSectionHeader.foreground': c.fgMuted,
	'sideBarSectionHeader.border': s.border,

	'editorGroup.border': s.border,
	'editorGroupHeader.tabsBackground': s.chrome,
	'editorGroupHeader.tabsBorder': s.border,
	'editorGroupHeader.noTabsBackground': s.chrome,
	'editorGroup.dropBackground': alpha(c.accent, 0.15),
	'tab.activeBackground': s.editor,
	'tab.activeForeground': c.fg,
	'tab.activeBorderTop': c.accent,
	'tab.inactiveBackground': s.chrome,
	'tab.inactiveForeground': c.fgFaint,
	'tab.hoverBackground': s.hover,
	'tab.hoverForeground': c.fgMuted,
	'tab.border': s.border,
	'tab.unfocusedActiveBorderTop': alpha(c.accent, 0.35),
	'tab.unfocusedActiveForeground': c.fgMuted,
	'tab.unfocusedInactiveForeground': c.fgFaint,
	'tab.activeModifiedBorder': c.modified,
	'tab.inactiveModifiedBorder': alpha(c.modified, 0.5),
	'breadcrumb.background': s.editor,
	'breadcrumb.foreground': c.fgFaint,
	'breadcrumb.focusForeground': c.fgMuted,
	'breadcrumb.activeSelectionForeground': c.fg,
	'breadcrumbPicker.background': s.chrome,

	'titleBar.activeBackground': s.deep,
	'titleBar.activeForeground': c.fgMuted,
	'titleBar.inactiveBackground': s.deep,
	'titleBar.inactiveForeground': c.fgFaint,
	'titleBar.border': s.border,
	'commandCenter.background': s.chrome,
	'commandCenter.foreground': c.fgMuted,
	'commandCenter.border': s.border,
	'commandCenter.activeBackground': s.hover,
	'menubar.selectionBackground': s.hover,
	'menu.background': s.chrome,
	'menu.foreground': c.fg,
	'menu.selectionBackground': s.raised,
	'menu.selectionForeground': c.fg,
	'menu.separatorBackground': s.border,
	'menu.border': s.border,

	'statusBar.background': s.deep,
	'statusBar.foreground': c.fgMuted,
	'statusBar.border': s.border,
	'statusBar.noFolderBackground': s.deep,
	'statusBar.debuggingBackground': oklch(0.45, 0.09, 60),
	'statusBar.debuggingForeground': c.white,
	'statusBarItem.hoverBackground': s.hover,
	'statusBarItem.remoteBackground': c.accentStrong,
	'statusBarItem.remoteForeground': c.white,
	'statusBarItem.errorBackground': oklch(0.45, 0.13, 25),
	'statusBarItem.warningBackground': oklch(0.45, 0.09, 75),

	'panel.background': s.chrome,
	'panel.border': s.border,
	'panelTitle.activeBorder': c.accent,
	'panelTitle.activeForeground': c.fg,
	'panelTitle.inactiveForeground': c.fgFaint,
	'panelSectionHeader.background': s.chrome,

	'terminal.background': s.chrome,
	'terminal.foreground': c.fg,
	'terminalCursor.foreground': c.caret,
	'terminal.selectionBackground': alpha(c.accent, 0.3),
	'terminal.ansiBlack': s.raised,
	'terminal.ansiRed': c.error,
	'terminal.ansiGreen': c.string,
	'terminal.ansiYellow': c.type,
	'terminal.ansiBlue': c.func,
	'terminal.ansiMagenta': c.keyword,
	'terminal.ansiCyan': c.funcDef,
	'terminal.ansiWhite': c.fgMuted,
	'terminal.ansiBrightBlack': c.fgFaint,
	'terminal.ansiBrightRed': oklch(0.78, 0.12, 25),
	'terminal.ansiBrightGreen': oklch(0.86, 0.1, 145),
	'terminal.ansiBrightYellow': oklch(0.9, 0.1, 85),
	'terminal.ansiBrightBlue': oklch(0.86, 0.08, 245),
	'terminal.ansiBrightMagenta': oklch(0.86, 0.09, 305),
	'terminal.ansiBrightCyan': oklch(0.88, 0.07, 200),
	'terminal.ansiBrightWhite': c.white,

	'editorWidget.background': s.chrome,
	'editorWidget.border': s.border,
	'editorWidget.resizeBorder': c.accent,
	'editorHoverWidget.background': s.chrome,
	'editorHoverWidget.border': s.border,
	'editorHoverWidget.statusBarBackground': s.deep,
	'editorSuggestWidget.background': s.chrome,
	'editorSuggestWidget.border': s.border,
	'editorSuggestWidget.foreground': c.fgMuted,
	'editorSuggestWidget.selectedBackground': s.raised,
	'editorSuggestWidget.selectedForeground': c.fg,
	'editorSuggestWidget.highlightForeground': c.accent,
	'editorSuggestWidget.focusHighlightForeground': c.func,
	'quickInput.background': s.chrome,
	'quickInput.foreground': c.fg,
	'quickInputList.focusBackground': s.raised,
	'quickInputList.focusForeground': c.fg,
	'quickInputTitle.background': s.deep,
	'pickerGroup.foreground': c.accent,
	'pickerGroup.border': s.border,
	'peekView.border': alpha(c.accent, 0.6),
	'peekViewTitle.background': s.chrome,
	'peekViewTitleLabel.foreground': c.fg,
	'peekViewTitleDescription.foreground': c.fgFaint,
	'peekViewEditor.background': s.peek,
	'peekViewEditorGutter.background': s.peek,
	'peekViewResult.background': s.chrome,
	'peekViewResult.selectionBackground': s.raised,
	'peekViewEditor.matchHighlightBackground': alpha(c.caret, 0.25),
	'peekViewResult.matchHighlightBackground': alpha(c.caret, 0.25),
	'notifications.background': s.chrome,
	'notifications.foreground': c.fg,
	'notifications.border': s.border,
	'notificationCenterHeader.background': s.deep,
	'notificationLink.foreground': c.accent,
	'notificationsErrorIcon.foreground': c.error,
	'notificationsWarningIcon.foreground': c.warning,
	'notificationsInfoIcon.foreground': c.info,

	'gitDecoration.addedResourceForeground': c.added,
	'gitDecoration.modifiedResourceForeground': c.modified,
	'gitDecoration.deletedResourceForeground': c.deleted,
	'gitDecoration.untrackedResourceForeground': c.added,
	'gitDecoration.ignoredResourceForeground': c.fgFaint,
	'gitDecoration.conflictingResourceForeground': c.keyword,
	'editorGutter.addedBackground': alpha(c.added, 0.8),
	'editorGutter.modifiedBackground': alpha(c.modified, 0.8),
	'editorGutter.deletedBackground': alpha(c.deleted, 0.8),
	'diffEditor.insertedTextBackground': alpha(c.added, 0.14),
	'diffEditor.removedTextBackground': alpha(c.deleted, 0.14),
	'diffEditor.insertedLineBackground': alpha(c.added, 0.07),
	'diffEditor.removedLineBackground': alpha(c.deleted, 0.07),
	'diffEditor.diagonalFill': alpha(c.fgFaint, 0.2),
	'merge.currentHeaderBackground': alpha(c.added, 0.3),
	'merge.currentContentBackground': alpha(c.added, 0.1),
	'merge.incomingHeaderBackground': alpha(c.func, 0.3),
	'merge.incomingContentBackground': alpha(c.func, 0.1),

	// The editor.
	'editor.background': s.editor,
	'editor.foreground': c.fg,
	'editorCursor.foreground': c.caret,
	'editor.selectionBackground': alpha(c.accent, 0.3),
	'editor.inactiveSelectionBackground': alpha(c.accent, 0.15),
	'editor.selectionHighlightBackground': alpha(c.accent, 0.14),
	'editor.wordHighlightBackground': alpha(c.fgFaint, 0.22),
	'editor.wordHighlightStrongBackground': alpha(c.fgFaint, 0.3),
	'editor.findMatchBackground': alpha(c.caret, 0.38),
	'editor.findMatchBorder': alpha(c.caret, 0.8),
	'editor.findMatchHighlightBackground': alpha(c.caret, 0.16),
	'editor.findRangeHighlightBackground': alpha(c.accent, 0.08),
	'editor.rangeHighlightBackground': alpha(c.accent, 0.08),
	'editor.hoverHighlightBackground': alpha(c.accent, 0.12),
	'editor.lineHighlightBackground': s.line,
	'editor.lineHighlightBorder': '#00000000',
	'editorLink.activeForeground': c.func,
	'editorLineNumber.foreground': c.fgFaint,
	'editorLineNumber.activeForeground': c.fgMuted,
	'editorGutter.background': s.editor,
	'editorIndentGuide.background1': alpha(c.fgFaint, 0.22),
	'editorIndentGuide.activeBackground1': alpha(c.fgFaint, 0.6),
	'editorWhitespace.foreground': alpha(c.fgFaint, 0.35),
	'editorRuler.foreground': alpha(c.fgFaint, 0.2),
	'editorCodeLens.foreground': c.fgFaint,
	'editorInlayHint.background': alpha(s.raised, 0.6),
	'editorInlayHint.foreground': c.fgFaint,
	'editorBracketMatch.background': alpha(c.accent, 0.12),
	'editorBracketMatch.border': alpha(c.accent, 0.55),
	// Bracket pairs: three quiet tints of the punctuation color, so nesting reads without rainbows.
	'editorBracketHighlight.foreground1': c.punct,
	'editorBracketHighlight.foreground2': oklch(0.74, 0.05, 305),
	'editorBracketHighlight.foreground3': oklch(0.74, 0.05, 220),
	'editorBracketHighlight.foreground4': c.punct,
	'editorBracketHighlight.foreground5': oklch(0.74, 0.05, 305),
	'editorBracketHighlight.foreground6': oklch(0.74, 0.05, 220),
	'editorBracketHighlight.unexpectedBracket.foreground': c.error,
	'editorBracketPairGuide.activeBackground1': alpha(c.fgFaint, 0.6),
	'editorError.foreground': c.error,
	'editorWarning.foreground': c.warning,
	'editorInfo.foreground': c.info,
	'editorHint.foreground': c.fgMuted,
	'editorUnnecessaryCode.opacity': '#000000a0',
	'editorOverviewRuler.border': '#00000000',
	'editorOverviewRuler.errorForeground': alpha(c.error, 0.8),
	'editorOverviewRuler.warningForeground': alpha(c.warning, 0.8),
	'editorOverviewRuler.findMatchForeground': alpha(c.caret, 0.6),
	'editorOverviewRuler.selectionHighlightForeground': alpha(c.accent, 0.5),
	'editorStickyScroll.background': s.editor,
	'editorStickyScroll.shadow': '#00000059',
	'editorStickyScrollHover.background': s.hover,
	'minimap.background': s.editor,
	'minimap.selectionHighlight': alpha(c.accent, 0.5),
	'minimap.findMatchHighlight': alpha(c.caret, 0.6),
	'minimapSlider.background': alpha(c.fgFaint, 0.15),
	'minimapSlider.hoverBackground': alpha(c.fgFaint, 0.25),
	'minimapSlider.activeBackground': alpha(c.fgFaint, 0.3),
	'debugToolBar.background': s.chrome,
	'editor.stackFrameHighlightBackground': alpha(c.caret, 0.15),
	'editor.focusedStackFrameHighlightBackground': alpha(c.added, 0.15),
	'debugIcon.breakpointForeground': c.error,
};

const rule = (name, scope, foreground, fontStyle) => ({ name, scope, settings: Object.fromEntries(Object.entries({ foreground, fontStyle }).filter(([, x]) => x !== undefined)) });
const tokenColors = [
	rule('Text', ['source', 'text'], c.fg),
	rule('Comment', ['comment', 'punctuation.definition.comment', 'string.quoted.docstring', 'string.quoted.docstring punctuation.definition.string'], c.comment, 'italic'),
	rule('Doc comment tag', ['comment storage.type', 'comment keyword', 'comment punctuation.definition.block.tag', 'storage.type.class.jsdoc', 'punctuation.definition.block.tag.jsdoc'], oklch(0.7, 0.05, 305), 'italic'),
	rule('Doc comment type and name', ['comment entity.name.type', 'comment variable.other', 'comment variable.parameter'], oklch(0.72, 0.04, 85), 'italic'),
	rule('Punctuation', ['punctuation', 'meta.brace', 'punctuation.definition.block', 'punctuation.definition.parameters', 'punctuation.definition.arguments', 'punctuation.definition.typeparameters', 'punctuation.separator', 'punctuation.terminator', 'punctuation.accessor'], c.punct),
	rule('Keyword', ['keyword', 'storage.type', 'storage.modifier', 'keyword.operator.new', 'keyword.operator.expression', 'keyword.operator.word', 'keyword.operator.logical.python', 'keyword.control'], c.keyword),
	rule('Operator', ['keyword.operator', 'punctuation.separator.key-value', 'storage.type.function.arrow'], c.operator),
	rule('String', ['string', 'punctuation.definition.string'], c.string),
	rule('String interpolation', ['punctuation.definition.template-expression', 'punctuation.section.embedded', 'string.interpolated punctuation.definition', 'punctuation.definition.interpolation'], c.keyword),
	rule('Embedded code', ['meta.template.expression', 'meta.embedded'], c.fg),
	rule('Interpolated variable', ['meta.embedded.expression.dart variable.parameter.dart', 'string.interpolated variable.parameter'], c.fg, ''),
	rule('Escape', ['constant.character.escape', 'constant.other.placeholder', 'constant.character.format.placeholder'], c.escape),
	rule('Regular expression', ['string.regexp'], c.regex),
	rule('Number', ['constant.numeric', 'keyword.other.unit'], c.number),
	rule('Constant', ['constant.language', 'constant.other', 'variable.other.constant', 'variable.other.enummember', 'support.constant', 'constant.character'], c.number),
	rule('Language variable', ['variable.language', 'variable.parameter.function.language.special.self.python', 'variable.parameter.function.language.special.cls.python'], c.builtin, 'italic'),
	rule('Function', ['entity.name.function', 'support.function', 'meta.function-call', 'meta.method-call', 'variable.function'], c.func),
	rule('Function definition', ['meta.definition.function entity.name.function', 'meta.definition.method entity.name.function', 'meta.function entity.name.function', 'entity.name.function.decorator', 'meta.function.dart entity.name.function'], c.funcDef),
	rule('Decorator', ['meta.decorator', 'punctuation.decorator', 'storage.type.annotation', 'punctuation.definition.annotation', 'entity.name.function.decorator'], c.funcDef, 'italic'),
	rule('Type', ['entity.name.type', 'entity.name.class', 'entity.other.inherited-class', 'support.type', 'support.class', 'entity.name.namespace', 'storage.type.primitive', 'support.type.primitive', 'entity.name.type.module'], c.type),
	rule('Parameter', ['variable.parameter', 'meta.parameter variable.other', 'meta.function.parameters variable.other'], c.param, 'italic'),
	rule('Property', ['variable.other.property', 'variable.other.object.property', 'meta.object-literal.key', 'support.type.property-name', 'entity.name.tag.yaml', 'meta.attribute.python', 'variable.other.member'], c.property),
	rule('Variable', ['variable', 'variable.other.readwrite', 'entity.name.variable'], c.fg),
	rule('JSON key', ['support.type.property-name.json', 'support.type.property-name.jsonc'], c.func),
	rule('Tag', ['entity.name.tag', 'meta.tag.sgml.doctype'], c.tag),
	rule('Component tag', ['support.class.component', 'entity.name.tag.tsx support.class', 'entity.name.tag.jsx support.class'], c.type),
	rule('Tag punctuation', ['punctuation.definition.tag'], c.punct),
	rule('Attribute', ['entity.other.attribute-name'], c.attribute),
	rule('CSS selector', ['entity.other.attribute-name.class.css', 'entity.other.attribute-name.id.css', 'entity.other.attribute-name.pseudo-class.css', 'entity.other.attribute-name.pseudo-element.css'], c.type),
	rule('CSS property value', ['support.constant.property-value.css', 'support.constant.font-name'], c.number),
	rule('Invalid', ['invalid', 'invalid.illegal'], c.error),
	rule('Deprecated', ['invalid.deprecated'], c.warning, 'strikethrough'),
	rule('Heading', ['markup.heading', 'entity.name.section'], c.func, 'bold'),
	rule('Heading punctuation', ['markup.heading punctuation.definition.heading'], c.fgFaint),
	rule('Bold', ['markup.bold'], c.type, 'bold'),
	rule('Italic', ['markup.italic'], c.keyword, 'italic'),
	rule('Strikethrough', ['markup.strikethrough'], undefined, 'strikethrough'),
	rule('Link', ['markup.underline.link', 'string.other.link', 'markup.link'], c.accent),
	rule('Inline code', ['markup.inline.raw', 'markup.raw', 'markup.fenced_code.block'], c.string),
	rule('Quote', ['markup.quote'], c.fgMuted, 'italic'),
	rule('List bullet', ['punctuation.definition.list.begin.markdown', 'markup.list.numbered.bullet', 'beginning.punctuation.definition.list.markdown'], c.number),
	rule('Inserted', ['markup.inserted'], c.added),
	rule('Deleted', ['markup.deleted'], c.deleted),
	rule('Changed', ['markup.changed'], c.modified),
	rule('Diff header', ['meta.diff.header', 'meta.diff.range'], c.keyword),
];

// Language servers (TypeScript, Dart, Python) know more than grammars: what's a parameter, a
// constant, a type. These rules keep their colors in the same palette.
const semanticTokenColors = {
	namespace: c.type,
	type: c.type,
	class: c.type,
	enum: c.type,
	interface: c.type,
	struct: c.type,
	typeParameter: { foreground: c.type, italic: true },
	parameter: { foreground: c.param, italic: true },
	variable: c.fg,
	'variable.readonly': c.fg,
	'variable.readonly.defaultLibrary': c.number,
	property: c.property,
	'property.readonly': c.property,
	enumMember: c.number,
	function: c.func,
	method: c.func,
	'function.declaration': c.funcDef,
	'method.declaration': c.funcDef,
	'function.defaultLibrary': c.func,
	'class.defaultLibrary': c.type,
	decorator: { foreground: c.funcDef, italic: true },
	macro: c.funcDef,
	keyword: c.keyword,
	selfKeyword: { foreground: c.builtin, italic: true },
	selfParameter: { foreground: c.builtin, italic: true },
	clsParameter: { foreground: c.builtin, italic: true },
	string: c.string,
	number: c.number,
	regexp: c.regex,
	operator: c.operator,
	comment: { foreground: c.comment, italic: true },
	'*.deprecated': { strikethrough: true },
};

const theme = { $schema: 'vscode://schemas/color-theme', name: 'Vedik', type: 'dark', semanticHighlighting: true, colors, tokenColors, semanticTokenColors };
const header = '// Generated by scripts/build-theme.mjs: edit the script, not this file.\n';
writeFileSync(out, header + JSON.stringify(theme, null, '\t') + '\n');
console.log(`wrote ${out}`);
