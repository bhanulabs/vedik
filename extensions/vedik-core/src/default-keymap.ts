import type { KeymapDefinition } from '@vedik/editor-api';
import { FLUTTER_COMMAND_LABELS, FLUTTER_PREFIX_LABELS } from './flutter.js';

/**
 * Default leader bindings (Spacemacs/Doom-style mnemonics). They point at built-in workbench
 * commands, so they work before any Vedik-specific implementation exists. User config
 * (`keymaps.leader`) overrides these per sequence.
 */
export const DEFAULT_LEADER_KEYMAP: KeymapDefinition = {
	id: 'vedik.default.leader',
	layer: 'default',
	bindings: {
		'<leader> space': 'vedik.search.everywhere',
		'<leader> :': 'workbench.action.showCommands',
		'<leader> f f': 'vedik.search.files',
		'<leader> f F': 'workbench.action.quickOpen',
		'<leader> f s': 'workbench.action.files.save',
		'<leader> f S': 'workbench.action.files.saveAll',
		'<leader> f r': 'workbench.action.openRecent',
		'<leader> f n': 'workbench.action.files.newUntitledFile',
		'<leader> f g': 'vedik.index.toggleGenerated',
		'<leader> b b': 'workbench.action.showAllEditors',
		'<leader> b d': 'workbench.action.closeActiveEditor',
		'<leader> b n': 'workbench.action.nextEditor',
		'<leader> b p': 'workbench.action.previousEditor',
		'<leader> w v': 'workbench.action.splitEditorRight',
		'<leader> w s': 'workbench.action.splitEditorDown',
		'<leader> w w': 'workbench.action.focusNextGroup',
		'<leader> w d': 'workbench.action.closeEditorsInGroup',
		'<leader> s s': 'workbench.action.findInFiles',
		'<leader> s S': 'workbench.action.gotoSymbol',
		'<leader> s e': 'vedik.search.everywhere',
		'<leader> s y': 'vedik.search.symbols',
		'<leader> s u': 'vedik.findUsages',
		'<leader> s c': 'vedik.callHierarchy',
		'<leader> s t': 'vedik.typeHierarchy',
		'<leader> v i': 'vedik.index.status',
		'<leader> g s': 'workbench.view.scm',
		'<leader> t t': 'workbench.action.terminal.toggleTerminal',
		'<leader> e e': 'vedik.syntax.expandSelection',
		'<leader> e s': 'vedik.syntax.shrinkSelection',
		'<leader> e i': 'vedik.syntax.inspect',
		'<leader> e f': 'vedik.syntax.nextFunction',
		'<leader> e F': 'vedik.syntax.previousFunction',
		'<leader> e c': 'vedik.syntax.nextClass',
		'<leader> e C': 'vedik.syntax.previousClass',
		'<leader> e a': 'vedik.syntax.nextParameter',
		'<leader> e A': 'vedik.syntax.previousParameter',
		'<leader> e k': 'vedik.syntax.nextBlock',
		'<leader> e K': 'vedik.syntax.previousBlock',
		'<leader> e v': 'vedik.syntax.nextVariable',
		'<leader> e V': 'vedik.syntax.previousVariable',
		'<leader> e l': 'vedik.syntax.nextLoop',
		'<leader> e L': 'vedik.syntax.previousLoop',
		'<leader> e x': 'vedik.syntax.nextWidget',
		'<leader> e X': 'vedik.syntax.previousWidget',
		'<leader> v s': 'vedik.settings.open',
		'<leader> v c': 'vedik.config.open',
		'<leader> v r': 'vedik.config.reload',
		'<leader> v l': 'vedik.config.showLog',
		'<leader> v k': 'vedik.listCommands',
		'<leader> v v': 'vedik.vim.toggle',
	},
};

/** Labels for which-key when a command isn't a Vedik command (so it has no registered title). */
export const COMMAND_LABELS: Readonly<Record<string, string>> = {
	'workbench.action.showCommands': 'Command palette',
	'workbench.action.quickOpen': 'Quick open',
	'workbench.action.files.save': 'Save',
	'workbench.action.files.saveAll': 'Save all',
	'workbench.action.openRecent': 'Recent',
	'workbench.action.files.newUntitledFile': 'New file',
	'workbench.action.showAllEditors': 'Switch buffer',
	'workbench.action.closeActiveEditor': 'Close buffer',
	'workbench.action.nextEditor': 'Next buffer',
	'workbench.action.previousEditor': 'Previous buffer',
	'workbench.action.splitEditorRight': 'Split right',
	'workbench.action.splitEditorDown': 'Split down',
	'workbench.action.focusNextGroup': 'Other window',
	'workbench.action.closeEditorsInGroup': 'Close window',
	'workbench.action.findInFiles': 'Search project',
	'workbench.action.gotoSymbol': 'Symbol in file',
	'workbench.view.scm': 'Git',
	'workbench.action.terminal.toggleTerminal': 'Terminal',
	...FLUTTER_COMMAND_LABELS,
};

/** Group names shown for prefixes in which-key. */
export const PREFIX_LABELS: Readonly<Record<string, string>> = {
	f: '+file',
	b: '+buffer',
	w: '+window',
	s: '+search',
	g: '+git',
	t: '+terminal',
	e: '+syntax',
	v: '+vedik',
	u: '+user',
	...FLUTTER_PREFIX_LABELS,
};

/**
 * Vim-mode bindings layered over the built-in Vim keys (`g d`, `K`, folds…). The bare leader
 * (`space`) opens the which-key popup. User `keymaps.normal` / `keymaps.visual` override these.
 */
export const DEFAULT_VIM_KEYMAP: KeymapDefinition = {
	id: 'vedik.default.vim',
	layer: 'default',
	modes: ['normal', 'visual'],
	bindings: {
		'g d': 'editor.action.revealDefinition',
		'g D': 'editor.action.revealDeclaration',
		'g r': 'vedik.findUsages',
		'g R': 'editor.action.goToReferences',
		'g I': 'editor.action.goToImplementation',
		'g y': 'editor.action.goToTypeDefinition',
		'g h': 'editor.action.showHover',
		K: 'editor.action.showHover',
		'g c c': 'editor.action.commentLine',
		'g t': 'workbench.action.nextEditor',
		'g T': 'workbench.action.previousEditor',
		'z a': 'editor.toggleFold',
		'z c': 'editor.fold',
		'z o': 'editor.unfold',
		'z M': 'editor.foldAll',
		'z R': 'editor.unfoldAll',
		'] d': 'editor.action.marker.next',
		'[ d': 'editor.action.marker.prev',
		'ctrl+o': 'workbench.action.navigateBack',
		'ctrl+i': 'workbench.action.navigateForward',
	},
};

/** Visual-mode extras. */
export const DEFAULT_VIM_VISUAL_KEYMAP: KeymapDefinition = {
	id: 'vedik.default.vim.visual',
	layer: 'default',
	modes: ['visual'],
	bindings: {
		'g c': 'editor.action.commentLine',
	},
};
