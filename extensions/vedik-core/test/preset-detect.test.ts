import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	deepestRoot,
	devScript,
	devUrl,
	fastApiRoutes,
	fastApiVariable,
	findFastApiApp,
	packageManager,
	pm,
	pyprojectName,
	pythonDependencies,
	requirementName,
	webFramework,
} from '../src/preset-detect.js';

describe('deepestRoot', () => {
	const r = (...p: string[]) => path.join(path.sep, 'w', ...p);
	it('picks the deepest root containing the file', () => {
		expect(deepestRoot(r('api', 'app', 'main.py'), [r(), r('api'), r('web')])).toBe(r('api'));
		expect(deepestRoot(r('README.md'), [r('api'), r('web')])).toBeUndefined();
	});
	it("doesn't match a sibling with the same prefix", () => {
		expect(deepestRoot(r('api-old', 'x.py'), [r('api')])).toBeUndefined();
	});
});

describe('python dependencies', () => {
	it('reads requirement names', () => {
		expect(requirementName('FastAPI[standard]>=0.115')).toBe('fastapi');
		expect(requirementName('  pydantic_settings ~= 2.0')).toBe('pydantic-settings');
	});
	it('reads PEP 621, optional dependencies, dependency groups and requirements.txt', () => {
		const pyproject = `[project]
name = "shop-api"
dependencies = [
    "fastapi>=0.115",
    'uvicorn[standard]',
]

[project.optional-dependencies]
db = ["sqlalchemy"]

[dependency-groups]
dev = ["pytest>=8", "ruff"]

[tool.ruff]
line-length = 100
`;
		const deps = pythonDependencies(pyproject, 'httpx==0.27  # client\n-r base.txt\n\n');
		expect([...deps].sort()).toEqual(['fastapi', 'httpx', 'pytest', 'ruff', 'sqlalchemy', 'uvicorn']);
		expect(pyprojectName(pyproject)).toBe('shop-api');
	});
	it('reads Poetry tables', () => {
		const pyproject = `[tool.poetry]
name = "legacy"

[tool.poetry.dependencies]
python = "^3.11"
fastapi = "^0.110"

[tool.poetry.group.dev.dependencies]
pytest = "*"
`;
		expect([...pythonDependencies(pyproject, undefined)].sort()).toEqual(['fastapi', 'pytest']);
		expect(pyprojectName(pyproject)).toBe('legacy');
	});
});

describe('FastAPI', () => {
	it('finds the app variable', () => {
		expect(fastApiVariable('from fastapi import FastAPI\n\napp = FastAPI(title="Shop")\n')).toBe('app');
		expect(fastApiVariable('import fastapi\napi: fastapi.FastAPI = fastapi.FastAPI()\n')).toBe('api');
		expect(fastApiVariable('# app = FastAPI()\n')).toBeUndefined();
	});
	it('prefers main.py, then app.py, then the shallowest module', () => {
		const app = 'app = FastAPI()';
		expect(findFastApiApp([{ file: 'app/server.py', source: app }, { file: 'app/main.py', source: app }])).toEqual({ target: 'app.main:app', appDir: undefined, file: 'app/main.py' });
		expect(findFastApiApp([{ file: 'tests/main.py', source: app }, { file: 'service.py', source: app }])?.target).toBe('service:app');
		expect(findFastApiApp([{ file: 'models.py', source: 'x = 1' }])).toBeUndefined();
	});
	it('handles a src layout and a package __init__', () => {
		expect(findFastApiApp([{ file: 'src/shop/main.py', source: 'application = FastAPI()' }])).toEqual({ target: 'shop.main:application', appDir: 'src', file: 'src/shop/main.py' });
		expect(findFastApiApp([{ file: 'shop\\__init__.py', source: 'app = FastAPI()' }])?.target).toBe('shop:app');
	});
	it('lists routes with router prefixes and handlers', () => {
		const source = `from fastapi import APIRouter, FastAPI

app = FastAPI()
router = APIRouter(prefix="/items", tags=["items"])

@app.get("/")
async def root():
    return {}

@router.get("/{item_id}", response_model=Item)
def read_item(item_id: int):
    ...

@router.post(
    "/",
    status_code=201,
)
async def create_item(item: Item):
    ...

@app.websocket("/ws")
async def ws(socket): ...
`;
		expect(fastApiRoutes(source).map((r) => `${r.method} ${r.path} ${r.handler} ${r.line}`)).toEqual(['GET / root 5', 'GET /items/{item_id} read_item 9', 'POST /items create_item 13', 'WS /ws ws 20']);
	});
});

describe('Node.js', () => {
	it('picks the package manager from packageManager, then the nearest lockfile', () => {
		expect(packageManager(['yarn.lock'], 'pnpm@9.1.0')).toBe('pnpm');
		expect(packageManager(['bun.lock', 'pnpm-lock.yaml'])).toBe('bun');
		expect(packageManager([])).toBe('npm');
	});
	it('builds command lines per package manager', () => {
		expect(pm.run('yarn', 'dev')).toEqual(['yarn', 'dev']);
		expect(pm.run('pnpm', 'dev')).toEqual(['pnpm', 'run', 'dev']);
		expect(pm.add('npm', ['zod'], true)).toEqual(['npm', 'install', '--save-dev', 'zod']);
		expect(pm.add('bun', ['zod'], true)).toEqual(['bun', 'add', '-d', 'zod']);
		expect(pm.exec('npm', 'tsc', ['--noEmit'])).toEqual(['npx', 'tsc', '--noEmit']);
		expect(pm.exec('pnpm', 'tsc', ['--noEmit'])).toEqual(['pnpm', 'exec', 'tsc', '--noEmit']);
	});
	it('detects the framework, the dev script and its URL', () => {
		const vite = { scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '^19' }, devDependencies: { vite: '^7' } };
		expect(webFramework(vite)).toBe('vite');
		expect(devScript(vite)).toBe('dev');
		expect(devUrl(vite)).toBe('http://localhost:5173');
		const next = { scripts: { dev: 'next dev -p 4000', start: 'next start' }, dependencies: { next: '16', react: '19' } };
		expect(webFramework(next)).toBe('next');
		expect(devUrl(next)).toBe('http://localhost:4000');
		const api = { scripts: { start: 'node server.js' } };
		expect(webFramework(api)).toBeUndefined();
		expect(devScript(api)).toBe('start');
		expect(devUrl(api)).toBeUndefined();
		expect(devUrl({ scripts: { dev: 'PORT=8080 node server.js' } })).toBe('http://localhost:8080');
	});
});
