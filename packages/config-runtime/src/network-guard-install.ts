import { guardNetwork } from './network-guard.js';

if (process.env['VEDIK_PLUGIN_NETWORK'] !== '1') guardNetwork(process.env['VEDIK_PLUGIN_ID'] ?? 'plugin');
