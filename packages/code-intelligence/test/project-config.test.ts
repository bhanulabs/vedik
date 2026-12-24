import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeWasmResolver } from '@vedik/syntax-engine/node';
import { Indexer } from '../src/index.js';
import { mapTsPaths, parseJsonc, readPythonProject, readTsConfig } from '../src/project-config.js';

let dir: string;
let root: string;
const open: Indexer[] = [];

function write(rel: string, text: string, base = root): string {
	const path = join(base, ...rel.split('/'));
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, text);
	return path;
}

async function indexer(options: { maxLibraryFiles?: number } = {}): Promise<Indexer> {
	const ix = await Indexer.create({ dbPath: join(dir, 'index.sqlite'), roots: [root], resolveWasm: nodeWasmResolver(), ...options });
	open.push(ix);
	return ix;
}

const resolvedOf = (ix: Indexer, rel: string) =>
	Object.fromEntries(ix.dependencies(join(root, ...rel.split('/'))).imports.map((d) => [d.specifier, d.resolved && d.resolved.slice(dir.length + 1).split('\\').join('/')]));

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'vedik-config-'));
	root = join(dir, 'app');
	mkdirSync(root);
});

afterEach(() => {
	for (const ix of open.splice(0)) ix.dispose();
	rmSync(dir, { recursive: true, force: true });
});

describe('tsconfig', () => {
	it('parses JSONC with comments and trailing commas', () => {
		expect(parseJsonc('{\n // c\n "a": "http://x", /* b */ "b": [1, 2,],\n}')).toEqual({ a: 'http://x', b: [1, 2] });
	});

	it('follows extends and maps paths with the longest prefix', () => {
		write('tsconfig.base.json', '{ "compilerOptions": { "baseUrl": ".", "paths": { "@app/*": ["src/*"], "@app/ui/*": ["ui/*"] } } }');
		write('web/tsconfig.json', '{ "extends": "../tsconfig.base.json", // shared\n "compilerOptions": { "strict": true, } }');
		const config = readTsConfig(join(root, 'web', 'tsconfig.json'))!;
		expect(config.baseUrl).toBe(root);
		expect(mapTsPaths(config, '@app/models/user')).toEqual([join(root, 'src', 'models/user')]);
		expect(mapTsPaths(config, '@app/ui/button')).toEqual([join(root, 'ui', 'button')]);
		expect(mapTsPaths(config, 'react')).toEqual([]);
	});
});

describe('import resolution', () => {
	it('resolves tsconfig paths, baseUrl and workspace packages to sources', async () => {
		write('tsconfig.json', '{ "compilerOptions": { "baseUrl": "src", "paths": { "~/*": ["*"] } } }');
		write('src/main.ts', "import { User } from '~/models/user';\nimport { log } from 'utils/log';\nimport { Button } from '@acme/ui';\nimport { theme } from '@acme/ui/theme';\nimport React from 'react';\n");
		write('src/models/user.ts', 'export class User {}\n');
		write('src/utils/log.ts', 'export function log() {}\n');
		write('packages/ui/package.json', JSON.stringify({ name: '@acme/ui', main: 'dist/index.js', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './*': './dist/*.js' } }));
		write('packages/ui/src/index.ts', 'export class Button {}\n');
		write('packages/ui/src/theme.ts', 'export const theme = {};\n');
		const ix = await indexer();
		await ix.fullScan();
		expect(resolvedOf(ix, 'src/main.ts')).toEqual({
			'~/models/user': 'app/src/models/user.ts',
			'utils/log': 'app/src/utils/log.ts',
			'@acme/ui': 'app/packages/ui/src/index.ts',
			'@acme/ui/theme': 'app/packages/ui/src/theme.ts',
			react: null,
		});
	});

	it('re-resolves imports when tsconfig.json changes', async () => {
		write('src/main.ts', "import { User } from '@/user';\n");
		write('src/user.ts', 'export class User {}\n');
		const ix = await indexer();
		await ix.fullScan();
		expect(resolvedOf(ix, 'src/main.ts')['@/user']).toBeNull();
		const tsconfig = write('tsconfig.json', '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
		await ix.fileChanged(tsconfig);
		await ix.settled();
		expect(resolvedOf(ix, 'src/main.ts')['@/user']).toBe('app/src/user.ts');
	});

	it('uses pyproject.toml package roots', async () => {
		write('backend/pyproject.toml', '[project]\nname = "shop"\ndependencies = ["requests>=2", "pydantic[email]"]\n\n[tool.setuptools.packages.find]\nwhere = ["lib"]\n');
		write('backend/lib/shop/__init__.py', '');
		write('backend/lib/shop/models.py', 'class User: pass\n');
		write('backend/app.py', 'from shop.models import User\nimport requests\n');
		const project = readPythonProject(join(root, 'backend', 'pyproject.toml'))!;
		expect(project.roots).toEqual([join(root, 'backend'), join(root, 'backend', 'lib')]);
		expect(project.dependencies).toEqual(['requests', 'pydantic']);
		const ix = await indexer();
		await ix.fullScan();
		expect(resolvedOf(ix, 'backend/app.py')).toEqual({ 'shop.models': 'app/backend/lib/shop/models.py', requests: null });
	});
});

