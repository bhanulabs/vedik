import type { KeymapDefinition } from '@vanta/editor-api';
import { FLUTTER_COMMAND_LABELS, FLUTTER_PREFIX_LABELS } from './flutter.js';

/**
 * Default leader bindings (Spacemacs/Doom-style mnemonics). They point at built-in workbench
 * commands, so they work before any Vanta-specific implementation exists. User config
 * (`keymaps.leader`) overrides these per sequence.
 */
export const DEFAULT_LEADER_KEYMAP: KeymapDefinition = {
	id: 'vanta.default.leader',
	layer: 'default',
	bindings: {
		'<leader> space': 'vanta.search.everywhere',
		'<leader> :': 'workbench.action.showCommands',
		'<leader> f f': 'vanta.search.files',
		'<leader> f F': 'workbench.action.quickOpen',
		'<leader> f s': 'workbench.action.files.save',
		'<leader> f S': 'workbench.action.files.saveAll',
		'<leader> f r': 'workbench.action.openRecent',
		'<leader> f n': 'workbench.action.files.newUntitledFile',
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
		'<leader> s e': 'vanta.search.everywhere',
		'<leader> s y': 'vanta.search.symbols',
		'<leader> s u': 'vanta.findUsages',
		'<leader> s c': 'vanta.callHierarchy',
		'<leader> s t': 'vanta.typeHierarchy',
		'<leader> v i': 'vanta.index.status',
		'<leader> g s': 'workbench.view.scm',
		'<leader> t t': 'workbench.action.terminal.toggleTerminal',
		'<leader> e e': 'vanta.syntax.expandSelection',
		'<leader> e s': 'vanta.syntax.shrinkSelection',
		'<leader> e i': 'vanta.syntax.inspect',
		'<leader> e f': 'vanta.syntax.nextFunction',
		'<leader> e F': 'vanta.syntax.previousFunction',
		'<leader> e c': 'vanta.syntax.nextClass',
		'<leader> e C': 'vanta.syntax.previousClass',
		'<leader> e a': 'vanta.syntax.nextParameter',
		'<leader> e A': 'vanta.syntax.previousParameter',
		'<leader> e k': 'vanta.syntax.nextBlock',
		'<leader> e K': 'vanta.syntax.previousBlock',
		'<leader> e v': 'vanta.syntax.nextVariable',
		'<leader> e V': 'vanta.syntax.previousVariable',
		'<leader> e l': 'vanta.syntax.nextLoop',
		'<leader> e L': 'vanta.syntax.previousLoop',
		'<leader> e x': 'vanta.syntax.nextWidget',
		'<leader> e X': 'vanta.syntax.previousWidget',
		'<leader> v c': 'vanta.config.open',
		'<leader> v r': 'vanta.config.reload',
		'<leader> v l': 'vanta.config.showLog',
		'<leader> v k': 'vanta.listCommands',
		'<leader> v v': 'vanta.vim.toggle',
	},
};

/** Labels for which-key when a command isn't a Vanta command (so it has no registered title). */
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
	v: '+vanta',
	u: '+user',
	...FLUTTER_PREFIX_LABELS,
};

/**
 * Vim-mode bindings layered over the built-in Vim keys (`g d`, `K`, folds…). The bare leader
 * (`space`) opens the which-key popup. User `keymaps.normal` / `keymaps.visual` override these.
 */
export const DEFAULT_VIM_KEYMAP: KeymapDefinition = {
	id: 'vanta.default.vim',
	layer: 'default',
	modes: ['normal', 'visual'],
	bindings: {
		'g d': 'editor.action.revealDefinition',
		'g D': 'editor.action.revealDeclaration',
		'g r': 'vanta.findUsages',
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
	id: 'vanta.default.vim.visual',
	layer: 'default',
	modes: ['visual'],
	bindings: {
		'g c': 'editor.action.commentLine',
	},
};
