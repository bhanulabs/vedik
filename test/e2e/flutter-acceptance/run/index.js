// Phase 2 (M2 acceptance): run, hot reload, debug and test the new app in Vedik, with the same
// commands a VS Code user runs (bound to Vedik's SPC m keys). Every DAP message from Dart's debug
// adapters is appended to VEDIK_ACCEPTANCE_DAP_LOG for diagnosis.
const { vscode, fs, path, sleep, until, reporter } = require('../common.js');

exports.run = async function () {
	const r = reporter('run');
	const device = process.env.VEDIK_ACCEPTANCE_DEVICE;
	const dap = [];
	vscode.debug.registerDebugAdapterTrackerFactory('*', {
		createDebugAdapterTracker: (session) => ({
			onDidSendMessage: (m) => {
				dap.push(m);
				fs.appendFileSync(process.env.VEDIK_ACCEPTANCE_DAP_LOG, JSON.stringify({ session: session.name, m }).slice(0, 2000) + '\n');
			},
		}),
	});
	const outputs = () => dap.filter((m) => m.type === 'event' && m.event === 'output').map((m) => m.body.output).join('');
	const events = (name) => dap.filter((m) => m.type === 'event' && m.event === name);

	try {
		const api = await vscode.extensions.getExtension('vedik.vedik-core').activate();
		const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
		const project = await until('Flutter preset detects the project', () => api.flutter.projects[0], 30000);
		r.check('Vedik Flutter preset detects the project', !!project, project.name);
		await vscode.extensions.getExtension('Dart-Code.dart-code').activate();
		await until('Dart-Code Flutter commands', async () => (await vscode.commands.getCommands(false)).includes('flutter.hotReload'), 120000);

		const mainUri = vscode.Uri.file(path.join(root, 'lib', 'main.dart'));
		let editor = await vscode.window.showTextDocument(mainUri);
		await until('no analysis errors', () => vscode.languages.getDiagnostics(mainUri).every((d) => d.severity !== vscode.DiagnosticSeverity.Error), 60000);
		r.check('Dart analysis: no errors in lib/main.dart', true);

		// ---- Run (SPC m s)
		// Flutter's device daemon starts with Dart-Code and takes a while on a busy machine. Until it reports
		// a device, Dart-Code refuses to launch.
		await until('a device', () => vscode.commands.executeCommand('flutter.getSelectedDeviceId'), 120000);
		const started = Date.now();
		void vscode.commands.executeCommand('vedik.flutter.run').then(undefined, (e) => r.check('vedik.flutter.run', false, String(e)));
		// First launch of a project: Dart-Code asks for the device once, with the current device
		// (the desktop, the app's only platform) highlighted, exactly as in VS Code. Press Enter.
		await sleep(4000);
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		const session = await until('debug session', () => vscode.debug.activeDebugSession, 120000);
		await until('app started', () => events('flutter.appStarted').length > 0, 900000, 1000);
		r.check('Run (SPC m s): builds and launches the app', true, { session: session.name, seconds: Math.round((Date.now() - started) / 1000) });
		const appStart = events('flutter.appStart')[0];
		r.check(`Launched on the ${device} device`, appStart?.body.deviceId === device, appStart?.body.deviceId);

		// "App started" comes before the first frame. A breakpoint in build() set that early stops the
		// first build instead of the one after the hot reload, so wait for the frame.
		const firstFrame = 'ext.flutter.didSendFirstFrameRasterizedEvent';
		await until('first frame', async () => {
			const added = events('dart.serviceExtensionAdded').find((m) => m.body.extensionRPC === firstFrame);
			if (!added) return false;
			const reply = await session.customRequest('callService', { method: firstFrame, params: { isolateId: added.body.isolateId } });
			return String(reply.enabled ?? reply.result?.enabled) === 'true';
		}, 60000);

		// ---- Edit, breakpoint, hot reload (SPC m r)
		const doc = editor.document;
		const text = doc.getText();
		const oldTitle = "'Flutter Demo Home Page'";
		const at = text.indexOf(oldTitle);
		const edit = new vscode.WorkspaceEdit();
		edit.replace(mainUri, new vscode.Range(doc.positionAt(at), doc.positionAt(at + oldTitle.length)), "'Vedik Acceptance'");
		await vscode.workspace.applyEdit(edit);
		await doc.save();
		const build = text.indexOf('Widget build(BuildContext context)', text.indexOf('class _MyHomePageState'));
		const bpLine = doc.positionAt(text.indexOf('return Scaffold(', build)).line;
		const bp = new vscode.SourceBreakpoint(new vscode.Location(mainUri, new vscode.Position(bpLine, 0)));
		vscode.debug.addBreakpoints([bp]);
		await until('breakpoint verified', () => dap.some((m) => (m.event === 'breakpoint' && m.body.breakpoint.verified) || (m.command === 'setBreakpoints' && m.body?.breakpoints.some((b) => b.verified))), 30000);
		r.check('Breakpoint verified at `return Scaffold(` in build()', true, bpLine + 1);
		const stopsBefore = events('stopped').length;
		await vscode.commands.executeCommand('flutter.hotReload');
		await until('hot reload output', () => /Reloaded \d+ of \d+ librar/.test(outputs()), 120000);
		r.check('Hot reload (SPC m r)', true, outputs().match(/Reloaded \d+ of \d+ librar[^\n]*/)[0]);

		// ---- Debug: the reload rebuilds the widget, so the breakpoint is hit
		const stopped = await until('breakpoint hit', () => events('stopped').length > stopsBefore && events('stopped').at(-1), 60000);
		r.check('Debugger stops at the breakpoint', stopped.body.reason === 'breakpoint', stopped.body.reason);
		const trace = await session.customRequest('stackTrace', { threadId: stopped.body.threadId, startFrame: 0, levels: 5 });
		const frame = trace.stackFrames[0];
		r.check('Call stack: _MyHomePageState.build at the breakpoint line', /build/.test(frame.name) && frame.line === bpLine + 1, `${frame.name}:${frame.line}`);
		const scopes = await session.customRequest('scopes', { frameId: frame.id });
		const vars = await session.customRequest('variables', { variablesReference: scopes.scopes[0].variablesReference });
		r.check('Variables: locals of the frame', vars.variables.some((v) => v.name === 'context'), vars.variables.map((v) => v.name));
		const evaluated = await session.customRequest('evaluate', { expression: 'widget.title', frameId: frame.id, context: 'watch' });
		r.check('Evaluate widget.title: the hot-reloaded value', /Vedik Acceptance/.test(evaluated.result), evaluated.result);
		vscode.debug.removeBreakpoints([bp]);
		await vscode.commands.executeCommand('workbench.action.debug.continue');
		await until('continued', () => dap.some((m) => m.type === 'response' && m.command === 'continue' && m.success), 20000);
		r.check('Continue resumes the app', true);

		// ---- Stop (SPC m S)
		const ended = new Promise((resolve) => vscode.debug.onDidTerminateDebugSession((s) => s.id === session.id && resolve(true)));
		await vscode.commands.executeCommand('workbench.action.debug.stop');
		r.check('Stop (SPC m S) ends the session', await Promise.race([ended, sleep(30000).then(() => false)]));

		// ---- Test (SPC m t a): Test Explorer, run all
		editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'test', 'widget_test.dart')));
		await sleep(5000); // test discovery
		const before = outputs().length;
		await vscode.commands.executeCommand('testing.runAll');
		// The test runner's own result; whether a summary line is printed depends on the Flutter version.
		const result = () => dap.find((m) => m.type === 'event' && m.event === 'dart.testNotification' && m.body?.type === 'done')?.body;
		await until('tests finished', () => result() && !vscode.debug.activeDebugSession, 300000, 1000);
		const testOutput = outputs().slice(before);
		r.check('Test (SPC m t a): widget_test.dart passes', result().success === true, testOutput.replace(/\u001b\[[0-9;]*m/g, '').trim().slice(0, 300));
	} catch (e) {
		r.check('runner', false, String(e?.stack ?? e));
	}
	try {
		await vscode.commands.executeCommand('workbench.action.debug.stop');
	} catch {}
	r.done();
};
