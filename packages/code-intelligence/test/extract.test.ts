import { beforeAll, describe, expect, it } from 'vitest';
import { SyntaxEngine } from '@vedik/syntax-engine';
import { nodeWasmResolver } from '@vedik/syntax-engine/node';
import { extract } from '../src/index.js';

let engine: SyntaxEngine;
beforeAll(async () => {
	engine = await SyntaxEngine.create(nodeWasmResolver());
});

async function facts(language: string, text: string) {
	const doc = await engine.open(language, text);
	try {
		const f = extract(language, doc.rootNode);
		return {
			symbols: f.symbols.map((s) => `${s.kind} ${s.container ? s.container + '.' : ''}${s.name}${s.exported ? '' : ' (private)'} @${s.line}:${s.column}`),
			dependencies: f.dependencies.map((d) => `${d.kind} ${d.specifier}`),
			...(f.references.length > 0 ? { references: f.references.map((r) => `${r.kind} ${r.name} @${r.line}:${r.column}`) } : {}),
		};
	} finally {
		doc.dispose();
	}
}

describe('Dart', () => {
	it('extracts declarations, members and directives', async () => {
		const text = `import 'package:flutter/material.dart';
import '../data/api.dart' as api;
export 'src/a.dart' show A;
part 'user.g.dart';

final userProvider = Provider((ref) => UserRepository());
const _limit = 10;
typedef Json = Map<String, dynamic>;

class UserRepository extends Base with Cache {
  UserRepository(this.api);
  UserRepository.empty();
  factory UserRepository.fromJson(Json j) => UserRepository(j);
  final Api api, _backup;
  static const retries = 3;
  int get count => 1;
  set count(int v) {}
  Future<User> fetchUser(String id) async {
    final local = 1;
    void helper() {}
    return api.get(id);
  }
}
mixin Cache on Base {}
enum Status { active, banned }
extension UserX on User { bool get isAdmin => false; }
void main() {}
`;
		expect(await facts('dart', text)).toEqual({
			symbols: [
				'variable userProvider @5:6',
				'constant _limit (private) @6:6',
				'typeAlias Json @7:8',
				'class UserRepository @9:6',
				'constructor UserRepository.UserRepository @10:2',
				'constructor UserRepository.UserRepository.empty @11:2',
				'constructor UserRepository.UserRepository.fromJson @12:10',
				'field UserRepository.api @13:12',
				'field UserRepository._backup (private) @13:17',
				'field UserRepository.retries @14:15',
				'getter UserRepository.count @15:10',
				'setter UserRepository.count @16:6',
				'method UserRepository.fetchUser @17:15',
				'mixin Cache @23:6',
				'enum Status @24:5',
				'enumMember Status.active @24:14',
				'enumMember Status.banned @24:22',
				'extension UserX @25:10',
				'getter UserX.isAdmin @25:35',
				'function main @26:5',
			],
			dependencies: ['import package:flutter/material.dart', 'import ../data/api.dart', 'export src/a.dart', 'part user.g.dart'],
		});
	});

	it('indexes Riverpod providers, generated providers and their uses', async () => {
		const text = `final counterProvider = StateProvider<int>((ref) => 0);
final userProvider = FutureProvider.autoDispose.family<User, int>((ref, id) => fetch(id));
const settingsProvider = SettingsProvider._();
final notAProvider = compute(1);

@riverpod
Future<User> currentUser(Ref ref) async => fetch();

@Riverpod(keepAlive: true)
class Counter extends _$Counter {
  @override
  int build() => ref.watch(counterProvider);
}

void f(WidgetRef ref) {
  final v = ref.watch(counterProvider);
  ref.read(userProvider(3).notifier).go();
  ref.listen(currentUserProvider, (a, b) {});
  ref.invalidate(counterProvider);
  ref.read(notAProvidr);
}
final legacyProvider = AutoDisposeFutureProvider<String>.internal(currentUser);
`;
		const f = await facts('dart', text);
		expect(f.symbols.filter((s) => !s.startsWith('method') && !s.startsWith('variable v'))).toEqual([
			'provider counterProvider @0:6',
			'provider userProvider @1:6',
			'provider settingsProvider @2:6',
			'variable notAProvider @3:6',
			'function currentUser @6:13',
			'provider currentUserProvider @6:13',
			'provider counterProvider @9:6',
			'class Counter @9:6',
			'function f @14:5',
			'provider legacyProvider @21:6',
		]);
		expect(f.references).toEqual([
			'watch counterProvider @11:27',
			'watch counterProvider @15:22',
			'read userProvider @16:11',
			'listen currentUserProvider @17:13',
			'invalidate counterProvider @18:17',
		]);
	});
});

describe('TypeScript', () => {
	it('extracts module-level declarations and class members, not locals', async () => {
		const text = `import { a } from './a';
import type { T } from "../types";
export { b } from './b';
const lazy = () => import('./lazy');
const fs = require('fs');

export class Service extends Base {
  private cache = new Map();
  constructor() { super(); }
  get size() { return 1; }
  async load(id: string) { const inner = 1; return inner; }
}
export interface Options { retries: number; log(msg: string): void }
export type Id = string;
export enum Mode { Fast, Slow = 2 }
export function helper() { function nested() {} }
export const handler = async () => {}, LIMIT = 5;
let counter = 0;
const obj = { method() {} };
namespace Utils { export const x = 1; }
`;
		expect(await facts('typescript', text)).toEqual({
			symbols: [
				'function lazy (private) @3:6',
				'constant fs (private) @4:6',
				'class Service @6:13',
				'field Service.cache @7:10',
				'constructor Service.constructor @8:2',
				'getter Service.size @9:6',
				'method Service.load @10:8',
				'interface Options @12:17',
				'field Options.retries @12:27',
				'method Options.log @12:44',
				'typeAlias Id @13:12',
				'enum Mode @14:12',
				'enumMember Mode.Fast @14:19',
				'enumMember Mode.Slow @14:25',
				'function helper @15:16',
				'function handler @16:13',
				'constant LIMIT @16:39',
				'variable counter (private) @17:4',
				'constant obj (private) @18:6',
				'namespace Utils (private) @19:10',
				'constant Utils.x @19:31',
			],
			dependencies: ['import ./a', 'import ../types', 'export ./b', 'dynamic ./lazy', 'import fs'],
		});
	});
});

describe('Python', () => {
	it('extracts classes, methods, module and class attributes, and imports', async () => {
		const text = `import os, sys as system
from .models import User
from typing import *

MAX_RETRIES = 3
_cache = {}

class UserService(Base):
    kind: str = "svc"
    def __init__(self, repo):
        self.repo = repo
    @property
    def name(self):
        local = 1
        return local
    async def fetch(self, id): pass

@app.get("/users")
async def list_users():
    def inner(): pass
`;
		expect(await facts('python', text)).toEqual({
			symbols: [
				'constant MAX_RETRIES @4:0',
				'variable _cache (private) @5:0',
				'class UserService @7:6',
				'field UserService.kind @8:4',
				'constructor UserService.__init__ @9:8',
				'getter UserService.name @12:8',
				'method UserService.fetch @15:14',
				'function list_users @18:10',
			],
			dependencies: ['import os', 'import sys', 'import .models', 'import typing'],
		});
	});
});
