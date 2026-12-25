// Entry point of a plugin's process: the config host, plus a network guard. Node's permission model
// (flags from the editor) limits files and child processes; Node 24 has no network flag, so without
// the network.request permission, sockets are refused here, before the plugin's code loads.
// (Imports run in order: the guard is installed before the host starts.)
import './network-guard-install.js';
import './host-main.js';
