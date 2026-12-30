// @ts-check
import starlight from '@astrojs/starlight';
import { defineConfig, passthroughImageService } from 'astro/config';

const GITHUB = 'https://github.com/bhanulabs/vedik';

export default defineConfig({
	// No native `sharp` dependency: images are served as-is.
	image: { service: passthroughImageService() },
	redirects: { '/docs': '/docs/start/introduction/', '/docs/ai/claude-agent': '/docs/ai/agents/' },
	integrations: [
		starlight({
			title: 'Vedik',
			description:
				'An open-source, programmable development environment: Vim when you want it, TypeScript config like Emacs, project intelligence like JetBrains, VS Code extensions.',
			logo: { src: './src/assets/logo.svg', alt: 'Vedik' },
			favicon: '/favicon.svg',
			customCss: [
				'@fontsource-variable/inter-tight',
				'@fontsource-variable/jetbrains-mono',
				'./src/styles/theme.css',
			],
			social: [{ icon: 'github', label: 'GitHub', href: GITHUB }],
			editLink: { baseUrl: `${GITHUB}/edit/main/website/` },
			lastUpdated: false,
			sidebar: [
				{ label: 'Start here', items: [{ autogenerate: { directory: 'docs/start' } }] },
				{ label: 'Editing', items: [{ autogenerate: { directory: 'docs/editing' } }] },
				{ label: 'Configuration', items: [{ autogenerate: { directory: 'docs/config' } }] },
				{ label: 'Languages', items: [{ autogenerate: { directory: 'docs/languages' } }] },
				{ label: 'Code intelligence', items: [{ autogenerate: { directory: 'docs/intelligence' } }] },
				{ label: 'Debugging', items: [{ autogenerate: { directory: 'docs/debugging' } }] },
				{ label: 'Extensions & plugins', items: [{ autogenerate: { directory: 'docs/extensions' } }] },
				{ label: 'AI', items: [{ autogenerate: { directory: 'docs/ai' } }] },
				{ label: 'Reference', items: [{ autogenerate: { directory: 'docs/reference' } }] },
				{ label: 'Project', items: [{ autogenerate: { directory: 'docs/project' } }] },
			],
		}),
	],
});
