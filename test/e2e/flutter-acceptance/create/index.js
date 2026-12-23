// Phase 1: create the app the way "Flutter: New Project" does (Application template), with
// Dart-Code installed from Open VSX. Opened on an empty folder; the app goes next to it.
const { vscode, fs, path, until, reporter } = require('../common.js');

exports.run = async function () {
	const r = reporter('create');
	try {
		const dart = vscode.extensions.getExtension('Dart-Code.dart-code');
		r.check('Dart-Code installed from Open VSX', !!dart, dart?.packageJSON.version);
		await dart.activate();
		await until('Dart-Code Flutter commands', async () => (await vscode.commands.getCommands(false)).includes('_flutter.create'), 120000);
		const target = process.env.VANTA_ACCEPTANCE_APP;
		// "New Project" creates the folder, then runs `_flutter.create` in it with the picked options.
		fs.mkdirSync(target, { recursive: true });
		const result = await vscode.commands.executeCommand('_flutter.create', {
			packagePath: target,
			packageName: path.basename(target),
			triggerData: { template: 'app', platforms: [process.env.VANTA_ACCEPTANCE_PLATFORM] },
		});
		const exitCode = typeof result === 'object' ? result?.exitCode : result;
		r.check('New Project: flutter create (Application)', exitCode === 0 && fs.existsSync(path.join(target, 'lib', 'main.dart')), { exitCode });
	} catch (e) {
		r.check('runner', false, String(e?.stack ?? e));
	}
	r.done();
};
