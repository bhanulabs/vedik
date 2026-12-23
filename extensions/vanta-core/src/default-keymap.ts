import type { KeymapDefinition } from '@vanta/editor-api';

/**
 * Default leader bindings (Spacemacs/Doom-style mnemonics). They point at built-in workbench
 * commands, so they work before any Vanta-specific implementation exists. User config
 * (`keymaps.leader`) overrides these per sequence.
 */
export const DEFAULT_LEADER_KEYMAP: KeymapDefinition = {
	id: 'vanta.default.leader',
	layer: 'default',
	bindings: {
		'<leader> space': 'workbench.action.showCommands',
		'<leader> f f': 'workbench.action.quickOpen',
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
		'<leader> g s': 'workbench.view.scm',
		'<leader> t t': 'workbench.action.terminal.toggleTerminal',
		'<leader> e e': 'vanta.syntax.expandSelection',
		'<leader> e s': 'vanta.syntax.shrinkSelection',
		'<leader> e i': 'vanta.syntax.inspect',
		'<leader> v c': 'vanta.config.open',
		'<leader> v r': 'vanta.config.reload',
		'<leader> v l': 'vanta.config.showLog',
		'<leader> v k': 'vanta.listCommands',
	},
};

/** Labels for which-key when a command isn't a Vanta command (so it has no registered title). */
export const COMMAND_LABELS: Readonly<Record<string, string>> = {
	'workbench.action.showCommands': 'Command palette',
	'workbench.action.quickOpen': 'Find file',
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
	'flutter.hotReload': 'Flutter hot reload',
	'flutter.hotRestart': 'Flutter hot restart',
	'flutter.selectDevice': 'Flutter device',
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
};