describe('libraries', () => {
	it('indexes Dart packages from package_config.json and resolves into them', async () => {
		const cache = join(dir, 'pub-cache', 'equatable-2.0.5');
		write('lib/src/equatable.dart', 'abstract class Equatable {\n  List<Object?> get props;\n}\n', cache);
		write('lib/equatable.dart', "export 'src/equatable.dart';\n", cache);
		write('test/equatable_test.dart', 'void main() {}\n', cache);
		write('pubspec.yaml', 'name: shop\n');
		write('.dart_tool/package_config.json', JSON.stringify({
			configVersion: 2,
			packages: [
				{ name: 'equatable', rootUri: pathToFileURL(cache).href, packageUri: 'lib/' },
				{ name: 'shop', rootUri: '../', packageUri: 'lib/' },
			],
		}));
		write('lib/user.dart', "import 'package:equatable/equatable.dart';\nclass User extends Equatable {\n  List<Object?> get props => [];\n}\nvoid useUser() { User(); }\n");
		const ix = await indexer();
		await ix.fullScan();
		expect(resolvedOf(ix, 'lib/user.dart')['package:equatable/equatable.dart']).toBe('pub-cache/equatable-2.0.5/lib/equatable.dart');
		const status = ix.status();
		expect(status.libraries).toEqual(['equatable']);
		expect(status.libraryFiles).toBe(2);
		expect(status.files).toBe(2); // .dart_tool isn't indexed
		// Library symbols are searchable, below project symbols, with a package: path.
		const hit = ix.search('Equatable', { files: false }).symbols[0]!;
		expect(hit).toMatchObject({ name: 'Equatable', relativePath: 'package:equatable/src/equatable.dart', library: 'equatable' });
		expect(ix.search('user', { symbols: false }).files[0]!.relativePath).toBe('lib/user.dart');
		// Hierarchies reach into libraries; Find Usages stays in the project.
		const [user] = ix.prepareHierarchy('type', join(root, 'lib', 'user.dart'), 'import \'package:equatable/equatable.dart\';\nclass U'.length, 'User');
		expect(ix.supertypes(user!).map((l) => l.symbol.relativePath)).toEqual(['package:equatable/src/equatable.dart']);
		expect((await ix.usages('Equatable')).usages.every((u) => !u.library)).toBe(true);
		// A restart keeps them without indexing again.
		ix.dispose();
		open.length = 0;
		const again = await indexer();
		expect(again.status().libraryFiles).toBe(2);
	});

	it('indexes declared Python packages from the project venv only', async () => {
		write('pyproject.toml', '[project]\nname = "api"\ndependencies = ["requests"]\n');
		write('.venv/pyvenv.cfg', 'home = x\n');
		const site = join(root, '.venv', 'Lib', 'site-packages');
		write('requests/__init__.py', 'from .api import get\n', site);
		write('requests/api.py', 'def get(url): pass\n', site);
		write('requests-2.32.0.dist-info/top_level.txt', 'requests\n', site);
		write('urllib3/__init__.py', 'class PoolManager: pass\n', site);
		write('urllib3-2.0.0.dist-info/top_level.txt', 'urllib3\n', site);
		write('main.py', 'import requests\nfrom requests.api import get\n');
		const ix = await indexer();
		await ix.fullScan();
		expect(ix.status().libraries).toEqual(['requests']);
		expect(resolvedOf(ix, 'main.py')).toEqual({ requests: 'app/.venv/Lib/site-packages/requests/__init__.py', 'requests.api': 'app/.venv/Lib/site-packages/requests/api.py' });
		expect(ix.search('get', { files: false }).symbols.map((s) => s.relativePath)).toContain('requests/api.py');
		expect(ix.search('PoolManager', { files: false }).symbols).toEqual([]);
	});

	it('respects the library file budget', async () => {
		const cache = join(dir, 'pub-cache', 'big-1.0.0');
		for (let i = 0; i < 5; i++) write(`lib/f${i}.dart`, `class F${i} {}\n`, cache);
		write('pubspec.yaml', 'name: shop\n');
		write('.dart_tool/package_config.json', JSON.stringify({ configVersion: 2, packages: [{ name: 'big', rootUri: pathToFileURL(cache).href }] }));
		const ix = await indexer({ maxLibraryFiles: 3 });
		await ix.fullScan();
		expect(ix.status().libraryFiles).toBe(3);
	});
});

describe('generated files', () => {
	it('links generated files and their sources', async () => {
		write('pubspec.yaml', 'name: shop\n');
		write('lib/user.dart', "part 'user.g.dart';\npart 'user.freezed.dart';\nclass User {}\n");
		write('lib/user.g.dart', "part of 'user.dart';\nUser _$UserFromJson(Map j) => User();\n");
		write('lib/user.freezed.dart', "part of 'user.dart';\nmixin _$User {}\n");
		write('lib/plain.config.dart', 'class Config {}\n');
		write('lib/plain.dart', 'class Plain {}\n');
		const ix = await indexer();
		await ix.fullScan();
		const p = (rel: string) => join(root, ...rel.split('/'));
		expect(ix.generatedLinks(p('lib/user.dart'))).toEqual({
			source: undefined,
			generated: [{ path: p('lib/user.freezed.dart'), relativePath: 'lib/user.freezed.dart' }, { path: p('lib/user.g.dart'), relativePath: 'lib/user.g.dart' }],
		});
		expect(ix.generatedLinks(p('lib/user.g.dart')).source).toEqual({ path: p('lib/user.dart'), relativePath: 'lib/user.dart' });
		expect(ix.generatedLinks(p('lib/plain.config.dart')).source?.relativePath).toBe('lib/plain.dart');
		const hit = ix.search('_$UserFromJson', { files: false }).symbols[0]!;
		expect(hit).toMatchObject({ generated: true, generatedFrom: 'lib/user.dart' });
	});
});
